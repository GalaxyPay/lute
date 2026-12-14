import { forgetSent } from "@/services/AirgapPending";
import Algo from "@/services/Algo";
import { waitForConfirmation } from "algosdk";

export async function send(
  signedTxn: Uint8Array | Uint8Array[],
  success: string = "Success"
) {
  const store = useAppStore();
  try {
    const { txid } = await Algo.algod.sendRawTransaction(signedTxn).do();
    const res = await waitForConfirmation(Algo.algod, txid, 10);
    // Confirmed: an Airgap request kept for this group is done with. Not
    // before, as a group the node accepted can still drop out of its pool;
    // until then the user can send it again from the kept copy.
    forgetSent(txid).catch((err) => console.error(err));
    store.refresh++;
    store.setSnackbar(success, "success");
    store.overlay = false;
    return res;
  } catch (err) {
    store.overlay = false;
    throw err;
  }
}

/** A Falcon-1024 signature costs this many min fees; ed25519 costs one. */
const FALCON_FEES = 3n;

/**
 * Most microAlgos `acct` can send in one plain payment: its balance less its
 * min balance and the fee for its signature type.
 */
export async function maxAlgoSend(acct: {
  isFalcon25?: boolean;
  info?: { amount: bigint; minBalance: bigint };
}) {
  const { minFee } = await Algo.algod.getTransactionParams().do();
  const fee = acct.isFalcon25 ? minFee * FALCON_FEES : minFee;
  const max = (acct.info?.amount ?? 0n) - (acct.info?.minBalance ?? 0n) - fee;
  return max > 0n ? max : 0n;
}
