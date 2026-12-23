import { defineConfig } from "vite";
import { sharedConfig } from "./vite.config.ext.mjs";
import { isDev, r } from "./scripts/utils.js";
import packageJson from "./package.json" with { type: "json" };

// Single-file IIFE bundles for the extension, picked by LUTE_ENTRY:
// - background: the service worker
// - content: the content script
// - client: for `pnpm devx` only; the manifest needs dist/assets/client.js,
//   which the dev server never writes (production builds get it from
//   vite.config.ext.mts).
const entries = {
  background: {
    entry: "src/ext/background/main.ts",
    outDir: "extension/dist/background",
    fileName: "index.mjs",
    name: packageJson.name,
  },
  content: {
    entry: "src/ext/contentScripts/index.ts",
    outDir: "extension/dist/contentScripts",
    fileName: "index.global.js",
    name: packageJson.name,
  },
  client: {
    entry: "src/ext/client.ts",
    outDir: "extension/dist/assets",
    fileName: "client.js",
    name: "luteClient",
  },
};

const key = process.env.LUTE_ENTRY as keyof typeof entries;
const target = entries[key];
if (!target) {
  throw new Error(
    `Set LUTE_ENTRY to one of: ${Object.keys(entries).join(", ")}`
  );
}

export default defineConfig({
  ...sharedConfig,
  define: {
    ...sharedConfig.define,
    // https://github.com/vitejs/vite/issues/9320
    // https://github.com/vitejs/vite/issues/9186
    "process.env.NODE_ENV": JSON.stringify(
      isDev ? "development" : "production"
    ),
  },
  build: {
    watch: isDev ? {} : undefined,
    outDir: r(target.outDir),
    cssCodeSplit: false,
    emptyOutDir: false,
    sourcemap: isDev ? "inline" : false,
    lib: {
      entry: r(target.entry),
      name: target.name,
      formats: ["iife"],
    },
    rollupOptions: {
      output: {
        entryFileNames: target.fileName,
        extend: true,
      },
    },
  },
});
