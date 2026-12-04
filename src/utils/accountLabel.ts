import type { AccountInfo } from "@/types";

/** The account kind, as AccountIcon shows it. */
export function accountLabel(item: Partial<AccountInfo>) {
  if (item.appId) return "Multi-sig";
  if (item.subType === "hd") return "HD";
  if (item.subType === "rekey") return "Rekeyed";
  // Before any seedId/slot check: an Airgap HD key is on the device, not in Lute.
  if (item.airgap === "xhd") return "Airgap HD";
  if (item.airgap) return "Airgap";
  if (item.isHot) return "Algo25";
  if (item.seedId && item.slot != null) return "HD";
  if (item.slot != null) return "Ledger";
  if (item.isFalcon25) return "Falcon25";
  return "Watch";
}
