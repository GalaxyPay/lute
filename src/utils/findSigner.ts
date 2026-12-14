import type { SecretContext } from "@/services/accountSecret";
import type { AccountInfo, LuteAccount } from "@/types";
import { keyAttrs } from "@/utils/acctInfo";
import { formatAddr } from "@/utils/formatAddr";
import { signingAddr } from "@/utils/signingAddr";

/** ARC-1 4100: the account is not one the user can sign with here. */
export const UNAUTHORIZED = 4100;

export interface SignerContext extends SecretContext {
  accounts: LuteAccount[];
  hotWallet?: boolean;
  acctInfo: AccountInfo[];
  info: { address: unknown; authAddr?: unknown }[];
  networkName: string;
}

/**
 * The wallet account that signs this txn, or an error saying why there is
 * none, worded for the dapp to show as is.
 */
export function findSigner(
  txn: { sender: { toString(): string } },
  authAddr: string | undefined,
  msig: { signerAddr: unknown } | undefined,
  ctx: SignerContext
): AccountInfo {
  const sender = txn.sender.toString();
  const addr = signingAddr(txn, authAddr, msig, ctx.info);
  let acct = ctx.acctInfo.find((a) => a.addr === addr);
  if (acct?.subType === "rekey") acct = ownKeyRow(acct, ctx);
  if (acct?.canSign) return acct;
  throw Error(signerProblem(sender, addr, acct, ctx), {
    cause: UNAUTHORIZED,
  });
}

/**
 * A rekey row says how its address's own transactions are signed: with the
 * key of the account it is rekeyed to, whose key type the row carries. Here
 * the address is the authorizer itself (another account is rekeyed to it,
 * or a multi-sig names it), and rekeying does not chain: its own key must
 * sign, whatever it is rekeyed to. So the key is described from the
 * address's own saved entry. Without one, Lute holds no key for it.
 */
function ownKeyRow(row: AccountInfo, ctx: SignerContext): AccountInfo {
  const own = ctx.accounts.find((a) => a.addr === row.addr);
  if (!own || (own.network && own.network !== ctx.networkName))
    return { ...row, canSign: false };
  const key = keyAttrs(own, ctx);
  return {
    ...own,
    title: row.title,
    info: row.info,
    globalIdx: ctx.accounts.indexOf(own),
    ns: row.ns,
    ...key,
    canSign: key.canSign && !(key.isHot && ctx.hotWallet === false),
  };
}

function signerProblem(
  sender: string,
  addr: string,
  acct: AccountInfo | undefined,
  ctx: SignerContext
) {
  const who = `Account ${formatAddr(addr)}`;
  // A watch account, or a multi-sig one in a request msigCheck skips.
  if (acct) return `${who} has no signing key in Lute`;
  const network = ctx.accounts.find((a) => a.addr === addr)?.network;
  if (network && network !== ctx.networkName)
    return `${who} is limited to ${network} in Lute, not ${ctx.networkName}`;
  if (addr !== sender)
    return `${formatAddr(sender)} is rekeyed to ${formatAddr(addr)}, which is not in Lute`;
  return `${who} is not in Lute`;
}
