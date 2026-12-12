/** ******************************************************************************
 *  (c) 2018 - 2024 Zondax AG
 *
 *  Licensed under the Apache License, Version 2.0 (the "License");
 *  you may not use this file except in compliance with the License.
 *  You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 *
 *  Unless required by applicable law or agreed to in writing, software
 *  distributed under the License is distributed on an "AS IS" BASIS,
 *  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 *  See the License for the specific language governing permissions and
 *  limitations under the License.
 ******************************************************************************* */
/**
 * The client for Ledger's Algorand app: the APDUs Lute sends it and what it
 * makes of the answers. Adapted from ledger-algorand-js 0.1.0
 * (github.com/acfunk/ledger-algorand-js, a fork of Zondax's library, whose
 * notice this file keeps), cut down to the three calls Lute makes. The APDUs,
 * status words and error messages are unchanged: tests/ledgerApp.test.ts
 * pins them.
 *
 * Failures are ResponseErrors, whose message describes the status word.
 * Callers match on it: signers.ts reads "rejected" as the user refusing.
 */
import type { LedgerTransport } from "@/services/LedgerTransport";
import type { StdSignData, StdSignMetadata } from "@/types";

const CLA = 0x80;
const INS = { GET_ADDRESS: 0x04, SIGN_MSGPACK: 0x08, SIGN_ARBITRARY: 0x10 };
const CHUNK_SIZE = 250;
const PUBKEY_LENGTH = 32;
const DEFAULT_SIGN_DATA_PATH = "m/44'/283'/0'/0/0";
const HARDENED = 0x80000000;

const OK = 0x9000;
const DATA_IS_INVALID = 0x6984;
const BAD_KEY_HANDLE = 0x6a80;
const EMPTY_BUFFER = 0x6982;
const UNKNOWN_ERROR = 0x6f00;
const UNKNOWN_TRANSPORT_ERROR = 0xffff;
const GENERIC_ERROR = 0xffffffff;

/** Status words a signing chunk may answer without the transport failing. */
const SIGN_STATUS_LIST = [OK, DATA_IS_INVALID, BAD_KEY_HANDLE];

type Descriptions = Partial<Record<number, string>>;

/** Status words common to Ledger apps. */
const STATUS: Descriptions = {
  0x0001: "U2F: Unknown",
  0x0002: "U2F: Bad request",
  0x0003: "U2F: Configuration unsupported",
  0x0004: "U2F: Device Ineligible",
  0x0005: "U2F: Timeout",
  0x000e: "Timeout",
  0x5102: "Not Enough Space",
  0x5501: "User Refused on Device",
  0x5515: "Device Locked",
  0x6300: "GP Authentication Failed",
  0x63c0: "PIN Remaining Attempts",
  0x6400: "Execution Error",
  0x6611: "Device Not Onboarded (Secondary)",
  0x662e: "Custom Image Empty",
  0x662f: "Custom Image Bootloader Error",
  0x6700: "Wrong Length",
  0x6800: "Missing Critical Parameter",
  0x6802: "Error deriving keys",
  0x6981: "Command Incompatible with File Structure",
  0x6982: "Empty Buffer",
  0x6983: "Output buffer too small",
  0x6984: "Data is invalid",
  0x6985: "Conditions of Use Not Satisfied",
  0x6986: "Transaction rejected",
  0x6a80: "Bad key handle",
  0x6a84: "Not Enough Memory Space",
  0x6a88: "Referenced Data Not Found",
  0x6a89: "File Already Exists",
  0x6b00: "Invalid P1/P2",
  0x6d00: "Instruction not supported",
  0x6d02: "Unknown APDU",
  0x6d07: "Device Not Onboarded",
  0x6e00: "CLA Not Supported",
  0x6e01: "App does not seem to be open",
  0x6f00: "Unknown error",
  0x6f01: "Sign/verify error",
  0x6f42: "Licensing Error",
  0x6faa: "Device Halted",
  0x9000: "No errors",
  0x9001: "Device is busy",
  0x9240: "Memory Problem",
  0x9400: "No EF Selected",
  0x9402: "Invalid Offset",
  0x9404: "File Not Found",
  0x9408: "Inconsistent File",
  0x9484: "Algorithm Not Supported",
  0x9485: "Invalid KCV",
  0x9802: "Code Not Initialized",
  0x9804: "Access Condition Not Fulfilled",
  0x9808: "Contradiction with Secret Code Status",
  0x9810: "Contradiction Invalidation",
  0x9840: "Code Blocked",
  0x9850: "Maximum Value Reached",
  0xffff: "Unknown transport error",
  0xffffffff: "Generic Error",
};

