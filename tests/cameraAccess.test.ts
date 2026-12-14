// The extension's camera checks: when the QR scanner starts the camera, and
// when it sends the user to the permissions page or the browser's settings.
import {
  cameraAccess,
  cameraPermission,
  cameraSettingsUrl,
  requestCamera,
} from "@/utils/cameraAccess";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("cameraAccess", () => {
  it.each([
    ["granted", undefined, "scan"],
    ["prompt", undefined, "allow"],
    ["denied", undefined, "blocked"],
    // Firefox cannot say: try the camera.
    [undefined, undefined, "scan"],
    // A side panel refuses without a prompt: allow it in a tab.
    ["prompt", "denied", "allow"],
    [undefined, "denied", "allow"],
    ["granted", "denied", "allow"],
    ["denied", "denied", "blocked"],
    // Not about permission: the scanner shows these itself.
    ["granted", "not-found", "scan"],
    ["granted", "in-use", "scan"],
  ] as const)("permission %s, failure %s: %s", (state, failure, want) => {
    expect(cameraAccess(state, failure)).toBe(want);
  });
});

describe("cameraPermission", () => {
  it("queries the camera permission", async () => {
    const status = { state: "prompt" };
    const query = vi.fn(async () => status);
    vi.stubGlobal("navigator", { permissions: { query } });
    expect(await cameraPermission()).toBe(status);
    expect(query).toHaveBeenCalledWith({ name: "camera" });
  });

  it("is undefined where camera cannot be queried", async () => {
    vi.stubGlobal("navigator", {
      permissions: {
        query: async () => {
          throw new TypeError("'camera' is not a valid value");
        },
      },
    });
    expect(await cameraPermission()).toBeUndefined();
    vi.stubGlobal("navigator", {});
    expect(await cameraPermission()).toBeUndefined();
  });
});

describe("requestCamera", () => {
  it("asks for video and stops every track at once", async () => {
    const tracks = [{ stop: vi.fn() }, { stop: vi.fn() }];
    const getUserMedia = vi.fn(async () => ({ getTracks: () => tracks }));
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
    await requestCamera();
    expect(getUserMedia).toHaveBeenCalledWith({ video: true });
    tracks.forEach((t) => expect(t.stop).toHaveBeenCalledOnce());
  });

  it("rejects as getUserMedia does", async () => {
    const denied = Object.assign(new Error("Permission denied"), {
      name: "NotAllowedError",
    });
    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: async () => {
          throw denied;
        },
      },
    });
    await expect(requestCamera()).rejects.toBe(denied);
  });
});

describe("cameraSettingsUrl", () => {
  it("opens Chrome's settings for the extension's own site", () => {
    expect(cameraSettingsUrl("abc")).toBe(
      "chrome://settings/content/siteDetails?site=chrome-extension%3A%2F%2Fabc"
    );
  });
});
