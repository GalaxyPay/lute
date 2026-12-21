import { describe, expect, it } from "vitest";
import { createMemoryHistory } from "vue-router";
import { ACTIONS, createAppRouter } from "@/router/create";

/** Navigates a fresh router to `url` and returns where it lands. */
async function land(url: string) {
  const router = createAppRouter(createMemoryHistory());
  await router.push(url);
  return router.currentRoute.value;
}

// The extension opens its windows on these (dev and built).
const ENTRIES = ["/main/index.html", "/dist/main/index.html"];

describe("action redirect", () => {
  for (const entry of ENTRIES) {
    for (const action of ACTIONS) {
      it(`${entry}?action=${action} opens /${action}`, async () => {
        const to = await land(`${entry}?action=${action}&name=Foo&tabId=12`);
        expect(to.path).toBe(`/${action}`);
        expect(to.query.action).toBeUndefined();
        expect(to.query.name).toEqual(["Foo"]);
        expect(to.query.tabId).toEqual(["12"]);
      });
    }
  }

  it("keeps a repeated query key", async () => {
    const to = await land("/main/index.html?action=sign&id=1&id=2");
    expect(to.path).toBe("/sign");
    expect(to.query.id).toEqual(["1", "2"]);
  });

  it.each(["/main/index.html", "/dist/main/index.html"])(
    "%s with no action opens the home page",
    async (entry) => {
      const to = await land(entry);
      expect(to.path).toBe("/");
      expect(to.name).toBe("/");
    }
  );

  it.each(["?action=settings", "?action=", "?action=CONNECT"])(
    "ignores an unknown action %s",
    async (search) => {
      const to = await land(`/main/index.html${search}`);
      expect(to.path).toBe("/");
    }
  );

  it("matches the entry loosely, like the routes", async () => {
    expect((await land("/Dist/Main/Index.html?action=sign")).path).toBe(
      "/sign"
    );
    expect((await land("/main/index.html/?action=sign")).path).toBe("/sign");
  });

  it.each(["/", "/settings", "/ABC123", "/swap"])(
    "does not redirect from %s",
    async (path) => {
      const to = await land(`${path}?action=connect`);
      expect(to.path).toBe(path);
      expect(to.query.action).toEqual(["connect"]);
    }
  );
});

describe("modal pages", () => {
  // Opened in their own window: App.vue hides the app navigation and skips
  // the home page's startup work for these. Swap opens from the extension
  // too, but as a full page.
  const MODAL = ["/auth", "/connect", "/network", "/sign", "/sync"];
  const NOT_MODAL = ["/", "/settings", "/privacy", "/swap", "/ABC123"];

  it.each(MODAL)("%s is modal", async (path) => {
    expect((await land(path)).meta.modal).toBe(true);
  });

  it.each(NOT_MODAL)("%s is not modal", async (path) => {
    expect((await land(path)).meta.modal).toBeFalsy();
  });

  it("every action page is covered", () => {
    const listed = [...MODAL, ...NOT_MODAL];
    for (const action of ACTIONS) expect(listed).toContain(`/${action}`);
  });

  it("a redirected action keeps its page's flag", async () => {
    expect((await land("/main/index.html?action=sign")).meta.modal).toBe(true);
    expect((await land("/main/index.html?action=swap")).meta.modal).toBeFalsy();
  });
});

describe("route params", () => {
  it("passes an account address as a prop", async () => {
    const to = await land("/ABC123");
    expect(to.name).toBe("/[addr]");
    expect(to.params).toEqual({ addr: "ABC123" });
  });

  it("parses the sync query", async () => {
    const to = await land(
      "/main/index.html?action=sync&tabId=12&token=t0k&panel=1"
    );
    expect(to.name).toBe("/sync");
    expect(to.params).toMatchObject({ tabId: 12, token: "t0k", panel: true });
  });

  it("reads a bare panel key as set and its absence as unset", async () => {
    expect((await land("/sync?panel")).params).toMatchObject({ panel: true });
    expect((await land("/sync")).params).toMatchObject({ panel: false });
  });

  it("ignores case and a trailing slash", async () => {
    expect((await land("/Connect/")).name).toBe("/connect");
  });
});
