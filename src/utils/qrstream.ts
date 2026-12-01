// Animated QR transfer to and from the Lute Airgap phone app, specified in
// technical/file-format.md ("QR transfer: LA1") of the lute-airgap
// repository.
//
// A payload (a file's bytes, exactly as it would go on the stick) is
// compressed, cut into blocks, and shown as an endless loop of QR codes: a
// random linear fountain code, so a camera can join at any point and any
// big enough set of codes rebuilds it, whichever were missed. The Go signer
// has its own implementation; tests/fixtures/airgap/qrstream-vectors.json,
// written by its tests, pins the two to the same frames.
//
// The QR layer adds no trust: what it delivers is parsed and checked as a
// file read from the stick would be. This module touches neither Node nor
// the DOM beyond CompressionStream and crypto.getRandomValues, which both
// have.

/** Every frame starts with this; the digit is the version of the scheme. */
export const PREFIX = "LA1:";
const HEADER = 18; // stream u32, seq u32, length u32, block u16, crc u32
const TRAIL = 4; // crc32 of header and block
export const MAX_BLOCK = 2048;
export const MAX_BLOCKS = 4096;
export const DEFAULT_BLOCK = 200;

// ----- CRC-32 (IEEE) -------------------------------------------------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ----- base45 (RFC 9285) ---------------------------------------------------

const B45 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:";
const B45_VALUE = new Map([...B45].map((c, i) => [c, i]));

export function base45Encode(src: Uint8Array): string {
  let out = "";
  let i = 0;
  for (; i + 1 < src.length; i += 2) {
    const n = (src[i]! << 8) | src[i + 1]!;
    out +=
      B45[n % 45]! + B45[Math.floor(n / 45) % 45]! + B45[Math.floor(n / 2025)]!;
  }
  if (src.length % 2 === 1) {
    const n = src[i]!;
    out += B45[n % 45]! + B45[Math.floor(n / 45)]!;
  }
  return out;
}

export function base45Decode(s: string): Uint8Array | undefined {
  if (s.length % 3 === 1) return undefined;
  const out = new Uint8Array(
    Math.floor(s.length / 3) * 2 + (s.length % 3 === 2 ? 1 : 0)
  );
  let o = 0;
  for (let i = 0; i < s.length; i += 3) {
    const c = B45_VALUE.get(s[i]!);
    const d = B45_VALUE.get(s[i + 1]!);
    if (c === undefined || d === undefined) return undefined;
    if (i + 2 === s.length) {
      const n = c + d * 45;
      if (n > 0xff) return undefined;
      out[o++] = n;
      break;
    }
    const e = B45_VALUE.get(s[i + 2]!);
    if (e === undefined) return undefined;
    const n = c + d * 45 + e * 2025;
    if (n > 0xffff) return undefined;
    out[o++] = n >> 8;
    out[o++] = n & 0xff;
  }
  return out;
}

// ----- which blocks a frame carries ----------------------------------------

/** The generator both ends use; all arithmetic is modulo 2^32. */
class Rng {
  private state: number;
  constructor(stream: number, seq: number) {
    this.state = (stream ^ Math.imul(seq, 0x85ebca6b)) >>> 0;
  }
  next(): number {
    this.state = (this.state + 0x9e3779b9) >>> 0;
    let z = this.state;
    z = Math.imul(z ^ (z >>> 16), 0x21f0aaad);
    z = Math.imul(z ^ (z >>> 15), 0x735a2d97);
    return (z ^ (z >>> 15)) >>> 0;
  }
}

/** The blocks frame seq of a stream of k blocks carries, in order. */
export function mix(stream: number, seq: number, k: number): number[] {
  if (seq < k) return [seq];
  const r = new Rng(stream, seq);
  const out: number[] = [];
  for (let w = 0; w * 32 < k; w++) {
    const x = r.next();
    for (let b = 0; b < 32 && w * 32 + b < k; b++) {
      if ((x >>> b) & 1) out.push(w * 32 + b);
    }
  }
  if (out.length === 0) out.push(seq % k);
  return out;
}

// ----- frames ----------------------------------------------------------------

interface Frame {
  stream: number;
  seq: number;
  length: number;
  block: number;
  crc: number;
  data: Uint8Array;
}

const blockCount = (f: { length: number; block: number }) =>
  Math.ceil(f.length / f.block);

