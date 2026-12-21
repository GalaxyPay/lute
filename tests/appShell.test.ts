import { describe, expect, it } from "vitest";
import { appShell, type ShellInput } from "@/utils/appShell";

// Vuetify's breakpoints: xs below 600px, md and up from 960px.
const PHONE = { xs: true, mdAndUp: false };
const TABLET = { xs: false, mdAndUp: false };
const DESKTOP = { xs: false, mdAndUp: true };
const WIDTHS = { phone: PHONE, tablet: TABLET, desktop: DESKTOP };

function shell(over: Partial<ShellInput>) {
  return appShell({
    modal: false,
    isWeb: true,
    drawerToggled: false,
    ...DESKTOP,
    ...over,
  });
}

describe("modal pages", () => {
  // Every combination: a modal page never shows navigation or loads home data.
  for (const [width, size] of Object.entries(WIDTHS)) {
    for (const isWeb of [true, false]) {
      for (const drawerToggled of [true, false]) {
        const where = `${isWeb ? "web" : "extension"}, ${width}${drawerToggled ? ", drawer toggled" : ""}`;
        it(`has only the app bar (${where})`, () => {
          const s = shell({ modal: true, isWeb, drawerToggled, ...size });
          expect(s.appBar).toBe(true);
          expect(s.bottomNav).toBe(false);
          expect(s.drawer).toBe(false);
          expect(s.drawerLogo).toBe(false);
          expect(s.startupWork).toBe(false);
        });
      }
    }
  }
});

describe("other pages", () => {
  it("web desktop: permanent drawer with the logo, no app bar", () => {
    expect(shell({})).toEqual({
      appBar: false,
      bottomNav: false,
      drawer: true,
      drawerPermanent: true,
      drawerLogo: true,
      startupWork: true,
    });
  });

  it("extension desktop width: the app bar keeps the logo", () => {
    expect(shell({ isWeb: false })).toMatchObject({
      appBar: true,
      drawer: true,
      drawerPermanent: true,
      drawerLogo: false,
    });
  });

  it.each([true, false])("phone (web %s): app bar and bottom nav", (isWeb) => {
    expect(shell({ isWeb, ...PHONE })).toMatchObject({
      appBar: true,
      bottomNav: true,
      drawer: false,
      drawerPermanent: false,
      drawerLogo: false,
    });
  });

  it("tablet: app bar only, no bottom nav", () => {
    expect(shell(TABLET)).toMatchObject({
      appBar: true,
      bottomNav: false,
      drawer: false,
      drawerPermanent: false,
    });
  });

  it.each(Object.entries({ phone: PHONE, tablet: TABLET }))(
    "%s: the app bar toggles a drawer over the page",
    (_, size) => {
      expect(shell({ ...size, drawerToggled: true })).toMatchObject({
        drawer: true,
        drawerPermanent: false,
      });
    }
  );

  it.each([true, false])("loads home data (web %s)", (isWeb) => {
    for (const size of Object.values(WIDTHS)) {
      expect(shell({ isWeb, ...size }).startupWork).toBe(true);
    }
  });

  it("treats a page with no flag as not modal", () => {
    expect(shell({ modal: undefined })).toEqual(shell({ modal: false }));
  });
});
