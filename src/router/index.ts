import type { App } from "vue";
import { createWebHistory } from "vue-router";
import { handleHotUpdate } from "vue-router/auto-resolver";
import { RouterLink, RouterView } from "vue-router/experimental";
import { createAppRouter } from "./create";

declare module "vue-router" {
  interface RouteMeta {
    /** Opened in a window by a dApp or the extension: no app navigation. */
    modal?: boolean;
  }
  interface TypesConfig {
    Router: typeof router;
  }
}

const router = createAppRouter(createWebHistory(import.meta.env.BASE_URL));

if (import.meta.hot) handleHotUpdate(router);

/** The experimental router does not register its components. */
export function installRouter(app: App) {
  app.component("RouterLink", RouterLink);
  app.component("RouterView", RouterView);
  app.use(router);
}

export default router;
