import type { App } from "vue";
import { createWebHistory } from "vue-router";
import { handleHotUpdate, resolver } from "vue-router/auto-resolver";
import {
  experimental_createRouter,
  RouterLink,
  RouterView,
} from "vue-router/experimental";
import { OptionsApiPlugin } from "vue-router/options-api";

declare module "vue-router" {
  interface RouteMeta {
    /** Opened in a window by a dApp or the extension: no app navigation. */
    modal?: boolean;
  }
  interface TypesConfig {
    Router: typeof router;
  }
}

const router = experimental_createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  resolver,
});

router.beforeEach(async (to) => {
  const actions = ["connect", "sign", "auth", "swap", "network", "sync"];
  const action = to.query.action?.[0];
  if (action && actions.includes(action)) {
    const { action: _, ...query } = to.query;
    return { path: `/${action}`, query };
  }
  if (to.path.includes("/main/index.html")) return { path: "/" };
});

if (import.meta.hot) handleHotUpdate(router);

/** The experimental router does not register its components. */
export function installRouter(app: App) {
  app.component("RouterLink", RouterLink);
  app.component("RouterView", RouterView);
  app.use(router);
  // Vuetify reads $route and $router (R0135 without this plugin).
  app.use(OptionsApiPlugin, { router });
}

export default router;
