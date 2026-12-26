import Algo, { findAuthAccts } from "@/services/Algo";
import HdWallet from "@/services/HdWallet";
import NameService from "@/services/NameService";
import { loadPrices } from "@/services/Prices";
import type { AccountHD } from "@/types";

interface Sibling {
  addrIdx: number;
  addr: string;
}

// When account info last loaded in full; 0 if the last full refresh failed.
let loadedAt = 0;
let quiet: Promise<void> | undefined;

/**
 * Info for every account on the current network, the accounts rekeyed to them
 * and HD siblings. Leaves the store alone: on a failure `info` holds whatever
 * did load, and the caller decides whether that is worth showing.
 */
async function loadInfo() {
  const store = useAppStore();
  const info: AccountHD[] = [];
  let failed = false;
  let indexerFailed = false;
  try {
    await Promise.all(
      store.accounts
        .filter((a) => !a.network || a.network === store.networkName)
        .map(async (a) => {
          const ai = await Algo.algod.accountInformation(a.addr).do();
          const aa = await findAuthAccts(a.addr).catch((err) => {
            console.error(err);
            indexerFailed = true;
            return [];
          });
          info.push(ai);
          // rekeyed accounts (sub-accounts)
          await Promise.all(
            aa
              .filter((sa) => !store.accounts.some((i) => i.addr === sa))
              .map(async (sa) => {
                const sai = await Algo.algod.accountInformation(sa).do();
                info.push(sai);
              })
          );
          // hd siblings
          if (a.idxs && a.xpub) {
            const hd: Sibling[] = [];
            await Promise.all(
              a.idxs.map(async (addrIdx) => {
                hd.push({
                  addrIdx,
                  addr: await HdWallet.deriveAddr(a.xpub!, addrIdx),
                });
              })
            );
            await Promise.all(
              hd.map(async (hda) => {
                const hdai = (await Algo.algod
                  .accountInformation(hda.addr)
                  .do()) as AccountHD;
                hdai.addrIdx = hda.addrIdx;
                hdai.sibling = a.addr;
                info.push(hdai);
              })
            );
          }
        })
    );
  } catch (err: any) {
    console.error(err);
    failed = true;
  }
  return { info, failed, indexerFailed };
}

/** The full refresh behind `store.refresh`: shows progress and any failure. */
export async function refresh() {
  const store = useAppStore();
  store.loading++;
  const networkName = store.networkName;
  if (!store.fallback && store.network.fallback)
    try {
      await Algo.algod.status().do({}, { signal: AbortSignal.timeout(1000) });
    } catch {
      console.log("Using fallback networks");
      store.fallback = true;
    }
  const { info, failed, indexerFailed } = await loadInfo();
  if (indexerFailed) store.setSnackbar("Indexer error", "error");
  loadedAt = failed || indexerFailed ? 0 : Date.now();
  store.$patch({ info, infoNetwork: networkName });
  try {
    store.nsObj = await NameService.reverseLookup(info.map((a) => a.address));
  } catch (err: any) {
    console.error(err);
  }
  store.loading--;
}

/**
 * Updates balances and prices in place, without the `store.refresh` signal
 * that resets forms and reloads lists. A failure keeps what is shown.
 */
async function refreshQuietly() {
  const store = useAppStore();
  // Info must not change under a request being signed or a full refresh.
  const busy = () =>
    !!(store.loading || store.overlay || store.luteTxns || store.airgap);
  if (busy()) return;
  const { networkName, info: shown, accounts } = store;
  const { info, failed, indexerFailed } = await loadInfo();
  if (failed || indexerFailed || busy()) return;
  // Something newer landed meanwhile: a network, a refresh, an account.
  if (
    store.networkName !== networkName ||
    store.info !== shown ||
    store.accounts !== accounts
  )
    return;
  store.$patch({ info, infoNetwork: networkName });
  loadedAt = Date.now();
  if (networkName !== "MainNet") return;
  const held = store.acctInfo.flatMap((a) => a.info?.assets ?? []);
  await loadPrices(held.filter((h) => h.amount).map((h) => h.assetId));
}

/** Refreshes quietly if the last full load is at least `maxAge` ms old. */
export async function refreshIfStale(maxAge: number) {
  // One already running may yet fail, as when a phone wakes before its network.
  if (quiet) await quiet;
  if (Date.now() - loadedAt < maxAge) return;
  quiet ??= refreshQuietly()
    .catch((err) => console.error(err))
    .finally(() => (quiet = undefined));
  await quiet;
}
