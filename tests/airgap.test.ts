// Air-gapped accounts: Lute holds only an address, and signs by handing a
// request file to the offline device and checking the file that comes back.
// The file format, its checks and the transports are tested in
// @galaxypay/lute-airgap; this covers how Lute uses them.
import { secretKind, secretStatus } from "@/services/accountSecret";
import Airgap, { airgapHdPath, airgapTypeLabel } from "@/services/Airgap";
import type { AccountInfo, LuteAccount } from "@/types";
import {
  checkSigned,
  forgetRequest,
  forgetSent,
  pendingRequests,
  pruneRequests,
} from "@/services/AirgapPending";
import { buildAcctInfo } from "@/utils/acctInfo";
import {
  addSignatures,
  buildAccountsFile,
  FormatError,
  MAX_TXNS,
  parseTxnsFile,
  serialize,
} from "@galaxypay/lute-airgap/format";
import {
  createSigningRequest,
  type SigningRequest,
} from "@galaxypay/lute-airgap/session";
import { accountLabel } from "@/utils/accountLabel";
import { signer, signerAddrOf } from "@/utils/signers";
import {
  Address,
  addressFromPQKey,
  addressWithSignersFromRawFalcon1024Signer,
  assignGroupID,
  decodeSignedTransaction,
  encodeMsgpack,
  FALCON_1024_SCHEME,
  generateAccount,
  makePaymentTxnWithSuggestedParamsFromObject,
  SignedTransaction,
} from "algosdk";
import {
  BIP32DerivationType,
  fromSeed,
  harden,
  KeyContext,
  XHDWalletAPI,
} from "@algorandfoundation/xhd-wallet-api";
import { generateKey, signCompressed } from "falcon-1024";
import { afterEach, describe, expect, it, vi } from "vitest";
import { testStore } from "./stubs/store";

// signers.ts reaches the router and the sign dialog through these; none of
// it is on the airgapped path.
vi.mock("@/utils", () => ({ selectDevice: vi.fn() }));
vi.mock("@/classes/LuteTxns", () => ({ default: class {} }));
vi.mock("@/utils/simulateFees", () => ({ priceTxns: vi.fn() }));
vi.mock("@/utils/assetInfo", () => ({ getAssetInfo: vi.fn() }));

const store = testStore as typeof testStore & {
  airgap?: SigningRequest;
  acctInfo: AccountInfo[];
  accounts: LuteAccount[];
  info: unknown[];
  networkName: string;
};

const falcon = generateKey(new Uint8Array(32).fill(5));
const falconAddr = addressFromPQKey(
  FALCON_1024_SCHEME,
  falcon.publicKey
).address.toString();
const local = generateAccount();
const localAddr = local.addr.toString();
// An Ed25519 key on the device, for an algo25 or an xhd account alike: Lute
// sees only the address and the signature.
const ed = generateAccount();
const edAddr = ed.addr.toString();
const empty = { keys: [], seeds: [], falcon25Seeds: [], keystore: [] };

function pay(sender: string, amount: number) {
  return makePaymentTxnWithSuggestedParamsFromObject({
    sender,
    receiver: localAddr,
    amount,
    suggestedParams: {
      fee: 1000,
      minFee: 1000,
      flatFee: true,
      firstValid: 1,
      lastValid: 1000,
      genesisID: "testnet-v1.0",
      genesisHash: new Uint8Array(32).fill(1),
    },
  });
}

/** What the device does with a request: sign every item it is asked to. */
async function deviceSigns(request: SigningRequest) {
  const { items, file } = parseTxnsFile(request.text);
  const stxns = await Promise.all(
    items.map(async (item) => {
      if (item.signer === edAddr) return item.txn.signTxn(ed.sk);
      if (item.signer !== falconAddr) return null;
      const s = addressWithSignersFromRawFalcon1024Signer(
        {
          falcon1024PublicKey: falcon.publicKey,
          falcon1024Signer: async (b) => signCompressed(falcon.privateKey, b),
        },
        item.txn.sender
      );
      return (await s.txnSigner([item.txn], [0]))[0]!;
    })
  );
  return serialize(addSignatures(file, stxns));
}

