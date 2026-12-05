/**
 * Signing for accounts whose keys live on a Lute Airgap device. The request
 * and its checks come from @galaxypay/lute-airgap; Lute adds its asset
 * lookup, puts the open request in the store for AirgapExchange to show,
 * and turns the device's accounts into Lute accounts.
 */
import HdWallet from "@/services/HdWallet";
import type { LuteAccount } from "@/types";
import { getAssetInfo } from "@/utils/assetInfo";
import {
  type AirgapAccount,
  type DataFields,
  dataBytesToSign,
  FormatError,
  parseAccountsFile,
} from "@galaxypay/lute-airgap/format";
import {
  assetHints,
  createDataRequest,
  createSigningRequest,
} from "@galaxypay/lute-airgap/session";
import type { Transaction } from "algosdk";
import { verifyCompressed } from "falcon-1024";
import { markRaw } from "vue";

/**
 * The Lute Airgap documentation for users: what the stick is, how to make
 * one and how to use it.
 */
export const AIRGAP_DOCS_URL = "https://airgap.lute.app/";

/**
 * What Lute knows about an asset. The signer shows it as the wallet's
 * claim, next to the raw amount and id it can vouch for.
 */
async function lookupAsset(id: bigint) {
  const info = await getAssetInfo(id, true);
  if (!info?.params) return undefined;
  return {
    decimals: Number(info.params.decimals),
    name: info.params.name,
    unit: info.params.unitName,
  };
}

/**
 * Sends the whole group out for review and waits for the signed file.
 * `signers` maps each index the device must sign to the address whose key
 * signs it; every other transaction travels as context only.
 *
 * Resolves with the signed blobs by index. Rejects with ARC-1's 4001 if the
 * user cancels.
 */
async function signTxns(
  group: Transaction[],
  signers: Map<number, string>
): Promise<Map<number, Uint8Array>> {
  const store = useAppStore();
  // Raw: the store must not wrap the request's transactions in proxies.
  const request = markRaw(
    createSigningRequest(group, signers, {
      origin: `Lute ${__APP_VERSION__}`,
      assets: await assetHints(group, lookupAsset),
    })
  );
  store.airgap = request;
  try {
    const blobs = await request.result;
    const out = new Map<number, Uint8Array>();
    blobs.forEach((b, i) => {
      if (b) out.set(i, b);
    });
    return out;
  } finally {
    store.airgap = undefined;
  }
}

/**
 * Sends an ARC-60 sign-in out for signing and waits for the signature. The
 * device runs Lute's checks on the message again and signs
 * sha256(data) || sha256(authenticatorData). The package verifies an
 * ed25519 signature before it accepts the file; a Falcon one is verified
 * here, against `falconPk`, the key the dapp will verify it with.
 *
 * Rejects with ARC-1's 4001 if the user cancels.
 */
async function signData(
  fields: DataFields,
  falconPk?: Uint8Array
): Promise<Uint8Array> {
  const store = useAppStore();
  const request = markRaw(
    createDataRequest(fields, { origin: `Lute ${__APP_VERSION__}` })
  );
  store.airgap = request;
  try {
    const sig = await request.result;
    if (falconPk) {
      let ok = false;
      try {
        ok = verifyCompressed(
          falconPk,
          sig,
          await dataBytesToSign(request.file)
        );
      } catch {
        // The library throws on a malformed signature: not valid either.
      }
      if (!ok) throw Error("The airgapped device returned a bad signature");
    }
    return sig;
  } finally {
    store.airgap = undefined;
  }
}

/** Gives up on the request that is out, if there is one. */
function cancel() {
  useAppStore().airgap?.cancel();
}

/**
 * Reads the accounts file the device writes. The package refuses a Falcon
 * entry whose public key does not hash to its address.
 */
function readAccounts(contents: string | Uint8Array): AirgapAccount[] {
  return parseAccountsFile(contents).accounts;
}

