/**
 * The extension's permissions page (src/permissions). A side panel or popup
 * cannot show the browser's camera prompt or device chooser, so Lute opens
 * this page in a tab for the user to grant access once; it then holds for all
 * of Lute's extension pages.
 */

export type PermissionKind = "camera" | "ledger";

export const PERMISSION_KINDS: readonly PermissionKind[] = ["camera", "ledger"];

/** The page's path within the extension, asking for `kind`. */
export function permissionsPagePath(kind: PermissionKind) {
  return `dist/permissions/index.html?for=${kind}`;
}

/** Reads which permission the page was opened for; camera by default. */
export function permissionKind(search: string): PermissionKind {
  const kind = new URLSearchParams(search).get("for");
  return PERMISSION_KINDS.find((k) => k === kind) ?? "camera";
}

/** Opens the permissions page in a new tab, asking for `kind`. */
export function openPermissionsPage(kind: PermissionKind) {
  return browser.tabs.create({
    url: browser.runtime.getURL(permissionsPagePath(kind)),
  });
}
