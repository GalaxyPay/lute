// What the user reads when an Airgap code or file is refused
// (scanErrorMessage), and the decisions of an account's Pending tab
// (utils/finishAirgap): how a signed group is named and shown, and
// what becomes of the kept request when it is sent.
import { scanErrorMessage } from "@/services/Airgap";
import {
  describeSigned,
  finishErrorMessage,
  sendKept,
  keptFor,
  summarizeKept,
  summarizeSigned,
} from "@/utils/finishAirgap";
import type { StoredAirgapRequest } from "@/types";
import {
  buildTxnsFile,
  FormatError,
  newRequestId,
  serialize,
} from "@galaxypay/lute-airgap/format";
import {
  encodeMsgpack,
  encodeUnsignedTransaction,
  generateAccount,
  makeAssetTransferTxnWithSuggestedParamsFromObject,
  makePaymentTxnWithSuggestedParamsFromObject,
  SignedTransaction,
  type modelsv2,
  type Transaction,
} from "algosdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import "./stubs/store";

vi.mock("@/utils", async (orig) => ({
  ...(await orig<typeof import("@/utils")>()),
  selectDevice: vi.fn(),
}));
vi.mock("@/classes/LuteTxns", () => ({ default: class {} }));
vi.mock("@/utils/simulateFees", () => ({ priceTxns: vi.fn() }));
vi.mock("@/utils/assetInfo", () => ({ getAssetInfo: vi.fn() }));

const alice = generateAccount().addr.toString();
const bob = generateAccount().addr.toString();
const params = {
  fee: 1000n,
  minFee: 1000n,
  firstValid: 1n,
  lastValid: 1000n,
  genesisHash: new Uint8Array(32).fill(1),
  genesisID: "testnet-v1.0",
  flatFee: true,
};

/** A signed transaction's bytes: a zero signature is enough to decode. */
function signed(txn: Transaction) {
  return encodeMsgpack(new SignedTransaction({ txn, sig: new Uint8Array(64) }));
}

function pay(amount: number) {
  return makePaymentTxnWithSuggestedParamsFromObject({
    sender: alice,
    receiver: bob,
    amount,
    suggestedParams: params,
  });
}

function axfer(amount: number) {
  return makeAssetTransferTxnWithSuggestedParamsFromObject({
    sender: alice,
    receiver: bob,
    assetIndex: 31566704,
    amount,
    suggestedParams: params,
  });
}

describe("scanErrorMessage", () => {
  const err = (code: any) => new FormatError("the check's own words", code);

  it("tells the user to scan again when the code is not Airgap's", () => {
    for (const code of ["too-big", "unreadable", "wrong-format", "malformed"])
      expect(scanErrorMessage(err(code), "signed")).toBe(
        "That code is not a signed request from Lute Airgap. Scan again."
      );
    expect(scanErrorMessage(err("unreadable"), "accounts")).toBe(
      "That code is not an account list from Lute Airgap. Scan again."
    );
  });

  it("says to update Lute for a newer format", () => {
    expect(scanErrorMessage(err("unsupported-version"), "signed")).toMatch(
      /newer Lute Airgap.*Update Lute/
    );
  });

  it("says which code to scan for another request or an unsigned one", () => {
    expect(scanErrorMessage(err("wrong-request"), "signed")).toMatch(
      /different request/
    );
    expect(scanErrorMessage(err("unsigned"), "signed")).toMatch(
      /has not been signed\. Sign on the phone first/
    );
  });

  it("keeps the check's own words for anything else", () => {
    expect(scanErrorMessage(err("bad-signature"), "signed")).toBe(
      "the check's own words"
    );
    expect(scanErrorMessage(new Error("plain"), "signed")).toBe("plain");
    expect(scanErrorMessage("text", "accounts")).toBe("text");
  });
});

describe("finishErrorMessage", () => {
  it("uses the scanner's wording for a scanned code", () => {
    expect(finishErrorMessage(new FormatError("x", "unreadable"), true)).toBe(
      "That code is not a signed request from Lute Airgap. Scan again."
    );
  });

  it("keeps the check's message for another request, and for a file", () => {
    const other = new FormatError("not the kept request", "wrong-request");
    expect(finishErrorMessage(other, true)).toBe("not the kept request");
    const file = new FormatError("not a request file", "unreadable");
    expect(finishErrorMessage(file, false)).toBe("not a request file");
  });
});

describe("summarizeSigned", () => {
  it("names the first transaction and counts the rest", () => {
    expect(summarizeSigned([signed(pay(1))])).toMatch(/ from /);
    expect(summarizeSigned([signed(pay(1))])).not.toMatch(/more/);
    expect(
      summarizeSigned([signed(pay(1)), signed(pay(2)), signed(pay(3))])
    ).toMatch(/ and 2 more$/);
  });

  it("falls back to a plain name for bytes it cannot read", () => {
    expect(summarizeSigned([new Uint8Array([1, 2, 3])])).toBe("Signed request");
    expect(summarizeSigned([encodeUnsignedTransaction(pay(1))])).toBe(
      "Signed request"
    );
  });
});

