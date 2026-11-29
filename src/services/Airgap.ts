/**
 * Signing for accounts whose keys live on a Lute Airgap stick. Lute writes a
 * request file, the user carries it to the offline device and brings back a
 * file of signatures; nothing secret is ever on this side.
 */
import type { AirgapExchange, LuteAccount } from "@/types";
import {
  type AccountsFile,
  type AirgapAccount,
  type AssetHint,
  buildUnsignedFile,
  FormatError,
  matchSignedToRequest,
  newRequestId,
  parseAccountsFile,
  parseSignedFile,
  serialize,
  signedFileName,
  unsignedFileName,
} from "@/utils/airgapFormat";
import { getAssetInfo } from "@/utils/assetInfo";
import { bs } from "@/utils/keys";
import {
  addressFromPQKey,
  FALCON_1024_SCHEME,
  type Transaction,
} from "algosdk";

/**
 * The Lute Airgap documentation for users: what the stick is, how to make
 * one and how to use it.
 * TODO: confirm once GitHub Pages is enabled for the lute-airgap repository.
 */
export const AIRGAP_DOCS_URL = "https://airgap.lute.app/";

/** ARC-1 4001: the user turned the request down. */
function rejected() {
  return Error("User Rejected Request", { cause: 4001 });
}

/**
 * What Lute knows about the assets in a request. The signer shows these as
 * the wallet's claim, next to the raw amount and id it can vouch for.
 */
async function assetHints(txns: Transaction[]) {
  const hints: Record<string, AssetHint> = {};
  const ids = new Set(
    txns.flatMap((t) => (t.assetTransfer ? [t.assetTransfer.assetIndex] : []))
  );
  for (const id of ids) {
    // The hints are only shown beside the raw values: a lookup that fails
    // leaves that asset without one instead of failing the request.
    const info = await getAssetInfo(id, true).catch(() => undefined);
    if (!info?.params) continue;
    hints[id.toString()] = {
      decimals: Number(info.params.decimals),
      name: info.params.name?.slice(0, 64),
      unit: info.params.unitName?.slice(0, 16),
    };
  }
  return Object.keys(hints).length ? hints : undefined;
}

/**
 * Sends the whole group out for review and waits for the signed file.
 * `signers` maps each index the device must sign to the address whose key
 * signs it; every other transaction travels as context only.
 *
 * Resolves with the signed blobs by index. Rejects if the user cancels.
 */
async function signTxns(
  group: Transaction[],
  signers: Map<number, string>
): Promise<Map<number, Uint8Array>> {
  const store = useAppStore();
  const id = newRequestId((b) => crypto.getRandomValues(bs(b)));
  const request = buildUnsignedFile(
    id,
    group.map((txn, i) => ({ txn, signer: signers.get(i) ?? null })),
    {
      origin: `Lute ${__APP_VERSION__}`,
      created: new Date().toISOString(),
      assets: await assetHints(group),
    }
  );
  const lastValid = group.reduce(
    (min, t) => (t.lastValid < min ? t.lastValid : min),
    group[0]!.lastValid
  );
  try {
    const blobs = await new Promise<(Uint8Array | null)[]>(
      (resolve, reject) => {
        store.airgap = { request, lastValid, resolve, reject };
      }
    );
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
  useAppStore().airgap?.reject(rejected());
}

/** Checks an uploaded file against the open request and completes it. */
function submit(exchange: AirgapExchange, text: string) {
  exchange.resolve(
    matchSignedToRequest(exchange.request, parseSignedFile(text))
  );
}

function download(exchange: AirgapExchange) {
  const blob = new Blob([serialize(exchange.request)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = unsignedFileName(exchange.request.id);
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Reads the accounts file the device writes. A Falcon entry must carry the
 * public key its address is a hash of, so a mismatched pair is refused here
 * instead of producing an account that can never be simulated or signed for.
 */
function readAccounts(text: string): AirgapAccount[] {
  const file: AccountsFile = parseAccountsFile(text);
  for (const a of file.accounts) {
    if (a.type !== "falcon25") continue;
    const pk = Uint8Array.fromBase64(a.falconPk!);
    const derived = addressFromPQKey(FALCON_1024_SCHEME, pk).address;
    if (derived.toString() !== a.addr)
      throw new FormatError(
        `Account ${a.addr} does not match its public key. Export the accounts from the device again.`
      );
  }
  return file.accounts;
}

function toLuteAccount(a: AirgapAccount): LuteAccount {
  const acct: LuteAccount = { addr: a.addr, airgap: a.type };
  if (a.name) acct.name = a.name;
  if (a.falconPk) acct.falconPk = a.falconPk;
  return acct;
}

const Airgap = {
  signTxns,
  cancel,
  submit,
  download,
  readAccounts,
  toLuteAccount,
  requestFileName: (e: AirgapExchange) => unsignedFileName(e.request.id),
  signedFileName: (e: AirgapExchange) => signedFileName(e.request.id),
};

export default Airgap;