/** The Algorand app's own status words, from its sign-data checks. */
const APP_STATUS: Descriptions = {
  0x6988: "Invalid Scope",
  0x6989: "Failed decoding",
  0x698a: "Invalid Signer",
  0x698b: "Missing Domain",
  0x698c: "Missing Authentication Data",
  0x698d: "Bad JSON",
  0x698e: "Failed Domain Auth",
  0x698f: "Failed HD Path",
};

/** Describes a status word: the common descriptions first, then `app`'s. */
export function describeStatus(code: number, app?: Descriptions): string {
  return (
    STATUS[code] ??
    app?.[code] ??
    `Unknown Return Code: 0x${code.toString(16).toUpperCase()}`
  );
}

/** A failure from the device or the transport, with its status word. */
export class ResponseError extends Error {
  errorMessage: string;
  returnCode: number;

  constructor(returnCode: number, errorMessage: string) {
    super(errorMessage);
    this.errorMessage = errorMessage;
    this.returnCode = returnCode;
  }

  static fromCode(code: number, app?: Descriptions) {
    return new ResponseError(code, describeStatus(code, app));
  }
}

/**
 * The payload of a device answer whose status word is 0x9000; otherwise a
 * ResponseError, with any text the device sent added to the description.
 */
function processResponse(raw: Buffer, app?: Descriptions): Buffer {
  if (raw.length < 2) throw ResponseError.fromCode(EMPTY_BUFFER);
  const code = raw.readUInt16BE(raw.length - 2);
  const payload = raw.subarray(0, raw.length - 2);
  if (code === OK) return Buffer.from(payload);
  let message = describeStatus(code, app);
  if (payload.length > 0) {
    const text = payload.toString("utf8");
    message = text.includes(message) ? text : `${message} : ${text}`;
  }
  throw new ResponseError(code, message);
}

/**
 * Anything a call threw, as a ResponseError: a transport's status error by
 * its `statusCode`, a ResponseError as it is, anything else as an unknown
 * transport error.
 */
function toResponseError(e: unknown, app?: Descriptions): ResponseError {
  if (typeof e === "object" && e !== null && !Array.isArray(e)) {
    if (Object.hasOwn(e, "statusCode"))
      return ResponseError.fromCode(
        (e as { statusCode: number }).statusCode,
        app
      );
    if (Object.hasOwn(e, "returnCode") && Object.hasOwn(e, "errorMessage"))
      return e as ResponseError;
  }
  return ResponseError.fromCode(UNKNOWN_TRANSPORT_ERROR);
}

/**
 * A failed send as a device answer, for processResponse to describe: the
 * error's message, then its status word (`statusCode` from a transport,
 * `returnCode` from a ResponseError, else 0x6F00).
 */
function failureToResponse(e: unknown): Buffer {
  const err = e as {
    statusCode?: number;
    returnCode?: number;
    message?: string;
  } | null;
  const sw = Buffer.alloc(2);
  sw.writeUInt16BE(err?.statusCode || err?.returnCode || UNKNOWN_ERROR, 0);
  return err?.message
    ? Buffer.concat([Buffer.from(err.message, "utf8"), sw])
    : sw;
}

/** A path such as "m/44'/283'/0'/0/0" as five 4-byte little-endian children. */
function serializePath(path: string): Buffer {
  if (!path.startsWith("m/"))
    throw new ResponseError(
      GENERIC_ERROR,
      `Path should start with "m/" (e.g "m/44'/461'/5'/0/3")`
    );
  const children = path.split("/").slice(1);
  if (children.length !== 5)
    throw new ResponseError(
      GENERIC_ERROR,
      `Invalid path length. (e.g "m/44'/5757'/5'/0/3")`
    );
  const buf = Buffer.alloc(4 * children.length);
  children.forEach((child, i) => {
    const hardened = child.endsWith("'");
    const digits = hardened ? child.slice(0, -1) : child;
    const n = Number(digits);
    if (Number.isNaN(n))
      throw new ResponseError(
        GENERIC_ERROR,
        `Invalid path : ${digits} is not a number. (e.g "m/44'/461'/5'/0/3")`
      );
    if (n >= HARDENED)
      throw new ResponseError(
        GENERIC_ERROR,
        "Incorrect child value (bigger or equal to 0x80000000)"
      );
    buf.writeUInt32LE((hardened ? HARDENED : 0) + n, 4 * i);
  });
  return buf;
}