/** A kept request for `txns`, each signed by `signer` or its sender. */
function kept(
  txns: Transaction[],
  extra: Partial<StoredAirgapRequest> = {},
  signer?: string
): StoredAirgapRequest {
  const id = newRequestId();
  const file = buildTxnsFile(
    id,
    txns.map((txn) => ({ txn, signer: signer ?? txn.sender.toString() }))
  );
  return {
    id,
    text: serialize(file),
    created: new Date().toISOString(),
    lastValid: 1000n,
    network: "TestNet",
    ...extra,
  };
}

describe("summarizeKept", () => {
  it("names an unsigned request from the file that went out", () => {
    expect(summarizeKept(kept([pay(1), pay(2)]))).toMatch(
      / from .* and 1 more$/
    );
  });

  it("names a signed request from its signed group", () => {
    expect(summarizeKept(kept([pay(1)], { signed: [signed(pay(1))] }))).toBe(
      summarizeSigned([signed(pay(1))])
    );
  });

  it("falls back to a plain name for a file it cannot read", () => {
    expect(summarizeKept(kept([pay(1)], { text: "{}" }))).toBe(
      "Airgap request"
    );
  });
});

describe("keptFor", () => {
  it("belongs to the sender", () => {
    expect(keptFor(kept([pay(1)]), alice)).toBe(true);
    expect(keptFor(kept([pay(1)]), bob)).toBe(false);
  });

  it("belongs to the auth address that signs a rekeyed sender's", () => {
    const auth = generateAccount().addr.toString();
    expect(keptFor(kept([pay(1)], {}, auth), auth)).toBe(true);
    expect(keptFor(kept([pay(1)], {}, auth), alice)).toBe(true);
  });

  it("belongs nowhere when its file cannot be read", () => {
    expect(keptFor(kept([pay(1)], { text: "{}" }), alice)).toBe(false);
  });
});

describe("describeSigned", () => {
  const usdc = {
    index: 31566704n,
    params: { unitName: "USDC", decimals: 6 },
  } as unknown as modelsv2.Asset;

  it("shows a payment in the network's coin, without asking for an asset", async () => {
    const lookup = vi.fn();
    const [t] = await describeSigned([signed(pay(1_500_000))], "ALGO", lookup);
    expect(t).toMatchObject({ amount: "1.5", unit: "ALGO" });
    expect(lookup).not.toHaveBeenCalled();
  });

  it("shows an asset transfer in the asset's unit and decimals", async () => {
    const [t] = await describeSigned(
      [signed(axfer(2_500_000))],
      "ALGO",
      async () => usdc
    );
    expect(t).toMatchObject({ amount: "2.5", unit: "USDC" });
  });

  it("shows an asset the node cannot describe by id, in base units", async () => {
    const [t] = await describeSigned(
      [signed(axfer(2_500_000))],
      "ALGO",
      async () => {
        throw Error("node down");
      }
    );
    expect(t).toMatchObject({
      amount: "2500000",
      unit: "base units of asset 31566704",
    });
  });
});

describe("sendKept", () => {
  afterEach(() => vi.restoreAllMocks());
  const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {});

  it("forgets the request once sent", async () => {
    const forget = vi.fn(async () => {});
    const outcome = await sendKept("id1", [], async () => ({}), forget);
    expect(outcome).toEqual({ kind: "sent" });
    expect(forget).toHaveBeenCalledWith("id1");
  });

  it("forgets a request the network already has, and says so", async () => {
    quiet();
    const forget = vi.fn(async () => {});
    const outcome = await sendKept(
      "id1",
      [],
      async () => {
        throw Error("TransactionPool.Remember: transaction already in ledger");
      },
      forget
    );
    expect(outcome).toEqual({
      kind: "already-sent",
      message: "This request has already been sent.",
    });
    expect(forget).toHaveBeenCalledWith("id1");
  });

  it("keeps the request when the send fails, to try again", async () => {
    quiet();
    const forget = vi.fn(async () => {});
    const outcome = await sendKept(
      "id1",
      [],
      async () => {
        throw Error("node unreachable");
      },
      forget
    );
    expect(outcome).toEqual({
      kind: "failed",
      message: "Could not send: node unreachable",
    });
    expect(forget).not.toHaveBeenCalled();
  });

  it("reports a failure to forget after a send, not a failed send", async () => {
    await expect(
      sendKept(
        "id1",
        [],
        async () => ({}),
        async () => {
          throw Error("db closed");
        }
      )
    ).rejects.toThrow("db closed");
  });
});
