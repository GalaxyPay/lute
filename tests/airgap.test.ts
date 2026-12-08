// Air-gapped accounts: Lute holds only an address, and signs by handing a
// request file to the offline device and checking the file that comes back.
// The file format, its checks and the transports are tested in
// @galaxypay/lute-airgap; this covers how Lute uses them.
import { secretKind, secretStatus } from "@/services/accountSecret";
import Airgap, { airgapHdPath, airgapTypeLabel } from "@/services/Airgap";
import type { AccountInfo, LuteAccount } from "@/types";
import {
  addSignatures,
  buildAccountsFile,
  parseTxnsFile,
  serialize,
} from "@galaxypay/lute-airgap/format";
import type { SigningRequest } from "@galaxypay/lute-airgap/session";
import { accountLabel } from "@/utils/accountLabel";
import { signer } from "@/utils/signers";
import {
  Address,
  addressFromPQKey,
  addressWithSignersFromRawFalcon1024Signer,
  assignGroupID,
  decodeSignedTransaction,
  FALCON_1024_SCHEME,
  generateAccount,
  makePaymentTxnWithSuggestedParamsFromObject,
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

    request.submit(await deviceSigns(request));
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
    expect(() => request.submit(request.text)).toThrow(/not been signed yet/);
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
    request.submit(await deviceSigns(request));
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
      request.submit(await deviceSigns(request));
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
