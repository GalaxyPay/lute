// The files exchanged with a Lute Airgap stick, specified in
// technical/file-format.md of the lute-airgap repository.
//
// The signer there is written in Go and has its own reader and writer. The
// fixtures in tests/fixtures/airgap hold the two together: change the format
// on both sides and regenerate them. This module imports nothing but algosdk
// and touches neither Node nor the DOM.
import {
  base64ToBytes,
  bytesToBase64,
  decodeSignedTransaction,
  decodeUnsignedTransaction,
  isValidAddress,
  type SignedTransaction,
  type Transaction,
} from "algosdk";

export const UNSIGNED_FORMAT = "lute-airgap/unsigned";
export const SIGNED_FORMAT = "lute-airgap/signed";
export const ACCOUNTS_FORMAT = "lute-airgap/accounts";
export const FORMAT_VERSION = 1;

/** Folder on the transfer stick that both sides read and write. */
export const TRANSFER_DIR = "lute-airgap";
export const UNSIGNED_SUFFIX = ".unsigned.json";
export const SIGNED_SUFFIX = ".signed.json";
export const ACCOUNTS_FILE = "accounts.json";

export const MAX_FILE_BYTES = 4 * 1024 * 1024;
export const MAX_TXNS = 256;

export type AirgapKeyType = "falcon25" | "algo25";

/**
 * What the online wallet says about an asset. The signer cannot check any of
 * it, so it only ever shows these next to the raw on-chain values.
 */
export interface AssetHint {
  name?: string;
  unit?: string;
  decimals: number;
}

export interface UnsignedItem {
  /** Base64 canonical msgpack of the unsigned transaction. */
  txn: string;
  /**
   * Address whose key must sign: the sender, or its auth address when
   * rekeyed. Null for a transaction included only so its group can be
   * reviewed in full.
   */
  signer: string | null;
}

export interface UnsignedFile {
  format: typeof UNSIGNED_FORMAT;
  v: typeof FORMAT_VERSION;
  /** Ties the signed file back to this request. */
  id: string;
  created?: string;
  /** Who built the request, e.g. "Lute 2.2.0". Shown, never trusted. */
  origin?: string;
  txns: UnsignedItem[];
  /** Keyed by asset id. */
  assets?: Record<string, AssetHint>;
}

export interface SignedFile {
  format: typeof SIGNED_FORMAT;
  v: typeof FORMAT_VERSION;
  id: string;
  /**
   * One entry per transaction of the request, in order: base64 canonical
   * msgpack of the SignedTransaction, or null where nothing was signed.
   */
  stxns: (string | null)[];
}

export interface AirgapAccount {
  addr: string;
  type: AirgapKeyType;
  name?: string;
  /** Base64 Falcon-1024 public key; present for falcon25. */
  falconPk?: string;
}

export interface AccountsFile {
  format: typeof ACCOUNTS_FORMAT;
  v: typeof FORMAT_VERSION;
  accounts: AirgapAccount[];
}

export class FormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FormatError";
  }
}

const ID_RE = /^[A-Za-z0-9_-]{4,64}$/;
const ID_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

/** `random` must be a CSPRNG: crypto.getRandomValues on either side. */
export function newRequestId(random: (bytes: Uint8Array) => Uint8Array) {
  const bytes = random(new Uint8Array(10));
  let id = "";
  for (const b of bytes) id += ID_ALPHABET[b % ID_ALPHABET.length];
  return id;
}

export function unsignedFileName(id: string) {
  return `lute-${id}${UNSIGNED_SUFFIX}`;
}

export function signedFileName(id: string) {
  return `lute-${id}${SIGNED_SUFFIX}`;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseJson(text: string, what: string) {
  if (text.length > MAX_FILE_BYTES) throw new FormatError(`${what} is too big`);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new FormatError(`${what} is not valid JSON`);
  }
  if (!isObject(data)) throw new FormatError(`${what} is not a JSON object`);
  return data;
}

function checkHeader(
  data: Record<string, unknown>,
  format: string,
  what: string
) {
  if (data.format !== format)
    throw new FormatError(`Not ${what} (format is ${String(data.format)})`);
  if (data.v !== FORMAT_VERSION)
    throw new FormatError(
      `Unsupported ${what} version ${String(data.v)}; this software reads version ${FORMAT_VERSION}`
    );
}

