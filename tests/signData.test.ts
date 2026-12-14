// ARC-60 sign-in (SIWA) requests through LuteData, signed by the real Signer
// over the v3 fixture wallet. Ledger and the UI helpers are stubbed out.
import {
  Address,
  addressFromPQKey,
  FALCON_1024_SCHEME,
  pq25WordMnemonicToSeed,
} from "algosdk";
import {
  type DataFile,
  dataBytesToSign,
  serialize,
} from "@galaxypay/lute-airgap/format";
import type { DataSigningRequest } from "@galaxypay/lute-airgap/session";
import canonicalize from "canonicalize";
import { generateKey, signCompressed, verifyCompressed } from "falcon-1024";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildV3, FALCON_MN, PASS } from "./fixtures/v3db";
import { fresh, loadCaches } from "./helpers";
import { refusedSignDataPrefix } from "@/utils/signDataPrefix";

const posted = vi.hoisted(() => [] as any[]);

vi.mock("@/utils", () => ({
  formatAddr: (a: string) => `${a.slice(0, 6)}…${a.slice(52)}`,
  isBadPassword: () => false,
  needsPassword: () => false,
  signDataResponseSafe: (x: any) => x,
  selectDevice: async () => undefined,
  sendOrPostMessage: (m: any) => posted.push(m),
}));
vi.mock("@/services/LedgerApp", () => ({ AlgorandApp: class {} }));

(globalThis as any).window ??= { close() {} };

const DOMAIN = "dapp.example";

async function sha256(data: Uint8Array<ArrayBuffer>) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data));
}

function falconKey() {
  const keySeed = pq25WordMnemonicToSeed(FALCON_MN, FALCON_1024_SCHEME);
  const { publicKey } = generateKey(keySeed);
  const { address } = addressFromPQKey(FALCON_1024_SCHEME, publicKey);
  return { publicKey, addr: address.toString() };
}

async function setup() {
  let fx!: Awaited<ReturnType<typeof buildV3>>;
  const env = await fresh(async () => {
    fx = await buildV3("current");
  });
  await loadCaches(env);
  const accounts: any[] = await env.db.get("app", "accounts");
  Object.assign(env.store, {
    debug: false,
    device: { transport: undefined, list: [] },
    accounts,
    acctInfo: accounts.map((a) => ({
      ...a,
      canSign: true,
      isFalcon25: a.addr === fx.falconAddr,
    })),
  });
  const LuteData = (await import("@/classes/LuteData")).default;
  return { env, fx, LuteData };
}

async function request(
  LuteData: any,
  account_address: string,
  type: string,
  signer: Uint8Array,
  referrer = DOMAIN,
  scheme?: string,
  extra: { hdPath?: string; requestId?: string } = {}
) {
  const siwa = {
    domain: DOMAIN,
    account_address,
    uri: `https://${DOMAIN}`,
    version: "1",
    chain_id: "283",
    type,
  };
  const json = canonicalize(siwa)!;
  const authenticatorData = await sha256(new TextEncoder().encode(DOMAIN));
  const ld = new LuteData(
    {
      data: new TextEncoder().encode(json).toBase64(),
      signer,
      domain: DOMAIN,
      authenticatorData,
      scheme,
      ...extra,
    },
    { scope: 1, encoding: "base64" },
    referrer
  );
  await ld.validate();
  const toSign = new Uint8Array([
    ...(await sha256(new TextEncoder().encode(json))),
    ...(await sha256(authenticatorData)),
  ]);
  return { ld, toSign };
}

beforeEach(() => {
  posted.length = 0;
});