/** `data` in CHUNK_SIZE pieces. */
function chunks(data: Buffer): Buffer[] {
  const out: Buffer[] = [];
  for (let i = 0; i < data.length; i += CHUNK_SIZE)
    out.push(data.subarray(i, i + CHUNK_SIZE));
  return out;
}

function uint32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
}

/** `data` after its length in two bytes. */
function withLength(data: Buffer): Buffer {
  const length = Buffer.alloc(2);
  length.writeUInt16BE(data.length);
  return Buffer.concat([length, data]);
}

export class AlgorandApp {
  constructor(private readonly transport: LedgerTransport) {
    if (transport == null) throw new Error("Transport has not been defined");
  }

  /**
   * Sends one chunk of a signing request. A transport failure is described
   * as the device's answer would be.
   */
  private async sendChunk(
    ins: number,
    p1: number,
    p2: number,
    chunk: Buffer
  ): Promise<Buffer> {
    let answer: Buffer;
    try {
      answer = await this.transport.send(
        CLA,
        ins,
        p1,
        p2,
        chunk,
        SIGN_STATUS_LIST
      );
    } catch (e) {
      answer = failureToResponse(e);
    }
    return processResponse(answer, APP_STATUS);
  }

  /**
   * The public key and address of account `accountId`
   * (m/44'/283'/accountId'/0/0), shown on the device first if
   * `requireConfirmation`.
   */
  async getAddressAndPubKey(
    accountId = 0,
    requireConfirmation = false
  ): Promise<{ publicKey: Buffer; address: Buffer }> {
    try {
      const answer = await this.transport.send(
        CLA,
        INS.GET_ADDRESS,
        requireConfirmation ? 0x01 : 0x00,
        0,
        uint32(accountId)
      );
      const payload = processResponse(answer);
      if (payload.length < PUBKEY_LENGTH)
        throw new ResponseError(
          UNKNOWN_ERROR,
          "Attempt to read beyond buffer length"
        );
      return {
        publicKey: payload.subarray(0, PUBKEY_LENGTH),
        address: Buffer.from(payload.subarray(PUBKEY_LENGTH).toString()),
      };
    } catch (e) {
      throw toResponseError(e);
    }
  }

  /**
   * Signs `message` (a transaction's bytes, "TX" prefix included) with
   * account `accountId`, once the user approves it on the device.
   */
  async sign(
    accountId: number,
    message: string | Uint8Array
  ): Promise<{ signature: Buffer }> {
    const parts = chunks(
      Buffer.concat([uint32(accountId), Buffer.from(message)])
    );
    try {
      let answer: Buffer = Buffer.alloc(0);
      for (let i = 0; i < parts.length; i++) {
        answer = await this.sendChunk(
          INS.SIGN_MSGPACK,
          i === 0 ? 0x01 : 0x80, // first, carrying the account; more
          i < parts.length - 1 ? 0x80 : 0x00, // more to come; last
          parts[i]!
        );
      }
      return { signature: answer };
    } catch (e) {
      throw toResponseError(e);
    }
  }

  /**
   * Signs an ARC-60 request once the user approves it on the device: the
   * path first, then the signer, scope, encoding and the length-prefixed
   * data, domain, request id and authenticator data.
   */
  async signData(
    signingData: StdSignData,
    metadata: StdSignMetadata
  ): Promise<{ signature: Buffer }> {
    if (metadata.encoding !== "base64") throw new Error("Failed decoding");
    const path = serializePath(signingData.hdPath ?? DEFAULT_SIGN_DATA_PATH);
    const parts = chunks(
      Buffer.concat([
        Buffer.from(signingData.signer),
        Buffer.from([metadata.scope]),
        Buffer.from([0x01]), // base64
        withLength(Buffer.from(signingData.data, "base64")),
        withLength(Buffer.from(signingData.domain ?? "")),
        withLength(
          signingData.requestId
            ? Buffer.from(signingData.requestId, "base64")
            : Buffer.alloc(0)
        ),
        withLength(Buffer.from(signingData.authenticatorData ?? [])),
      ])
    );
    try {
      let answer = await this.sendChunk(INS.SIGN_ARBITRARY, 0x00, 0, path);
      for (let i = 0; i < parts.length; i++) {
        answer = await this.sendChunk(
          INS.SIGN_ARBITRARY,
          i < parts.length - 1 ? 0x01 : 0x02, // more; last
          0,
          parts[i]!
        );
      }
      return { signature: answer };
    } catch (e) {
      throw toResponseError(e, APP_STATUS);
    }
  }
}