async function nextRequest() {
  for (let i = 0; i < 100 && !store.airgap; i++)
    await new Promise((r) => setTimeout(r, 5));
  if (!store.airgap) throw Error("no request went out");
  return store.airgap;
}

afterEach(() => {
  store.airgap = undefined;
  Object.assign(store, { accounts: [], keys: [], keystore: [] });
});

/** A BIP-39 HD wallet, as both Lute and the device derive it. */
async function hdWallet(seed: Uint8Array) {
  const api = new XHDWalletAPI();
  const root = fromSeed(seed);
  // Lute stores account 0's xpub; the device signs at m/44'/283'/0'/0/index.
  const xpub = (
    await api.deriveKey(
      root,
      [harden(44), harden(283), harden(0), 0],
      false,
      BIP32DerivationType.Peikert
    )
  ).toBase64();
  const addrAt = async (index: number) =>
    new Address(
      await api.keyGen(root, KeyContext.Address, 0, index)
    ).toString();
  return { xpub, addrAt };
}

function xhdEntry(addr: string, account: number, index: number) {
  return { addr, type: "xhd" as const, name: "HD", account, index };
}

describe("Airgap accounts", () => {
  it("are their own secret status and hold nothing local", () => {
    const acct = { addr: falconAddr, airgap: "falcon25" as const };
    expect(secretStatus(acct, empty)).toBe("airgap");
    expect(secretKind(acct, empty)).toBeUndefined();
  });

  it("are read from the device's accounts file, checked against their key", () => {
    const good = {
      addr: falconAddr,
      type: "falcon25" as const,
      name: "Savings",
      falconPk: falcon.publicKey.toBase64(),
    };
    const accounts = Airgap.readAccounts(serialize(buildAccountsFile([good])));
    expect(Airgap.toLuteAccount(accounts[0]!)).toEqual({
      addr: falconAddr,
      airgap: "falcon25",
      name: "Savings",
      falconPk: good.falconPk,
    });
    const swapped = { ...good, addr: localAddr };
    expect(() =>
      Airgap.readAccounts(serialize(buildAccountsFile([swapped])))
    ).toThrow(/does not match its public key/);
  });
});