describe("SIWA falcon-1024-det", () => {
  it("signs with the Falcon key the request names", async () => {
    const { LuteData, fx } = await setup();
    const { publicKey, addr } = falconKey();
    expect(addr).toBe(fx.falconAddr);
    const { ld, toSign } = await request(
      LuteData,
      addr,
      "falcon-1024-det",
      publicKey,
      DOMAIN,
      "falcon-1024-det"
    );
    expect(posted).toEqual([]);
    expect(await ld.sign(PASS)).toBe(true);
    expect(posted).toHaveLength(1);
    const resp = posted[0].signerResponse;
    expect(posted[0].action).toBe("signed");
    expect(resp.signer).toEqual(publicKey);
    expect(verifyCompressed(publicKey, resp.signature, toSign)).toBe(true);
  });

  it("rejects a signer whose length does not match the type", async () => {
    const { LuteData, fx } = await setup();
    const { publicKey } = falconKey();
    await request(LuteData, fx.falconAddr, "ed25519", publicKey);
    expect(posted[0]).toMatchObject({ action: "error", code: 4603 });
  });

  it("rejects a Falcon key the wallet does not hold before Sign", async () => {
    const { LuteData } = await setup();
    const { publicKey } = generateKey(new Uint8Array(48).fill(9));
    const addr = addressFromPQKey(
      FALCON_1024_SCHEME,
      publicKey
    ).address.toString();
    const { ld } = await request(
      LuteData,
      addr,
      "falcon-1024-det",
      publicKey,
      DOMAIN,
      "falcon-1024-det"
    );
    // Shown with the reason, not answered until the user closes it.
    expect(posted).toEqual([]);
    const message = `Account ${addr.slice(0, 6)}…${addr.slice(52)} is not in Lute`;
    expect(ld.signerError).toMatchObject({ code: 4603, message });
    ld.rejectUnsignable();
    ld.rejectUnsignable();
    expect(posted).toEqual([
      expect.objectContaining({ action: "error", code: 4603, message }),
    ]);
  });

  it("rejects falcon-1024-det for an ed25519 account", async () => {
    const { LuteData, fx } = await setup();
    // Not a Falcon public key, but the right size to pass validation.
    const signer = new Uint8Array(publicKeySize()).fill(1);
    const { ld } = await request(
      LuteData,
      fx.hotAddr,
      "falcon-1024-det",
      signer,
      DOMAIN,
      "falcon-1024-det"
    );
    expect(ld.signerError?.message).toMatch(/is not in Lute$/);
    await ld.sign(PASS);
    expect(posted[0]).toMatchObject({ action: "error", code: 4603 });
  });

  it("names a watch account before Sign", async () => {
    const { LuteData, env, fx } = await setup();
    const watch = (env.store as any).acctInfo.find(
      (a: any) => a.addr === fx.hotAddr
    );
    watch.canSign = false;
    const signer = Address.fromString(fx.hotAddr).publicKey;
    const { ld } = await request(LuteData, fx.hotAddr, "ed25519", signer);
    expect(posted).toEqual([]);
    expect(ld.signerError?.message).toMatch(/has no signing key in Lute$/);
  });

  it("still signs ed25519 requests", async () => {
    const { LuteData, fx } = await setup();
    const signer = Address.fromString(fx.hotAddr).publicKey;
    const { ld, toSign } = await request(
      LuteData,
      fx.hotAddr,
      "ed25519",
      signer
    );
    expect(await ld.sign(PASS)).toBe(true);
    const resp = posted[0].signerResponse;
    const key = await crypto.subtle.importKey(
      "raw",
      new Uint8Array(signer),
      "Ed25519",
      false,
      ["verify"]
    );
    expect(
      await crypto.subtle.verify("Ed25519", key, resp.signature, toSign)
    ).toBe(true);
  });
});

function publicKeySize() {
  return falconKey().publicKey.length;
}

