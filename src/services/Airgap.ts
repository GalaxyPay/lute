/**
 * Signing for accounts whose keys live on a Lute Airgap stick. Lute writes a
 * request file, the user carries it to the offline device, which signs it
 * and renames it, and brings it back; nothing secret is ever on this side.
 */
import type { AirgapExchange, LuteAccount } from "@/types";
import {
  type AccountsFile,
  type AirgapAccount,
  type AssetHint,
  buildTxnsFile,
  FormatError,
  matchSignedToRequest,
  newRequestId,
  parseAccountsFile,
  parseTxnsFile,
  serialize,
  signedFileName,
  TRANSFER_DIR,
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
  const request = buildTxnsFile(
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

/** Checks a file from the device against the open request and completes it. */
function submit(exchange: AirgapExchange, text: string) {
  exchange.resolve(matchSignedToRequest(exchange.request, parseTxnsFile(text)));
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

// The File System Access API, which Chrome has on the desktop. TypeScript's
// DOM types leave out the pickers and permission checks.
interface PickerOptions {
  id?: string;
  mode?: "read" | "readwrite";
  types?: { description: string; accept: Record<string, string[]> }[];
}
interface FolderAccess {
  showDirectoryPicker?(o: PickerOptions): Promise<FileSystemDirectoryHandle>;
  showOpenFilePicker?(o: PickerOptions): Promise<FileSystemFileHandle[]>;
}
type Permissioned = FileSystemDirectoryHandle & {
  queryPermission?(o: { mode: "read" | "readwrite" }): Promise<PermissionState>;
};

/**
 * Shared by every picker here, so each opens where the last one was used:
 * after the first time, on the transfer stick.
 */
const PICKER_ID = "lute-airgap";

const access = () => window as unknown as FolderAccess;

/** Whether the request can be saved straight into a folder on the stick. */
const canSaveToFolder = () => !!access().showDirectoryPicker;

/** The flag that turns the File System Access API on in Brave. */
const BRAVE_FLAG = "brave://flags/#file-system-access-api";

/**
 * Whether this is Brave with the File System Access API turned off, as it
 * is by default. The user can turn it on, so Lute says how.
 */
const braveWithoutFolders = () =>
  !canSaveToFolder() && "brave" in window.navigator;

function isAbort(err: unknown) {
  return err instanceof DOMException && err.name === "AbortError";
}

/**
 * Asks for the transfer stick's folder and writes the request there. The
 * user may pick the stick itself or its lute-airgap folder; the device looks
 * in both. Resolves with the folder, to read the signed file back from, or
 * undefined if the user closed the picker.
 */
async function saveToFolder(
  exchange: AirgapExchange
): Promise<FileSystemDirectoryHandle | undefined> {
  let picked: FileSystemDirectoryHandle;
  try {
    picked = await access().showDirectoryPicker!({
      id: PICKER_ID,
      mode: "readwrite",
    });
  } catch (err) {
    if (isAbort(err)) return undefined;
    throw err;
  }
  let folder = picked;
  if (picked.name !== TRANSFER_DIR)
    folder = await picked.getDirectoryHandle(TRANSFER_DIR).catch(() => picked);
  const file = await folder.getFileHandle(
    unsignedFileName(exchange.request.id),
    { create: true }
  );
  const out = await file.createWritable();
  await out.write(serialize(exchange.request));
  await out.close();
  return folder;
}

async function readIfThere(folder: FileSystemDirectoryHandle, name: string) {
  try {
    return await (await folder.getFileHandle(name)).getFile();
  } catch {
    return undefined;
  }
}

/**
 * Removes the request's file from the stick once Lute has its signatures.
 * Until it expires, a signed transaction can be sent by anyone holding the
 * stick, and afterwards it is still a record of the user's transactions.
 * Best effort: a file left behind can be deleted on the device.
 */
async function deleteRequestFiles(
  folder: FileSystemDirectoryHandle,
  id: string
) {
  const perm = await (folder as Permissioned).queryPermission?.({
    mode: "readwrite",
  });
  if (perm && perm !== "granted") return;
  // An interrupted signing can leave the unsigned file beside the signed.
  for (const name of [signedFileName(id), unsignedFileName(id)])
    await folder.removeEntry(name).catch(() => undefined);
}

/**
 * Looks for the signed file in the folder the request was saved to, and
 * submits it, deleting it from the stick. Resolves false when there is
 * nothing to read there, as when the stick came back with a different drive
 * letter: the caller then lets the user pick the file.
 */
async function loadFromFolder(
  exchange: AirgapExchange,
  folder: FileSystemDirectoryHandle
): Promise<boolean> {
  // Asking again would use up the click that the file picker needs.
  const perm = await (folder as Permissioned).queryPermission?.({
    mode: "read",
  });
  if (perm && perm !== "granted") return false;
  const id = exchange.request.id;
  const signed = await readIfThere(folder, signedFileName(id));
  if (signed) {
    const blobs = matchSignedToRequest(
      exchange.request,
      parseTxnsFile(await signed.text())
    );
    await deleteRequestFiles(folder, id);
    exchange.resolve(blobs);
    return true;
  }
  if (await readIfThere(folder, unsignedFileName(id)))
    throw new FormatError(
      `${unsignedFileName(id)} has not been signed yet. Take the transfer stick to the airgapped device and sign it there first.`
    );
  return false;
}

/**
 * Lets the user pick the signed file, starting where the request was saved.
 * Resolves with its text, or undefined if the picker was closed. Without the
 * File System Access API, it resolves null: the caller falls back to a file
 * input.
 */
async function pickFile(): Promise<string | null | undefined> {
  const pick = access().showOpenFilePicker;
  if (!pick) return null;
  try {
    const [handle] = await pick({
      id: PICKER_ID,
      types: [
        {
          description: "Lute Airgap request",
          accept: { "application/json": [".json"] },
        },
      ],
    });
    return await (await handle!.getFile()).text();
  } catch (err) {
    if (isAbort(err)) return undefined;
    throw err;
  }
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
  canSaveToFolder,
  braveWithoutFolders,
  BRAVE_FLAG,
  saveToFolder,
  loadFromFolder,
  pickFile,
  readAccounts,
  toLuteAccount,
  requestFileName: (e: AirgapExchange) => unsignedFileName(e.request.id),
  signedFileName: (e: AirgapExchange) => signedFileName(e.request.id),
};

export default Airgap;
