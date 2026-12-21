/** What decides the app shell around a page. */
export interface ShellInput {
  /** The page's `definePage({ meta: { modal } })`: opened in its own window. */
  modal: boolean | undefined;
  /** The web app, not the extension. */
  isWeb: boolean;
  /** Vuetify's display breakpoints: phone width, and desktop width. */
  xs: boolean;
  mdAndUp: boolean;
  /** The user opened the drawer from the app bar. */
  drawerToggled: boolean;
}

/** The app shell around a page, and whether it loads the home page's data. */
export interface Shell {
  appBar: boolean;
  bottomNav: boolean;
  /** The drawer is shown (open, or always there on desktop). */
  drawer: boolean;
  /** On desktop the drawer stays beside the page instead of overlaying it. */
  drawerPermanent: boolean;
  /** The logo and network chip sit in the drawer instead of the app bar. */
  drawerLogo: boolean;
  /** Prune Airgap requests, refresh accounts, and fetch the asset list. */
  startupWork: boolean;
}

/**
 * A modal page (connect, sign, …) is one request in its own small window:
 * no navigation away from it, and none of the home page's loading. Elsewhere,
 * a phone gets a bottom bar, and the web app on desktop moves the logo from
 * the app bar into a permanent drawer.
 */
export function appShell(i: ShellInput): Shell {
  const modal = !!i.modal;
  const drawerLogo = i.isWeb && i.mdAndUp && !modal;
  return {
    appBar: !drawerLogo,
    bottomNav: i.xs && !modal,
    drawer: !modal && (i.mdAndUp || i.drawerToggled),
    drawerPermanent: i.mdAndUp,
    drawerLogo,
    startupWork: !modal,
  };
}