describe("SIWA validation gates signing", () => {
  it("does not sign a request whose domain is not the referrer", async () => {
    const { LuteData, fx } = await setup();
    const signer = Address.fromString(fx.hotAddr).publicKey;
    // validate() parses the SIWA message before it compares domains, so the
    // request object looks complete even though validation failed.
    const { ld } = await request(
      LuteData,
      fx.hotAddr,
      "ed25519",
      signer,
      "evil.example"
    );
    expect(ld.siwa).toBeDefined();
    expect(posted).toEqual([
      expect.objectContaining({ action: "error", code: 4610 }),
    ]);
    posted.length = 0;
    await ld.sign(PASS);
    // Not signed, and one answer to the dapp, not a second error.
    expect(posted).toEqual([]);
  });

  it("does not sign a request that was never validated", async () => {
    const { LuteData, fx } = await setup();
    const signer = Address.fromString(fx.hotAddr).publicKey;
    const { ld } = await request(LuteData, fx.hotAddr, "ed25519", signer);
    ld.validated = false;
    await ld.sign(PASS);
    expect(posted).toEqual([
      expect.objectContaining({ action: "error", code: 4300 }),
    ]);
  });
});

describe("StdSignData.scheme", () => {
  it.each(["ed25519", undefined])("signs with scheme %s", async (scheme) => {
    const { LuteData, fx } = await setup();
    const signer = Address.fromString(fx.hotAddr).publicKey;
    const { ld } = await request(
      LuteData,
      fx.hotAddr,
      "ed25519",
      signer,
      DOMAIN,
      scheme
    );
    expect(posted).toEqual([]);
    expect(await ld.sign(PASS)).toBe(true);
    expect(posted[0].signerResponse.scheme).toBe(scheme);
  });

  it("rejects an omitted scheme for falcon-1024-det", async () => {
    const { LuteData, fx } = await setup();
    const { publicKey } = falconKey();
    await request(LuteData, fx.falconAddr, "falcon-1024-det", publicKey);
    expect(posted).toEqual([
      expect.objectContaining({ action: "error", code: 4601 }),
    ]);
  });

  it.each(["falcon-1024-det", "falcon1024"])(
    "rejects scheme %s that does not match siwa.type",
    async (scheme) => {
      const { LuteData, fx } = await setup();
      const signer = Address.fromString(fx.hotAddr).publicKey;
      const { ld } = await request(
        LuteData,
        fx.hotAddr,
        "ed25519",
        signer,
        DOMAIN,
        scheme
      );
      expect(posted).toEqual([
        expect.objectContaining({ action: "error", code: 4601 }),
      ]);
      posted.length = 0;
      await ld.sign(PASS);
      // Already answered: not signed, and no second error.
      expect(posted).toEqual([]);
    }
  );
});

describe("legacy SIWA requests (LuteDataOld)", () => {
  async function legacy(data: string) {
    const LuteDataOld = (await import("@/classes/LuteData.old")).default;
    return new LuteDataOld(data, { scope: 1, encoding: "base64" }, DOMAIN);
  }

  it("signs a legacy request bound to the referrer", async () => {
    const { fx } = await setup();
    const siwa = {
      domain: DOMAIN,
      account_address: fx.hotAddr,
      uri: `https://${DOMAIN}`,
      version: "1",
      chain_id: "283",
      type: "ed25519",
    };
    const ld = await legacy(
      new TextEncoder().encode(canonicalize(siwa)!).toBase64()
    );
    await ld.validate();
    expect(await ld.sign(PASS)).toBe(true);
    expect(posted[0].action).toBe("signed");
  });

  it.each([
    ["not base64 JSON", "bm90IGpzb24="],
    ["a bad address", btoa(JSON.stringify({ account_address: "nope" }))],
  ])("reports Bad JSON for %s", async (_name, data) => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(legacy(data)).rejects.toMatchObject({ code: 4609 });
    } finally {
      err.mockRestore();
    }
    expect(posted).toEqual([
      expect.objectContaining({ action: "error", code: 4609 }),
    ]);
  });
});

