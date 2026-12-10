import { detectWasmPq } from "@tentacle/transport/pq-wasm";
import { selectWebPq } from "@tentacle/transport/pq-web-select";
import { detectWebCryptoPq } from "@tentacle/transport/pq-webcrypto";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "virtual:lanes.css";
import { pqWasmBytes } from "virtual:pq-wasm";
import "./styles.css";
import { App } from "./App.tsx";
import { type Modality, modalityAfter } from "./input-modality.ts";
import { createPageDriver } from "./link-driver.ts";

// Presentation only: lets the CSS show the neutral focus ring on text fields after keyboard use.
let modality: Modality = "pointer";
for (const type of ["keydown", "pointerdown"] as const) {
  addEventListener(
    type,
    (e) => {
      modality = modalityAfter(e, modality);
      document.documentElement.dataset.input = modality;
    },
    { capture: true, passive: true },
  );
}

const driver = createPageDriver({
  // Native WebCrypto first; aws-lc in WebAssembly only where it refuses (docs/feat/web-pq-wasm.md).
  detect: () =>
    selectWebPq({
      native: () => detectWebCryptoPq(globalThis.crypto?.subtle),
      wasm: () =>
        detectWasmPq({
          WebAssembly: globalThis.WebAssembly,
          bytes: pqWasmBytes,
          random: (out) => {
            crypto.getRandomValues(out);
          },
        }),
    }),
  WebSocket: globalThis.WebSocket,
  random: (n) => crypto.getRandomValues(new Uint8Array(n)),
  now: () => Date.now(),
  origin: location.origin,
  userAgent: navigator.userAgent,
  version: "0.14.0",
  every: (fn, ms) => {
    const id = setInterval(fn, ms);
    return () => clearInterval(id);
  },
});
// Keys live in this tab's memory only: closing it drops them (eval D2).
addEventListener("pagehide", () => driver.dispose());

const root = document.getElementById("root");
if (root !== null) {
  createRoot(root).render(
    <StrictMode>
      <App driver={driver} />
    </StrictMode>,
  );
}