describe("Airgap xhd accounts", () => {
  it("are read with their path and become device-signed Airgap accounts", () => {
    const file = serialize(buildAccountsFile([xhdEntry(edAddr, 2, 7)]));
    const [a] = Airgap.readAccounts(file);
    expect(a).toMatchObject({ type: "xhd", account: 2, index: 7 });
    const acct = Airgap.toLuteAccount(a!);
    expect(acct).toEqual({
      addr: edAddr,
      airgap: "xhd",
      name: "HD",
      airgapPath: { account: 2, index: 7 },
    });
    // Nothing that sends Lute to a Ledger or its own seed.
    for (const k of ["slot", "seedId", "xpub", "idxs", "falconPk"])
      expect(acct).not.toHaveProperty(k);
    expect(secretStatus(acct, empty)).toBe("airgap");
    expect(secretKind(acct, empty)).toBeUndefined();
  });

  it("refuses an xhd entry without its path", () => {
    const bad = { addr: edAddr, type: "xhd" as const, account: 0 } as any;
    const file = JSON.stringify({ ...buildAccountsFile([]), accounts: [bad] });
    expect(() => Airgap.readAccounts(file)).toThrow(/index/);
  });

  it("are labelled HD with Lute's path notation, apart from Lute's own HD", () => {
    expect(airgapTypeLabel("xhd")).toBe("HD");
    expect(airgapTypeLabel("algo25")).toBe("Algo25");
    expect(airgapTypeLabel("falcon25")).toBe("Falcon25");
    const acct = Airgap.toLuteAccount(xhdEntry(edAddr, 0, 3));
    expect(airgapHdPath(acct)).toBe("44'/283'/0'/0/3");
    expect(
      airgapHdPath(Airgap.toLuteAccount({ addr: edAddr, type: "algo25" }))
    ).toBeUndefined();

    expect(accountLabel({ ...acct, isFalcon25: false, isHot: false })).toBe(
      "Airgap"
    );
    expect(accountLabel({ addr: edAddr, airgap: "algo25" })).toBe("Airgap");
    expect(
      accountLabel({ addr: edAddr, airgap: "falcon25", isFalcon25: true })
    ).toBe("Airgap");
    // Lute's own HD account, whose seed Lute holds.
    expect(accountLabel({ addr: edAddr, seedId: 1, slot: 0 })).toBe("HD");
  });

  it("is a duplicate if Lute already has the address, its own HD ones included", async () => {
    const hd = await hdWallet(new Uint8Array(64).fill(9));
    const [hd0, hd1, hd5] = await Promise.all([0, 1, 5].map(hd.addrAt));
    const hot = generateAccount().addr.toString();
    const watched = generateAccount().addr.toString();
    const watchedHot = generateAccount().addr.toString();
    const fresh = generateAccount().addr.toString();
    Object.assign(store, {
      accounts: [
        { addr: hd0!, seedId: 1, slot: 0, xpub: hd.xpub, idxs: [1] },
        { addr: hot },
        { addr: watched },
        { addr: watchedHot },
        { addr: edAddr, airgap: "algo25" },
      ],
      keys: [],
      keystore: [
        { id: `algo25:${hot}` },
        { id: `algo25:${watchedHot}` },
      ] as any,
    });
    const existing = await Airgap.alreadyInWallet([
      hd0!,
      hd1!,
      hd5!,
      hot,
      watched,
      watchedHot,
      edAddr,
      fresh,
    ]);
    // hd5 is not one of Lute's opened indexes, so Lute has no account for it.
    expect([...existing].sort()).toEqual(
      [hd0!, hd1!, hot, watchedHot, edAddr].sort()
    );
  });
});

describe("Airgap signing", () => {
  it("round-trips a group, signing only what the device was asked to", async () => {
    const group = assignGroupID([pay(falconAddr, 5), pay(localAddr, 7)]);
    const pending = Airgap.signTxns(group, new Map([[0, falconAddr]]));
    const request = await nextRequest();

    // The device sees the whole group, but is asked for one signature.
    expect(request.file.txns.map((t) => t.signer)).toEqual([falconAddr, null]);
    expect(request.file.origin).toBe("Lute test");
    expect(request.lastValid).toBe(1000n);

    await request.submit(await deviceSigns(request));
    const blobs = await pending;
    expect([...blobs.keys()]).toEqual([0]);
    expect(decodeSignedTransaction(blobs.get(0)!).txn.txID()).toBe(
      group[0]!.txID()
    );
    expect(store.airgap).toBeUndefined();
  });

  it("keeps waiting when handed the wrong file, and rejects on cancel", async () => {
    const pending = Airgap.signTxns(
      [pay(falconAddr, 5)],
      new Map([[0, falconAddr]])
    );
    const request = await nextRequest();
    // The request itself, brought back before it was signed.
    await expect(request.submit(request.text)).rejects.toThrow(
      /not been signed yet/
    );
    expect(store.airgap).toBe(request);

    Airgap.cancel();
    await expect(pending).rejects.toMatchObject({ cause: 4001 });
    expect(store.airgap).toBeUndefined();
  });

  it("is what the wallet's signer uses for an Airgap account", async () => {
    const row = {
      addr: falconAddr,
      airgap: "falcon25",
      isFalcon25: true,
      isHot: false,
      canSign: true,
      secret: "airgap",
    } as AccountInfo;
    Object.assign(store, {
      acctInfo: [row],
      accounts: [row],
      info: [],
      networkName: "TestNet",
    });
    const txn = pay(falconAddr, 5);
    const pending = signer([txn]);
    const request = await nextRequest();
    await request.submit(await deviceSigns(request));
    const [blob] = await pending;
    const stxn = decodeSignedTransaction(blob!);
    expect(stxn.txn.txID()).toBe(txn.txID());
    expect(
      addressFromPQKey(FALCON_1024_SCHEME, stxn.pqsig!.pk).address.toString()
    ).toBe(falconAddr);
  });

  it.each([
    ["algo25", undefined],
    ["xhd", { account: 0, index: 4 }],
  ] as const)(
    "sends a %s account's txn to the device and takes back its Ed25519 signature",
    async (type, airgapPath) => {
      const row = {
        addr: edAddr,
        airgap: type,
        ...(airgapPath && { airgapPath }),
        isFalcon25: false,
        isHot: false,
        canSign: true,
        secret: "airgap",
      } as AccountInfo;
      Object.assign(store, {
        acctInfo: [row],
        accounts: [row],
        info: [],
        networkName: "TestNet",
      });
      const txn = pay(edAddr, 5);
      const pending = signer([txn]);
      const request = await nextRequest();
      // The same request for either type: a plain Ed25519 signer.
      expect(request.file.txns.map((t) => t.signer)).toEqual([edAddr]);
      await request.submit(await deviceSigns(request));
      const [blob] = await pending;
      const stxn = decodeSignedTransaction(blob!);
      expect(stxn.txn.txID()).toBe(txn.txID());
      expect(stxn.pqsig).toBeUndefined();
      expect(blob).toEqual(txn.signTxn(ed.sk));
    }
  );

  it("refuses a Falcon multi-sig member before sending anything out", async () => {
    const row = {
      addr: falconAddr,
      airgap: "falcon25",
      isFalcon25: true,
      canSign: true,
      secret: "airgap",
    } as AccountInfo;
    Object.assign(store, { acctInfo: [row], accounts: [row], info: [] });
    const msig = { bypass: true, signerAddr: falconAddr } as any;
    await expect(
      signer([pay(localAddr, 5)], undefined, undefined, undefined, msig)
    ).rejects.toThrow(/cannot sign for a multi-sig/);
    expect(store.airgap).toBeUndefined();
  });
});

