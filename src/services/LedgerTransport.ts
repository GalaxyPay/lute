/**
 * Lute's own transport to a Ledger, over WebHID or, where there is no WebHID
 * (Chrome on Android), WebUSB. It replaces @ledgerhq/hw-transport-webhid and
 * -webusb, which Ledger no longer maintains, and gives the Algorand app's
 * client (services/LedgerApp) the one method it needs: send an APDU, get the
 * answer back.
 *
 * Both links carry the same framing as Ledger's own transports: 64-byte
 * packets, each headed by a channel, the tag 0x05 and a sequence number, the
 * first also carrying the message's length. Over WebHID they are reports
 * (id 0); over WebUSB, transfers on endpoint 3 of the vendor interface.
 *
 * `send` resolves with whatever status word the device answers: LedgerApp
 * turns one that is not 0x9000 into an error describing it.
 */
import { useAppStore } from "@/stores/app";
import { selectDevice } from "@/utils";

const PACKET_SIZE = 64;
const HEADER_SIZE = 5;
const TAG = 0x05;
const USB_CONFIGURATION = 1;
const USB_ENDPOINT = 3;
const USB_VENDOR_CLASS = 0xff;

/**
 * What the Algorand app's client needs: one APDU out, its answer back. It
 * resolves to the device's answer, payload then status word, or rejects;
 * `statusList` names the status words the caller expects, for a transport
 * that rejects on others (this one never does).
 */
export interface LedgerTransport {
  send(
    cla: number,
    ins: number,
    p1: number,
    p2: number,
    data?: Buffer,
    statusList?: number[]
  ): Promise<Buffer>;
}

/** An open connection to a Ledger: send APDUs, then close it. */
export interface LedgerConnection extends LedgerTransport {
  close(): Promise<void>;
}

/** Encodes an APDU: cla ins p1 p2, the data's length in one byte, the data. */
export function encodeApdu(
  cla: number,
  ins: number,
  p1: number,
  p2: number,
  data: Uint8Array = new Uint8Array()
): Uint8Array {
  if (data.length >= 256)
    throw Error(`APDU data is limited to 255 bytes, got ${data.length}`);
  const apdu = new Uint8Array(5 + data.length);
  apdu.set([cla, ins, p1, p2, data.length]);
  apdu.set(data, 5);
  return apdu;
}

/**
 * Splits `message` into packets for `channel`: the message's length (two
 * bytes) and the message, cut into 59-byte pieces, each after a header, the
 * last padded with zeros.
 */
export function frame(
  channel: number,
  message: Uint8Array
): Uint8Array<ArrayBuffer>[] {
  const blockSize = PACKET_SIZE - HEADER_SIZE;
  const data = new Uint8Array(2 + message.length);
  new DataView(data.buffer).setUint16(0, message.length);
  data.set(message, 2);
  const packets: Uint8Array<ArrayBuffer>[] = [];
  for (let seq = 0; seq * blockSize < data.length; seq++) {
    const packet = new Uint8Array(PACKET_SIZE);
    const view = new DataView(packet.buffer);
    view.setUint16(0, channel);
    view.setUint8(2, TAG);
    view.setUint16(3, seq);
    packet.set(
      data.subarray(seq * blockSize, (seq + 1) * blockSize),
      HEADER_SIZE
    );
    packets.push(packet);
  }
  return packets;
}

/**
 * Reassembles an answer from packets for `channel`. `push` returns the
 * answer once complete, undefined until then. A packet for another channel
 * is skipped, as another app on the device may be talking; a wrong tag or an
 * out-of-order packet is an error.
 */
export class Unframer {
  private data: Uint8Array | undefined;
  private filled = 0;
  private sequence = 0;

  constructor(private readonly channel: number) {}

  push(packet: Uint8Array): Uint8Array | undefined {
    const view = new DataView(
      packet.buffer,
      packet.byteOffset,
      packet.byteLength
    );
    if (packet.length < HEADER_SIZE || view.getUint16(0) !== this.channel)
      return undefined;
    if (view.getUint8(2) !== TAG) throw Error("Ledger: unexpected packet tag");
    if (view.getUint16(3) !== this.sequence)
      throw Error("Ledger: packet out of sequence");
    let start = HEADER_SIZE;
    if (this.sequence === 0) {
      this.data = new Uint8Array(view.getUint16(HEADER_SIZE));
      start += 2;
    }
    this.sequence++;
    const data = this.data!;
    const piece = packet.subarray(start, start + data.length - this.filled);
    data.set(piece, this.filled);
    this.filled += piece.length;
    return this.filled === data.length ? data : undefined;
  }
}

/** Packets in and out of a device, however it is attached. */
interface Link {
  write(packet: Uint8Array<ArrayBuffer>): Promise<void>;
  read(): Promise<Uint8Array>;
  close(): Promise<void>;
}