function encodeFrame(f: Frame): string {
  const buf = new Uint8Array(HEADER + f.data.length + TRAIL);
  const v = new DataView(buf.buffer);
  v.setUint32(0, f.stream);
  v.setUint32(4, f.seq);
  v.setUint32(8, f.length);
  v.setUint16(12, f.block);
  v.setUint32(14, f.crc);
  buf.set(f.data, HEADER);
  v.setUint32(
    HEADER + f.data.length,
    crc32(buf.subarray(0, HEADER + f.data.length))
  );
  return PREFIX + base45Encode(buf);
}

type Parsed = Frame | "notOurs" | "damaged";

function parseFrame(text: string): Parsed {
  // Scanners may add a newline, or return alphanumeric data in lower case;
  // base45 has no lower-case letters.
  text = text.trim().toUpperCase();
  if (!text.startsWith(PREFIX)) return "notOurs";
  const raw = base45Decode(text.slice(PREFIX.length));
  if (!raw || raw.length < HEADER + 1 + TRAIL) return "damaged";
  const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const end = raw.length - TRAIL;
  if (crc32(raw.subarray(0, end)) !== v.getUint32(end)) return "damaged";
  const f: Frame = {
    stream: v.getUint32(0),
    seq: v.getUint32(4),
    length: v.getUint32(8),
    block: v.getUint16(12),
    crc: v.getUint32(14),
    data: raw.slice(HEADER, end),
  };
  if (
    f.block === 0 ||
    f.block > MAX_BLOCK ||
    f.block !== f.data.length ||
    f.length === 0 ||
    blockCount(f) > MAX_BLOCKS
  )
    return "damaged";
  return f;
}

// ----- compression -----------------------------------------------------------

async function pipe(
  bytes: Uint8Array,
  stream: GenerateTransformStream,
  max: number
): Promise<Uint8Array | undefined> {
  const reader = new Blob([bytes as BlobPart])
    .stream()
    .pipeThrough(stream)
    .getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

type GenerateTransformStream = ReadableWritablePair<Uint8Array, BufferSource>;

/** Raw DEFLATE (RFC 1951), as the message of a stream. */
export async function compress(payload: Uint8Array): Promise<Uint8Array> {
  return (await pipe(payload, new CompressionStream("deflate-raw"), Infinity))!;
}

/** Inflates a message, or undefined if it is not DEFLATE or exceeds max. */
async function inflate(
  message: Uint8Array,
  max: number
): Promise<Uint8Array | undefined> {
  try {
    return await pipe(message, new DecompressionStream("deflate-raw"), max);
  } catch {
    return undefined;
  }
}

// ----- encoder ---------------------------------------------------------------

/** Makes the frames for one payload, for as long as they are wanted. */
export class QrEncoder {
  readonly blocks: number;
  private seq = 0;
  private readonly block: number;
  private readonly crc: number;

  /** For tests: an encoder for an already compressed message. */
  constructor(
    private readonly message: Uint8Array,
    block: number = DEFAULT_BLOCK,
    private readonly stream: number = randomStream()
  ) {
    if (!Number.isInteger(block) || block < 1 || block > MAX_BLOCK)
      throw new Error("QR block size out of range");
    // A message shorter than a block fits a smaller code, easier to read.
    this.block = Math.max(Math.min(block, message.length), 1);
    this.blocks = Math.ceil(message.length / this.block);
    if (message.length === 0 || this.blocks > MAX_BLOCKS)
      throw new Error(
        "This request is too large to send as QR codes. Use a file instead."
      );
    this.crc = crc32(message);
  }

  /** An encoder for payload, the bytes of a file. */
  static async create(
    payload: Uint8Array,
    block: number = DEFAULT_BLOCK
  ): Promise<QrEncoder> {
    return new QrEncoder(await compress(payload), block);
  }

  /** The text of the next QR code to show. */
  next(): string {
    const seq = this.seq++;
    const data = new Uint8Array(this.block);
    for (const b of mix(this.stream, seq, this.blocks)) {
      const part = this.message.subarray(b * this.block, (b + 1) * this.block);
      for (let i = 0; i < part.length; i++) data[i]! ^= part[i]!;
    }
    return encodeFrame({
      stream: this.stream,
      seq,
      length: this.message.length,
      block: this.block,
      crc: this.crc,
      data,
    });
  }
}

function randomStream(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0]!;
}