function checkId(id: unknown): string {
  if (typeof id !== "string" || !ID_RE.test(id))
    throw new FormatError("Missing or malformed request id");
  return id;
}

function optionalString(v: unknown, field: string, max: number) {
  if (v === undefined) return undefined;
  if (typeof v !== "string" || v.length > max)
    throw new FormatError(`Malformed ${field}`);
  return v;
}

function b64(v: unknown, field: string): Uint8Array {
  if (typeof v !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(v))
    throw new FormatError(`${field} is not base64`);
  try {
    return base64ToBytes(v);
  } catch {
    throw new FormatError(`${field} is not base64`);
  }
}

export interface DecodedItem {
  txn: Transaction;
  /** The exact bytes from the file; signed output must carry these back. */
  bytes: Uint8Array;
  signer: string | null;
}

export interface DecodedUnsigned {
  file: UnsignedFile;
  items: DecodedItem[];
}

/** Validates everything, so callers never see a half-formed request. */
export function parseUnsignedFile(text: string): DecodedUnsigned {
  const data = parseJson(text, "Request file");
  checkHeader(data, UNSIGNED_FORMAT, "an unsigned transaction file");
  const id = checkId(data.id);
  if (!Array.isArray(data.txns) || data.txns.length === 0)
    throw new FormatError("Request has no transactions");
  if (data.txns.length > MAX_TXNS)
    throw new FormatError(`Request has more than ${MAX_TXNS} transactions`);

  const txns: UnsignedItem[] = [];
  const items: DecodedItem[] = [];
  data.txns.forEach((raw: unknown, i: number) => {
    const n = i + 1;
    if (!isObject(raw)) throw new FormatError(`Transaction ${n} is malformed`);
    const bytes = b64(raw.txn, `Transaction ${n}`);
    let txn: Transaction;
    try {
      txn = decodeUnsignedTransaction(bytes);
    } catch (err) {
      throw new FormatError(
        `Transaction ${n} cannot be decoded: ${(err as Error).message}`
      );
    }
    // A non-canonical encoding would be signed as its canonical form, and
    // the wallet's byte comparison would then reject the result.
    if (!sameBytes(txn.toByte(), bytes))
      throw new FormatError(`Transaction ${n} is not canonically encoded`);
    let signer: string | null;
    if (raw.signer === null || raw.signer === undefined) signer = null;
    else if (typeof raw.signer === "string" && isValidAddress(raw.signer))
      signer = raw.signer;
    else throw new FormatError(`Transaction ${n} has an invalid signer`);
    txns.push({ txn: raw.txn as string, signer });
    items.push({ txn, bytes, signer });
  });

  let assets: Record<string, AssetHint> | undefined;
  if (data.assets !== undefined) {
    if (!isObject(data.assets)) throw new FormatError("Malformed asset hints");
    assets = {};
    for (const [key, raw] of Object.entries(data.assets)) {
      if (!/^\d{1,20}$/.test(key) || !isObject(raw))
        throw new FormatError("Malformed asset hints");
      const decimals = raw.decimals;
      if (
        typeof decimals !== "number" ||
        !Number.isInteger(decimals) ||
        decimals < 0 ||
        decimals > 19
      )
        throw new FormatError(`Asset ${key} has invalid decimals`);
      assets[key] = {
        decimals,
        name: optionalString(raw.name, "asset name", 64),
        unit: optionalString(raw.unit, "asset unit", 16),
      };
    }
  }

  const file: UnsignedFile = {
    format: UNSIGNED_FORMAT,
    v: FORMAT_VERSION,
    id,
    created: optionalString(data.created, "created", 64),
    origin: optionalString(data.origin, "origin", 128),
    txns,
    assets,
  };
  return { file, items };
}

export function buildUnsignedFile(
  id: string,
  items: { txn: Transaction; signer: string | null }[],
  extra: Pick<UnsignedFile, "origin" | "assets" | "created"> = {}
): UnsignedFile {
  return {
    format: UNSIGNED_FORMAT,
    v: FORMAT_VERSION,
    id: checkId(id),
    ...extra,
    txns: items.map((i) => ({
      txn: bytesToBase64(i.txn.toByte()),
      signer: i.signer,
    })),
  };
}

export function buildSignedFile(
  id: string,
  stxns: (Uint8Array | null)[]
): SignedFile {
  return {
    format: SIGNED_FORMAT,
    v: FORMAT_VERSION,
    id: checkId(id),
    stxns: stxns.map((s) => (s ? bytesToBase64(s) : null)),
  };
}

