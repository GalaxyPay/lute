// send(): a kept Airgap request is forgotten once its group is confirmed,
// not when the node first accepts it, so a group that drops out of the
// pool can still be sent again from the kept copy.
import { beforeEach, describe, expect, it, vi } from "vitest";

const forgetSent = vi.hoisted(() => vi.fn(async () => {}));
const confirm = vi.hoisted(() => vi.fn());

vi.mock("@/services/AirgapPending", () => ({ forgetSent }));
vi.mock("@/services/Algo", () => ({
  default: {
    algod: {
      sendRawTransaction: () => ({ do: async () => ({ txid: "TXID" }) }),
    },
  },
}));
vi.mock("algosdk", async (orig) => ({
  ...(await orig<typeof import("algosdk")>()),
  waitForConfirmation: confirm,
}));

await import("./stubs/store");
const { send } = await import("@/utils/send");

describe("send", () => {
  beforeEach(() => {
    forgetSent.mockClear();
    confirm.mockReset();
  });

  it("forgets the kept request once the group is confirmed", async () => {
    confirm.mockResolvedValue({ confirmedRound: 5n });
    await send(new Uint8Array(1));
    expect(forgetSent).toHaveBeenCalledWith("TXID");
  });

  it("keeps the request when the group is accepted but not confirmed", async () => {
    confirm.mockRejectedValue(new Error("not confirmed after 10 rounds"));
    await expect(send(new Uint8Array(1))).rejects.toThrow("not confirmed");
    expect(forgetSent).not.toHaveBeenCalled();
  });
});
