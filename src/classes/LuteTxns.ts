import { msigAbiContract } from "@/data";
import Algo from "@/services/Algo";
import Msig from "@/services/Msig";
import type { Base64, LuteMsig, WalletTransaction } from "@/types";
import { isBadPassword, needsPassword, sendOrPostMessage } from "@/utils";
import { findSigner } from "@/utils/findSigner";
import { findNetwork } from "@/utils/networks";
import { signer } from "@/utils/signers";
import { FormatError } from "@galaxypay/lute-airgap/format";
import { toRaw } from "vue";
import {
  AtomicTransactionComposer,
  type BoxReference,
  computeGroupID,
  decodeSignedTransaction,
  decodeUnsignedTransaction,
  makePaymentTxnWithSuggestedParamsFromObject,
  Transaction,
  type TransactionSigner,
} from "algosdk";

const INVALID = { cause: 4300 };
const MAX_SCANNED_ROUNDS = 4n;

export default class LuteTxns {
  txns: WalletTransaction[];
  dtxns: Transaction[];
  store = useAppStore();
  msig?: LuteMsig;
  atc = new AtomicTransactionComposer();
  nonce?: bigint;
  groupWarn: boolean = false;
  tabId?: number;
  /** What an in-app request does, in words, e.g. a swap's amounts. */
  summary?: string;
  // The validators report a failure to the dapp instead of throwing, so sign()
  // checks these rather than trusting the caller to stop.
  networkValid = false;
  groupValid = false;
  // A reply was sent; the dapp gets only one.
  finished = false;
  /**
   * Why Lute cannot sign this request, found before the user pressed Sign.
   * The dialog shows it instead of Sign and replies with it on close.
   */
  signerError?: Error;
  // prepare() got as far as signerCheck, so later rechecks are meaningful.
  private signersChecked = false;
  // The ATC calls its signer without a password, so the msig signer reads the
  // one handed to sign() from here.
  private password?: string;
  private atcSigner: TransactionSigner = (txnGroup, indexesToSign) =>
    signer(txnGroup, indexesToSign, undefined, this.password);
  constructor(txns: WalletTransaction[], tabId?: number) {
    this.txns = txns;
    this.dtxns = this.decode();
    this.tabId = tabId;
  }

  private decode() {
    return this.txns.map((t) =>
      decodeUnsignedTransaction(Uint8Array.fromBase64(t.txn))
    );
  }

  private sendAndClose(message: any) {
    this.finished = true;
    if (this.store.luteTxns) {
      window.dispatchEvent(
        new CustomEvent("modal-signer", { detail: message })
      );
      this.store.luteTxns = undefined;
    } else {
      sendOrPostMessage(message, this.tabId);
      window.close();
    }
  }

  async handleError(err: any) {
    // The dapp already has its answer.
    if (this.finished) return;
    const message = {
      action: "error",
      // The package's errors carry a string code; ARC-27 needs a number.
      // ARC-1 has no code for a general failure: it defines rejecting a
      // request as throwing 4300, so that is what any error without its
      // own code (4001, 4100, 4201...) is sent as, a refused file included.
      code:
        err instanceof FormatError || typeof err.cause !== "number"
          ? 4300
          : err.cause,
      message: err.message,
      debug: this.store.debug,
    };
    this.sendAndClose(message);
  }

  async validateNetwork(): Promise<boolean> {
    try {
      const firstHash: Base64 = this.dtxns[0]!.genesisHash!.toBase64();
      const sameNetwork = this.dtxns.filter(
        (t) =>
          t.genesisHash?.toBase64() === firstHash &&
          t.genesisID === this.dtxns[0]?.genesisID
      ).length;
      if (this.txns.length !== sameNetwork)
        throw Error("Mixed Networks", INVALID);
      const network = findNetwork(
        this.store.allNetworks,
        this.dtxns[0]?.genesisID,
        firstHash
      )?.name;
      if (!network) throw Error("Unknown Network", INVALID);
      if (this.store.luteTxns) {
        // internal signer: txns must be for the network the app is already on
        if (network !== this.store.networkName)
          throw Error("Network Mismatch", INVALID);
      } else {
        this.store.networkName = network;
        this.store.refresh++;
      }
      this.networkValid = true;
      return true;
    } catch (err: any) {
      this.handleError(err);
      return false;
    }
  }

