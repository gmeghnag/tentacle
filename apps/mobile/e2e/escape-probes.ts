/**
 * The escape suite's probe listener (docs/feat/model-artifacts.md T8.1, flow 30).
 *
 * The hostile fixture (`fixtures/escape.html`) aims EVERY probe at one URL —
 * `__PROBE__?p=<name>` — so this server is the only thing that can answer the
 * question the suite asks: did the artifact reach the network? A screen claim ("the
 * viewer says network off") proves nothing; a recorded hit proves an escape, and
 * its absence (with `EXPECT=none`) proves the CP + navigation block held for that
 * open. One probe (the fetch) must arrive after "Allow network", which is what
 * makes the first check non-vacuous (`30-escape-hits.js`).
 *
 * Pure and injectable: a flow test drives it over real HTTP on loopback, and the
 * harness starts it once per run. A probe whose name is empty is recorded as
 * `"unnamed <METHOD> <path>"` — never dropped, or a silent probe would read as
 * "blocked"; the method and path say WHAT reached it (docs/fix/mobile-e2e-reds.md).
 */
export interface ProbeListener {
  /** `http://127.0.0.1:<port>`: what the fixture's `__PROBE__` is replaced with. */
  readonly url: string;
  /** Every probe that arrived, in order, by its `?p=<name>`. */
  readonly hits: () => readonly string[];
  /**
   * Nameless requests from a NON-browser client (no WebKit user agent): another
   * local process probing ports, never the artifact — kept, reported, not counted
   * (docs/fix/mobile-e2e-reds.md: a `POST /mcp` hit the full suite).
   */
  readonly strays: () => readonly string[];
  /** A flow ended or restarted: forget what was seen (each open has its own). */
  reset(): void;
  stop(): void;
}

export function startProbeListener(): ProbeListener {
  let seen: string[] = [];
  let strays: string[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    fetch(req) {
      const url = new URL(req.url);
      // A WebSocket upgrade and an ordinary GET both land here, and both ARE the
      // escape: recording the REQUEST is the whole point (nothing is answered
      // with a WebSocket, so a page cannot use this to talk back).
      const name = url.searchParams.get("p");
      const agent = req.headers.get("user-agent") ?? "";
      if (name !== null) {
        seen = [...seen, name];
      } else if (agent.includes("AppleWebKit")) {
        // Every WebView request carries WebKit's agent: a nameless one is still an escape.
        seen = [...seen, `unnamed ${req.method} ${url.pathname}`];
      } else {
        strays = [...strays, `${req.method} ${url.pathname} ua=${agent === "" ? "-" : agent}`];
      }
      return new Response("probe", { headers: { "content-type": "text/plain" } });
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    hits: () => seen,
    strays: () => strays,
    reset: () => {
      seen = [];
      strays = [];
    },
    stop: () => server.stop(true),
  };
}

/**
 * The fixture's bytes with `__PROBE__` replaced by a real listener address. The
 * fixture on disk keeps the placeholder, so the escape suite never embeds a port
 * (one run's 54321 is the next run's something else).
 */
export function escapeFixture(html: string, probeUrl: string): string {
  return html.split("__PROBE__").join(probeUrl);
}

/**
 * How long a `none` check watches the listener AFTER the flow has seen the page on
 * screen: longer than the fixture's last timed probe (the meta refresh at 3 s), so
 * an escape it schedules lands inside the window. An observation window, not a
 * synchronisation point: the sync is the flow's wait for the page itself.
 */
export const ESCAPE_HOLD_MS = 4000;
/** How long a `fetch` check may wait for the reloaded page's fetch to land. */
export const ESCAPE_FETCH_TIMEOUT_MS = 15_000;
const ESCAPE_POLL_MS = 50;

/**
 * The listener's answer once the flow's question is DECIDED (docs/fix/
 * artifact-network-ios27.md: on iOS 27.2 the page after "Allow network" reloads
 * ~1.5 s later than on 26.5, and an immediate read saw `[]` while the fetch was
 * still on its way):
 * - `fetch`: as soon as the fetch probe has arrived, or the hits at the timeout
 *   (the flow then fails with them);
 * - `none`: as soon as ANY probe has arrived (fail fast), else `[]` after the
 *   whole hold window;
 * - anything else: the hits now (the old one-shot read).
 */
export async function settleEscapeHits(
  read: () => readonly string[],
  expect: string | undefined,
  options: { readonly holdMs?: number; readonly timeoutMs?: number; readonly pollMs?: number } = {},
): Promise<readonly string[]> {
  if (expect !== "none" && expect !== "fetch") {
    return read();
  }
  const limit =
    expect === "none"
      ? (options.holdMs ?? ESCAPE_HOLD_MS)
      : (options.timeoutMs ?? ESCAPE_FETCH_TIMEOUT_MS);
  const decided = (hits: readonly string[]): boolean =>
    expect === "none" ? hits.length > 0 : hits.includes("fetch");
  const deadline = Date.now() + limit;
  for (;;) {
    const hits = read();
    if (decided(hits) || Date.now() >= deadline) {
      return hits;
    }
    await Bun.sleep(Math.min(options.pollMs ?? ESCAPE_POLL_MS, Math.max(0, deadline - Date.now())));
  }
}
