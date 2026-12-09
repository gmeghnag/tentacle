import { detectWebCryptoPq } from "@tentacle/transport/pq-webcrypto";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "virtual:lanes.css";
import "./styles.css";
import { App } from "./App.tsx";
import { createPageDriver } from "./link-driver.ts";

const driver = createPageDriver({
  detect: () => detectWebCryptoPq(globalThis.crypto?.subtle),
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
