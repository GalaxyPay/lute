/**
 * Signing for accounts whose keys live on a Lute Airgap device. The request
 * and its checks come from @galaxypay/lute-airgap; Lute adds its asset
 * lookup, puts the open request in the store for AirgapExchange to show,
 * and turns the device's accounts into Lute accounts.
 */
import type { LuteAccount } from "@/types";
import { getAssetInfo } from "@/utils/assetInfo";
import {
  type AirgapAccount,
  parseAccountsFile,
} from "@galaxypay/lute-airgap/format";
import {
  assetHints,
  createSigningRequest,
} from "@galaxypay/lute-airgap/session";
import type { Transaction } from "algosdk";
import { markRaw } from "vue";

/**
 * The Lute Airgap documentation for users: what the stick is, how to make
 * one and how to use it.
 * TODO: confirm once GitHub Pages is enabled for the lute-airgap repository.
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
  return acct;
}

const Airgap = { signTxns, cancel, readAccounts, toLuteAccount };

export default Airgap;