  async validateGroup() {
    try {
      if (!this.txns.length) throw Error("Empty Transaction Array", INVALID);
      if (this.txns.length > 512)
        throw Error("Too Many Transactions", { cause: 4201 });
      const gidMap = this.dtxns.map((t) => (t.group ? t.group.toBase64() : ""));
      if (this.txns.length > 1 || gidMap[0]) {
        const cleanTxns = this.decode().map((t) => {
          delete t.group;
          return t;
        });
        // break txns into groups
        const groups: any[] = [];
        let tempGroup: Transaction[] = [];
        gidMap.forEach((gid, idx) => {
          tempGroup.push(cleanTxns[idx]!);
          if (idx + 1 === gidMap.length || !gid || gid !== gidMap[idx + 1]) {
            groups.push({ gid, txns: tempGroup });
            tempGroup = [];
          }
        });
        if (groups.length > 1 || gidMap.filter((gid) => !gid).length > 1) {
          this.groupWarn = true;
        }
        // validate groupIDs
        groups.forEach((grp) => {
          if (grp.gid) {
            const groupID = computeGroupID(grp.txns).toBase64();
            if (groupID !== grp.gid) throw Error("Invalid Group", INVALID);
          }
        });
      }
      this.groupValid = true;
    } catch (err: any) {
      this.handleError(err);
    }
  }

  /**
   * Runs once the request's network is loaded. Failures are already reported
   * to the requester; false means do not show the request.
   */
  async prepare() {
    if (!this.networkValid || this.finished) return false;
    await this.validateGroup();
    if (!this.groupValid) return false;
    await this.msigCheck();
    if (!this.finished) {
      this.signersChecked = true;
      this.signerCheck();
    }
    return !this.finished;
  }

  /**
   * Account info changed while the request was open (a refresh, or rekey and
   * HD rows still loading): judge the signers by what is loaded now.
   */
  recheckSigners() {
    if (this.signersChecked && !this.finished) this.signerCheck();
  }

  /**
   * Finds up front a txn Lute holds no signer for and keeps the reason in
   * signerError, so the user reads why rather than pressing Sign to find out.
   * Nothing is sent yet: the dialog stays open until the user closes it.
   */
  signerCheck() {
    this.signerError = undefined;
    try {
      // Stored in the ARC-55 app, not signed; msigCheck found the member.
      if (this.msig && !this.msig.bypass) return;
      this.dtxns.forEach((txn, idx) => {
        // sign() refuses these with its own errors.
        if (!this.toSign(idx) || this.txns[idx]?.msig) return;
        findSigner(txn, this.txns[idx]?.authAddr, this.msig, this.store);
      });
    } catch (err: any) {
      this.signerError = err;
    }
  }

  /** The user closed a request signerCheck refused: tell the dapp why. */
  rejectUnsignable() {
    if (this.signerError) this.handleError(this.signerError);
  }

  private toSign(ix: number): boolean {
    return !this.txns[ix]?.signers || !!this.txns[ix]?.signers?.length;
  }

  async msigCheck() {
    try {
      const hasAuthAddr = this.txns.filter((t) => !!t.authAddr).length;
      if (hasAuthAddr) return;
      const toBeSigned = this.dtxns.filter((_txn, idx) => this.toSign(idx));
      if (!toBeSigned.length) return;
      const firstSender = toBeSigned[0]!.sender.toString();
      const sameSender = toBeSigned.filter(
        (t) => t.sender.toString() === firstSender
      ).length;
      if (toBeSigned.length === sameSender) {
        let acct = this.store.accounts.find((a) => a.addr === firstSender);
        if (!acct) {
          const acctInfo = await Algo.algod
            .accountInformation(firstSender)
            .do();
          if (acctInfo.authAddr) {
            acct = this.store.accounts.find(
              (a) => a.addr === acctInfo.authAddr!.toString()
            );
          }
        }
        if (acct?.appId) {
          const app = await Msig.loadApp(acct.appId);
          if (!app) throw Error("Invalid Application");
          const signerAddr = this.store.msigSigner(app);
          // If signer voting power meets threshold, bypass
          this.msig = {
            app,
            signerAddr,
            bypass:
              app.addrs.filter((a) => a === signerAddr).length >=
              app.arc55_threshold,
          };
        }
      }
    } catch (err: any) {
      this.handleError(err);
    }
  }