describe("Airgap signatures are verified", () => {
  it("refuses a Falcon signature that does not verify, and stays open", async () => {
    const txn = pay(falconAddr, 5);
    const pending = Airgap.signTxns([txn], new Map([[0, falconAddr]]));
    const request = await nextRequest();
    const good = await deviceSigns(request);
    // The right key and the right length, over other bytes.
    const bad = parseTxnsFile(good);
    const forged = decodeSignedTransaction(bad.items[0]!.signed!.blob);
    const wrongSig = signCompressed(falcon.privateKey, new Uint8Array(32));
    const blob = encodeMsgpack(
      new SignedTransaction({
        txn: forged.txn,
        pqsig: { ...forged.pqsig!, sig: wrongSig } as any,
      })
    );
    await expect(
      request.submit(serialize(addSignatures(bad.file, [blob])))
    ).rejects.toMatchObject({ code: "bad-signature" });
    expect(request.settled).toBe(false);
    await request.submit(good);
    expect((await pending).get(0)).toBeDefined();
  });

  it("refuses more transactions than the device reviews, before asking it", async () => {
    const row = {
      addr: edAddr,
      airgap: "algo25",
      isFalcon25: false,
      isHot: false,
      canSign: true,
      secret: "airgap",
    } as AccountInfo;
    Object.assign(store, { acctInfo: [row], accounts: [row], info: [] });
    const group = Array.from({ length: MAX_TXNS + 1 }, (_, i) =>
      pay(edAddr, i)
    );
    await expect(signer(group)).rejects.toMatchObject({
      cause: 4201,
      message: expect.stringMatching(/at most 256 transactions/),
    });
    expect(store.airgap).toBeUndefined();
  });
});

