import type { modelsv2, Transaction } from "algosdk";
import type { ScopeType } from "@/classes/LuteData";

export interface SnackBar {
  text: string;
  color: string;
  timeout: number;
  display: boolean;
}

export type Address = string;
export type Base64 = string;
export type TxHash = string;

interface Txn {
  sender: Address;
  fee: number;
  firstRound: number;
  lastRound: number;
  genesisID: string;
  genesisHash: Base64;
  note?: Uint8Array | Base64;
  reKeyTo?: Address;
  group?: Uint8Array | Base64;
  flatFee: boolean;
}

interface ConfigTxn extends Txn {
  type: "acfg";
  assetManager?: Address;
  assetReserve?: Address;
  assetFreeze?: Address;
  assetClawback?: Address;
}

interface TransferTxn extends Txn {
  receiver: Address;
  amount: number;
  closeRemainderTo?: Address;
}

export interface PaymentTxn extends TransferTxn {
  type: "pay";
}

export interface AssetTxn extends TransferTxn {
  type: "axfer";
  assetRevocationTarget?: Address;
  assetIndex: number;
}

export interface AssetConfigTxn extends ConfigTxn {
  assetIndex: number;
}

export interface AssetCreateTxn extends ConfigTxn {
  assetTotal?: number;
  assetDecimals?: number;
  assetDefaultFrozen?: boolean;
  assetName?: string;
  assetUnitName?: string;
  assetURL?: string;
  assetMetadataHash?: Uint8Array | Base64;
}

export interface DestroyAssetTxn extends ConfigTxn {
  assetIndex: number;
}

export interface FreezeAssetTxn extends Txn {
  type: "afrz";
  assetIndex: number;
  freezeAccount: Address;
  freezeState: boolean;
}

export interface KeyRegTxn extends Txn {
  type: "keyreg";
  voteKey?: Base64;
  selectionKey?: Base64;
  stateProofKey?: Base64;
  voteFirst?: number;
  voteLast?: number;
  voteKeyDilution?: number;
  nonParticipation?: boolean;
}

export enum OnApplicationComplete {
  NoOpOC = 0,
  OptInOC = 1,
  CloseOutOC = 2,
  ClearStateOC = 3,
  UpdateApplicationOC = 4,
  DeleteApplicationOC = 5,
}

export interface ApplicationTxn extends Txn {
  type: "appl";
  appArgs?: Uint8Array[] | Base64[];
  appAccounts?: Address[];
  appForeignApps?: number[];
  appForeignAssets?: number[];
}

export interface CreateApplTxn extends ApplicationTxn {
  appApprovalProgram: Uint8Array | Base64;
  appClearProgram: Uint8Array | Base64;
  appLocalInts: number;
  appLocalByteSlices: number;
  appGlobalInts: number;
  appGlobalByteSlices: number;
  appOnComplete?: OnApplicationComplete; // Default value is 0
  extraPages?: number;
}

export interface CallApplTxn extends ApplicationTxn {
  appIndex: number;
  appOnComplete: OnApplicationComplete.NoOpOC;
}

export interface OptInApplTxn extends ApplicationTxn {
  appIndex: number;
  appOnComplete: OnApplicationComplete.OptInOC;
}

export interface CloseOutApplTxn extends ApplicationTxn {
  appIndex: number;
  appOnComplete: OnApplicationComplete.CloseOutOC;
}

export interface ClearApplTxn extends ApplicationTxn {
  appIndex: number;
  appOnComplete: OnApplicationComplete.ClearStateOC;
}
export interface UpdateApplTxn extends ApplicationTxn {
  appIndex: number;
  appOnComplete: OnApplicationComplete.UpdateApplicationOC;
  appApprovalProgram: Uint8Array | Base64;
  appClearProgram: Uint8Array | Base64;
}

export interface DeleteApplTxn extends ApplicationTxn {
  appIndex: number;
  appOnComplete: OnApplicationComplete.DeleteApplicationOC;
}

export type ApplTxn =
  | CreateApplTxn
  | CallApplTxn
  | OptInApplTxn
  | CloseOutApplTxn
  | ClearApplTxn
  | UpdateApplTxn;

export type EncodedTransaction = Base64 | Uint8Array;

export type AlgorandTxn =
  | PaymentTxn
  | AssetTxn
  | AssetConfigTxn
  | AssetCreateTxn
  | DestroyAssetTxn
  | FreezeAssetTxn
  | KeyRegTxn
  | ApplTxn;

export type TxnStr = Base64;
export type SignedTxnStr = Base64;

export interface MultisigMetadata {
  // Multisig version
  version: number;

  // Multisig threshold value
  threshold: number;

  // Multisig Cosigners
  addrs: Address[];
}