  async addToMsig() {
    try {
      if (!this.msig) throw Error("Invalid Multi-Sig");
      let method = msigAbiContract.methods.find(
        (m) => m.name === "arc55_newTransactionGroup"
      );
      if (!method) throw Error("Method Not Found");
      const suggestedParams = await Algo.algod.getTransactionParams().do();
      const appID = this.msig.app.info.id;
      const sender = this.msig.signerAddr;
      if (!sender) throw Error("Invalid Sender");
      this.atc.addMethodCall({
        appID,
        method,
        sender,
        suggestedParams,
        signer: this.atcSigner,
      });
      this.nonce = this.msig.app.arc55_nonce + 1n;

      this.dtxns.forEach((dtxn, idx) => {
        if (!this.atc) throw Error("Invalid ATC");
        if (!this.nonce) throw Error("Invalid Nonce");
        if (!this.msig) throw Error("Invalid Multi-Sig");

        let txn: Uint8Array;
        if (this.txns[idx]?.stxn && !this.toSign(idx)) {
          txn = Uint8Array.fromBase64(this.txns[idx].stxn);
        } else {
          txn = dtxn.toByte();
        }
        const mbrIncrease =
          (!idx && !this.msig.app.acct.amount ? 100000 : 0) +
          2500 +
          400 * (9 + txn.length);
        const mbrPayment = {
          txn: makePaymentTxnWithSuggestedParamsFromObject({
            sender: sender,
            suggestedParams,
            receiver: this.msig.app.acct.address,
            amount: mbrIncrease,
          }),
          signer: this.atcSigner,
        };
        const boxName = Buffer.allocUnsafe(9);
        boxName.writeBigInt64BE(this.nonce);
        boxName.writeInt8(idx, 8);
        const br: BoxReference = {
          appIndex: 0,
          name: new Uint8Array(boxName),
        };
        method = msigAbiContract.methods.find(
          (m) => m.name === "arc55_addTransaction"
        );
        if (!method) throw Error("Method Not Found");
        this.atc.addMethodCall({
          appID,
          method,
          methodArgs: [mbrPayment, this.nonce, idx, txn],
          sender,
          suggestedParams,
          boxes: [br],
          signer: this.atcSigner,
        });
      });
      this.atc.buildGroup();
    } catch (err: any) {
      this.handleError(err);
    }
  }

  private async listenForSigs() {
    if (!this.nonce) throw Error("Invalid Nonce");
    if (!this.msig) throw Error("Invalid Multi-Sig");
    this.store.setSnackbar("Awaiting Multi-Sig Signatures...", "info", -1);
    const appId = this.msig.app.info.id;
    let app = await Msig.loadApp(appId);
    if (!app) throw Error("Invalid App");
    const status = await Algo.algod.status().do();
    let round = status.lastRound;
    let tracking = true;

    while (tracking) {
      try {
        const status = await Algo.algod.statusAfterBlock(round).do();
        // Several rounds can pass between polls; a signature in any of them
        // counts, not only in the latest. After a long gap (a throttled
        // popup), one reload is cheaper than fetching every block.
        let touched = status.lastRound - round > MAX_SCANNED_ROUNDS;
        for (let r = round + 1n; !touched && r <= status.lastRound; r++) {
          const { block } = await Algo.algod.block(r).do();
          touched = !!block.payset?.some(
            (txn) =>
              txn.signedTxn.signedTxn.txn.applicationCall?.appIndex === appId
          );
        }
        round = status.lastRound;
        if (touched) {
          app = await Msig.loadApp(appId);
          if (!app) throw Error("Invalid App");
        }
        if (
          app.addrs.filter((a) =>
            app!.groups[Number(this.nonce) - 1]?.sigs.some((s) => s.addr === a)
          ).length >= app.arc55_threshold
        ) {
          tracking = false;
          const signedTxns = await Msig.buildGroup(app, this.nonce);
          const signedTxns64 = signedTxns.map((txn) => txn.toBase64());
          const message = {
            action: "signed",
            txns:
              this.store.isWeb || this.store.luteTxns
                ? signedTxns
                : signedTxns64,
            debug: this.store.debug,
          };
          this.sendAndClose(message);
        }
      } catch (err) {
        tracking = false;
        throw err;
      }
    }
  }