describe("Airgap requests Lute started itself", () => {
  const edRow = {
    addr: edAddr,
    airgap: "algo25",
    isFalcon25: false,
    isHot: false,
    canSign: true,
    secret: "airgap",
  } as AccountInfo;

  async function clearPending() {
    for (const r of await pendingRequests()) await forgetRequest(r.id);
  }

  afterEach(clearPending);

  function useEd() {
    Object.assign(store, {
      acctInfo: [edRow],
      accounts: [edRow],
      info: [],
      networkName: "TestNet",
    });
  }

  it("are kept while out, and after signing until the group is sent", async () => {
    useEd();
    const txn = pay(edAddr, 5);
    const pending = signer([txn], undefined, undefined, undefined, undefined, {
      dapp: false,
    });
    const request = await nextRequest();
    const kept = await pendingRequests();
    expect(kept).toEqual([
      expect.objectContaining({
        id: request.id,
        text: request.text,
        lastValid: 1000n,
        network: "TestNet",
      }),
    ]);
    await request.submit(await deviceSigns(request));
    await pending;
    // Signed but not sent: a failed send can still be finished, from the
    // signed group kept with the request.
    expect(await pendingRequests()).toEqual([
      expect.objectContaining({
        id: request.id,
        signed: [txn.signTxn(ed.sk)],
      }),
    ]);
    // The node accepting some other group changes nothing.
    await forgetSent(pay(edAddr, 6).txID());
    expect(await pendingRequests()).toHaveLength(1);
    // The node accepted this one: done with.
    await forgetSent(txn.txID());
    expect(await pendingRequests()).toEqual([]);
  });

  it("stay kept and open when the window unloads", async () => {
    useEd();
    const txn = pay(edAddr, 5);
    let settled = false;
    const pending = signer([txn], undefined, undefined, undefined, undefined, {
      dapp: false,
    }).finally(() => (settled = true));
    const request = await nextRequest();
    // What SignView's beforeunload handler runs.
    Airgap.unload();
    await new Promise((r) => setTimeout(r, 20));
    expect(settled).toBe(false);
    expect(await pendingRequests()).toHaveLength(1);
    // The window is gone; the signed file still finds its request.
    const { stored } = await checkSigned(
      await deviceSigns(request),
      "TestNet",
      900n
    );
    expect(stored.id).toBe(request.id);
    Airgap.cancel();
    await expect(pending).rejects.toMatchObject({ cause: 4001 });
  });

  it("abandon a dApp's request when the window unloads", async () => {
    useEd();
    const dapp = signer([pay(edAddr, 5)]);
    await nextRequest();
    Airgap.unload();
    await expect(dapp).rejects.toMatchObject({ cause: 4001 });
    expect(store.airgap).toBeUndefined();
  });

  it("are not kept when the signer is not the sender's own authorizer", async () => {
    // A multi-sig member signing its share: the sender is the multi-sig
    // account, and the member's signature alone cannot be sent.
    useEd();
    const msigAddr = generateAccount().addr.toString();
    const pending = signer(
      [pay(msigAddr, 5)],
      undefined,
      [edAddr],
      undefined,
      undefined,
      { dapp: false }
    );
    await nextRequest();
    expect(await pendingRequests()).toEqual([]);
    Airgap.cancel();
    await expect(pending).rejects.toBeDefined();

    // A sender rekeyed on chain to the Airgap account is its to send.
    Object.assign(store, {
      info: [{ address: msigAddr, authAddr: edAddr }],
    });
    const rekeyed = signer(
      [pay(msigAddr, 5)],
      undefined,
      undefined,
      undefined,
      undefined,
      { dapp: false }
    );
    await nextRequest();
    expect(await pendingRequests()).toHaveLength(1);
    Airgap.cancel();
    await expect(rekeyed).rejects.toBeDefined();
  });

  it("are pruned once expired", async () => {
    useEd();
    const out = Airgap.signTxns([pay(edAddr, 1)], new Map([[0, edAddr]]), {
      keep: true,
    }).catch(() => {});
    await nextRequest();
    await pruneRequests("TestNet", async () => 1000n);
    expect(await pendingRequests()).toHaveLength(1);
    // Nothing kept on this network: the node is not asked for its round.
    const round = vi.fn(async () => 5000n);
    await pruneRequests("MainNet", round);
    expect(round).not.toHaveBeenCalled();
    expect(await pendingRequests()).toHaveLength(1);
    // No round to be had: the request stays until its age expires it.
    await pruneRequests("TestNet", async () => undefined);
    expect(await pendingRequests()).toHaveLength(1);
    await pruneRequests("TestNet", async () => 1001n);
    expect(await pendingRequests()).toEqual([]);
    Airgap.cancel();
    await out;
  });

  it("are forgotten on cancel", async () => {
    useEd();
    const pending = signer(
      [pay(edAddr, 5)],
      undefined,
      undefined,
      undefined,
      undefined,
      {
        dapp: false,
      }
    );
    await nextRequest();
    expect(await pendingRequests()).toHaveLength(1);
    Airgap.cancel();
    await expect(pending).rejects.toMatchObject({ cause: 4001 });
    await vi.waitFor(async () => expect(await pendingRequests()).toEqual([]));
  });

  it("are not kept for a dApp, nor when Lute signs part of the group", async () => {
    useEd();
    const dapp = signer([pay(edAddr, 5)]);
    await nextRequest();
    expect(await pendingRequests()).toEqual([]);
    Airgap.cancel();
    await expect(dapp).rejects.toBeDefined();

    // The device signs one of two: the file alone cannot be sent.
    const mixed = Airgap.signTxns(
      assignGroupID([pay(edAddr, 1), pay(localAddr, 2)]),
      new Map([[0, edAddr]]),
      { keep: false }
    );
    await nextRequest();
    expect(await pendingRequests()).toEqual([]);
    Airgap.cancel();
    await expect(mixed).rejects.toBeDefined();
  });

  it("can be finished from the signed file after the window is gone", async () => {
    useEd();
    const group = assignGroupID([pay(edAddr, 1), pay(edAddr, 2)]);
    const signers = new Map([
      [0, edAddr],
      [1, edAddr],
    ]);
    // The window closes with the request out: only what was kept remains.
    void Airgap.signTxns(group, signers, { keep: true });
    const request = await nextRequest();
    const signed = await deviceSigns(request);
    Airgap.unload();
    store.airgap = undefined;

    const { stored, blobs } = await checkSigned(signed, "TestNet", 900n);
    expect(stored.id).toBe(request.id);
    expect(blobs).toEqual(group.map((t) => t.signTxn(ed.sk)));

    await expect(checkSigned(signed, "MainNet", 900n)).rejects.toMatchObject({
      code: "wrong-request",
      message: expect.stringMatching(/for TestNet/),
    });
    // Expired on this network: dropped, and so no longer found.
    await expect(checkSigned(signed, "TestNet", 1001n)).rejects.toMatchObject({
      code: "wrong-request",
    });
    expect(await pendingRequests()).toEqual([]);
  });

  it("refuses a signed file that does not answer the kept request", async () => {
    useEd();
    void Airgap.signTxns([pay(edAddr, 1)], new Map([[0, edAddr]]), {
      keep: true,
    });
    const request = await nextRequest();
    store.airgap = undefined;
    // Signed by a key other than the one asked for.
    const { file, items } = parseTxnsFile(request.text);
    const other = generateAccount();
    const forged = serialize(
      addSignatures(file, [items[0]!.txn.signTxn(other.sk)])
    );
    await expect(checkSigned(forged, "TestNet")).rejects.toBeInstanceOf(
      FormatError
    );
    await expect(checkSigned(request.text, "TestNet")).rejects.toMatchObject({
      code: "unsigned",
    });
    // A file for a request Lute never kept.
    const stranger = createSigningRequest(
      [pay(edAddr, 1)],
      new Map([[0, edAddr]])
    );
    await expect(
      checkSigned(await deviceSigns(stranger), "TestNet")
    ).rejects.toMatchObject({ code: "wrong-request" });
    expect(await pendingRequests()).toHaveLength(1);
  });
});