export interface WalletTransaction {
  // Base64 encoding of the canonical msgpack encoding of a Transaction
  txn: TxnStr;

  // Optional authorized address used to sign the transaction when the account is rekeyed
  authAddr?: Address;

  // [Not Supported] Multisig metadata used to sign the transaction
  msig?: MultisigMetadata;

  // Optional list of addresses that must sign the transactions
  signers?: Address[];

  // Optional base64 encoding of the canonical msgpack encoding of a  SignedTxn corresponding to txn, when signers=[]
  stxn?: SignedTxnStr;

  // [Not Supported] Optional message explaining the reason of the transaction
  message?: string;

  // [Not Supported] Optional message explaining the reason of this group of transaction.
  // Field only allowed in the first transaction of a group
  groupMessage?: string;
}

export interface SignTxnsOpts {
  // [Not Supported] Optional message explaining the reason of the group of transactions
  message?: string;
}

export interface SignTxnsError extends Error {
  code: number;
  data?: any;
}

export interface SignedTx {
  // Transaction hash
  txID: TxHash;
  // Signed transaction
  blob: Uint8Array;
}

export interface AccountHD extends modelsv2.Account {
  sibling?: string;
  addrIdx?: number;
}

export interface LuteAccount {
  // 2 from Lute 2.0; absent on 1.x records until the IndexedDB v4 upgrade stamps them.
  v?: number;
  addr: Address;
  name?: string;
  slot?: number;
  appId?: bigint;
  network?: string;
  seedId?: number;
  xpub?: string;
  idxs?: number[];
  /**
   * Base64. Stored like xpub so dapps get the empty signature without an unlock.
   * Missing on older accounts until the seed next signs.
   */
  falconPk?: string;
  /**
   * Set when the key lives on a Lute Airgap stick: Lute holds no secret and
   * signs by exchanging files. Names the key type on the stick: xhd is an
   * Ed25519 HD-wallet key and signs exactly as algo25 does.
   */
  airgap?: "falcon25" | "algo25" | "xhd";
  /**
   * For an xhd Airgap account, where its key lies under the device's phrase:
   * m/44'/283'/account'/0/index. Shown to the user only. Deliberately not
   * slot/seedId/xpub/idxs, which make Lute sign with a Ledger or its own seed.
   */
  airgapPath?: { account: number; index: number };
}

/**
 * Where an account's signing secret lives. Derived on every cache load, never
 * persisted, so it cannot drift from the stores.
 * - none: watch, multisig, or a missing seed record
 * - keystore-opaque: one-way 1.x material; mnemonic must be re-entered to export
 * - legacy-seed: 1.x seed that did not decrypt under the wallet password
 * - legacy-key: 1.x non-extractable Algo25 CryptoKey
 * - airgap: on a Lute Airgap stick; signed by file exchange
 */
export type SecretStatus =
  | "none"
  | "ledger"
  | "airgap"
  | "passkey"
  | "keystore"
  | "keystore-opaque"
  | "legacy-seed"
  | "legacy-key";

export interface AccountInfo extends LuteAccount {
  title: string;
  isHot: boolean;
  isFalcon25: boolean;
  canSign: boolean;
  secret: SecretStatus;
  subType?: "rekey" | "hd";
  info?: AccountHD;
  globalIdx: number;
  ns?: NsRecord;
}

export interface NsRecord {
  appID?: number;
  name: string;
  timeExpires?: string;
}

export interface NsObject {
  [key: string]: NsRecord;
}

export interface NsLookup {
  title: string;
  value: string;
}

export interface AccountSubs extends modelsv2.Account {
  subs?: Address[];
  xpub?: string;
}

export interface Arc55App {
  info: modelsv2.Application;
  acct: modelsv2.Account;
  addrs: Address[];
  groups: MsigGroup[];
  [key: string]: any;
}

export interface MsigGroup {
  nonce: bigint;
  txns: Transaction[];
  stxns: (string | null)[];
  sigs: MemberSigs[];
}

export interface MemberSigs {
  addr: Address;
  sigs: Base64[];
}

export interface LuteMsig {
  app: Arc55App;
  signerAddr: Address;
  bypass: boolean;
}

interface Client {
  url: string;
  port: string;
  token: string;
}

export interface Network {
  name: string;
  algod: Client;
  indexer?: Client;
  kmd?: Client;
  fallback?: {
    algod: Client;
    indexer: Client;
  };
  genesisID: string;
  genesisHash?: string;
  explorer: string;
  nfdUrl?: string;
  envoiUrl?: string;
  inboxRouter?: number;
  lutier?: { app: number; asset: number };
}

export interface TinyAsset {
  id: string;
  name: string;
  unit_name: string;
  decimals: number;
  url: string;
  total_amount: string;
  logo: {
    png: string;
    svg: string;
  };
  deleted: boolean;
}

