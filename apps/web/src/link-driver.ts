/**
 * The page's effects (docs/feat/web-app-chat.md §2): runs `page.ts`'s effects
 * and feeds their outcomes back as events. Thin, every port injected so a test
 * drives it with fakes: the PQ detection, the mailbox `WebSocket`, randomness,
 * the clock and the ticker. Keys live in this object only (memory, eval D2).
 */
import { newWebLinkCode } from "@tentacle/client/web-link";
import type { Random } from "@tentacle/transport/noise";
import type { WebPqSelection } from "@tentacle/transport/pq-web-select";
import type { WebPq } from "@tentacle/transport/pq-webcrypto";
import { browserLabel } from "./browser-label.ts";
import { type PageEffect, type PageEvent, type PageState, pageStart, pageStep } from "./page.ts";
import {
  type StartInput,
  type WebSession,
  startWebSession,
  webChannelFactory,
} from "./web-session.ts";

export interface DriverDeps {
  /** Native WebCrypto first, then the WebAssembly fallback (`selectWebPq`). */
  readonly detect: () => Promise<WebPqSelection>;
  readonly WebSocket: typeof globalThis.WebSocket;
  readonly random: Random;
  readonly now: () => number;
  readonly origin: string;
  readonly userAgent: string;
  readonly version: string;
  readonly every: (fn: () => void, ms: number) => () => void;
  /** Test seam: how a session starts (default `startWebSession`). */
  readonly start?: (input: StartInput) => Promise<WebSession | null>;
  /** Test seam: the mailbox relay (default: S4's official one). */
  readonly relayUrl?: string;
}

export interface PageDriver {
  state(): PageState;
  session(): WebSession | null;
  subscribe(listener: () => void): () => void;
  startAgain(): void;
  /** «Disconnect this browser»: the page machine's `disconnect` (→ `ended{left}` + `close-session`). */
  disconnect(): void;
  dispose(): void;
}

export function createPageDriver(deps: DriverDeps): PageDriver {
  let state: PageState = pageStart().state;
  let pq: WebPq | null = null;
  let mailbox: WebSocket | null = null;
  let session: WebSession | null = null;
  let disposed = false;
  const listeners = new Set<() => void>();
  const emit = (): void => {
    for (const listener of [...listeners]) listener();
  };

  const dispatch = (event: PageEvent): void => {
    if (disposed) return;
    const step = pageStep(state, event);
    const changed = step.state !== state;
    state = step.state;
    for (const effect of step.effects) run(effect);
    if (changed) emit();
  };

  const currentRv = (): string | undefined =>
    state.kind === "linking" && "code" in state.link ? state.link.code?.rv : undefined;

  const run = (effect: PageEffect): void => {
    switch (effect.kind) {
      case "detect":
        void deps.detect().then((d) => {
          if (d.ok) pq = d.pq;
          dispatch(
            d.ok
              ? { kind: "detected" }
              : { kind: "detected", refusal: { native: d.native, wasm: d.wasm } },
          );
        });
        return;
      case "new-code":
        if (pq === null) return;
        void pq.generateIdentity().then((identity) => {
          const code = newWebLinkCode({
            random: deps.random,
            identity,
            origin: deps.origin,
            label: browserLabel(deps.userAgent),
            now: deps.now(),
            ...(deps.relayUrl ? { relayUrl: deps.relayUrl } : {}),
          });
          dispatch({ kind: "link", event: { kind: "code-ready", code } });
        });
        return;
      case "open-mailbox": {
        const rv = currentRv();
        if (rv === undefined) return;
        const ws = new deps.WebSocket(effect.url);
        mailbox = ws;
        ws.addEventListener("open", () =>
          dispatch({ kind: "link", event: { kind: "opened", rv, now: deps.now() } }),
        );
        ws.addEventListener("message", (e) => {
          if (typeof e.data === "string")
            dispatch({ kind: "link", event: { kind: "message", text: e.data } });
        });
        ws.addEventListener("close", (e) => {
          if (mailbox === ws) mailbox = null;
          dispatch({ kind: "link", event: { kind: "closed", rv, code: e.code } });
        });
        return;
      }
      case "close-mailbox":
        mailbox?.close();
        mailbox = null;
        return;
      case "dial": {
        if (pq === null) return;
        const factory = webChannelFactory(effect, {
          WebSocket: deps.WebSocket,
          random: deps.random,
          pq,
        });
        void (deps.start ?? startWebSession)({
          channelFactory: factory,
          sessionId: effect.granted.sessionId,
          scope: effect.granted.scope,
          version: deps.version,
          now: deps.now,
          onEnded: (why) => dispatch({ kind: "ended", why }),
        }).then((s) => {
          if (s === null) return;
          if (disposed || state.kind !== "connecting") {
            s.close();
            return;
          }
          session = s;
          dispatch({ kind: "attached" });
        });
        return;
      }
      case "close-session":
        session?.close();
        session = null;
        return;
    }
  };

  const stopTicker = deps.every(() => dispatch({ kind: "tick", now: deps.now() }), 1000);
  for (const effect of pageStart().effects) run(effect);

  return {
    state: () => state,
    session: () => session,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    startAgain: () => dispatch({ kind: "start-again" }),
    disconnect: () => dispatch({ kind: "disconnect" }),
    dispose() {
      disposed = true;
      stopTicker();
      mailbox?.close();
      session?.close();
    },
  };
}