export interface DecodedSigned {
  file: SignedFile;
  stxns: ({ blob: Uint8Array; stxn: SignedTransaction } | null)[];
}

export function parseSignedFile(text: string): DecodedSigned {
  const data = parseJson(text, "Signed file");
  checkHeader(data, SIGNED_FORMAT, "a signed transaction file");
  const id = checkId(data.id);
  if (!Array.isArray(data.stxns))
    throw new FormatError("Signed file has no transaction list");
  if (data.stxns.length > MAX_TXNS)
    throw new FormatError(`Signed file has more than ${MAX_TXNS} transactions`);
  const raw: (string | null)[] = [];
  const stxns = data.stxns.map((s: unknown, i: number) => {
    if (s === null) {
      raw.push(null);
      return null;
    }
    const blob = b64(s, `Signed transaction ${i + 1}`);
    raw.push(s as string);
    try {
      return { blob, stxn: decodeSignedTransaction(blob) };
    } catch (err) {
      throw new FormatError(
        `Signed transaction ${i + 1} cannot be decoded: ${(err as Error).message}`
      );
    }
  });
  return {
    file: { format: SIGNED_FORMAT, v: FORMAT_VERSION, id, stxns: raw },
    stxns,
  };
}

/**
 * The wallet's check that a signed file answers the request it made: same
 * id, same length, and every signed transaction byte-identical to the one
 * sent out. Returns the blobs for the indexes that had a signer.
 *
 * It does not verify signatures; the network does, and a bad one can only
 * be rejected, never accepted for a different transaction.
 */
export function matchSignedToRequest(
  request: UnsignedFile,
  signed: DecodedSigned
): (Uint8Array | null)[] {
  if (signed.file.id !== request.id)
    throw new FormatError(
      "This signed file answers a different request. Pick the file whose name matches the one you downloaded."
    );
  if (signed.stxns.length !== request.txns.length)
    throw new FormatError("Signed file does not match the request");
  return request.txns.map((item, i) => {
    const entry = signed.stxns[i];
    if (!item.signer) return null;
    if (!entry)
      throw new FormatError(
        `Transaction ${i + 1} was not signed. The airgapped device may not hold the key for ${item.signer}.`
      );
    if (!sameBytes(entry.stxn.txn.toByte(), base64ToBytes(item.txn)))
      throw new FormatError(
        `Signed transaction ${i + 1} is not the transaction that was requested`
      );
    const { sig, pqsig, msig, lsig } = entry.stxn;
    if (!sig && !pqsig && !msig && !lsig)
      throw new FormatError(`Transaction ${i + 1} carries no signature`);
    return entry.blob;
  });
}

export function buildAccountsFile(accounts: AirgapAccount[]): AccountsFile {
  return { format: ACCOUNTS_FORMAT, v: FORMAT_VERSION, accounts };
}

export function parseAccountsFile(text: string): AccountsFile {
  const data = parseJson(text, "Accounts file");
  checkHeader(data, ACCOUNTS_FORMAT, "a Lute Airgap accounts file");
  if (!Array.isArray(data.accounts) || data.accounts.length > 1024)
    throw new FormatError("Accounts file has no account list");
  const accounts = data.accounts.map((raw: unknown, i: number) => {
    const n = i + 1;
    if (!isObject(raw)) throw new FormatError(`Account ${n} is malformed`);
    if (typeof raw.addr !== "string" || !isValidAddress(raw.addr))
      throw new FormatError(`Account ${n} has an invalid address`);
    if (raw.type !== "falcon25" && raw.type !== "algo25")
      throw new FormatError(`Account ${n} has an unknown key type`);
    const acct: AirgapAccount = { addr: raw.addr, type: raw.type };
    const name = optionalString(raw.name, "account name", 64);
    if (name) acct.name = name;
    if (raw.type === "falcon25") {
      b64(raw.falconPk, `Account ${n} public key`);
      acct.falconPk = raw.falconPk as string;
    }
    return acct;
  });
  return { format: ACCOUNTS_FORMAT, v: FORMAT_VERSION, accounts };
}

export function sameBytes(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function serialize(file: UnsignedFile | SignedFile | AccountsFile) {
  return JSON.stringify(file, null, 2) + "\n";
}