export interface PasswordVerifier {
  salt: string;
  hash: string;
  iterations?: number;
  kdf?: string;
}

export interface SeedData {
  id: number;
  data?: ArrayBuffer;
  iv?: Uint8Array;
  salt?: Uint8Array;
  iterations?: number;
  kdf?: string;
  credentialId?: string;
}

export interface FalconSeedData extends Omit<SeedData, "id" | "credentialId"> {
  id: string;
}

export type AnySeedData = SeedData | FalconSeedData;

export interface SeedRow {
  id: number;
  credentialId?: string;
  exportable?: boolean;
  // @legacy-read A 1.x seed still under its own password.
  legacy?: SeedData;
}

export type KeystoreKind = "bip39" | "algo25" | "falcon25";

/**
 * Keystore record plaintext:
 * - entropy (bip39): mnemonic entropy ‖ 64-byte seed
 * - seed (bip39): 64-byte seed only, from 1.x
 * - seed (algo25): 32-byte ed25519 seed
 * - seed (falcon25): 32-byte 25-word seed ‖ 32-byte falcon key seed
 * - hash (falcon25): 32-byte falcon key seed only, from 1.x
 */
export type KeystoreForm = "entropy" | "seed" | "hash";

export interface KeystoreRecord {
  id: string;
  kind: KeystoreKind;
  form: KeystoreForm;
  iv: Uint8Array;
  data: ArrayBuffer;
}

export type KeystoreMeta = Pick<KeystoreRecord, "id" | "kind" | "form">;

/**
 * An Airgap request Lute started itself, kept so it can be finished from
 * the signed file after the window that started it is gone. Nothing in it
 * is secret: it is the file Lute gave the device.
 */
export interface StoredAirgapRequest {
  id: string;
  /** The request file's text, exactly as it went out. */
  text: string;
  /** ISO time it was made. */
  created: string;
  /** The group's earliest last valid round; past it nothing can be sent. */
  lastValid: bigint;
  /** The network Lute was on, by name, to send it there. */
  network: string;
  /**
   * The signed group, once the device's file has come back and been
   * checked, so a send that failed can be tried again without the file.
   */
  signed?: Uint8Array[];
}

interface KeystoreHeaderBase {
  v: 2;
  // Master key identity: survives a password change, replaced on a mode switch.
  id: string;
  // Bumped on every header write so a stale writer can be detected.
  gen: number;
}

export interface PasswordKeystoreHeader extends KeystoreHeaderBase {
  mode: "password";
  kdf: string;
  iterations: number;
  salt: Uint8Array;
  wrapIv: Uint8Array;
  wrappedMk: ArrayBuffer;
}

export interface DeviceKeystoreHeader extends KeystoreHeaderBase {
  mode: "device";
  mk: CryptoKey;
}

export type KeystoreHeader = PasswordKeystoreHeader | DeviceKeystoreHeader;

export type KeystoreMode = KeystoreHeader["mode"];

/** `id` is the keystore header id the key belongs to. */
export interface MasterKey {
  key: CryptoKey;
  id: string;
}

export interface MsgpackHD {
  hd: {
    sibling?: string;
    addrIdx?: number;
  };
  ai: string;
}

export interface Siwa {
  domain: string;
  account_address: string;
  uri: string;
  version: string;
  statement?: string;
  nonce?: string;
  "issued-at"?: string;
  "expiration-time"?: string;
  "not-before"?: string;
  "request-id"?: string;
  chain_id: string;
  resources?: string[];
  type: "ed25519" | "falcon-1024-det";
}

export interface StdSignData {
  data: string;
  signer: Uint8Array;
  domain: string;
  authenticatorData: Uint8Array;
  requestId?: string;
  hdPath?: string;
  scheme?: string;
}

export interface StdSignMetadata {
  scope: ScopeType;
  encoding: string;
}

export interface StdSignDataResponse extends StdSignData {
  signature: Uint8Array;
}

export interface SignDataSafe extends Omit<
  StdSignData,
  "signer" | "authenticatorData"
> {
  signer: string;
  authenticatorData: string;
}

export interface SignDataResponseSafe extends Omit<
  StdSignDataResponse,
  "signer" | "authenticatorData" | "signature"
> {
  signer: string;
  authenticatorData: string;
  signature: string;
}

/** Exposed by KeystoreUnlock through its template ref. */
export interface Unlocker {
  /**
   * `fresh` ignores the session unlock and always prompts. Rejects with
   * UserCancelled when the prompt is closed.
   */
  ensureMk(opts?: { fresh?: boolean }): Promise<MasterKey>;
  /** Close an open prompt as if the user had. */
  cancel(): void;
}
