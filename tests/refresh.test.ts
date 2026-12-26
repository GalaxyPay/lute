// A page left open refreshes itself: quietly, and never at the cost of what is
// already shown or being signed.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { effectScope } from "vue";
import { testStore } from "./stubs/store";

const algo = vi.hoisted(() => ({
  account: vi.fn(),
  authAccts: vi.fn(),
  loadPrices: vi.fn(),
}));
vi.mock("@/services/Algo", () => ({
  default: {
    algod: {
      accountInformation: (addr: string) => ({ do: () => algo.account(addr) }),
    },
  },
  findAuthAccts: algo.authAccts,
}));
vi.mock("@/services/NameService", () => ({
  default: { reverseLookup: async () => ({}) },
}));
vi.mock("@/services/HdWallet", () => ({ default: {} }));
vi.mock("@/services/Prices", () => ({ loadPrices: algo.loadPrices }));

import { refresh, refreshIfStale } from "@/utils/refresh";
import {
  RETURN_AGE,
  useAutoRefresh,
  VISIBLE_AGE,
} from "@/utils/useAutoRefresh";

const setSnackbar = vi.fn();
const store = testStore as any;
const balance = () => store.info[0]?.amount;
let amount = 1n;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => {});
  amount = 1n;
  algo.account.mockReset().mockImplementation(async (address: string) => ({
    address,
    amount,
    assets: [
      { assetId: 5n, amount: 2n },
      { assetId: 6n, amount: 0n },
    ],
  }));
  algo.authAccts.mockReset().mockResolvedValue([]);
  algo.loadPrices.mockReset().mockResolvedValue({});
  setSnackbar.mockReset();
  Object.assign(store, {
    loading: 0,
    overlay: false,
    luteTxns: undefined,
    airgap: undefined,
    fallback: false,
    network: {},
    networkName: "MainNet",
    accounts: [{ addr: "A" }],
    info: [],
    setSnackbar,
    $patch: (p: object) => Object.assign(store, p),
  });
  Object.defineProperty(store, "acctInfo", {
    configurable: true,
    get: () => store.info.map((info: any) => ({ info })),
  });
  await refresh();
  amount = 2n;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("refreshIfStale", () => {
  it("does nothing while the info is fresh", async () => {
    vi.advanceTimersByTime(999);
    await refreshIfStale(1000);
    expect(balance()).toBe(1n);
  });

  it("updates balances and prices of held assets without loading", async () => {
    vi.advanceTimersByTime(1000);
    const done = refreshIfStale(1000);
    expect(store.loading).toBe(0);
    await done;
    expect(balance()).toBe(2n);
    expect(algo.loadPrices).toHaveBeenCalledExactlyOnceWith([5n]);
  });

  it("asks for no prices off MainNet", async () => {
    store.networkName = "TestNet";
    await refreshIfStale(0);
    expect(balance()).toBe(2n);
    expect(algo.loadPrices).not.toHaveBeenCalled();
  });

  it.each([
    ["algod", () => algo.account.mockRejectedValueOnce(Error("down"))],
    ["indexer", () => algo.authAccts.mockRejectedValueOnce(Error("down"))],
  ])("keeps what is shown when the %s fails, then retries", async (_, fail) => {
    vi.advanceTimersByTime(1000);
    fail();
    await refreshIfStale(1000);
    expect(balance()).toBe(1n);
    expect(setSnackbar).not.toHaveBeenCalled();
    await refreshIfStale(1000);
    expect(balance()).toBe(2n);
  });

  it.each(["loading", "overlay", "luteTxns", "airgap"])(
    "waits while %s is set, before or during the load",
    async (key) => {
      const idle = store[key];
      store[key] = 1;
      await refreshIfStale(0);
      expect(balance()).toBe(1n);
      store[key] = idle;
      const done = refreshIfStale(0);
      await Promise.resolve();
      store[key] = 1;
      await done;
      expect(balance()).toBe(1n);
    }
  );

  it.each([
    ["networkName", "TestNet"],
    ["accounts", []],
    ["info", [{ address: "A", amount: 9n }]],
  ])("drops its result if %s changed meanwhile", async (key, val) => {
    const done = refreshIfStale(0);
    await Promise.resolve();
    store[key] = val;
    await done;
    expect(balance()).not.toBe(2n);
  });

  it("retries at once when a running refresh fails", async () => {
    vi.advanceTimersByTime(1000);
    algo.account.mockRejectedValueOnce(Error("offline"));
    await Promise.all([refreshIfStale(1000), refreshIfStale(1000)]);
    expect(balance()).toBe(2n);
  });
});

