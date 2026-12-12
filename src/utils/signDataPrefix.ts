/**
 * Byte prefixes a sign-in must never be signed with.
 *
 * A sign-in signs 64 bytes, sha256(data) || sha256(authenticatorData), with
 * the account's key. Algorand verifies a delegated LogicSig by checking the
 * account's signature over "Program" followed by the program's bytes. A dapp
 * can grind its sign-in message (about 2^77 SHA-256 work, done once and
 * then reusable) until those 64 bytes read as "Program" plus a TEAL program
 * that always approves. The sign-in signature would then authorize that
 * program to spend everything the account holds.
 *
 * "MsigProgram" (a multisig's delegated LogicSig) and "ProgData" (data
 * signed for a program to check) are refused too, as a cheap backstop.
 * "TX" is not refused: a transaction this short cannot decode. Nor is "MX",
 * the older message-signing prefix, which nothing on chain verifies.
 */
const REFUSED = ["Program", "MsigProgram", "ProgData"].map((p) => ({
  prefix: p,
  bytes: new TextEncoder().encode(p),
}));

/** The refused prefix `toSign` starts with, or undefined if none. */
export function refusedSignDataPrefix(toSign: Uint8Array): string | undefined {
  return REFUSED.find(
    ({ bytes }) =>
      toSign.length >= bytes.length && bytes.every((b, i) => toSign[i] === b)
  )?.prefix;
}
