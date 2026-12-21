import { fileURLToPath } from "node:url";
import AutoImport from "unplugin-auto-import/vite";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";
import VueRouter from "vue-router/vite";

const src = (p: string) => fileURLToPath(new URL(p, import.meta.url));

/**
 * Router tests navigate, which loads each page's component; with no SFC
 * compiler here, every page loads as an empty component instead.
 */
function stubPages(): Plugin {
  const stub = "\0page-stub";
  return {
    name: "stub-pages",
    enforce: "pre",
    resolveId: (id) =>
      /[\\/]src[\\/]pages[\\/][^?]*\.vue$/.test(id) ? stub : undefined,
    load: (id) =>
      id === stub ? "export default { render: () => null };" : undefined,
  };
}

export default defineConfig({
  plugins: [
    // Same options as vite.config.ts: builds the resolver from src/pages and
    // each page's definePage(), which the router tests check.
    VueRouter({
      dts: false,
      caseSensitive: false,
      trailingSlash: "ignore",
      experimental: { paramParsers: true },
    }),
    stubPages(),
    // Source modules use the auto-imported store; in tests it resolves to a
    // plain stub (see the alias below) so no Vuetify or network is loaded.
    AutoImport({
      imports: [{ "@/stores/app": ["useAppStore"] }],
      dts: false,
    }),
  ],
  resolve: {
    alias: [
      { find: /^@\/stores\/app$/, replacement: src("./tests/stubs/store.ts") },
      { find: /^@\//, replacement: src("./src/") },
    ],
  },
  define: {
    __APP_VERSION__: JSON.stringify("test"),
  },
  test: {
    environment: "node",
    setupFiles: ["tests/setup.ts"],
    testTimeout: 60_000,
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["tests/**/*.test.ts"],
          exclude: ["tests/localnet/**"],
        },
      },
      {
        // Against a running algokit localnet: `algokit localnet start`.
        extends: true,
        test: {
          name: "localnet",
          include: ["tests/localnet/**/*.test.ts"],
          globalSetup: ["tests/localnet/globalSetup.ts"],
          testTimeout: 120_000,
        },
      },
    ],
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,vue}"],
      exclude: ["src/clients/**", "src/**/*.d.ts"],
      reporter: ["text", "html"],
    },
  },
});
