import { openDB } from "idb";
import { describe, expect, it } from "vitest";
import { buildV3, type Fixture } from "./fixtures/v3db";
import { fresh } from "./helpers";

describe("IndexedDB upgrades", () => {
  it("adds the keystore store, stamps accounts and continues seed ids", async () => {
    let fx!: Fixture;
    const { db } = await fresh(async () => {
      fx = await buildV3("current");
    });
    const accounts: any[] = await db.get("app", "accounts");
    expect(accounts.length).toBe(10);
    expect(accounts.every((a) => a.v === 2)).toBe(true);
    // Seeds 1-4 exist, so new seed ids start after them.
    expect(await db.get("app", "nextSeedId")).toBe(5);
    expect(await db.getAll("keystore")).toEqual([]);
    // Nothing secret is touched until a password is entered.
    expect(((await db.getAll("seeds")) as any[]).map((s) => s.id)).toEqual([
      1, 2, 3, 4,
    ]);
    expect(await db.keys("falcon25-seeds")).toEqual([fx.falconAddr]);
    expect(await db.keys("keys")).toEqual([fx.hotAddr]);
    expect(await db.get("app", "password")).toBeTruthy();
    expect(accounts.find((a) => a.appId)?.appId).toBe(123n);
  });

  it("adds the store for kept Airgap requests, empty", async () => {
    const { db } = await fresh();
    expect(await db.getAll("airgap-requests")).toEqual([]);
  });

  it("starts seed ids at 1 on a fresh install", async () => {
    const { db } = await fresh();
    expect(await db.get("app", "nextSeedId")).toBe(1);
    expect(await db.get("app", "accounts")).toBeUndefined();
  });

  it("renames Voi MainNet to Voi, keeping its cached assets", async () => {
    const { db } = await fresh(async () => {
      const old = await openDB("lute", 4, {
        upgrade(db) {
          db.createObjectStore("app");
          db.createObjectStore("assets-voi mainnet", { keyPath: "index" });
        },
      });
      await old.put("app", "Voi MainNet", "networkName");
      await old.put(
        "app",
        [
          { addr: "A", v: 2, network: "Voi MainNet" },
          { addr: "B", v: 2, network: "MainNet" },
          { addr: "C", v: 2 },
        ],
        "accounts"
      );
      await old.put("assets-voi mainnet", { index: 7, params: {} });
      old.close();
    });
    expect(await db.get("app", "networkName")).toBe("Voi");
    expect(await db.get("app", "accounts")).toEqual([
      { addr: "A", v: 2, network: "Voi" },
      { addr: "B", v: 2, network: "MainNet" },
      { addr: "C", v: 2 },
    ]);
    expect(await db.get("assets-voi", 7)).toEqual({ index: 7, params: {} });
    const names = Array.from((await db.default).objectStoreNames);
    expect(names).toContain("assets-voi");
    expect(names).not.toContain("assets-voi mainnet");
  });

  it("creates the Voi asset store on a fresh install", async () => {
    const { db } = await fresh();
    const names = Array.from((await db.default).objectStoreNames);
    expect(names).toContain("assets-voi");
    expect(names).not.toContain("assets-voi mainnet");
  });

  it("fixes Voi MainNet pins on accounts written later, as from sync", async () => {
    const { db } = await fresh();
    await db.set("app", "accounts", [{ addr: "A", network: "Voi MainNet" }]);
    expect(await db.get("app", "accounts")).toEqual([
      { addr: "A", v: 2, network: "Voi" },
    ]);
  });

  it("stamps the format version on accounts written later", async () => {
    const { db } = await fresh();
    await db.set("app", "accounts", [{ addr: "A" }, { addr: "B", v: 2 }]);
    expect(await db.get("app", "accounts")).toEqual([
      { addr: "A", v: 2 },
      { addr: "B", v: 2 },
    ]);
  });
});
