// Lute's Ledger transport: its framing must match the bytes Ledger's own
// transports send (the fixtures below were produced by
// @ledgerhq/hw-transport-webhid 6.36.0's framing), and each link must carry
// an exchange over a WebHID or WebUSB device.
import {
  encodeApdu,
  frame,
  openLedger,
  Unframer,
} from "@/services/LedgerTransport";
import { afterEach, describe, expect, it, vi } from "vitest";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const bytes = (h: string) => new Uint8Array(Buffer.from(h, "hex"));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("encodeApdu", () => {
  it("puts the data's length before the data", () => {
    expect(hex(encodeApdu(0x80, 0x04, 0, 0, bytes("00000003")))).toBe(
      "800400000400000003"
    );
    expect(hex(encodeApdu(0x80, 0x00, 0, 0))).toBe("8000000000");
  });

  it("refuses 256 bytes of data or more", () => {
    expect(() => encodeApdu(0x80, 0x08, 0, 0, new Uint8Array(256))).toThrow(
      "limited to 255 bytes"
    );
  });
});

describe("frame", () => {
  it("frames a short APDU as Ledger's transports do", () => {
    const packets = frame(0x0101, bytes("800400000400000003"));
    expect(packets.map(hex)).toEqual([
      "01010500000009800400000400000003" + "00".repeat(48),
    ]);
  });

  it("frames a long APDU as Ledger's transports do", () => {
    const apdu = encodeApdu(
      0x80,
      0x08,
      0x01,
      0x80,
      new Uint8Array(250).fill(0xab)
    );
    const packets = frame(0x0101, apdu);
    expect(packets.map((p) => p.length)).toEqual([64, 64, 64, 64, 64]);
    expect(hex(packets[0]!)).toBe("010105000000ff80080180fa" + "ab".repeat(52));
    expect(hex(packets[4]!)).toBe(
      "0101050004" + "ab".repeat(21) + "00".repeat(38)
    );
  });
});

describe("Unframer", () => {
  const answer = new Uint8Array([...new Uint8Array(64).fill(0x11), 0x90, 0x00]);

  it("reassembles a framed answer", () => {
    const u = new Unframer(0x0101);
    const [first, second] = frame(0x0101, answer);
    expect(u.push(first!)).toBeUndefined();
    expect(hex(u.push(second!)!)).toBe(hex(answer));
  });

  it("skips packets for another channel", () => {
    const u = new Unframer(0x0101);
    const [other] = frame(0x0202, answer);
    expect(u.push(other!)).toBeUndefined();
    const packets = frame(0x0101, answer);
    u.push(packets[0]!);
    expect(u.push(packets[1]!)).toBeDefined();
  });

  it("refuses a packet out of sequence", () => {
    const u = new Unframer(0x0101);
    const [, second] = frame(0x0101, answer);
    expect(() => u.push(second!)).toThrow("out of sequence");
  });

  it("refuses an unexpected tag", () => {
    const [packet] = frame(0x0101, answer);
    packet![2] = 0x01;
    expect(() => new Unframer(0x0101).push(packet!)).toThrow("tag");
  });
});

/** The device's answer to every APDU it is sent, in packets. */
const ANSWER = new Uint8Array([...new Uint8Array(70).fill(0x22), 0x90, 0x00]);

/** Reads the channel and APDU the transport framed. */
function unframeRequest(packets: Uint8Array[]) {
  const channel = new DataView(packets[0]!.buffer).getUint16(0);
  const u = new Unframer(channel);
  let apdu: Uint8Array | undefined;
  for (const p of packets) apdu = u.push(p) ?? apdu;
  return { channel, apdu: apdu! };
}

/** A WebHID Ledger that answers ANSWER once a whole request has arrived. */
function fakeHidDevice() {
  const sent: Uint8Array[] = [];
  const device = Object.assign(new EventTarget(), {
    opened: false,
    vendorId: 0x2c97,
    open: vi.fn(async () => void (device.opened = true)),
    close: vi.fn(async () => void (device.opened = false)),
    sendReport: vi.fn(async (_id: number, data: Uint8Array) => {
      sent.push(new Uint8Array(data));
      const { channel, apdu } = unframeRequest(sent);
      if (!apdu) return;
      sent.length = 0;
      for (const p of frame(channel, ANSWER)) {
        const e = new Event("inputreport") as any;
        e.data = new DataView(p.buffer);
        setTimeout(() => device.dispatchEvent(e));
      }
    }),
  });
  return device;
}