describe("signerAddrOf", () => {
  it("names the authorizer's own key, not its auth address (S to A to B)", async () => {
    // S is rekeyed to A, an Airgap account, and A is rekeyed to B, also in
    // Lute: A then appears as a rekey row under B. S's transactions still
    // need A's own key, with sgnr A; the network ignores A's auth address.
    const s = generateAccount().addr.toString();
    const a = edAddr;
    const b = generateAccount().addr.toString();
    const aRow = {
      addr: a,
      airgap: "algo25",
      subType: "rekey",
      isFalcon25: false,
      isHot: false,
      canSign: true,
      secret: "airgap",
      info: { address: a, authAddr: b },
    } as unknown as AccountInfo;
    expect(signerAddrOf(aRow)).toBe(a);
    Object.assign(store, {
      acctInfo: [aRow],
      accounts: [{ addr: b }, { addr: a, airgap: "algo25" }],
      info: [
        { address: s, authAddr: a },
        { address: a, authAddr: b },
      ],
      networkName: "TestNet",
    });
    const txn = pay(s, 5);
    const pending = signer([txn]);
    const request = await nextRequest();
    expect(request.file.txns.map((t) => t.signer)).toEqual([a]);
    await request.submit(await deviceSigns(request));
    const stxn = decodeSignedTransaction((await pending)[0]!);
    expect(stxn.sgnr?.toString()).toBe(a);
    expect(stxn.txn.sender.toString()).toBe(s);
  });

  it("uses the authorizer's own key type when it is rekeyed to another kind (S to A to B)", async () => {
    // A is on Airgap and B is a hot key, then the other way around. The
    // list shows A as a rekey row under B, carrying B's key type; signing
    // for S must use A's own.
    const s = generateAccount().addr.toString();
    const b = generateAccount().addr.toString();
    const state = (accounts: LuteAccount[], keys: string[]) => {
      const st = {
        ...empty,
        keys,
        accounts,
        info: [
          { address: s, authAddr: edAddr },
          { address: edAddr, authAddr: b },
          { address: b },
        ] as any,
        nsObj: {},
        signingData: false,
        networkName: "TestNet",
        hotWallet: true,
      };
      Object.assign(store, st, { acctInfo: buildAcctInfo(st) });
    };

    state([{ addr: b }, { addr: edAddr, airgap: "algo25" }], [b]);
    const aRow = store.acctInfo.find((r) => r.addr === edAddr)!;
    // As listed: under B, with B's hot key.
    expect(aRow).toMatchObject({ subType: "rekey", secret: "legacy-key" });
    expect(aRow.airgap).toBeUndefined();
    const pending = signer([pay(s, 5)]);
    const request = await nextRequest();
    expect(request.file.txns.map((t) => t.signer)).toEqual([edAddr]);
    await request.submit(await deviceSigns(request));
    expect(decodeSignedTransaction((await pending)[0]!).sgnr?.toString()).toBe(
      edAddr
    );

    // The reverse: A holds a hot key here and is rekeyed to an Airgap
    // account. Nothing goes to the device; A's own key is asked for.
    state([{ addr: b, airgap: "algo25" }, { addr: edAddr }], [edAddr]);
    expect(store.acctInfo.find((r) => r.addr === edAddr)).toMatchObject({
      subType: "rekey",
      airgap: "algo25",
    });
    const hot = signer([pay(s, 5)]).catch((err) => err);
    await new Promise((r) => setTimeout(r, 20));
    expect(store.airgap).toBeUndefined();
    // Not an Airgap request: it went to the hot signer (no key in this test).
    expect(await hot).toBeInstanceOf(Error);

    // A watched only: Lute has no key of A's, whatever B can sign.
    state([{ addr: b, airgap: "algo25" }, { addr: edAddr }], []);
    await expect(signer([pay(s, 5)])).rejects.toMatchObject({ cause: 4100 });
    Object.assign(store, empty);
  });

  it("names a multi-sig member as the member", () => {
    const row = { addr: edAddr } as AccountInfo;
    const msig = { bypass: true, signerAddr: falconAddr } as any;
    expect(signerAddrOf(row, msig)).toBe(falconAddr);
  });
});
