/**
 * A PAIRING-ONLY responder for `tentacle pair` with no daemon running
 * (docs/feat/pair-offline.md, OD1).
 *
 * The reason this can exist at all: the handshake is not a property of `serve`.
 * `acceptDevice` is the ONE responder (AGENTS §7 one session path), so `pair`
 * reuses it — the same Noise responder, the same device store, the same
 * `PairHandler` — over the same relay link a daemon dials. What it does NOT do is
 * serve: `pairingOnly` closes a registry-known device before a `Connection`
 * exists, and the pairing principal's own method gate lets the window's claim
 * reach `device/pair` only.
 *
 * Two things make this the same trust as a daemon's: the authority is a real
 * `DeviceAuthority` over `<configDir>/devices` (one truth per computer, read
 * live), and the relay identity is the `relay.json` of the project's OWN daemon
 * store — the file a daemon started later reads, so the address in the QR is the
 * address that daemon answers on.
 *
 * The `SessionHost` is a real one with a factory that THROWS: nothing may build
 * a session here, and a throw is the loud failure if that gate ever changes.
 */
import { relayIdOf } from "@tentacle/transport/relay-id";
import { DeviceAuthority } from "./device-authority.ts";
import type { DeviceProjectRef } from "./device-store.ts";
import { HandshakeLimiter } from "./handshake-limit.ts";
import type { PairHandler } from "./pairing-handler.ts";
import { type RelayDialer, startRelayLink } from "./relay-link.ts";
import { SessionHost } from "./session-host.ts";

export interface PairingResponderOptions {
  /** The computer's config dir: `<configDir>/devices` is the store the authority reads. */
  readonly configDir: string;
  /** The project this window belongs to (`pair`'s target): the authority's scope. */
  readonly project: DeviceProjectRef;
  /** The relay to dial (`relayChoice`'s validated URL). */
  readonly relayUrl: string;
  /** The 32 bytes of the project store's `relay.json` (`readRelaySecret`). */
  readonly secret: Uint8Array;
  /** Dial a URL: `bunRelayDialer()` in production, a fake in tests. */
  readonly dial: RelayDialer;
  /** The handshake limiter; a fresh one by default (a `pair` has no direct route). */
  readonly limiter?: HandshakeLimiter;
  /** Operator lines (`relay-ready`, `pairing-open`, `device-refused-pairing-only …`). */
  readonly onAudit?: (line: string) => void;
  readonly onError?: (error: Error) => void;
}

export interface PairingResponder {
  /** The relay id this responder registers (the QR's address carries it). */
  readonly id: string;
  /** `<relayUrl>/d/<id>/e2e`: the relay address the payload publishes. */
  readonly address: string;
  /** Is the control socket registered right now? (a test's `until`, `pair`'s log) */
  isConnected(): boolean;
  /**
   * Stop: close the authority (its poll and every live connection), then the
   * link (unregisters from the relay, closes the accept legs). Idempotent, and
   * awaitable so `pair`'s teardown finishes before it releases the store lock —
   * a daemon starting right after must not race a registration being torn down.
   */
  stop(): Promise<void>;
}

/** What the throw says if anything ever tries to host a session here. */
export const PAIRING_ONLY_NO_SESSIONS = "pairing-only responder hosts no sessions";

/**
 * How long `stop()` waits for a pairing answer to reach the wire before it
 * closes the legs anyway (bounded: a wedged handler must not hold `pair` past
 * this). The answer arrives within one `PAIRING_POLL_MS` of the decision, so
 * this is that interval with slack, not a timeout a user ever sees — a
 * connection that is not pairing at all resolves `answered()` at once.
 */
export const PAIRING_ANSWER_GRACE_MS = 2_000;

export function startPairingResponder(options: PairingResponderOptions): PairingResponder {
  const authority = new DeviceAuthority({
    configDir: options.configDir,
    project: options.project,
    ...(options.onAudit !== undefined ? { onAudit: options.onAudit } : {}),
  });
  const host = new SessionHost({
    defaultCwd: options.project.cwd,
    createAgent: () => {
      throw new Error(PAIRING_ONLY_NO_SESSIONS);
    },
  });
  /** The pairing handlers of the legs this responder admitted (see `stop`). */
  const handlers: PairHandler[] = [];
  const link = startRelayLink({
    url: options.relayUrl,
    secret: options.secret,
    authority,
    sessionHost: host,
    limiter: options.limiter ?? new HandshakeLimiter(),
    dial: options.dial,
    // The ONE difference from a daemon's link (and the property this whole
    // module exists for): a device that already holds an entry is refused.
    pairingOnly: true,
    onPairingHandler: (pair) => handlers.push(pair),
    ...(options.onAudit !== undefined ? { onAudit: options.onAudit } : {}),
    ...(options.onError !== undefined ? { onError: options.onError } : {}),
  });
  let stopped = false;
  return {
    id: relayIdOf(options.secret),
    address: link.address,
    isConnected: () => link.isConnected(),
    stop: async () => {
      if (stopped) {
        return;
      }
      stopped = true;
      // A pairing answer first: offline, `pair` IS this responder, and it stops
      // it in the same breath as the human's `y` — while the phone's handler may
      // still be inside its `PAIRING_POLL_MS` sleep before it answers. Closing
      // the leg there told a phone that IS registered `connection closed`, and a
      // phone builds its row only from the result, so it saved nothing while
      // `pair` printed `Paired` (docs/feat/pair-offline.md Review round 1, HIGH).
      // Bounded, so a dead leg can never hold the exit.
      await answersBefore(handlers);
      // The authority FIRST: its poll closes live connections, which is what
      // the link's legs then have nothing left of.
      authority.stop();
      link.stop();
    },
  };
}

/** Wait for every leg's answer, or the grace, whichever comes first. */
async function answersBefore(handlers: readonly PairHandler[]): Promise<void> {
  if (handlers.length === 0) {
    return;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.all(handlers.map((pair) => pair.answered())),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, PAIRING_ANSWER_GRACE_MS);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
