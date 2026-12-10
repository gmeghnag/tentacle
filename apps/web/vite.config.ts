/**
 * The page's build (docs/feat/web-app-chat.md §10, H1). `@tentacle/*` resolve
 * to `packages/*\/src` (the tsconfig `paths` map); `forbidNative` fails the
 * build on any React Native / Expo / Bun / Node import (split, never shim);
 * no inline script (no modulepreload polyfill), no sourcemaps, content-hashed
 * names. The hardening (SRI + CSP + digest) runs after, in `scripts/web-build.ts`.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { type Plugin, defineConfig } from "vite";
import { SCENE3D_RENDERER_PATH } from "../../packages/core/src/scene3d/page.ts";
import { RENDERER_PAGE_PATH } from "../mobile/src/diagram-renderer-page.ts";
import { forbidNative } from "./build/forbid-native.ts";
import { PQ_WASM_VIRTUAL_ID, pqWasmSource } from "./build/pq-wasm-source.ts";
import { laneCss } from "./src/block-lane.ts";

const repo = (p: string) => fileURLToPath(new URL(`../../${p}`, import.meta.url));
const pkg = (p: string) => repo(`packages/${p}`);

/** `virtual:pq-wasm`: the committed aws-lc module, inlined in the SRI'd entry (`build/pq-wasm-source.ts`). */
function pqWasm(): Plugin {
  const resolved = `\0${PQ_WASM_VIRTUAL_ID}`;
  return {
    name: "tentacle-pq-wasm",
    resolveId: (source) => (source === PQ_WASM_VIRTUAL_ID ? resolved : null),
    load: (loaded) =>
      loaded === resolved
        ? pqWasmSource(new Uint8Array(readFileSync(pkg("transport/wasm/tentacle-pq.wasm"))))
        : null,
  };
}

/**
 * `virtual:scene3d-page`: the ONE committed scene3d viewer page as a string
 * (docs/feat/web-scene3d-view.md OD4). Reached only through a dynamic
 * `import()`, so it is a lazy chunk, never in the entry. `scripts/web-build.ts`
 * hashes the same file into the CSP.
 */
function scene3dPage(): Plugin {
  const id = "virtual:scene3d-page";
  const resolved = `\0${id}`;
  return {
    name: "tentacle-scene3d-page",
    resolveId: (source) => (source === id ? resolved : null),
    load: (loaded) =>
      loaded === resolved
        ? `export default ${JSON.stringify(readFileSync(repo(SCENE3D_RENDERER_PATH), "utf8"))};`
        : null,
  };
}

/**
 * `virtual:diagram-page`: the committed mermaid renderer page as a string
 * (docs/feat/web-inline-visuals.md OD3), a lazy chunk like the scene3d page;
 * `scripts/web-build.ts` hashes the same file into the CSP.
 */
function diagramPage(): Plugin {
  const id = "virtual:diagram-page";
  const resolved = `\0${id}`;
  return {
    name: "tentacle-diagram-page",
    resolveId: (source) => (source === id ? resolved : null),
    load: (loaded) =>
      loaded === resolved
        ? `export default ${JSON.stringify(readFileSync(repo(RENDERER_PAGE_PATH), "utf8"))};`
        : null,
  };
}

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
  plugins: [forbidNative(), lanesCss(), pqWasm(), scene3dPage(), diagramPage(), react()],
  resolve: {
    alias: [
      { find: "@tentacle/client/web-link", replacement: pkg("client/src/web-link.ts") },
      { find: "@tentacle/client/secure-channel", replacement: pkg("client/src/secure-channel.ts") },
      {
        find: "@tentacle/transport/pq-webcrypto",
        replacement: pkg("transport/src/pq-webcrypto.ts"),
      },
      { find: "@tentacle/transport/pq-wasm", replacement: pkg("transport/src/pq-wasm.ts") },
      {
        find: "@tentacle/transport/pq-web-select",
        replacement: pkg("transport/src/pq-web-select.ts"),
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
