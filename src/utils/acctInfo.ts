/**
 * The account list the app shows and signs from: each saved account, the
 * accounts rekeyed to it and, for an HD account, its sibling addresses.
 * A pure function of the store's state, so the store's getter, findSigner
 * and the tests share one definition.
 */
import { secretStatus, type SecretContext } from "@/services/accountSecret";
import type { AccountHD, AccountInfo, LuteAccount, NsObject } from "@/types";
import { formatAddr } from "@/utils/formatAddr";

export interface AcctInfoState extends SecretContext {
  accounts: LuteAccount[];
  info: AccountHD[];
  nsObj: NsObject;
  signingData: boolean;
  networkName: string;
  hotWallet: boolean;
}

/**
 * What kind of key signs for `acct` itself, from the account's own entry
 * and the key stores. Says nothing of an account it may be rekeyed to.
 */
export function keyAttrs(acct: LuteAccount, s: SecretContext) {
  const secret = secretStatus(acct, s);
  // An airgapped account signs with its own key type, held elsewhere.
  const isFalcon25 = acct.airgap
    ? acct.airgap === "falcon25"
    : s.falcon25Seeds.some((f) => f.id === acct.addr) ||
      s.keystore.some((k) => k.id === `falcon25:${acct.addr}`);
  const isHot =
    !acct.airgap &&
    !isFalcon25 &&
    (s.keys.includes(acct.addr) ||
      s.keystore.some((k) => k.id === `algo25:${acct.addr}`));
  const canSign = isHot || isFalcon25 || acct.slot != null || !!acct.airgap;
  return { isHot, isFalcon25, canSign, secret };
}

export function buildAcctInfo(s: AcctInfoState): AccountInfo[] {
  const val: AccountInfo[] = [];
  s.accounts
    .filter((a) => s.signingData || !a.network || a.network === s.networkName)
    .forEach((a) => {
      const info = s.info.find((i) => i.address === a.addr);
      const { isHot, isFalcon25, canSign, secret } = keyAttrs(a, s);
      if (isHot && !s.hotWallet) return;
      const authAcct = s.accounts.find(
        (a) => a.addr === info?.authAddr?.toString()
      );
      const auth = authAcct && keyAttrs(authAcct, s);
      const globalIdx = s.accounts.findIndex((ga) => ga.addr === a.addr);
      if (!auth || (!canSign && !a.appId && !auth.canSign)) {
        val.push({
          ...a,
          title: formatAddr(a.addr),
          isHot,
          isFalcon25,
          canSign,
          secret,
          info,
          globalIdx,
          ns: s.nsObj[a.addr],
        });
      }
      if (canSign || a.appId) {
        s.info
          .filter((i) => i.authAddr?.toString() === a.addr)
          .sort((x, y) => x.address.localeCompare(y.address))
          .forEach((i) => {
            val.push({
              addr: i.address,
              // A saved watch account rekeyed here keeps its nickname.
              name: s.accounts.find((sa) => sa.addr === i.address)?.name,
              title: formatAddr(i.address),
              isHot: false,
              isFalcon25,
              canSign,
              secret,
              subType: "rekey",
              airgap: a.airgap,
              info: i,
              globalIdx,
              ns: s.nsObj[i.address],
            });
          });
      }
      if (a.xpub) {
        s.info
          .filter((i) => i.sibling === a.addr)
          .sort((x, y) => x.addrIdx! - y.addrIdx!)
          .forEach((i) => {
            val.push({
              addr: i.address,
              title: formatAddr(i.address),
              isHot: false,
              isFalcon25: false,
              canSign,
              secret,
              subType: "hd",
              info: i,
              globalIdx,
              ns: s.nsObj[i.address],
              slot: a.slot,
              seedId: a.seedId,
            });
          });
      }
    });
  return val;
}
