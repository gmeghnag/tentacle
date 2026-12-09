/**
 * The page's build (docs/feat/web-app-chat.md §10, H1). `@tentacle/*` resolve
 * to `packages/*\/src` (the tsconfig `paths` map); `forbidNative` fails the
 * build on any React Native / Expo / Bun / Node import (split, never shim);
 * no inline script (no modulepreload polyfill), no sourcemaps, content-hashed
 * names. The hardening (SRI + CSP + digest) runs after, in `scripts/web-build.ts`.
 */
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { type Plugin, defineConfig } from "vite";
import { forbidNative } from "./build/forbid-native.ts";
import { laneCss } from "./src/block-lane.ts";

const pkg = (p: string) => fileURLToPath(new URL(`../../packages/${p}`, import.meta.url));

/** `virtual:lanes.css`: the lane classes generated from `block-lane.ts`. */
function lanesCss(): Plugin {
  const id = "virtual:lanes.css";
  const resolved = `\0${id}`;
  return {
    name: "tentacle-lanes-css",
    resolveId: (source) => (source === id ? resolved : null),
    load: (loaded) => (loaded === resolved ? laneCss() : null),
  };
}

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  base: "/",
  plugins: [forbidNative(), lanesCss(), react()],
  resolve: {
    alias: [
      { find: "@tentacle/client/web-link", replacement: pkg("client/src/web-link.ts") },
      { find: "@tentacle/client/secure-channel", replacement: pkg("client/src/secure-channel.ts") },
      {
        find: "@tentacle/transport/pq-webcrypto",
        replacement: pkg("transport/src/pq-webcrypto.ts"),
      },
      { find: "@tentacle/transport/noise", replacement: pkg("transport/src/noise-channel.ts") },
      {
        find: /^@tentacle\/(protocol|core|client|transport)$/,
        replacement: pkg("$1/src/index.ts"),
      },
    ],
    // The phone's modules import `marked` and `highlight.js` from `apps/mobile`: one copy, the page's.
    dedupe: ["highlight.js", "marked", "react", "react-dom"],
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    modulePreload: { polyfill: false },
    assetsInlineLimit: 0,
    cssCodeSplit: false,
    rollupOptions: {
      output: {
        entryFileNames: "assets/[name]-[hash].js",
        chunkFileNames: "assets/[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash][extname]",
      },
    },
  },
});