describe("isSiwa", () => {
  const base = {
    domain: DOMAIN,
    account_address: "A",
    uri: `https://${DOMAIN}`,
    version: "1",
    chain_id: "283",
    type: "ed25519",
  };
  let isSiwa: (v: unknown) => boolean;
  beforeEach(async () => {
    isSiwa = (await import("@/classes/LuteData")).isSiwa;
  });

  it("accepts required fields with every optional one", () => {
    expect(isSiwa(base)).toBe(true);
    expect(
      isSiwa({
        ...base,
        type: "falcon-1024-det",
        statement: "s",
        nonce: "n",
        "issued-at": "i",
        "expiration-time": "e",
        "not-before": "b",
        "request-id": "r",
        resources: ["x", "y"],
      })
    ).toBe(true);
  });

  it.each([
    ["null", null],
    ["an array", [base]],
    ["a string", "{}"],
    ["a missing required field", { ...base, chain_id: undefined }],
    ["a non-string required field", { ...base, version: 1 }],
    ["a null optional field", { ...base, nonce: null }],
    ["non-string resources", { ...base, resources: ["x", 1] }],
    ["resources that is not an array", { ...base, resources: "x" }],
    ["an unknown type", { ...base, type: "falcon1024" }],
    ["an inherited type name", { ...base, type: "toString" }],
    ["an unknown key", { ...base, extra: "x" }],
    [
      "a __proto__ key",
      JSON.parse(`{"__proto__":{},${JSON.stringify(base).slice(1)}`),
    ],
  ])("rejects %s", (_, v) => {
    expect(isSiwa(v)).toBe(false);
  });
});

