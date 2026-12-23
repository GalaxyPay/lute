/**
 * Lute's terms of use. Bump TERMS_VERSION (and TERMS_DATE) for a material
 * change: every user is then asked to agree again. Wording fixes that don't
 * change what is agreed to leave the version alone.
 */
export const TERMS_VERSION = 1;
export const TERMS_DATE = "December 23, 2026";

export const TERMS: { title: string; body: string }[] = [
  {
    title: "Self-custody",
    body: "Your keys stay on your device. Galaxy Pay, LLC cannot see, recover, freeze or reverse anything. You alone are responsible for your recovery phrases, passwords and devices.",
  },
  {
    title: "Use at your own risk",
    body: 'Lute is free, open-source software provided "as is", without warranty of any kind. It may contain defects. Blockchain transactions are final.',
  },
  {
    title: "No liability",
    body: "To the fullest extent the law allows, Galaxy Pay, LLC and Lute contributors are not liable for any loss of funds, data or profit from your use of Lute, whether caused by misuse, mistakes, defects or a compromised device.",
  },
  {
    title: "Third parties",
    body: "dApps, nodes, swap routers and price data are run by others. We don't control or vouch for them.",
  },
  {
    title: "Not advice",
    body: "Nothing in Lute is financial, investment, tax or legal advice.",
  },
  {
    title: "Changes",
    body: "We may update these terms. You'll be asked to agree again before continuing.",
  },
];

/** What the "app" store keeps under "terms" once the user agrees. */
export interface TermsAgreement {
  version: number;
  agreedAt: number;
}
