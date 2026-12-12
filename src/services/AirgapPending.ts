/**
 * Airgap requests Lute started itself (a send, a swap), kept in IndexedDB
 * while they are out. The trip to the device can outlast the window that
 * started it: the extension's popup closes when it loses focus, and a tab
 * can be reloaded. With the request kept, the user can still finish it
 * from the account's menu by loading the signed file. A dApp's request is
 * never kept: its answer goes back to the dApp or nowhere.
 *
 * The signed file is checked against the kept request exactly as an open
 * request checks it, by the package's matchSignedToRequest.
 */
import dbLute from "@/dbLute";
import type { StoredAirgapRequest } from "@/types";
import {
  type FileContents,
  FormatError,
  matchSignedToRequest,
  parseTxnsFile,
} from "@galaxypay/lute-airgap/format";
import type { SigningRequest } from "@galaxypay/lute-airgap/session";
import { verifyCompressed } from "falcon-1024";

const STORE = "airgap-requests";

/**
 * Any kept request older than this has expired whatever its network: a
 * group is valid for at most 1000 rounds, under an hour.
 */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Verifies a Falcon signature for the package, which has no Falcon of its
 * own. The library throws on a malformed signature: not valid either.
 */
export function verifyFalcon(
  message: Uint8Array,
  signature: Uint8Array,
  publicKey: Uint8Array
) {
  try {
    return verifyCompressed(publicKey, signature, message);
  } catch {
    return false;
  }
}

function expired(r: StoredAirgapRequest, network?: string, round?: bigint) {
  const age = Date.now() - Date.parse(r.created);
  if (!(age < MAX_AGE_MS)) return true;
  return round != null && r.network === network && r.lastValid < round;
}

/**
 * The kept requests, less the expired ones, which are deleted. `round` is
 * the current round of `network`, when known.
 */
export async function pendingRequests(
  network?: string,
  round?: bigint
): Promise<StoredAirgapRequest[]> {
  const db = await dbLute;
  const all = await db.getAll(STORE);
  const live: StoredAirgapRequest[] = [];
  for (const r of all) {
    if (expired(r, network, round)) await db.delete(STORE, r.id);
    else live.push(r);
  }
  return live;
}

/** Keeps a request until it is answered, canceled or expired. */
export async function keepRequest(request: SigningRequest, network: string) {
  await pendingRequests();
  await (
    await dbLute
  ).put(STORE, {
    id: request.id,
    text: request.text,
    created: request.file.created ?? new Date().toISOString(),
    lastValid: request.lastValid,
    network,
  });
}

export async function forgetRequest(id: string) {
  await (await dbLute).delete(STORE, id);
}

/**
 * Checks a signed file from the device against the kept request it answers.
 * Resolves with that request and the signed transactions of the whole group,
 * in order, ready to send. Rejects with FormatError when no kept request
 * matches or the file does not answer it; the request stays kept.
 */
export async function checkSigned(
  contents: FileContents,
  network: string,
  round?: bigint
): Promise<{ stored: StoredAirgapRequest; blobs: Uint8Array[] }> {
  const signed = parseTxnsFile(contents);
  const stored = (await pendingRequests(network, round)).find(
    (r) => r.id === signed.file.id
  );
  if (!stored)
    throw new FormatError(
      "Lute has no open request for this file. It may have been sent, canceled or expired, or started in another browser.",
      "wrong-request"
    );
  if (stored.network !== network)
    throw new FormatError(
      `This request is for ${stored.network}. Switch to that network and try again.`,
      "wrong-request"
    );
  const request = parseTxnsFile(stored.text);
  const blobs = await matchSignedToRequest(request.file, signed, {
    verifyFalcon,
  });
  // Only requests the device signs whole are kept, but check anyway.
  if (blobs.some((b) => !b))
    throw new FormatError(
      "This request needs signatures from Lute as well, so it cannot be finished here. Start again.",
      "missing-signature"
    );
  return { stored, blobs: blobs as Uint8Array[] };
}