describe("openLedger over WebHID", () => {
  it("sends the APDU in reports and resolves to the answer", async () => {
    vi.stubGlobal("navigator", { hid: new EventTarget() });
    const device = fakeHidDevice();
    const conn = await openLedger(device as any);
    expect(device.open).toHaveBeenCalled();

    const answer = await conn.send(
      0x80,
      0x04,
      0,
      0,
      Buffer.from("00000003", "hex")
    );
    expect(Buffer.isBuffer(answer)).toBe(true);
    expect(hex(answer)).toBe(hex(ANSWER));
    expect(device.sendReport).toHaveBeenCalledWith(0, expect.any(Uint8Array));

    await conn.close();
    expect(device.close).toHaveBeenCalled();
  });

  it("runs one exchange at a time", async () => {
    vi.stubGlobal("navigator", { hid: new EventTarget() });
    const device = fakeHidDevice();
    const conn = await openLedger(device as any);
    const answers = await Promise.all([
      conn.send(0x80, 0x04, 0, 0, Buffer.from("00000000", "hex")),
      conn.send(0x80, 0x04, 0, 0, Buffer.from("00000001", "hex")),
    ]);
    expect(answers.map(hex)).toEqual([hex(ANSWER), hex(ANSWER)]);
  });

  it("fails a pending read when the device is unplugged", async () => {
    const hid = new EventTarget();
    vi.stubGlobal("navigator", { hid });
    const device = fakeHidDevice();
    device.sendReport.mockImplementation(async () => {
      const e = new Event("disconnect") as any;
      e.device = device;
      setTimeout(() => hid.dispatchEvent(e));
    });
    const conn = await openLedger(device as any);
    await expect(conn.send(0x80, 0x04, 0, 0)).rejects.toThrow("disconnected");
  });
});

/** A WebUSB Ledger with a vendor interface 2 that answers ANSWER. */
function fakeUsbDevice() {
  const sent: Uint8Array[] = [];
  const replies: Uint8Array[] = [];
  const device = {
    opened: false,
    vendorId: 0x2c97,
    configuration: null as unknown,
    configurations: [
      {
        interfaces: [
          { interfaceNumber: 0, alternates: [{ interfaceClass: 0x03 }] },
          { interfaceNumber: 2, alternates: [{ interfaceClass: 0xff }] },
        ],
      },
    ],
    open: vi.fn(async () => void (device.opened = true)),
    close: vi.fn(async () => void (device.opened = false)),
    selectConfiguration: vi.fn(async () => {
      device.configuration = device.configurations[0];
    }),
    reset: vi.fn(async () => {}),
    claimInterface: vi.fn(async () => {}),
    releaseInterface: vi.fn(async () => {}),
    transferOut: vi.fn(async (_ep: number, data: Uint8Array) => {
      sent.push(new Uint8Array(data));
      const { channel, apdu } = unframeRequest(sent);
      if (apdu) {
        sent.length = 0;
        replies.push(...frame(channel, ANSWER));
      }
      return { status: "ok" };
    }),
    transferIn: vi.fn(async () => {
      const p = replies.shift()!;
      return { status: "ok", data: new DataView(p.buffer) };
    }),
  };
  return device;
}

describe("openLedger over WebUSB", () => {
  it("claims the vendor interface and exchanges on endpoint 3", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const device = fakeUsbDevice();
    const conn = await openLedger(device as any);
    expect(device.selectConfiguration).toHaveBeenCalledWith(1);
    expect(device.claimInterface).toHaveBeenCalledWith(2);

    const answer = await conn.send(
      0x80,
      0x04,
      0,
      0,
      Buffer.from("00000003", "hex")
    );
    expect(hex(answer)).toBe(hex(ANSWER));
    expect(device.transferOut).toHaveBeenCalledWith(3, expect.any(Uint8Array));
    expect(device.transferIn).toHaveBeenCalledWith(3, 64);

    await conn.close();
    expect(device.releaseInterface).toHaveBeenCalledWith(2);
    expect(device.close).toHaveBeenCalled();
  });

  it("goes on when the device refuses a reset", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const device = fakeUsbDevice();
    device.reset.mockRejectedValue(new Error("not allowed"));
    await expect(openLedger(device as any)).resolves.toBeDefined();
    expect(warn).toHaveBeenCalled();
  });

  it("closes the device when it has no vendor interface", async () => {
    const device = fakeUsbDevice();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    device.configurations[0]!.interfaces.pop();
    await expect(openLedger(device as any)).rejects.toThrow(
      "no WebUSB interface"
    );
    expect(device.close).toHaveBeenCalled();
  });

  it("fails on a transfer that does not complete", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const device = fakeUsbDevice();
    device.transferIn.mockResolvedValue({ status: "stall" } as any);
    const conn = await openLedger(device as any);
    await expect(conn.send(0x80, 0x04, 0, 0)).rejects.toThrow("stall");
  });
});
