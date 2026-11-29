// Air-gapped accounts: Lute holds only an address, and signs by handing a
// request file to the offline device and checking the file that comes back.
import { secretKind, secretStatus } from "@/services/accountSecret";
import Airgap from "@/services/Airgap";
import type { AccountInfo, AirgapExchange } from "@/types";
import {
  buildAccountsFile,
  buildSignedFile,
  parseUnsignedFile,
  serialize,
} from "@/utils/airgapFormat";
import { signer } from "@/utils/signers";
import {
  addressFromPQKey,
  addressWithSignersFromRawFalcon1024Signer,
  assignGroupID,
  decodeSignedTransaction,
  FALCON_1024_SCHEME,
  generateAccount,
  makePaymentTxnWithSuggestedParamsFromObject,
} from "algosdk";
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
  airgap?: AirgapExchange;
  acctInfo: AccountInfo[];
  accounts: unknown[];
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
async function deviceSigns(exchange: AirgapExchange) {
  const { items, file } = parseUnsignedFile(serialize(exchange.request));
  const stxns = await Promise.all(
    items.map(async (item) => {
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
  return serialize(buildSignedFile(file.id, stxns));
}

async function nextExchange() {
  for (let i = 0; i < 100 && !store.airgap; i++)
    await new Promise((r) => setTimeout(r, 5));
  if (!store.airgap) throw Error("no request went out");
  return store.airgap;
}

afterEach(() => {
  store.airgap = undefined;
});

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

describe("Airgap signing", () => {
  it("round-trips a group, signing only what the device was asked to", async () => {
    const group = assignGroupID([pay(falconAddr, 5), pay(localAddr, 7)]);
    const pending = Airgap.signTxns(group, new Map([[0, falconAddr]]));
    const exchange = await nextExchange();

    // The device sees the whole group, but is asked for one signature.
    expect(exchange.request.txns.map((t) => t.signer)).toEqual([
      falconAddr,
      null,
    ]);
    expect(exchange.request.origin).toBe("Lute test");
    expect(exchange.lastValid).toBe(1000n);

    Airgap.submit(exchange, await deviceSigns(exchange));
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
    const exchange = await nextExchange();

    const other = { ...exchange, request: { ...exchange.request } };
    other.request.txns = [
      { txn: pay(falconAddr, 999).toByte().toBase64(), signer: falconAddr },
    ];
    const forged = await deviceSigns(other);
    expect(() => Airgap.submit(exchange, forged)).toThrow(
      /not the transaction that was requested/
    );
    expect(() => Airgap.submit(exchange, "{}")).toThrow(/Not a signed/);
    expect(store.airgap).toBe(exchange);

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
    const exchange = await nextExchange();
    Airgap.submit(exchange, await deviceSigns(exchange));
    const [blob] = await pending;
    const stxn = decodeSignedTransaction(blob!);
    expect(stxn.txn.txID()).toBe(txn.txID());
    expect(
      addressFromPQKey(FALCON_1024_SCHEME, stxn.pqsig!.pk).address.toString()
    ).toBe(falconAddr);
  });

  it("refuses a Falcon multi-sig member before sending anything out", async () => {
    const msig = { bypass: true, signerAddr: falconAddr } as any;
    await expect(
      signer([pay(localAddr, 5)], undefined, undefined, undefined, msig)
    ).rejects.toThrow(/cannot sign for a multi-sig/);
    expect(store.airgap).toBeUndefined();
  });
});
