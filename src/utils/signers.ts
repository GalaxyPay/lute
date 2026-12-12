import LuteTxns from "@/classes/LuteTxns";
import Airgap from "@/services/Airgap";
import Signer, { SignContext } from "@/services/Signer";
import type { AccountInfo, LuteMsig, WalletTransaction } from "@/types";
import { selectDevice } from "@/utils";
import { priceTxns } from "@/utils/simulateFees";
import { findSigner } from "@/utils/findSigner";
import TransportWebHID from "@ledgerhq/hw-transport-webhid";
import TransportWebUSB from "@ledgerhq/hw-transport-webusb";
import {
  appendSignRawMultisigSignature,
  createMultisigTransaction,
  decodeSignedTransaction,
  signTransactionWithSigner,
  Transaction,
  type TransactionSigner,
} from "algosdk";
import { AlgorandApp } from "ledger-algorand-js";

export { hotSign } from "@/services/Signer";

class SignTxnsError extends Error {
  code: number;
  data?: any;

  constructor(message: string, code: number, data?: any) {
    super(message);
    this.name = "SignTxnsError";
    this.code = code;
    this.data = data;
  }
}

/**
 * Not a failure: an in-app msig group went into the ARC-55 app for members to
 * sign in the Multi-Sig tab, so there is nothing signed to hand back.
 */
export class MsigStored extends Error {
  constructor(nonce: bigint) {
    super(
      `Stored as Multi-Sig group ${nonce}. Collect signatures in the Multi-Sig tab.`
    );
    this.name = "MsigStored";
  }
}

export function isMsigStored(err: any) {
  return err?.name === "MsigStored";
}

/** A stored msig group is reported as success, not as an error. */
export function reportSignError(err: any, message: string = err?.message) {
  const store = useAppStore();
  if (isMsigStored(err)) {
    store.setSnackbar(err.message, "success", 8000);
    return;
  }
  console.error(err);
  store.setSnackbar(message, "error");
}

/**
 * Signs the txns of `txnGroup` at `indexesToSign` (all by default) with the
 * wallet's keys. `options.dapp` is false only for a request Lute made
 * itself: then an Airgap request is kept until it is answered, so it can be
 * finished after a reload. Unknown callers count as dApps.
 */
export async function signer(
  txnGroup: Transaction[],
  indexesToSign?: number[],
  authAddrs?: (string | undefined)[],
  password?: string,
  msig?: LuteMsig,
  options: { dapp?: boolean } = {}
) {
  let transport;
  let algoApp;
  // One per request so each secret is decrypted once per group; zeroed in finally.
  const ctx = new SignContext(password);
  try {
    const store = useAppStore();
    const signedTxns: Uint8Array[] = [];
    // Resolve every signer first, so a request that cannot be signed fails
    // before anything is, and the airgapped ones can travel in one file.
    const signerOf = new Map<number, AccountInfo>();
    for (const [idx, txn] of txnGroup.entries()) {
      if (!indexesToSign || indexesToSign.includes(idx))
        signerOf.set(idx, findSigner(txn, authAddrs?.[idx], msig, store));
    }
    const offline = new Map<number, string>();
    for (const [idx, acct] of signerOf) {
      if (!acct.airgap) continue;
      if (msig?.bypass && acct.airgap === "falcon25")
        throw Error("A Falcon key cannot sign for a multi-sig");
      offline.set(idx, signerAddrOf(acct, msig));
    }
    if (offline.size) Airgap.checkAirgapSize(txnGroup.length);
    const signed = new Map<number, Uint8Array>();
    // Local keys sign first: a wrong password or a Ledger refusal must not
    // cost the user a finished trip to the airgapped device.
    for (const [idx, acct] of signerOf) {
      if (acct.airgap) continue;
      const txn = txnGroup[idx]!;
      let sig: Uint8Array;
      if (acct.isFalcon25) {
        const f25 = await Signer.falconSigner(acct, ctx);
        const stxn = await signTransactionWithSigner(txn, f25.txnSigner);
        signed.set(idx, stxn.blob);
        continue;
      } else if (acct.slot != null && !acct.seedId) {
        if (!transport) {
          await store.getDevices();
          const t = store.device.transport;
          if (!t) throw Error("This browser does not support Ledger");
          const hidOrUsb = t === "hid" ? TransportWebHID : TransportWebUSB;
          const firstDevice = store.device.list[0] as HIDDevice & USBDevice;
          if (firstDevice && !store.ledgerSelect) {
            transport = await hidOrUsb.open(firstDevice);
          } else {
            store.device.showSelector = true;
            const device = await selectDevice();
            store.device.showSelector = false;
            transport = await hidOrUsb.open(device);
          }
        }
        if (!algoApp) algoApp = new AlgorandApp(transport);
        sig = await ledgerSign(txn, algoApp, acct.slot);
      } else {
        sig = await Signer.signTxn(acct, txn, ctx);
      }
      signed.set(
        idx,
        msig?.bypass
          ? attachMsigSig(msig, txn, sig)
          : txn.attachSignature(acct.addr, sig)
      );
    }
    // The Ledger is not held open through the trip to the device.
    await transport?.close();
    transport = undefined;
    if (offline.size) {
      // The device is shown the whole group, including what it does not sign.
      // Kept only when the device's signatures alone make the group
      // sendable: no local or multi-sig signatures to add afterwards.
      const keep =
        options.dapp === false &&
        !msig?.bypass &&
        offline.size === txnGroup.length;
      const airgap = await Airgap.signTxns(txnGroup, offline, { keep });
      for (const idx of offline.keys()) {
        const blob = airgap.get(idx);
        if (!blob) throw Error("The airgapped device left a txn unsigned");
        if (!msig?.bypass) {
          signed.set(idx, blob);
          continue;
        }
        const sig = decodeSignedTransaction(blob).sig;
        if (!sig) throw Error("The airgapped device returned no signature");
        signed.set(idx, attachMsigSig(msig, txnGroup[idx]!, sig));
      }
    }
    for (const idx of signerOf.keys()) signedTxns.push(signed.get(idx)!);
    return signedTxns;
  } catch (err) {
    await transport?.close();
    throw err;
  } finally {
    ctx.dispose();
  }
}

