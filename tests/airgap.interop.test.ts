// The contract with the Lute Airgap signer, which is written in Go.
//
// fixtures/airgap/request.unsigned.json is produced by Lute (make-request.ts
// beside it). request.signed.json, the same request with the signatures
// added, and accounts.json are what the signer wrote for it: its own interop
// test regenerates them and fails if they drift. Here Lute reads them the
// way it would from a transfer stick.
import Airgap from "@/services/Airgap";
import { matchSignedToRequest, parseTxnsFile } from "@/utils/airgapFormat";
import {
  addressFromPQKey,
  decodeSignedTransaction,
  FALCON_1024_SCHEME,
} from "algosdk";
import { verifyCompressed } from "falcon-1024";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { ED25519, FALCON } from "./fixtures/airgap/addresses";

vi.mock("@/utils/assetInfo", () => ({ getAssetInfo: vi.fn() }));

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/airgap/${name}`, import.meta.url), "utf8");

describe("files written by the Go signer", () => {
  const request = parseTxnsFile(fixture("request.unsigned.json"));
  const signed = parseTxnsFile(fixture("request.signed.json"));

  it("answer the request Lute made", () => {
    const blobs = matchSignedToRequest(request.file, signed);
    expect(blobs.map((b) => !!b)).toEqual([true, true, true, false]);
  });

  it("keep the whole request, so it can be signed again", () => {
    const { txns, ...rest } = signed.file;
    const { txns: sent, ...header } = request.file;
    expect(rest).toEqual(header);
    expect(txns.map(({ txn, signer }) => ({ txn, signer }))).toEqual(sent);
  });

  it("carry valid Falcon signatures, with sgnr for a rekeyed sender", () => {
    for (const i of [0, 2]) {
      const stxn = decodeSignedTransaction(signed.items[i]!.signed!.blob);
      const pq = stxn.pqsig!;
      expect(
        addressFromPQKey(FALCON_1024_SCHEME, pq.pk).address.toString()
      ).toBe(FALCON);
      expect(
        verifyCompressed(pq.pk, pq.sig, request.items[i]!.txn.bytesToSign())
      ).toBe(true);
      expect(stxn.sgnr?.toString()).toBe(i === 2 ? FALCON : undefined);
    }
  });

  it("carry a valid ed25519 signature", async () => {
    const stxn = decodeSignedTransaction(signed.items[1]!.signed!.blob);
    const key = await crypto.subtle.importKey(
      "raw",
      Buffer.from(stxn.txn.sender.publicKey),
      { name: "Ed25519" },
      false,
      ["verify"]
    );
    expect(stxn.txn.sender.toString()).toBe(ED25519);
    expect(
      await crypto.subtle.verify(
        { name: "Ed25519" },
        key,
        Buffer.from(stxn.sig!),
        Buffer.from(request.items[1]!.txn.bytesToSign())
      )
    ).toBe(true);
    expect(stxn.sgnr).toBeUndefined();
  });

  it("list accounts Lute can add", () => {
    const accounts = Airgap.readAccounts(fixture("accounts.json"));
    expect(accounts.map((a) => [a.addr, a.type])).toEqual([
      [FALCON, "falcon25"],
      [ED25519, "algo25"],
    ]);
    expect(Airgap.toLuteAccount(accounts[0]!)).toMatchObject({
      addr: FALCON,
      airgap: "falcon25",
      falconPk: accounts[0]!.falconPk,
    });
  });
});
