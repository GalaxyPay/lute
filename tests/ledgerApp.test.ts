// Pins down the APDUs the Algorand app's client sends and what it makes of
// the device's answers and of transport failures: the messages and codes
// Lute shows, and matches on ("rejected"). Carried over from
// ledger-algorand-js, where they were recorded against the
// @zondax/ledger-js-based library: they pass unchanged, so the client cut
// down to Lute's three calls behaves as the package did.
import { AlgorandApp, type ResponseError } from "@/services/LedgerApp";
import type { LedgerTransport } from "@/services/LedgerTransport";
import type { StdSignData, StdSignMetadata } from "@/types";
import { describe, expect, it } from "vitest";

type Call = {
  cla: number;
  ins: number;
  p1: number;
  p2: number;
  data: string;
  statusList?: number[];
};

/**
 * A transport that records each APDU and answers from `replies` in turn: a
 * Buffer is the device's answer (payload and status word), anything else is
 * thrown, as a transport throws.
 */
function fakeTransport(...replies: unknown[]) {
  const calls: Call[] = [];
  const transport = {
    async send(
      cla: number,
      ins: number,
      p1: number,
      p2: number,
      data: Buffer = Buffer.alloc(0),
      statusList?: number[]
    ) {
      calls.push({ cla, ins, p1, p2, data: data.toString("hex"), statusList });
      const reply = replies.length > 1 ? replies.shift() : replies[0];
      if (Buffer.isBuffer(reply)) return reply;
      throw reply;
    },
  };
  return { transport, calls };
}

const ok = (payload: number[] | Buffer = []) =>
  Buffer.concat([Buffer.from(payload), Buffer.from([0x90, 0x00])]);
const status = (sw: number, payload = "") =>
  Buffer.concat([Buffer.from(payload), Buffer.from([sw >> 8, sw & 0xff])]);

/** As @ledgerhq/hw-transport throws for a status not in the status list. */
function transportStatusError(statusCode: number) {
  return Object.assign(
    new Error(`Ledger device: (0x${statusCode.toString(16)})`),
    {
      name: "TransportStatusError",
      statusCode,
    }
  );
}

async function rejection(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return e as ResponseError;
  }
  throw new Error("expected a rejection");
}

const SIGN_STATUS_LIST = [0x9000, 0x6984, 0x6a80];

describe("getAddressAndPubKey", () => {
  const pk = Array(32).fill(7);
  const addr = Buffer.from("A".repeat(58));

  it("asks for the account and parses the answer", async () => {
    const { transport, calls } = fakeTransport(ok([...pk, ...addr]));
    const r = await new AlgorandApp(transport).getAddressAndPubKey(3);
    expect(calls).toEqual([
      {
        cla: 0x80,
        ins: 0x04,
        p1: 0,
        p2: 0,
        data: "00000003",
        statusList: undefined,
      },
    ]);
    expect(r.publicKey).toEqual(Buffer.from(pk));
    expect(r.address.toString()).toBe("A".repeat(58));
  });

  it("shows the address on the device when asked", async () => {
    const { transport, calls } = fakeTransport(ok([...pk, ...addr]));
    await new AlgorandApp(transport).getAddressAndPubKey(0, true);
    expect(calls[0]!.p1).toBe(1);
  });

  it.each([
    [0x6e01, "App does not seem to be open"],
    [0x6e00, "CLA Not Supported"],
    [0x5515, "Device Locked"],
    [0x1234, "Unknown Return Code: 0x1234"],
  ])("a %s status word rejects with %s", async (sw, message) => {
    const { transport } = fakeTransport(status(sw));
    const e = await rejection(
      new AlgorandApp(transport).getAddressAndPubKey(0)
    );
    expect(e).toBeInstanceOf(Error);
    expect(e.message).toBe(message);
    expect(e.errorMessage).toBe(message);
    expect(e.returnCode).toBe(sw);
  });

  it("maps a transport status error by its code", async () => {
    const { transport } = fakeTransport(transportStatusError(0x6e01));
    const e = await rejection(
      new AlgorandApp(transport).getAddressAndPubKey(0)
    );
    expect(e.message).toBe("App does not seem to be open");
    expect(e.returnCode).toBe(0x6e01);
  });

  it("reports any other transport failure as unknown", async () => {
    const { transport } = fakeTransport(new Error("Device disconnected"));
    const e = await rejection(
      new AlgorandApp(transport).getAddressAndPubKey(0)
    );
    expect(e.message).toBe("Unknown transport error");
    expect(e.returnCode).toBe(0xffff);
  });
});