/**
 * The address whose key signs, named to the device. It is the address the
 * transaction must be authorized by, as findSigner resolved it: the sender,
 * or the account it is rekeyed to. Rekeying is not followed further. If S is
 * rekeyed to A and A to B, S's transactions still need A's own key, with
 * sgnr A: the network checks the signature against the authorizer's address
 * as a public key and does not look at A's own auth address. findSigner
 * returns A's row, listed as a rekey row under B in that case, so the row's
 * own address is named, never its auth address.
 */
export function signerAddrOf(acct: AccountInfo, msig?: LuteMsig) {
  if (msig?.bypass) return String(msig.signerAddr);
  return acct.addr;
}

function attachMsigSig(msig: LuteMsig, txn: Transaction, sig: Uint8Array) {
  const mparams = {
    version: 1,
    threshold: Number(msig.app.arc55_threshold),
    addrs: msig.app.addrs,
  };
  const msigTxn = createMultisigTransaction(txn, mparams);
  return appendSignRawMultisigSignature(msigTxn, mparams, msig.signerAddr, sig)
    .blob;
}

async function ledgerSign(
  txn: Transaction,
  algoApp: AlgorandApp,
  slot: number
) {
  const store = useAppStore();
  store.setSnackbar("Review on Ledger...", "info", -1);
  let signature: Buffer;
  try {
    ({ signature } = await algoApp.sign(slot, Buffer.from(txn.toByte())));
  } catch (err: any) {
    if (err.message.includes("rejected")) {
      throw Error("User Rejected Request", { cause: 4001 });
    } else throw err;
  }
  const sig = new Uint8Array(signature);
  return sig;
}

export async function luteSigner(
  txnGroup: Transaction[],
  indexesToSign?: number[],
  opts: { summary?: string } = {}
) {
  const walletTxns: WalletTransaction[] = txnGroup.map((tx, idx) => {
    const txn = tx.toByte().toBase64();
    if (!indexesToSign || indexesToSign.includes(idx)) return { txn };
    else return { txn, signers: [] };
  });
  return luteSignerWT(walletTxns, opts.summary);
}

/**
 * luteSigner for groups an algokit composer builds and sends: first prices
 * the txns to sign for their sender's signature type, raising the fees the
 * composer set. The composer sends what is signed, so the raise goes out.
 */
export const pricedSigner: TransactionSigner = async (group, idxs) => {
  const addr = group[idxs[0]!]!.sender.toString();
  const acct = useAppStore().acctInfo.find((a) => a.addr === addr) ?? { addr };
  return luteSigner(await priceTxns(group, acct, idxs), idxs);
};

/** `summary` is a plain-language line the sign dialog shows above the txns. */
export async function luteSignerWT(
  walletTxns: WalletTransaction[],
  summary?: string
) {
  const store = useAppStore();
  store.setSnackbar("Awaiting Signatures...", "info", -1);
  const signedTxns = await new Promise<Uint8Array[]>((resolve, reject) => {
    const luteTxns = new LuteTxns(walletTxns);
    luteTxns.summary = summary;
    store.luteTxns = luteTxns;
    window.addEventListener("modal-signer", listener);
    function listener(message: any) {
      if (message.detail.debug) console.log("[Lute Debug]", message.detail);
      switch (message.detail.action) {
        case "signed": {
          window.removeEventListener("modal-signer", listener);
          resolve(message.detail.txns);
          break;
        }
        case "error": {
          window.removeEventListener("modal-signer", listener);
          reject(
            new SignTxnsError(
              message.detail.message,
              message.detail.code || 4300
            )
          );
          break;
        }
        case "stored": {
          window.removeEventListener("modal-signer", listener);
          reject(new MsigStored(message.detail.nonce));
          break;
        }
        case "close":
          window.removeEventListener("modal-signer", listener);
          reject(new SignTxnsError("User Rejected Request", 4100));
          break;
      }
      return undefined;
    }
  });
  store.overlay = true;
  store.setSnackbar("Processing...", "info", -1);
  return signedTxns;
}
