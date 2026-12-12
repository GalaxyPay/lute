// The extension's permissions page: which access it asks for, and the
// Ledger chooser it shows.
import { LEDGER_VENDOR_ID, requestLedger } from "@/utils/ledgerAccess";
import { permissionKind, permissionsPagePath } from "@/utils/permissionsPage";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("permissionKind", () => {
  it.each([
    ["?for=camera", "camera"],
    ["?for=ledger", "ledger"],
    // Unknown or missing: the camera, as the page asked for before.
    ["?for=nfc", "camera"],
    ["", "camera"],
  ] as const)("%s: %s", (search, want) => {
    expect(permissionKind(search)).toBe(want);
  });

  it("reads back the path it builds", () => {
    const path = permissionsPagePath("ledger");
    expect(path.startsWith("dist/permissions/index.html?")).toBe(true);
    expect(permissionKind(path.slice(path.indexOf("?")))).toBe("ledger");
  });
});

describe("requestLedger", () => {
  const filters = [{ vendorId: LEDGER_VENDOR_ID }];

  it("returns the HID device picked, filtered to Ledger", async () => {
    const device = { productName: "Nano X" };
    const requestDevice = vi.fn().mockResolvedValue([device]);
    vi.stubGlobal("navigator", { hid: { requestDevice } });
    await expect(requestLedger("hid")).resolves.toBe(device);
    expect(requestDevice).toHaveBeenCalledWith({ filters });
  });

  it("returns undefined when the HID chooser is closed", async () => {
    const requestDevice = vi.fn().mockResolvedValue([]);
    vi.stubGlobal("navigator", { hid: { requestDevice } });
    await expect(requestLedger("hid")).resolves.toBeUndefined();
  });

  it("returns the USB device picked, filtered to Ledger", async () => {
    const device = { productName: "Nano S" };
    const requestDevice = vi.fn().mockResolvedValue(device);
    vi.stubGlobal("navigator", { usb: { requestDevice } });
    await expect(requestLedger("usb")).resolves.toBe(device);
    expect(requestDevice).toHaveBeenCalledWith({ filters });
  });

  it("returns undefined when the USB chooser is closed", async () => {
    const err = Object.assign(new Error("No device selected."), {
      name: "NotFoundError",
    });
    const requestDevice = vi.fn().mockRejectedValue(err);
    vi.stubGlobal("navigator", { usb: { requestDevice } });
    await expect(requestLedger("usb")).resolves.toBeUndefined();
  });

  it("passes on other USB failures", async () => {
    const err = Object.assign(new Error("Access denied."), {
      name: "SecurityError",
    });
    const requestDevice = vi.fn().mockRejectedValue(err);
    vi.stubGlobal("navigator", { usb: { requestDevice } });
    await expect(requestLedger("usb")).rejects.toBe(err);
  });
});