/** WebHID: packets are output reports out, input reports in. */
async function hidLink(device: HIDDevice): Promise<Link> {
  if (!device.opened) await device.open();
  const inbox: Uint8Array[] = [];
  let waiting:
    | { resolve: (p: Uint8Array) => void; reject: (e: Error) => void }
    | undefined;
  let lost: Error | undefined;

  const onReport = (e: HIDInputReportEvent) => {
    const packet = new Uint8Array(
      e.data.buffer,
      e.data.byteOffset,
      e.data.byteLength
    );
    if (waiting) {
      waiting.resolve(packet);
      waiting = undefined;
    } else inbox.push(packet);
  };
  // Without this a read would wait forever for a device that is gone.
  const onDisconnect = (e: HIDConnectionEvent) => {
    if (e.device !== device) return;
    lost = Error("The Ledger was disconnected");
    waiting?.reject(lost);
    waiting = undefined;
  };
  device.addEventListener("inputreport", onReport);
  navigator.hid.addEventListener("disconnect", onDisconnect);

  return {
    write: (packet) => device.sendReport(0, packet),
    read() {
      const next = inbox.shift();
      if (next) return Promise.resolve(next);
      if (lost) return Promise.reject(lost);
      return new Promise((resolve, reject) => (waiting = { resolve, reject }));
    },
    async close() {
      device.removeEventListener("inputreport", onReport);
      navigator.hid.removeEventListener("disconnect", onDisconnect);
      if (device.opened) await device.close();
    },
  };
}

/**
 * Resets a USB device to drop any state an earlier connection left. Some
 * platforms refuse; that is no reason not to go on.
 */
async function resetUsb(device: USBDevice) {
  try {
    await device.reset();
  } catch (err) {
    console.warn(err);
  }
}

/** WebUSB: packets are transfers on the vendor interface's endpoint 3. */
async function usbLink(device: USBDevice): Promise<Link> {
  if (!device.opened) await device.open();
  if (device.configuration === null)
    await device.selectConfiguration(USB_CONFIGURATION);
  await resetUsb(device);
  const iface = device.configurations[0]?.interfaces.find((i) =>
    i.alternates.some((a) => a.interfaceClass === USB_VENDOR_CLASS)
  );
  if (!iface) {
    await device.close();
    throw Error(
      "This Ledger offers no WebUSB interface. Update its firmware and try again."
    );
  }
  try {
    await device.claimInterface(iface.interfaceNumber);
  } catch (err) {
    await device.close();
    throw err;
  }

  return {
    async write(packet) {
      await device.transferOut(USB_ENDPOINT, packet);
    },
    async read() {
      const r = await device.transferIn(USB_ENDPOINT, PACKET_SIZE);
      if (r.status !== "ok" || !r.data)
        throw Error(`Ledger: USB transfer failed (${r.status})`);
      return new Uint8Array(
        r.data.buffer,
        r.data.byteOffset,
        r.data.byteLength
      );
    },
    async close() {
      if (!device.opened) return;
      await device.releaseInterface(iface.interfaceNumber);
      await resetUsb(device);
      await device.close();
    },
  };
}

/**
 * Opens a connection to a Ledger the browser has granted Lute, over WebHID
 * or WebUSB as the device came from.
 */
export async function openLedger(
  device: HIDDevice | USBDevice
): Promise<LedgerConnection> {
  const link =
    "sendReport" in device ? await hidLink(device) : await usbLink(device);
  // A random channel, as Ledger's transports pick, so that stray answers
  // to another connection are told apart.
  const channel = Math.floor(Math.random() * 0xffff);
  // One exchange at a time: the device answers in order.
  let busy: Promise<unknown> = Promise.resolve();

  async function exchange(apdu: Uint8Array) {
    for (const packet of frame(channel, apdu)) await link.write(packet);
    const unframer = new Unframer(channel);
    for (;;) {
      const answer = unframer.push(await link.read());
      if (answer) return answer;
    }
  }

  return {
    send(cla, ins, p1, p2, data) {
      const next = busy.then(() =>
        exchange(encodeApdu(cla, ins, p1, p2, data))
      );
      busy = next.catch(() => {});
      return next.then((answer) => Buffer.from(answer));
    },
    async close() {
      await busy;
      await link.close();
    },
  };
}

/**
 * Connects to the Ledger to sign with: the one granted device, or, with
 * several or with "Manual Ledger select" on, the one the user picks in
 * Lute's device selector.
 */
export async function connectLedger(): Promise<LedgerConnection> {
  const store = useAppStore();
  if (!store.device.transport)
    throw Error("This browser does not support Ledger");
  await store.getDevices();
  const first = store.device.list[0];
  if (first && !store.ledgerSelect) return openLedger(first);
  store.device.showSelector = true;
  try {
    return openLedger(await selectDevice());
  } finally {
    store.device.showSelector = false;
  }
}