/** An ed25519 key on the airgapped device; Lute sees only its address. */
async function deviceEd25519() {
  const pair = (await crypto.subtle.generateKey("Ed25519", false, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const publicKey = new Uint8Array(
    await crypto.subtle.exportKey("raw", pair.publicKey)
  );
  const sign = async (b: Uint8Array) =>
    new Uint8Array(
      await crypto.subtle.sign("Ed25519", pair.privateKey, b as BufferSource)
    );
  return { publicKey, addr: new Address(publicKey).toString(), sign };
}

async function nextDataRequest(store: any): Promise<DataSigningRequest> {
  for (let i = 0; i < 200 && !store.airgap; i++)
    await new Promise((r) => setTimeout(r, 5));
  if (!store.airgap) throw Error("no request went out");
  return store.airgap;
}

/** The device's answer: the request with its signature added. */
function signedFile(file: DataFile, sig: Uint8Array) {
  return serialize({ ...file, signature: sig.toBase64() });
}

describe("SIWA on Lute Airgap", () => {
  async function airgapRow(
    env: any,
    addr: string,
    airgap: "algo25" | "xhd" | "falcon25",
    airgapPath?: { account: number; index: number }
  ) {
    env.store.acctInfo.push({
      addr,
      airgap,
      ...(airgapPath ? { airgapPath } : {}),
      canSign: true,
      isHot: false,
      isFalcon25: airgap === "falcon25",
      secret: "airgap",
    });
  }

  it("signs on the device for an algo25 account, with no path", async () => {
    const { LuteData, env } = await setup();
    const dev = await deviceEd25519();
    await airgapRow(env, dev.addr, "algo25");
    // A path means nothing for a phrase key; Lute hot ignores it too.
    const { ld, toSign } = await request(
      LuteData,
      dev.addr,
      "ed25519",
      dev.publicKey,
      DOMAIN,
      undefined,
      { hdPath: "m/44'/283'/0'/0/0", requestId: "r-1" }
    );
    expect(ld.signerError).toBeUndefined();
    const signing = ld.sign();
    const req = await nextDataRequest(env.store);
    expect(req.file).toMatchObject({
      signer: dev.addr,
      domain: DOMAIN,
      requestId: "r-1",
      scope: 1,
      encoding: "base64",
    });
    expect(req.file.hdPath).toBeUndefined();
    expect(await dataBytesToSign(req.file)).toEqual(toSign);
    await req.submit(signedFile(req.file, await dev.sign(toSign)));
    expect(await signing).toBe(true);
    expect((env.store as any).airgap).toBeUndefined();
    expect(posted[0].action).toBe("signed");
    const resp = posted[0].signerResponse;
    expect(resp.signer).toEqual(dev.publicKey);
    expect(resp.requestId).toBe("r-1");
    expect(await dev.sign(toSign)).toEqual(resp.signature);
  });

  it("names an xhd account's own path to the device, not to the dapp", async () => {
    const { LuteData, env } = await setup();
    const dev = await deviceEd25519();
    await airgapRow(env, dev.addr, "xhd", { account: 2, index: 7 });
    const { ld, toSign } = await request(
      LuteData,
      dev.addr,
      "ed25519",
      dev.publicKey
    );
    const signing = ld.sign();
    const req = await nextDataRequest(env.store);
    expect(req.file.hdPath).toBe("m/44'/283'/2'/0/7");
    await req.submit(signedFile(req.file, await dev.sign(toSign)));
    expect(await signing).toBe(true);
    // The path is for the device; the dapp's answer does not carry it.
    expect(posted[0].signerResponse.hdPath).toBeUndefined();
  });

  it("refuses an ed25519 signature that does not verify, and stays open", async () => {
    const { LuteData, env } = await setup();
    const dev = await deviceEd25519();
    await airgapRow(env, dev.addr, "algo25");
    const { ld, toSign } = await request(
      LuteData,
      dev.addr,
      "ed25519",
      dev.publicKey
    );
    const signing = ld.sign();
    const req = await nextDataRequest(env.store);
    await expect(
      req.submit(signedFile(req.file, await dev.sign(new Uint8Array(64))))
    ).rejects.toMatchObject({ code: "bad-signature" });
    expect(req.settled).toBe(false);
    await req.submit(signedFile(req.file, await dev.sign(toSign)));
    expect(await signing).toBe(true);
    expect(posted[0].action).toBe("signed");
  });

  it("signs with a Falcon key on the device and checks it here", async () => {
    const { LuteData, env, fx } = await setup();
    const { publicKey, addr } = falconKey();
    // The fixture's Falcon account, held on the device instead.
    const row = (env.store as any).acctInfo.find(
      (a: any) => a.addr === fx.falconAddr
    );
    Object.assign(row, { airgap: "falcon25", secret: "airgap" });
    const { ld, toSign } = await request(
      LuteData,
      addr,
      "falcon-1024-det",
      publicKey,
      DOMAIN,
      "falcon-1024-det"
    );
    const signing = ld.sign();
    const req = await nextDataRequest(env.store);
    expect(req.file).toMatchObject({ signer: addr, scheme: "falcon-1024-det" });
    const key = generateKey(
      pq25WordMnemonicToSeed(FALCON_MN, FALCON_1024_SCHEME)
    );
    await req.submit(
      signedFile(req.file, signCompressed(key.privateKey, toSign))
    );
    expect(await signing).toBe(true);
    const resp = posted[0].signerResponse;
    expect(verifyCompressed(publicKey, resp.signature, toSign)).toBe(true);
  });

  it("refuses a Falcon signature that does not verify, and stays open", async () => {
    const { LuteData, env, fx } = await setup();
    const { publicKey, addr } = falconKey();
    const row = (env.store as any).acctInfo.find(
      (a: any) => a.addr === fx.falconAddr
    );
    Object.assign(row, { airgap: "falcon25", secret: "airgap" });
    const { ld, toSign } = await request(
      LuteData,
      addr,
      "falcon-1024-det",
      publicKey,
      DOMAIN,
      "falcon-1024-det"
    );
    const signing = ld.sign();
    const req = await nextDataRequest(env.store);
    const key = generateKey(
      pq25WordMnemonicToSeed(FALCON_MN, FALCON_1024_SCHEME)
    );
    // Checked as the file is submitted, so the user can try again.
    await expect(
      req.submit(
        signedFile(req.file, signCompressed(key.privateKey, new Uint8Array(64)))
      )
    ).rejects.toMatchObject({ code: "bad-signature" });
    await expect(
      req.submit(signedFile(req.file, new Uint8Array(40)))
    ).rejects.toMatchObject({ code: "bad-signature" });
    expect(req.settled).toBe(false);
    expect(posted).toEqual([]);
    await req.submit(
      signedFile(req.file, signCompressed(key.privateKey, toSign))
    );
    expect(await signing).toBe(true);
    expect(posted[0].action).toBe("signed");
  });

  it("tells the dapp the user rejected it on Cancel", async () => {
    const { LuteData, env } = await setup();
    const dev = await deviceEd25519();
    await airgapRow(env, dev.addr, "algo25");
    const { ld } = await request(LuteData, dev.addr, "ed25519", dev.publicKey);
    const signing = ld.sign();
    const req = await nextDataRequest(env.store);
    req.cancel();
    await signing;
    expect((env.store as any).airgap).toBeUndefined();
    expect(posted[0]).toMatchObject({ action: "error", code: 4001 });
  });
});

describe("SIWA bytes are signed as sent", () => {
  // A lenient decode would drop the BOM or replace the bad byte, check that
  // text, and sign bytes other than the dapp's.
  it.each([
    [
      "a leading BOM",
      (j: Uint8Array) => new Uint8Array([0xef, 0xbb, 0xbf, ...j]),
      4609,
    ],
    [
      "invalid UTF-8",
      (j: Uint8Array) => new Uint8Array([...j.slice(0, -1), 0xff, 0x7d]),
      4602,
    ],
  ])("refuses %s", async (_name, mangle, code) => {
    const { LuteData, fx } = await setup();
    const signer = Address.fromString(fx.hotAddr).publicKey;
    const json = canonicalize({
      domain: DOMAIN,
      account_address: fx.hotAddr,
      uri: `https://${DOMAIN}`,
      version: "1",
      chain_id: "283",
      type: "ed25519",
    })!;
    const ld = new LuteData(
      {
        data: mangle(new TextEncoder().encode(json)).toBase64(),
        signer,
        domain: DOMAIN,
        authenticatorData: await sha256(new TextEncoder().encode(DOMAIN)),
      },
      { scope: 1, encoding: "base64" },
      DOMAIN
    );
    await ld.validate();
    expect(posted).toEqual([
      expect.objectContaining({ action: "error", code }),
    ]);
  });
});

describe("sign-in bytes that read as a program authorization", () => {
  const enc = new TextEncoder();
  /** 64 bytes that start with `prefix`, the rest random. */
  function startingWith(prefix: string) {
    const out = crypto.getRandomValues(new Uint8Array(64));
    out.set(enc.encode(prefix));
    return out;
  }

  it.each(["Program", "PQProgram", "MsigProgram", "ProgData"])(
    "refuses %s",
    (prefix) => {
      expect(refusedSignDataPrefix(startingWith(prefix))).toBe(prefix);
    }
  );

  it.each(["TX", "MX", "Progra", "program", "PQProgra"])(
    "accepts %s",
    (prefix) => {
      expect(refusedSignDataPrefix(startingWith(prefix))).toBeUndefined();
    }
  );

  it("accepts random bytes", () => {
    for (let i = 0; i < 100; i++)
      expect(
        refusedSignDataPrefix(crypto.getRandomValues(new Uint8Array(64)))
      ).toBeUndefined();
  });

  it("is refused by sign() with 4300 before any key signs", async () => {
    const { LuteData, fx } = await setup();
    const signer = Address.fromString(fx.hotAddr).publicKey;
    const { ld } = await request(LuteData, fx.hotAddr, "ed25519", signer);
    // Grinding is out of reach of a test: make sha256(data) read as one.
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    const spy = vi
      .spyOn(crypto.subtle, "digest")
      .mockImplementationOnce(async () =>
        startingWith("Program").buffer.slice(0, 32)
      )
      .mockImplementation(digest);
    try {
      expect(await ld.sign(PASS)).toBe(true);
    } finally {
      spy.mockRestore();
    }
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ action: "error", code: 4300 });
    expect(posted[0].message).toMatch(/smart-contract authorization/);
    expect(posted[0].signerResponse).toBeUndefined();
  });
});
