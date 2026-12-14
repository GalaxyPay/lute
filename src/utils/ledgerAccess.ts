/**
 * Ledger device access in the extension. Chrome cannot show its device chooser
 * (requestDevice) in a side panel or popup, but a device granted to the
 * extension's origin in a tab can be opened from any of its pages through
 * getDevices. So the extension asks for a Ledger once on its permissions page
 * (src/permissions) and from then on opens granted devices in place. The web
 * app asks in place.
 */

export const LEDGER_VENDOR_ID = 0x2c97;

export type LedgerTransport = "hid" | "usb";

/** Sent by the permissions page once the user has granted a Ledger. */
export const LEDGER_ALLOWED = "ledgerAllowed";

/**
 * Shows the browser's chooser, filtered to Ledger devices, and resolves to
 * the device picked, or undefined if the user closed it without picking one.
 * WebHID resolves to an empty list in that case, WebUSB rejects with
 * NotFoundError: both mean "none chosen" here. Needs a user gesture.
 */
export async function requestLedger(
  transport: LedgerTransport
): Promise<HIDDevice | USBDevice | undefined> {
  const filters = [{ vendorId: LEDGER_VENDOR_ID }];
  if (transport === "hid") {
    const devices = await navigator.hid.requestDevice({ filters });
    return devices[0];
  }
  try {
    return await navigator.usb.requestDevice({ filters });
  } catch (err: any) {
    if (err?.name === "NotFoundError") return undefined;
    throw err;
  }
}