// ----- decoder ---------------------------------------------------------------

export interface QrProgress {
  /** Independent frames in so far, and how many are needed. */
  known: number;
  blocks: number;
  /** All blocks are in and check out: call payload(). */
  complete: boolean;
}

/** What add() made of a scanned code. */
export type QrAdded = "notOurs" | "damaged" | "repeat" | "used";

interface Row {
  bits: Uint32Array;
  data: Uint8Array;
}

const hasBit = (r: Row, b: number) =>
  ((r.bits[b >>> 5]! >>> (b & 31)) & 1) === 1;

function xorRow(r: Row, o: Row) {
  for (let i = 0; i < r.bits.length; i++) r.bits[i]! ^= o.bits[i]!;
  for (let i = 0; i < r.data.length; i++) r.data[i]! ^= o.data[i]!;
}

/**
 * Rebuilds a payload from scanned codes in any order, by Gaussian
 * elimination over GF(2), keeping rows fully reduced: rows[p], when
 * present, is the only row with block p in it. A code from another stream,
 * as when the sender starts over, starts the decoder over too.
 */
export class QrDecoder {
  private stream = 0;
  private started = false;
  private length = 0;
  private block = 0;
  private crc = 0;
  private rows: (Row | undefined)[] = [];
  private rank = 0;
  private seen = new Set<number>();
  private message: Uint8Array | undefined;

  /** @param maxPayload largest payload accepted, once inflated */
  constructor(private readonly maxPayload: number) {}

  get progress(): QrProgress {
    return {
      known: this.rank,
      blocks: this.rows.length,
      complete: this.message !== undefined,
    };
  }

  private reset(f?: Frame) {
    this.started = f !== undefined;
    this.stream = f?.stream ?? 0;
    this.length = f?.length ?? 0;
    this.block = f?.block ?? 0;
    this.crc = f?.crc ?? 0;
    this.rows = f ? new Array(blockCount(f)).fill(undefined) : [];
    this.rank = 0;
    this.seen = new Set();
    this.message = undefined;
  }

  /** Takes the text of one scanned code. */
  add(text: string): QrAdded {
    if (this.message) return "repeat";
    const f = parseFrame(text);
    if (typeof f === "string") return f;
    if (!this.started || f.stream !== this.stream) this.reset(f);
    else if (
      f.length !== this.length ||
      f.block !== this.block ||
      f.crc !== this.crc
    )
      return "damaged";
    if (this.seen.has(f.seq)) return "repeat";
    this.seen.add(f.seq);

    const k = this.rows.length;
    const v: Row = { bits: new Uint32Array(Math.ceil(k / 32)), data: f.data };
    for (const b of mix(f.stream, f.seq, k)) v.bits[b >>> 5]! |= 1 << (b & 31);
    this.rows.forEach((r, p) => {
      if (r && hasBit(v, p)) xorRow(v, r);
    });
    let pivot = -1;
    for (let i = 0; i < v.bits.length; i++) {
      const w = v.bits[i]!;
      if (w !== 0) {
        pivot = i * 32 + (31 - Math.clz32(w & -w));
        break;
      }
    }
    if (pivot < 0) return "repeat";
    for (const r of this.rows) if (r && hasBit(r, pivot)) xorRow(r, v);
    this.rows[pivot] = v;
    this.rank++;
    if (this.rank === k && !this.finish()) return "damaged";
    return "used";
  }

  /** Joins the blocks; false, having started over, if they do not check out. */
  private finish(): boolean {
    const message = new Uint8Array(this.rows.length * this.block);
    this.rows.forEach((r, i) => message.set(r!.data, i * this.block));
    const cut = message.slice(0, this.length);
    if (crc32(cut) !== this.crc) {
      this.reset();
      return false;
    }
    this.message = cut;
    return true;
  }

  /**
   * The payload, once progress says complete. Throws, and starts over, if
   * it does not inflate within the limit.
   */
  async payload(): Promise<Uint8Array> {
    if (!this.message) throw new Error("The QR codes are not all in yet.");
    const out = await inflate(this.message, this.maxPayload);
    if (!out) {
      this.reset();
      throw new Error(
        "The QR codes did not hold a Lute Airgap file. Scan again."
      );
    }
    return out;
  }
}
