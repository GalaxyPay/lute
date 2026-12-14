/**
 * Whether the QR scanner may start the camera, and if not, which help to
 * show. Only the extension needs this. Chrome shows no permission prompt in
 * a side panel or popup: getUserMedia there fails as if the user had said
 * no. A permission granted to the extension's origin in a normal tab holds
 * for all its pages, so the extension opens its permissions page in a tab
 * (src/permissions) for the user to allow it once. The web app asks in place.
 */
import type { CameraFailure } from "@galaxypay/lute-airgap/qr-dom";

/**
 * - `scan`: start the camera;
 * - `allow`: offer the permissions page, which asks for the permission in a tab;
 * - `blocked`: the user blocked the camera for Lute; only the browser's
 *   settings can undo that.
 */
export type CameraAccess = "scan" | "allow" | "blocked";

/**
 * Maps the camera permission (undefined where the browser cannot say, as in
 * Firefox) and, after a failed start, the scan's failure, to what to do.
 * A failure other than `denied` is not about permission: the scanner shows
 * it as it is.
 */
export function cameraAccess(
  permission: PermissionState | undefined,
  failure?: CameraFailure
): CameraAccess {
  if (permission === "denied") return "blocked";
  if (failure === "denied") return "allow";
  if (permission === "prompt") return "allow";
  return "scan";
}

/**
 * The camera's permission status, to read and to watch for changes, or
 * undefined where the browser does not support querying it.
 */
export async function cameraPermission(): Promise<
  PermissionStatus | undefined
> {
  try {
    return await navigator.permissions?.query({
      name: "camera" as PermissionName,
    });
  } catch {
    // Firefox throws a TypeError for "camera".
    return undefined;
  }
}

/**
 * Asks for the camera and lets it go at once: the permissions page needs only
 * the permission, not the picture. Rejects as getUserMedia does.
 */
export async function requestCamera() {
  const stream = await navigator.mediaDevices.getUserMedia({ video: true });
  stream.getTracks().forEach((t) => t.stop());
}

/**
 * Chrome's settings page for the extension's site permissions, where a
 * blocked camera can be allowed again.
 */
export function cameraSettingsUrl(extensionId: string) {
  return `chrome://settings/content/siteDetails?site=${encodeURIComponent(
    `chrome-extension://${extensionId}`
  )}`;
}