describe("sign", () => {
  const sig = Array(64).fill(9);

  it("sends the account and message in 250-byte chunks", async () => {
    const message = Buffer.alloc(600, 0xab);
    const { transport, calls } = fakeTransport(ok(), ok(), ok(sig));
    const r = await new AlgorandApp(transport).sign(5, message);
    const body = Buffer.concat([Buffer.from([0, 0, 0, 5]), message]);
    expect(calls).toEqual([
      {
        cla: 0x80,
        ins: 0x08,
        p1: 0x01,
        p2: 0x80,
        data: body.subarray(0, 250).toString("hex"),
        statusList: SIGN_STATUS_LIST,
      },
      {
        cla: 0x80,
        ins: 0x08,
        p1: 0x80,
        p2: 0x80,
        data: body.subarray(250, 500).toString("hex"),
        statusList: SIGN_STATUS_LIST,
      },
      {
        cla: 0x80,
        ins: 0x08,
        p1: 0x80,
        p2: 0x00,
        data: body.subarray(500).toString("hex"),
        statusList: SIGN_STATUS_LIST,
      },
    ]);
    expect(r.signature).toEqual(Buffer.from(sig));
  });

  it("sends a short message in one chunk", async () => {
    const { transport, calls } = fakeTransport(ok(sig));
    await new AlgorandApp(transport).sign(0, "hi");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      p1: 0x01,
      p2: 0x00,
      data: "000000006869",
    });
  });

  it("rejects when the user refuses on the device", async () => {
    const { transport } = fakeTransport(status(0x6986));
    const e = await rejection(new AlgorandApp(transport).sign(0, "hi"));
    expect(e).toBeInstanceOf(Error);
    expect(e.message).toBe("Transaction rejected");
    expect(e.returnCode).toBe(0x6986);
  });

  it("adds the device payload to the message", async () => {
    const { transport } = fakeTransport(status(0x6984, "bad fee"));
    const e = await rejection(new AlgorandApp(transport).sign(0, "hi"));
    expect(e.message).toBe("Data is invalid : bad fee");
    expect(e.returnCode).toBe(0x6984);
  });

  it("keeps a transport status error code and message", async () => {
    const { transport } = fakeTransport(transportStatusError(0x6985));
    const e = await rejection(new AlgorandApp(transport).sign(0, "hi"));
    expect(e.message).toBe(
      "Conditions of Use Not Satisfied : Ledger device: (0x6985)"
    );
    expect(e.returnCode).toBe(0x6985);
  });

  it("reports any other transport failure with its message", async () => {
    const { transport } = fakeTransport(new Error("Device disconnected"));
    const e = await rejection(new AlgorandApp(transport).sign(0, "hi"));
    expect(e.message).toBe("Unknown error : Device disconnected");
    expect(e.returnCode).toBe(0x6f00);
  });
});

describe("signData", () => {
  const data: StdSignData = {
    data: Buffer.from('{"type":"arc60.create","challenge":"x"}').toString(
      "base64"
    ),
    signer: Buffer.alloc(32, 1),
    domain: "example.com",
    requestId: Buffer.from("req").toString("base64"),
    authenticatorData: Buffer.alloc(37, 2),
    hdPath: "m/44'/283'/2'/0/0",
  };
  const meta = { scope: 1, encoding: "base64" } as StdSignMetadata;

  it("sends the path, then the fields", async () => {
    const sig = Array(64).fill(3);
    const { transport, calls } = fakeTransport(ok(), ok(sig));
    const r = await new AlgorandApp(transport).signData(data, meta);
    expect(calls.map(({ data, ...c }) => [c, data])).toMatchInlineSnapshot(`
      [
        [
          {
            "cla": 128,
            "ins": 16,
            "p1": 0,
            "p2": 0,
            "statusList": [
              36864,
              27012,
              27264,
            ],
          },
          "2c0000801b010080020000800000000000000000",
        ],
        [
          {
            "cla": 128,
            "ins": 16,
            "p1": 2,
            "p2": 0,
            "statusList": [
              36864,
              27012,
              27264,
            ],
          },
          "0101010101010101010101010101010101010101010101010101010101010101010100277b2274797065223a2261726336302e637265617465222c226368616c6c656e6765223a2278227d000b6578616d706c652e636f6d0003726571002502020202020202020202020202020202020202020202020202020202020202020202020202",
        ],
      ]
    `);
    expect(r.signature).toEqual(Buffer.from(sig));
  });

  it("signs with the default path when none is given", async () => {
    const { transport, calls } = fakeTransport(ok(), ok(Array(64).fill(3)));
    await new AlgorandApp(transport).signData(
      { ...data, hdPath: undefined },
      meta
    );
    expect(calls[0]!.data).toBe("2c0000801b010080000000800000000000000000");
  });

  it.each([
    [0x698d, "Bad JSON"],
    [0x698e, "Failed Domain Auth"],
    [0x6986, "Transaction rejected"],
  ])('a %s status word rejects with "%s"', async (sw, message) => {
    const { transport } = fakeTransport(ok(), status(sw));
    const e = await rejection(new AlgorandApp(transport).signData(data, meta));
    expect(e.message).toBe(message);
    expect(e.returnCode).toBe(sw);
  });

  it("describes an app code a transport refused", async () => {
    const { transport } = fakeTransport(ok(), transportStatusError(0x698d));
    const e = await rejection(new AlgorandApp(transport).signData(data, meta));
    expect(e.message).toBe("Bad JSON : Ledger device: (0x698d)");
    expect(e.returnCode).toBe(0x698d);
  });

  it.each(["m/44'/283'/0'/0", "m/44'/283'/0'/0/0/0"])(
    "refuses the path %s before sending anything",
    async (hdPath) => {
      const { transport, calls } = fakeTransport(ok());
      const e = await rejection(
        new AlgorandApp(transport).signData({ ...data, hdPath }, meta)
      );
      expect(e.message).toBe(
        "Invalid path length. (e.g \"m/44'/5757'/5'/0/3\")"
      );
      expect(calls).toHaveLength(0);
    }
  );

  it("refuses an encoding other than base64", async () => {
    const { transport, calls } = fakeTransport(ok());
    const e = await rejection(
      new AlgorandApp(transport).signData(data, {
        ...meta,
        encoding: "hex",
      })
    );
    expect(e.message).toBe("Failed decoding");
    expect(calls).toHaveLength(0);
  });
});

describe("constructor", () => {
  it("needs a transport", () => {
    expect(
      () => new AlgorandApp(undefined as unknown as LedgerTransport)
    ).toThrow("Transport has not been defined");
  });
});
