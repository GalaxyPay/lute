// Which API Lute uses for a Ledger: WebUSB on Android, where WebHID may be
// exposed without working for a Ledger, WebHID first elsewhere.
import { pickLedgerTransport } from "@/utils/ledgerAccess";
import { afterEach, describe, expect, it, vi } from "vitest";

const DESKTOP_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const ANDROID_UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

function stubNavigator(nav: {
  hid?: boolean;
  usb?: boolean;
  userAgent?: string;
  platform?: string;
}) {
  vi.stubGlobal("navigator", {
    hid: nav.hid ? {} : undefined,
    usb: nav.usb ? {} : undefined,
    userAgent: nav.userAgent ?? DESKTOP_UA,
    userAgentData:
      nav.platform === undefined ? undefined : { platform: nav.platform },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("pickLedgerTransport", () => {
  it("picks WebUSB on Android when both APIs exist", () => {
    stubNavigator({ hid: true, usb: true, platform: "Android" });
    expect(pickLedgerTransport()).toBe("usb");
  });

  it("detects Android from the user agent without userAgentData", () => {
    stubNavigator({ hid: true, usb: true, userAgent: ANDROID_UA });
    expect(pickLedgerTransport()).toBe("usb");
  });

  it("picks WebHID on desktop when both APIs exist", () => {
    stubNavigator({ hid: true, usb: true, platform: "Windows" });
    expect(pickLedgerTransport()).toBe("hid");
  });

  it("picks WebHID on Android when WebUSB is missing", () => {
    stubNavigator({ hid: true, platform: "Android" });
    expect(pickLedgerTransport()).toBe("hid");
  });

  it("picks WebUSB when it is the only API", () => {
    stubNavigator({ usb: true, platform: "Windows" });
    expect(pickLedgerTransport()).toBe("usb");
  });

  it("gives undefined when neither API exists", () => {
    stubNavigator({ platform: "Windows" });
    expect(pickLedgerTransport()).toBeUndefined();
  });
});