  async sign(password?: string) {
    try {
      if (this.finished || !this.networkValid || !this.groupValid)
        throw Error("Invalid Request", INVALID);
      // Not the verdict from prepare(): account info may have changed since.
      this.recheckSigners();
      if (this.signerError) throw this.signerError;
      if (this.atc.getStatus()) {
        this.password = password;
        try {
          await this.atc.gatherSignatures();
        } finally {
          this.password = undefined;
        }
        this.store.setSnackbar("Processing...", "info", -1);
        await this.atc.execute(Algo.algod, 10);
        if (this.store.luteTxns) {
          // In-app, the members sign in the Multi-Sig tab, which this dialog
          // would cover: hand back to the caller now.
          this.sendAndClose({
            action: "stored",
            nonce: this.nonce,
            debug: this.store.debug,
          });
        } else await this.listenForSigs();
      } else {
        const signedTxns: (Uint8Array | null)[] = [];
        const indexesToSign: number[] = [];
        for (const [idx, txn] of this.txns.entries()) {
          // msig
          if (txn.msig) throw Error("Msig not supported", { cause: 4200 });
          // stxn
          if (txn.stxn && this.toSign(idx))
            throw Error("Transaction already signed", INVALID);
          const sender = this.dtxns[idx]?.sender.toString();
          // signers
          if (txn.signers) {
            if (!txn.signers.length) {
              if (txn.stxn) {
                const dstxn = decodeSignedTransaction(
                  Uint8Array.fromBase64(txn.stxn)
                );
                if (txn.txn === dstxn.txn.toByte().toBase64()) {
                  signedTxns[idx] = Uint8Array.fromBase64(txn.stxn);
                  continue;
                } else throw Error("Signed Transaction Mismatch", INVALID);
              } else {
                signedTxns[idx] = null;
                continue;
              }
            } else if (txn.signers.length === 1) {
              if (txn.authAddr) {
                if (txn.signers[0] !== txn.authAddr)
                  throw Error("Signer/AuthAddr Mismatch", INVALID);
              } else {
                if (txn.signers[0] !== sender)
                  throw Error("Signer/From Mismatch", INVALID);
              }
            } else if (txn.signers.length > 1) {
              if (!txn.msig) throw Error("Msig missing", INVALID);
            }
          }
          indexesToSign.push(idx);
        }
        const signerResponse = await signer(
          this.dtxns,
          indexesToSign,
          this.txns.map((txn) => txn.authAddr),
          password,
          this.msig,
          // Only the request the in-app dialog is showing is Lute's own.
          { dapp: toRaw(this.store.luteTxns) !== toRaw(this) }
        );
        signerResponse.forEach((arr, ix) => {
          signedTxns[indexesToSign[ix]!] = arr;
        });
        const signedTxns64 = signedTxns.map((txn) =>
          txn ? txn.toBase64() : null
        );
        const message = {
          action: "signed",
          txns:
            this.store.isWeb || this.store.luteTxns ? signedTxns : signedTxns64,
          debug: this.store.debug,
        };
        this.sendAndClose(message);
      }
      return true;
    } catch (err: any) {
      const t = this.store.device.transport;
      if (t) {
        const devices = await navigator[t].getDevices();
        const openDevices = devices.filter((d: any) => d.opened);
        if (openDevices.length) await openDevices[0]?.close();
      }
      if (isBadPassword(err)) {
        // Let the caller re-prompt rather than failing the whole request.
        this.store.setSnackbar("Incorrect password", "error");
        return false;
      }
      // Unlocked, but this seed missed the cache: prompt, nothing is wrong.
      if (needsPassword(err)) return false;
      if (["Locked", "open"].some((x) => err.message.includes(x))) {
        this.store.setSnackbar(err.message, "error");
      } else {
        this.handleError(err);
      }
      return true;
    }
  }
}