function toLuteAccount(a: AirgapAccount): LuteAccount {
  const acct: LuteAccount = { addr: a.addr, airgap: a.type };
  if (a.name) acct.name = a.name;
  if (a.falconPk) acct.falconPk = a.falconPk;
  if (a.type === "xhd")
    acct.airgapPath = { account: a.account!, index: a.index! };
  return acct;
}

/** A plain watch entry can be turned into an Airgap account; others stay. */
function isWatch(a: LuteAccount) {
  return !a.airgap && !a.appId && !a.seedId && a.slot == null && !a.xpub;
}

/**
 * Of `addrs`, those an import must skip: already here with a signing key
 * (Algo25, Falcon25, Ledger, one of Lute's own HD addresses), as a multi-sig,
 * or as an Airgap account. A plain watch entry is not skipped. Keys are read
 * from the key stores, not acctInfo, which leaves out hot accounts while the
 * hot wallet is off and accounts limited to another network.
 */
async function alreadyInWallet(addrs: string[]): Promise<Set<string>> {
  const store = useAppStore();
  const holdsKey = (addr: string) =>
    store.keys.includes(addr) ||
    store.falcon25Seeds.some((s) => s.id === addr) ||
    store.keystore.some(
      (k) => k.id === `algo25:${addr}` || k.id === `falcon25:${addr}`
    );
  // Lute's HD addresses past the first have no entry in store.accounts.
  // Derived publicly from the stored xpub, as refresh() does; no secret.
  const siblings = new Set<string>();
  await Promise.all(
    store.accounts
      .filter((a) => a.xpub && a.idxs?.length)
      .flatMap((a) =>
        a.idxs!.map(async (i) =>
          siblings.add(await HdWallet.deriveAddr(a.xpub!, i))
        )
      )
  );
  return new Set(
    addrs.filter((addr) => {
      if (siblings.has(addr)) return true;
      const current = store.accounts.find((c) => c.addr === addr);
      return !!current && (!isWatch(current) || holdsKey(addr));
    })
  );
}

/** How the import list names a key type on the stick. */
export function airgapTypeLabel(type: AirgapAccount["type"]) {
  if (type === "falcon25") return "Falcon25";
  if (type === "xhd") return "HD";
  return "Algo25";
}

/**
 * An xhd account's path, written as Lute writes its own HD paths so the two
 * can be matched; undefined for any other account.
 */
export function airgapHdPath(a: {
  airgap?: string;
  airgapPath?: { account: number; index: number };
}) {
  if (a.airgap !== "xhd" || !a.airgapPath) return undefined;
  return `44'/283'/${a.airgapPath.account}'/0/${a.airgapPath.index}`;
}

/**
 * What to tell the user when scanned codes are refused. The package's
 * messages speak of files and file names, which reads wrongly for a code
 * on the phone's screen; where the problem is the code itself it is said
 * here in those terms. The rest, about the transactions or accounts it
 * holds, read the same either way and are kept.
 */
export function scanErrorMessage(
  err: unknown,
  expected: "signed" | "accounts"
): string {
  const what =
    expected === "signed"
      ? "a signed request from Lute Airgap"
      : "an account list from Lute Airgap";
  if (!(err instanceof FormatError))
    return err instanceof Error ? err.message : String(err);
  switch (err.code) {
    case "too-big":
    case "unreadable":
    case "wrong-format":
    case "malformed":
      return `That code is not ${what}. Scan again.`;
    case "unsupported-version":
      return "That code was made by a newer Lute Airgap than this Lute can read. Update Lute and try again.";
    case "wrong-request":
      return "That code is for a different request, perhaps one already sent. Go back and have the phone read this request's code, then scan the code it shows after signing.";
    case "unsigned":
      return "That code has not been signed. Sign on the phone first, then scan the code it shows.";
    default:
      return err.message;
  }
}

const Airgap = {
  signTxns,
  signData,
  cancel,
  readAccounts,
  toLuteAccount,
  alreadyInWallet,
};

export default Airgap;
