import type { RouterHistory } from "vue-router";
import { resolver } from "vue-router/auto-resolver";
import { experimental_createRouter as createRouter } from "vue-router/experimental";

/** Pages the extension opens with `?action=…` on its entry page. */
export const ACTIONS = ["connect", "sign", "auth", "swap", "network", "sync"];

/** The extension's entry page; routes match case and trailing slash loosely. */
const ENTRY = /\/main\/index\.html\/?$/i;

/**
 * The app's router on the given history. Kept apart from `./index`, which
 * builds the browser router on import, so tests can use memory history.
 */
export function createAppRouter(history: RouterHistory) {
  const router = createRouter({ history, resolver });

  router.beforeEach((to) => {
    // The extension's windows and side panel load dist/main/index.html.
    if (!ENTRY.test(to.path)) return;
    const action = to.query.action?.[0];
    if (action && ACTIONS.includes(action)) {
      const { action: _, ...query } = to.query;
      return { path: `/${action}`, query };
    }
    return { path: "/" };
  });

  return router;
}
