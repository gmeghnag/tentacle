/**
 * Which daemon a `/remote-control` hop dials (docs/feat/remote-access.md RA1,
 * D7–D9), pure: the pick, and the two refusals it can answer with. The dial
 * itself, the URL's `serveId` route and the 401 mapping are RA3′'s.
 *
 * The whole pick reads facts the laptop already has: the daemon RECORDS another
 * process wrote (`readDaemonRecords`, freshness the caller's — RA3′ passes
 * `freshWithinMs: DEFAULT_STALE_AFTER_MS` as `pairTargetOf` does) and the alive
 * predicate. Nothing here dials, spawns or writes.
 */
import { type DaemonRecord, isLoopbackHost } from "@tentacle/daemon";
import { projectRecordOf } from "./pair.ts";

/**
 * D7: the ONE line for a daemon the hop cannot authenticate against. A daemon
 * bound off loopback needs its token, and the record does not say whether one is
 * set — so RA3′ maps the dial's 401 to this same text (one words it, twice used).
 */
export const DAEMON_TOKEN_REFUSAL =
  "the daemon requires a token — start it on loopback without --token, or attach it by URL with tentacle attach ws://…";

/**
 * OD2 reversed (docs/fix/remote-control-start.md D2): a running daemon that wants
 * a DIFFERENT token is refused — never stripped, restarted or aligned — and this
 * line names the VARIABLE, never the secret.
 */
export const DAEMON_TOKEN_MISMATCH =
  "the daemon requires a different token than TENTACLE_REMOTE_TOKEN — set the daemon's token in TENTACLE_REMOTE_TOKEN, or stop it: tentacle daemon stop";

/** D8: a `wss` loopback daemon, whose certificate the laptop does not know. */
export const DAEMON_TLS_REFUSAL =
  "the daemon serves TLS — remote control dials plain loopback only; attach it with tentacle attach ws://… (its --ca-cert decides trust)";

export type DaemonPick =
  | { readonly kind: "found"; readonly record: DaemonRecord; readonly url: string }
  /** Nothing live for this project: RA4 may start one. */
  | { readonly kind: "none" }
  /**
   * A live daemon this hop must not dial. Distinct from `none` on purpose: RA4
   * must never auto-start a second daemon beside a live one.
   */
  | { readonly kind: "refused"; readonly reason: "token" | "tls"; readonly text: string };

/** `ws://<host>:<port>`, with a bare IPv6 literal bracketed (a URL needs it). */
function plainUrl(record: DaemonRecord): string {
  return `ws://${record.host === "::1" ? "[::1]" : record.host}:${record.port}`;
}

/**
 * How a daemon record classifies, for a dial: `found` (a plain loopback URL) or
 * the refusal that keeps a client from authenticating. ONE rule, two users —
 * `pickDaemon` (a hop) and `ps`/`daemon stop` (a listing).
 */
export type DaemonClass =
  | { readonly kind: "found"; readonly url: string }
  | { readonly kind: "refused"; readonly reason: "token" | "tls"; readonly text: string };

export function classifyDaemonRecord(record: DaemonRecord): DaemonClass {
  if (!isLoopbackHost(record.host)) {
    // D7: the record carries no token FACT, and the daemon's own loopback rule is
    // this exact set — a `127.example.org` is not loopback, whatever it starts
    // with (D9).
    return { kind: "refused", reason: "token", text: DAEMON_TOKEN_REFUSAL };
  }
  if (record.tls) {
    // D8: dialling `wss` unverified would weaken TLS, and the laptop has no CA.
    return { kind: "refused", reason: "tls", text: DAEMON_TLS_REFUSAL };
  }
  // A loopback daemon started WITH `--token` looks identical here (D7): it is
  // found, and the dial's 401 becomes `DAEMON_TOKEN_REFUSAL`.
  return { kind: "found", url: plainUrl(record) };
}

export function pickDaemon(input: {
  readonly records: readonly DaemonRecord[];
  readonly cwd: string;
  readonly alive: (pid: number) => boolean;
}): DaemonPick {
  // A record left by a death nobody could catch (SIGKILL) still names a pid a
  // stranger may hold: freshness is the caller's, but liveness is checked here,
  // so a pick can never return a daemon that is gone.
  const live = input.records.filter((record) => input.alive(record.pid));
  // REUSED, not copied: `/remote-control` and `tentacle pair` must agree on which
  // daemon is "the project's" — same `projectKey`, newest start first.
  const record = projectRecordOf(live, input.cwd);
  if (record === undefined) {
    return { kind: "none" };
  }
  // Exactly ONE record is classified, and there is NO fall-back to an older twin:
  // a refused newest means the project's daemon is unusable, not that an old
  // record (whose store lock nobody holds) becomes the target. The rule itself
  // lives in `classifyDaemonRecord` — `ps` and `daemon stop` read it too.
  const classified = classifyDaemonRecord(record);
  return classified.kind === "refused"
    ? classified
    : { kind: "found", record, url: classified.url };
}
