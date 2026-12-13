/**
 * The decisions of the "Finish a signed request" dialog
 * (components/airgap/FinishAirgapRequest.vue), kept apart from the
 * component so they can be tested: how a signed group is named and shown
 * for the user to check, what the user is told when a file is refused, and
 * what becomes of the kept request when it is sent.
 */
import { scanErrorMessage } from "@/services/Airgap";
import { formatTxn } from "@/utils/formatTxn";
import { FormatError } from "@galaxypay/lute-airgap/format";
import { decodeSignedTransaction, type modelsv2 } from "algosdk";

/** A transaction of a signed group, as the dialog lists it. */
export type ShownTxn = ReturnType<typeof formatTxn> & { unit: string };

/** One line naming a signed group in the list; describeSigned gives the detail. */
export function summarizeSigned(blobs: Uint8Array[]): string {
  try {
    const first = formatTxn(
      decodeSignedTransaction(blobs[0]!).txn,
      undefined,
      ""
    );
    const more = blobs.length > 1 ? ` and ${blobs.length - 1} more` : "";
    return `${first.type} from ${first.from}${more}`;
  } catch {
    return "Signed request";
  }
}

/**
 * Each transaction of a signed group as the user checks it before sending.
 * An asset the node cannot describe is shown by its id, with the amount in
 * base units, rather than as if it were the network's own coin.
 */
export async function describeSigned(
  blobs: Uint8Array[],
  unit: string,
  lookupAsset: (id: bigint) => Promise<modelsv2.Asset>
): Promise<ShownTxn[]> {
  return Promise.all(
    blobs.map(async (blob) => {
      const txn = decodeSignedTransaction(blob).txn;
      const id = txn.assetTransfer?.assetIndex;
      let asset: modelsv2.Asset | undefined;
      if (id != null) {
        try {
          asset = await lookupAsset(id);
        } catch {
          // Shown by id below, with the raw amount.
        }
      }
      const f = formatTxn(txn, asset, unit);
      return {
        ...f,
        amount:
          id != null && !asset ? String(txn.assetTransfer!.amount) : f.amount,
        unit: id == null ? unit : (f.asset ?? `base units of asset ${id}`),
      };
    })
  );
}

/**
 * What the user is told when a signed file is refused. A scanned code gets
 * the scanner's wording, which says what to scan instead; a code for
 * another request, and any loaded file, keep the check's own message.
 */
export function finishErrorMessage(err: any, scanned: boolean): string {
  return scanned &&
    !(err instanceof FormatError && err.code === "wrong-request")
    ? scanErrorMessage(err, "signed")
    : err.message;
}

/** How sending a kept request ended. */
export type SendOutcome =
  | { kind: "sent" }
  | { kind: "already-sent"; message: string }
  | { kind: "failed"; message: string };

/**
 * Sends a kept request's signed group. Sent, or found already sent, the
 * request is forgotten; on any other failure it stays kept, so the same
 * file, or the kept copy, can be tried again.
 */
export async function sendKept(
  id: string,
  blobs: Uint8Array[],
  send: (blobs: Uint8Array[]) => Promise<unknown>,
  forget: (id: string) => Promise<void>
): Promise<SendOutcome> {
  try {
    await send(blobs);
  } catch (err: any) {
    console.error(err);
    if (/already in ledger/i.test(String(err?.message))) {
      // Sent before, from the window that made it or from here.
      await forget(id).catch(() => {});
      return {
        kind: "already-sent",
        message: "This request has already been sent.",
      };
    }
    return { kind: "failed", message: `Could not send: ${err?.message}` };
  }
  await forget(id);
  return { kind: "sent" };
}
