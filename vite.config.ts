import Vue from "@vitejs/plugin-vue";
import AutoImport from "unplugin-auto-import/vite";
import Components from "unplugin-vue-components/vite";
import { fileURLToPath } from "url";
import { defineConfig } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import { VitePWA } from "vite-plugin-pwa";
import sri from "vite-plugin-sri-gen";
import Vuetify, { transformAssetUrls } from "vite-plugin-vuetify";
import VueRouter from "vue-router/vite";
import { vuetifyStylesFallback } from "./scripts/vuetifyStylesFallback.ts";

const vuetifySettings = fileURLToPath(
  new URL("./src/styles/settings.scss", import.meta.url)
);

const connect = [
  "'self'",
  "*.nf.domains",
  "api.envoi.sh",
  "ipfs.algonode.dev",
  "asa-list.tinyman.org",
  "api.hay.app",
  "hayrouter.txnlab.dev",
  "*.lute.app",
  "*.nodely.dev",
  "*.nodely.io",
  "*.algonode.xyz",
  "*.algonode.network",
  "*.algorand.foundation",
  "www.google-analytics.com",
  "http://localhost:*",
  "wss:",
];
const csp = [
  "default-src 'self'",
  `connect-src ${connect.join(" ")}`,
  "img-src data: https: http:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self' 'wasm-unsafe-eval' www.googletagmanager.com blob:",
].join("; ");

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [
    VueRouter({
      dts: "src/route-map.d.ts",
    }),
    AutoImport({
      imports: [
        "vue",
        {
          "vue-router": ["onBeforeRouteLeave"],
        },
        "pinia",
        { "@/stores/app": ["useAppStore"] },
      ],
      // Committed src/auto-imports.d.ts is owned by vite.config.ext.mts, whose
      // imports are a superset (adds `browser`, used by shared components).
      dts: false,
      eslintrc: {
        enabled: true,
      },
      vueTemplate: true,
    }),
    Components({
      dts: "src/components.d.ts",
    }),
    Vue({
      template: { transformAssetUrls },
    }),
    // https://github.com/vuetifyjs/vuetify-loader/tree/master/packages/vite-plugin#readme
    Vuetify({
      autoImport: true,
      styles: { configFile: vuetifySettings },
    }),
    vuetifyStylesFallback(vuetifySettings),
    // No crypto polyfill (crypto-browserify, ~490 kB): only tweetnacl imports it,
    // for a fallback it never reaches in a browser, where self.crypto exists.
    nodePolyfills({ exclude: ["crypto"] }),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: [
        "favicon.ico",
        "favicon-gold.ico",
        "apple-touch-icon.png",
        "mask-icon.svg",
        "og-img.png",
      ],
      manifest: {
        name: "Lute",
        short_name: "Lute",
        description: "An Algorand Wallet",
        theme_color: "#000000",
        background_color: "#000000",
        icons: [
          {
            src: "pwa-192x192.png",
            sizes: "192x192",
            type: "image/png",
          },
          {
            src: "pwa-512x512.png",
            sizes: "512x512",
            type: "image/png",
          },
          {
            src: "maskable_icon.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
    }),
    sri({
      skipResources: ["https://www.googletagmanager.com/*"],
      importMapIntegrity: false,
    }),
  ],
  define: {
    "process.env": {},
    "process.version": JSON.stringify(process.version),
    __APP_VERSION__: JSON.stringify(process.env.npm_package_version),
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
    extensions: [".js", ".json", ".jsx", ".mjs", ".ts", ".tsx", ".vue"],
  },
  server: {
    port: 3031,
    headers: { "content-security-policy": csp },
  },
  build: {
    chunkSizeWarningLimit: 512,
    rollupOptions: {
      // Timing report only; slowest is vite-plugin-pwa generating the SW (expected).
      checks: { bundlerTimings: false },
      output: {
        codeSplitting: {
          groups: [
            {
              test: /node_modules\/algosdk/,
              name: "algosdk",
            },
          ],
        },
      },
      external: ["workbox-window"],
    },
    target: "esnext",
  },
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
    exclude: ["vuetify", "falcon-1024"],
  },
});
