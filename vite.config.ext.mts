import Vue from "@vitejs/plugin-vue";
import { dirname, relative } from "node:path";
import Components from "unplugin-vue-components/vite";
import AutoImport from "unplugin-auto-import/vite";
import { defineConfig, type UserConfig } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import Vuetify, { transformAssetUrls } from "vite-plugin-vuetify";
import VueRouter from "vue-router/vite";
import packageJson from "./package.json" with { type: "json" };
import { isDev, port, r } from "./scripts/utils.js";
import { vuetifyStylesFallback } from "./scripts/vuetifyStylesFallback.js";

export const sharedConfig: UserConfig = {
  root: r("src"),
  // Separate from the web app's cache (vite.config.ts): when `pnpm dev` and
  // `pnpm devx` run together, a shared one is re-optimized by each in turn
  // and the other serves stale dependency chunks (504).
  cacheDir: r("node_modules/.vite-ext"),
  resolve: {
    alias: {
      "@/": `${r("src")}/`,
    },
  },
  define: {
    __DEV__: isDev,
    __NAME__: JSON.stringify(packageJson.name),
    __APP_VERSION__: JSON.stringify(packageJson.version),
  },
  plugins: [
    VueRouter({
      dts: "src/route-map.d.ts",
    }),
    Vue({ template: { transformAssetUrls } }),
    Vuetify({
      autoImport: true,
      styles: { configFile: r("src/styles/settings.scss") },
    }),
    vuetifyStylesFallback(r("src/styles/settings.scss")),

    AutoImport({
      imports: [
        "vue",
        {
          "vue-router": ["onBeforeRouteLeave"],
        },
        "pinia",
        { "@/stores/app": ["useAppStore"] },
        {
          "webextension-polyfill": [["=", "browser"]],
        },
      ],
      dts: r("src/auto-imports.d.ts"),
      eslintrc: {
        enabled: true,
      },
      vueTemplate: true,
    }),
    // https://github.com/antfu/unplugin-vue-components
    Components({
      dirs: [r("src/components")],
      // generate `components.d.ts` for ts support with Volar
      dts: r("src/components.d.ts"),
    }),
    // No crypto polyfill (crypto-browserify, ~490 kB): only tweetnacl imports it,
    // for a fallback it never reaches in a browser, where self.crypto exists.
    nodePolyfills({ exclude: ["crypto"] }),

    // rewrite assets to use relative path
    {
      name: "assets-rewrite",
      enforce: "post",
      apply: "build",
      transformIndexHtml(html, { path }) {
        return html.replace(
          /"\/assets\//g,
          `"${relative(dirname(path), "/assets")}/`
        );
      },
    },
  ],
  optimizeDeps: {
    include: [
      "@algorandfoundation/algokit-utils",
      "@algorandfoundation/algokit-utils/types/algorand-client",
      "@algorandfoundation/algokit-utils/types/app-arc56",
      "@algorandfoundation/algokit-utils/types/app-client",
      "@algorandfoundation/algokit-utils/types/app-factory",
      "@algorandfoundation/algokit-utils/types/composer",
      "@galaxypay/lute-airgap/qr-dom",
      "@galaxypay/lute-airgap/web",
      "@ledgerhq/hw-transport-webhid",
      "@ledgerhq/hw-transport-webusb",
      "@noble/hashes/hmac.js",
      "@noble/hashes/sha2.js",
      "@scure/bip32",
      "@scure/bip39",
      "@scure/bip39/wordlists/english.js",
      "ledger-algorand-js",
      "micro-key-producer/slip10.js",
      "vite-plugin-node-polyfills/shims/buffer",
    ],
    exclude: ["vue-demi", "vuetify", "falcon-1024"],
  },
};

function entryFileNames(chunk: any) {
  return chunk.name === "client"
    ? "assets/[name].js"
    : "assets/[name]-[hash].js";
}

export default defineConfig(({ command }) => ({
  ...sharedConfig,
  base: command === "serve" ? `http://localhost:${port}/` : "/dist/",
  server: {
    port,
    hmr: {
      host: "localhost",
    },
    origin: `http://localhost:${port}`,
  },
  build: {
    watch: isDev ? {} : undefined,
    outDir: r("extension/dist"),
    emptyOutDir: false,
    sourcemap: isDev ? "inline" : false,
    // https://developer.chrome.com/docs/webstore/program_policies/#:~:text=Code%20Readability%20Requirements
    terserOptions: {
      mangle: false,
    },
    chunkSizeWarningLimit: 512,
    rollupOptions: {
      input: {
        client: r("src/ext/client.ts"),
        main: r("src/main/index.html"),
        options: r("src/options/index.html"),
        popup: r("src/popup/index.html"),
        permissions: r("src/permissions/index.html"),
      },
      checks: { bundlerTimings: false },
      output: {
        entryFileNames,
        codeSplitting: {
          groups: [
            {
              test: /node_modules\/algosdk/,
              name: "algosdk",
            },
          ],
        },
      },
    },
  },
  test: {
    globals: true,
    environment: "jsdom",
  },
}));
