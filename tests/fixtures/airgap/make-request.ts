// Regenerates request.unsigned.json, the request the Lute Airgap signer's
// interop test signs (signer/internal/interop in the lute-airgap repository).
// Run with: pnpm exec esno tests/fixtures/airgap/make-request.ts
//
// After changing it, copy the file to the signer's testdata, regenerate its
// golden output there, and copy request.signed.json and accounts.json back.
import { buildUnsignedFile, serialize } from "../../../src/utils/airgapFormat";
import {
  assignGroupID,
  makeAssetTransferTxnWithSuggestedParamsFromObject,
  makePaymentTxnWithSuggestedParamsFromObject,
} from "algosdk";
import { writeFileSync } from "node:fs";
import { ED25519, FALCON } from "./addresses";

const OTHER = "7ZUECA7HFLZTXENRV24SHLU4AVPUTMTTDUFUBNBD64C73F3UHRTHAIOF6Q";

const suggestedParams = {
  fee: 1000,
  minFee: 1000,
  flatFee: true,
  firstValid: 1000,
  lastValid: 2000,
  genesisID: "testnet-v1.0",
  genesisHash: Uint8Array.fromBase64(
    "SGO1GKSzyE7IEPItTxCByw9x8FmnrCDexi9/cOUJOiI="
  ),
};

const group = assignGroupID([
  makePaymentTxnWithSuggestedParamsFromObject({
    sender: FALCON,
    receiver: OTHER,
    amount: 2_500_000,
    note: new TextEncoder().encode("interop"),
    suggestedParams,
  }),
  makeAssetTransferTxnWithSuggestedParamsFromObject({
    sender: ED25519,
    receiver: OTHER,
    assetIndex: 10458941,
    amount: 12_500_000,
    suggestedParams,
  }),
  // Sent by an account rekeyed to the Falcon key.
  makePaymentTxnWithSuggestedParamsFromObject({
    sender: OTHER,
    receiver: FALCON,
    amount: 1,
    suggestedParams,
  }),
  // Context only: someone else signs it.
  makePaymentTxnWithSuggestedParamsFromObject({
    sender: OTHER,
    receiver: ED25519,
    amount: 2,
    suggestedParams,
  }),
]);

const file = buildUnsignedFile(
  "interop0001",
  [
    { txn: group[0]!, signer: FALCON },
    { txn: group[1]!, signer: ED25519 },
    { txn: group[2]!, signer: FALCON },
    { txn: group[3]!, signer: null },
  ],
  {
    origin: "Lute interop fixture",
    assets: { "10458941": { name: "USDC", unit: "USDC", decimals: 6 } },
  }
);

writeFileSync(
  new URL("./request.unsigned.json", import.meta.url),
  serialize(file)
);