describe("refresh", () => {
  it("reports an indexer failure and leaves the info stale", async () => {
    algo.authAccts.mockRejectedValueOnce(Error("down"));
    await refresh();
    expect(balance()).toBe(2n);
    expect(setSnackbar).toHaveBeenCalledOnce();
    amount = 3n;
    await refreshIfStale(1000);
    expect(balance()).toBe(3n);
  });
});

describe("useAutoRefresh", () => {
  const start = (enabled = true) => {
    const doc = Object.assign(new EventTarget(), { hidden: false });
    const win = Object.assign(new EventTarget(), {
      setInterval: (f: () => void, ms: number) => setInterval(f, ms),
      clearInterval: (t: any) => clearInterval(t),
    });
    vi.stubGlobal("document", doc);
    vi.stubGlobal("window", win);
    const scope = effectScope();
    scope.run(() => useAutoRefresh(() => enabled));
    return { doc, win, scope };
  };
  const settle = () => vi.advanceTimersByTimeAsync(0);

  it("refreshes on return to the tab, not on leaving it", async () => {
    const { doc, scope } = start();
    vi.setSystemTime(Date.now() + RETURN_AGE);
    doc.hidden = true;
    doc.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(balance()).toBe(1n);
    doc.hidden = false;
    doc.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(balance()).toBe(2n);
    scope.stop();
  });

  it("refreshes when a window left visible regains focus", async () => {
    const { win, scope } = start();
    vi.setSystemTime(Date.now() + RETURN_AGE - 1);
    win.dispatchEvent(new Event("focus"));
    await settle();
    expect(balance()).toBe(1n);
    vi.setSystemTime(Date.now() + 1);
    win.dispatchEvent(new Event("focus"));
    await settle();
    expect(balance()).toBe(2n);
    scope.stop();
  });

  it("refreshes on reconnecting and on a restored page", async () => {
    const { win, scope } = start();
    vi.setSystemTime(Date.now() + RETURN_AGE);
    win.dispatchEvent(new Event("online"));
    await settle();
    expect(balance()).toBe(2n);
    amount = 3n;
    vi.setSystemTime(Date.now() + RETURN_AGE);
    win.dispatchEvent(
      Object.assign(new Event("pageshow"), { persisted: false })
    );
    await settle();
    expect(balance()).toBe(2n);
    win.dispatchEvent(
      Object.assign(new Event("pageshow"), { persisted: true })
    );
    await settle();
    expect(balance()).toBe(3n);
    scope.stop();
  });

  it("refreshes every few minutes while visible, until stopped", async () => {
    const { scope } = start();
    await vi.advanceTimersByTimeAsync(VISIBLE_AGE - 1);
    expect(balance()).toBe(1n);
    await vi.advanceTimersByTimeAsync(1);
    expect(balance()).toBe(2n);
    amount = 3n;
    scope.stop();
    await vi.advanceTimersByTimeAsync(VISIBLE_AGE * 2);
    expect(balance()).toBe(2n);
  });

  it("stays off in a modal window", async () => {
    const { win, scope } = start(false);
    vi.setSystemTime(Date.now() + RETURN_AGE);
    win.dispatchEvent(new Event("online"));
    await settle();
    expect(balance()).toBe(1n);
    scope.stop();
  });
});
