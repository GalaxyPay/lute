// The Send form funding a new, empty account with exactly its min balance:
// priced and sent the way Xfer.vue's submit sends it, the receiver must end
// up with the full amount.
import {
  generateAccount,
  makePaymentTxnWithSuggestedParamsFromObject,
} from "algosdk";
import { beforeEach, describe, expect, it } from "vitest";
import { maxAlgoSend, priceTxns, stringToBigint } from "@/utils";
import {
  algorand,
  type Auth,
  ed25519,
  falcon,
  funded,
  submit,
  useLocalNet,
} from "./helpers";

beforeEach(() => {
  useLocalNet();
});

const algod = algorand.client.algod;

async function sendAlgo(auth: Auth, receiver: string, field: string) {
  const amount = stringToBigint(field, 6);
  const txn = makePaymentTxnWithSuggestedParamsFromObject({
    sender: auth.addr,
    receiver,
    amount,
    suggestedParams: await algod.getTransactionParams().do(),
  });
  await priceTxns([txn], auth);
  await submit([await auth.sign(txn)]);
  return amount;
}

describe("funding a new account", () => {
  it("sends 0.1 ALGO to a 0-balance account", async () => {
    const a = ed25519(await funded(5));
    const to = generateAccount().addr.toString();
    const amount = await sendAlgo(a, to, "0.1");
    const info = await algod.accountInformation(to).do();
    expect(info.amount).toBe(amount);
    expect(info.amount).toBe(info.minBalance);
  });

  it("sends 0.1 ALGO from a Falcon-1024 account", async () => {
    const f = falcon();
    await algorand.send.payment({
      sender: await algorand.account.localNetDispenser(),
      receiver: f.addr,
      amount: (5).algo(),
    });
    const to = generateAccount().addr.toString();
    const amount = await sendAlgo(f, to, "0.1");
    expect((await algod.accountInformation(to).do()).amount).toBe(amount);
  });

  it("sends Max from an account holding just over 0.2 ALGO", async () => {
    // The whole spendable balance is the new account's min balance.
    const a = ed25519(await funded(0.201));
    const info = await algod.accountInformation(a.addr).do();
    const max = await maxAlgoSend({ info });
    expect(max).toBe(100_000n);
    const to = generateAccount().addr.toString();
    await sendAlgo(a, to, "0.1");
    const after = await algod.accountInformation(a.addr).do();
    expect(after.amount).toBe(after.minBalance);
    expect((await algod.accountInformation(to).do()).amount).toBe(100_000n);
  });
});
