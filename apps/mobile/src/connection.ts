/**
 * One computer's link (docs/feat/mobile-app-shell.md 11a; the `/e2e` route is
 * docs/feat/mobile-pairing-screen.md 11b.1, Design 3): the SAME `RemoteClient` ↔
 * `Connection` stack every other frontend drives (AGENTS §7 "one session path").
 *
 * 11b.1's whole connection change: the factory every screen dials is now
 * `secureChannelFactory(dial-to-/e2e, { staticKey: this phone's key for this
 * computer, remoteStatic: the pinned computer key, random: expo-crypto })`. That
 * is a DECORATOR over `webSocketCarrierFactory` (the raw byte carrier) — no token, no proxy,
 * no second session path — and `RemoteClient` takes it as `channelFactory`
 * unchanged, so every redial is a fresh dial and a fresh handshake.
 *
 * The ONE broker (AGENTS §7): a `PermissionBroker` built `holdUntilSet`, with NO
 * requester — the session screen sets the permission sheet's requester on mount
 * and `reset()`s it on unmount (docs/feat/mobile-session-view.md 12a.1). While
 * no requester is set a daemon-side ask WAITS; it is never answered by the phone
 * without a person, and never `allowAll` (11a's `denyAll` answered every ask
 * with a "No" nobody gave — the plan's Repro 2).
 */
import {
  type ChannelFactoryDeps,
  type DialFailure,
  type DialMemory,
  type FirstAnsweringOptions,
  RemoteClient,
  type WebSocketCtor,
  firstAnswering,
  webSocketCarrierFactory,
} from "@tentacle/client";
import type { LinkStatus } from "@tentacle/client";
import { PAIRING_OPEN_DEADLINE_MS } from "@tentacle/client/pairing";
import { secureChannelFactory } from "@tentacle/client/secure-channel";
import { PermissionBroker } from "@tentacle/core";
import {
  type InitializeResult,
  RELAY_CLOSE_UNREGISTERED,
  decodeBase64Url,
  isRelayDeviceAddress,
} from "@tentacle/protocol";
import type { ByteCarrier, DuplexChannel } from "@tentacle/transport";
import type { PqIdentity, PqVerify, Random } from "@tentacle/transport/noise";
import { MLDSA_PUBLIC_KEY_BYTES, type PqKem } from "@tentacle/transport/pq-native";
import { type AppLog, type AppLogField, createAppLog, errorShape } from "./app-log.ts";
import { RepairNeeded, needsRepair } from "./computer-store.ts";
import type { StoredComputer } from "./computers.ts";
import { type DemoClock, type DemoWorld, createDemoWorld } from "./demo/demo-peer.ts";
import { createForegroundGate } from "./foreground-gate.ts";
import { sha256Hex } from "./hash.ts";
import { phoneHooksTrust } from "./hooks-trust.ts";
import { type LinkDiagnoser, createLinkDiagnoser } from "./link-diagnosis.ts";
import { type PhoneSignerLookup, SIGNER_REFUSAL_MESSAGES } from "./pq-select.ts";
import type { RNWebSocketCtor } from "./rn-websocket.ts";
import { rnWebSocketCtor } from "./rn-websocket.ts";

/**
 * The client options EVERY link here is built with, apart from the channel.
 *
 * `sha256Bytes` is the load-bearing one (docs/feat/mobile-compose.md 13c, the
 * plan's Repro 2): `RemoteClient` defaults it to Bun's `CryptoHasher`, which is
 * `undefined` under Hermes, and then `attachImage` throws "needs a binary
 * sha-256 hasher" before a single frame. Exported so the wiring is testable and
 * so a second construction site cannot quietly forget it (AGENTS §7: one
 * session path, one set of options).
 */
export const APP_CLIENT_OPTIONS = {
  sha256Bytes: sha256Hex,
  // The phone reaches a `serve` on the user's own host and nothing else
  // (docs/feat/mobile-relay.md: "Only a `serve` on the user's host has a device
  // route"), so the session's auto-accept is SHARED with it — the same TRUST
  // bit a `connect` TUI sets (docs/feat/session-auto-accept.md D4/D6). A pod is
  // never reachable from here, and the bit fails closed anyway.
  sharedAutoAccept: true,
  // The same argument, for the daemon's own turns (docs/feat/cron-tool.md D1,
  // S6): a `serve` on the user's host starts scheduled-wake turns on its own
  // clock, and only such a daemon may have its `schedules` table, its
  // `turn_start.schedule` refs and its deletes acted on. `daemonWakes` is the
  // bit that gates all three (`remote-client.ts`), set by `connect` and the
  // worker already; a pod's daemon sets it nowhere and its claims are dropped.
  daemonWakes: true,
  // And the third (docs/feat/desktop-control-d4c.md OD2): the daemon this phone
  // reaches is the `serve` on the user's own host, so the lease it opens lives on
  // that laptop and the person who granted it may type its duration. A pod is
  // never reachable from here, and the bit fails closed anyway.
  hostDesktop: true,
} as const;

export interface OpenComputerDeps {
  /** React Native's global `WebSocket` (injected: this module imports no RN). */
  readonly WebSocket: RNWebSocketCtor;
  /** Randomness for the Noise handshake (`expo-crypto` on the phone: Hermes has no WebCrypto). */
  readonly random: Random;
  /**
   * The ML-KEM backend for the handshake, REQUIRED like `random` (the channel has
   * no default): the app passes the ONE backend `selectPhoneKem` chose for this
   * process — CryptoKit on iOS 26+, aws-lc elsewhere (docs/feat/pq-native-android.md).
   */
  readonly kem: PqKem;
  /**
   * The ML-DSA-65 signer for the record's OWN key binding (`pqKey.sigBackend`,
   * docs/feat/pq-identity.md O8), REQUIRED: `phoneSignerLookup` once per process.
   * A refusal (Android, no module, a backend this phone lacks) stops the dial
   * before any socket opens.
   */
  readonly signers: PhoneSignerLookup;
  /**
   * The diagnosis to feed, when the caller keeps ONE per computer: a dial that
   * fails THREE times across mounts (a computer reset, F-L3) can only be called
   * `maybe-reset` by a diagnoser that outlives a single attempt. Omitted = a
   * fresh one for this link.
   */
  readonly diagnosis?: LinkDiagnoser;
  readonly onError?: (error: Error) => void;
  /**
   * The dial won on an address other than the record's `lastAddress`
   * (fix/mobile-connect-latency 2b, Owner Q1): the app persists it so the next
   * COLD start begins there. Best effort — a throw or a rejection is swallowed,
   * never a reason to fail or delay the dial.
   */
  readonly onAnswered?: (address: string) => void | Promise<void>;
  /**
   * The dial race's knobs. A TEST's only (as `pairing.ts`'s `race`): the app
   * passes nothing and gets the real timer, `STAGGER_MS` and
   * `PAIRING_OPEN_DEADLINE_MS`.
   */
  readonly race?: Pick<FirstAnsweringOptions, "timer" | "staggerMs" | "openDeadlineMs">;
  /**
   * Where the socket diagnostics go (docs/feat/mobile-lock.md D7). Omitted = a
   * module-private ring, so a link built without one still has a log and no call
   * site has to check. The sink redacts (it is the only place a URL or a
   * daemon's `reason` text reaches a file a person may share).
   */
  readonly log?: AppLog;
}

/** A record this phone cannot dial: the stored key is not a 32-byte X25519 key. */
export class ComputerRecordError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ComputerRecordError";
  }
}

export interface ComputerLink {
  readonly client: RemoteClient;
  /**
   * The client's ONE broker: what the permission sheet sets its requester on
   * (`setRequester` on mount, `reset()` on unmount). Exposed, not re-created — a
   * second broker would silently decouple the sheet from the daemon's asks.
   */
  readonly permissions: PermissionBroker;
  /** The handshake's answer: the daemon's protocol version and capabilities. */
  readonly init: InitializeResult;
  /** Subscribes to link state; returns the unsubscribe (an effect cleanup). */
  onStatus(listener: (status: LinkStatus) => void): () => void;
  /**
   * Why the computer is not answering (`revoked` / `maybe-reset` /
   * `unreachable`), fed by the dial wrapper's error OBJECTS — never by the
   * link's `stopped.reason` text (see `link-diagnosis.ts`).
   */
  readonly diagnosis: LinkDiagnoser;
  /** Which address the link is dialling (the one that last answered). */
  readonly address: () => string;
  /** Holds the redial and drops the live socket while the app is in the background (iOS suspends JS). */
  suspend(): void;
  /**
   * Let ONE dial through while the app is suspended, for up to `ms`
   * (docs/feat/mobile-notifications.md Design 4: a notification's Deny/Reply).
   * The SAME gate the app's own suspend/resume drives — never a second one, or a
   * background answer would dial around the gate that exists to bound it.
   */
  hold(ms: number): () => void;
  /** The app is active again: let the client redial (its own re-attach does the rest). */
  resume(): void;
  /**
   * Closes the socket and every wait on it — and DETACHES, never ends: no
   * `session/close` is ever sent on leaving (decision 4, Hazard 3). The
   * sessions outlive this app. A person's explicit Archive of one row is
   * `session/close` (docs/feat/sessions-swipe.md D1) — never this path.
   */
  close(): Promise<void>;
}

interface DiagnosticSocket {
  addEventListener(type: string, listener: (event: unknown) => void): void;
}

/**
 * Logs what RN reports on a failed/closed socket. On `/e2e` the handshake now
 * carries the verdict (a Noise `denied` is authenticated), so this stays what it
 * was: data for a bug report, never a classification.
 *
 * `url` itself is NEVER logged (P3: the query carries the token on iOS); only the
 * host it was dialling, which is what Owner Q8 allows. The `error` and `close`
 * payloads are daemon/toolchain text (P4) and reach NO field at all: `redact()`
 * cannot tell prose from prose, so a path, a title or a prompt fragment in one of
 * them would survive into a shared export (F16; review round 1, finding 2). What
 * is logged is machine-readable only — the close CODE, and the error's CLASS
 * (`errorShape`), never its message.
 *
 * Exported for its own test, which drives a socket that really does hand it
 * canary text: the app has ONE such wrapper and it must stay text-free.
 */
export function withDiagnostics(
  Ctor: WebSocketCtor,
  log: AppLog,
  /**
   * Each socket's close CODE, by the URL it dialled (docs/feat/mobile-projects.md
   * §6): the client's channel drops the code (`ws-channel.ts` `onClose()` takes
   * none), so a relay `4404` is read HERE, the one place that sees the event.
   */
  onCloseCode?: (url: string, code: number) => void,
): WebSocketCtor {
  return class {
    constructor(url: string, init?: unknown) {
      const ws = new Ctor(url, init) as DiagnosticSocket;
      let host = "";
      try {
        host = new URL(url).host;
      } catch {
        host = ""; // an unparseable URL is not echoed at all
      }
      log.log("info", "dial", host === "" ? {} : { host });
      ws.addEventListener("error", (event) => {
        // The CLASS only. A socket error's `message` is toolchain text about a URL
        // (`WebSocket connection to 'wss://…?token=…' failed`), so it would carry
        // both a path and the query — `errorShape` keeps the identifier, not it.
        log.log("error", "ws-error", { ...errorShape((event as { error?: unknown }).error) });
      });
      ws.addEventListener("close", (event) => {
        const { code } = event as { code?: unknown };
        // No `reason`: a close reason is the peer's prose (P4), and it is exactly
        // where a title or a prompt fragment would arrive from a daemon.
        log.log("warn", "ws-close", typeof code === "number" ? { code } : {});
        if (typeof code === "number") {
          onCloseCode?.(url, code);
        }
      });
      // biome-ignore lint/correctness/noConstructorReturn: an adapter returns the socket itself
      return ws as object;
    }
  } as unknown as WebSocketCtor;
}

/**
 * A client error, as the log may carry it (F16): the CLASS and the numeric code,
 * nothing else. `RemoteClient.onError` carries endpoint bodies, malformed frames
 * and an unknown mandatory update's daemon-supplied `type`, so its `message` is
 * daemon text and never reaches the ring (review round 1, finding 2). Exported
 * for its own test: this is the mapping `onError` logs, and it must stay text-free.
 */
export function clientErrorFields(error: Error): Record<string, AppLogField> {
  return { ...errorShape(error) };
}

/**
 * The ring a link uses when its caller injects no sink. A link is a self-contained
 * thing in the tests, and a `log` parameter that every test had to build would
 * hide the fact that the app always passes ONE shared sink (`app-log.ts`).
 */
function fallbackLog(): AppLog {
  return createAppLog({ now: Date.now, capacity: 500 });
}

/**
 * The phone's ONE broker (AGENTS §7): `holdUntilSet` and no requester, so a
 * daemon-side ask WAITS until the permission sheet sets one — never `allowAll`,
 * never `denyAll` (11a's deny requester answered every ask with a "No" nobody
 * gave: the plan's Repro 2). Exported because it is the app's single source of
 * truth for this decision, and the link test drives exactly it.
 */
export function createLinkBroker(): PermissionBroker {
  return new PermissionBroker(undefined, { holdUntilSet: true });
}

/**
 * Leave a computer: what the link's `close()` (and the app's unmount) does.
 * `drain()` sends what is still in flight (an answer given a moment ago) and
 * `close()` drops the socket, which the daemon takes as a DETACH — the session
 * keeps running for every device (decision 4). `closeSessions()` here was
 * Hazard 3: as the last attached client, leaving the app ENDED the session.
 * (A person's explicit Archive of one row is `session/close`, sent only from
 * that tap — docs/feat/sessions-swipe.md D1 — never from this exit path.)
 * Exported so the exit path has ONE implementation, which the link test drives.
 */
export async function leaveComputer(client: RemoteClient): Promise<void> {
  await client.drain();
  client.close();
}

/** The stored key, decoded — or a record error naming what is wrong (never a silent empty key). */
function pinnedKey(computer: StoredComputer): Uint8Array {
  const key = decodeBase64Url(computer.computerKey);
  if (key === undefined || key.length !== 32) {
    throw new ComputerRecordError(`'${computer.name}' has an unreadable pinned key — pair again`);
  }
  return key;
}

function lostKey(computer: StoredComputer): RepairNeeded {
  return new RepairNeeded(
    `This phone can no longer use its sign-in key for '${computer.name}' — pair it again`,
  );
}

/**
 * The record's post-quantum identity (docs/feat/pq-identity.md O8), or a LOCAL
 * refusal before any socket: a v1 record → `RepairNeeded`; Android / no module /
 * a backend this phone lacks → `ComputerRecordError` with the signer copy. The
 * signer is the record's own binding (`sigBackend`), never the process's pick.
 * `lost()` says whether a signing attempt failed (an unusable SE key).
 */
export function pqIdentityOf(
  computer: StoredComputer,
  signers: PhoneSignerLookup,
): {
  readonly remotePqId: Uint8Array;
  readonly identity: PqIdentity;
  readonly verify: PqVerify;
  readonly lost: () => boolean;
} {
  const pqKey = computer.pqKey;
  if (needsRepair(computer) || pqKey === undefined || computer.computerPqId === undefined) {
    throw new RepairNeeded(
      `'${computer.name}' must be paired again (post-quantum sign-in) — run \`tentacle pair\` on it and scan the code`,
    );
  }
  const remotePqId = decodeBase64Url(computer.computerPqId);
  const publicKey = decodeBase64Url(pqKey.pk);
  if (remotePqId?.length !== 32 || publicKey?.length !== MLDSA_PUBLIC_KEY_BYTES) {
    throw new RepairNeeded(`'${computer.name}' has an unreadable sign-in key — pair it again`);
  }
  const found = signers(pqKey.sigBackend);
  if (!found.ok) {
    throw new ComputerRecordError(SIGNER_REFUSAL_MESSAGES[found.reason]);
  }
  const { signer } = found;
  let lost = false;
  return {
    remotePqId,
    identity: {
      publicKey,
      sign: async (message, context) => {
        try {
          return await signer.sign(pqKey, message, context);
        } catch (error) {
          lost = true;
          throw error;
        }
      },
    },
    verify: (pk, message, signature, context) => signer.verify(pk, message, signature, context),
    lost: () => lost,
  };
}

/**
 * Dial a computer over `/e2e`, perform `initialize`, and hand back the client.
 *
 * Every dial goes through `firstAnswering` (address order, remembered good one,
 * an authenticated `unauthorized` stops the loop) and then the Noise initiator
 * pinned to the stored computer key — so a link is only ever built on an
 * AUTHENTICATED channel to THIS computer. Rejects when no address answers or the
 * handshake fails; the caller shows the message and offers Retry, and a link
 * that drops later is redialled by `channelFactory`.
 */
export async function openComputer(
  computer: StoredComputer,
  deps: OpenComputerDeps,
): Promise<ComputerLink> {
  const log = deps.log ?? fallbackLog();
  const deviceKey = decodeBase64Url(computer.deviceKey);
  if (deviceKey === undefined || deviceKey.length !== 32) {
    throw new ComputerRecordError(`'${computer.name}' has an unreadable device key — pair again`);
  }
  const remoteStatic = pinnedKey(computer);
  if (computer.addresses.length === 0) {
    throw new ComputerRecordError(`'${computer.name}' has no address — pair again`);
  }
  const pq = pqIdentityOf(computer, deps.signers);
  /** The last close code per dialled URL, and the address each opened channel came from (§6 `absent`). */
  const closeCodes = new Map<string, number>();
  const addressOf = new WeakMap<ByteCarrier, string>();
  const Ctor = withDiagnostics(rnWebSocketCtor(deps.WebSocket), log, (url, code) => {
    closeCodes.set(url, code);
  });
  const factoryDeps: ChannelFactoryDeps = { WebSocket: Ctor };
  // The persisted winner (2b): an address no longer listed (a discover refresh
  // replaced the list) starts the race at 0, as before.
  const persisted =
    computer.lastAddress === undefined ? -1 : computer.addresses.indexOf(computer.lastAddress);
  const memory: DialMemory = { lastGood: persisted >= 0 ? persisted : undefined };
  let answered = computer.lastAddress;
  const diagnosis = deps.diagnosis ?? createLinkDiagnoser();
  let current = computer.addresses[0] ?? "";
  // Slice 1's phase timings, `ms` since the CURRENT dial began: the slot and
  // whether it is the relay, never the address (it leaves the phone, P3).
  let dialStartedAt = Date.now();
  const phase = (name: string, fields: Readonly<Record<string, AppLogField>>): void => {
    log.log("info", "timing", { phase: name, ms: Date.now() - dialStartedAt, ...fields });
  };
  const slotOf = (address: string): Record<string, AppLogField> => ({
    slot: computer.addresses.indexOf(address),
    kind: isRelayDeviceAddress(address) ? "relay" : "direct",
  });

  /**
   * One address, in the two steps R6's race needs: OPEN the raw socket (that,
   * and only that, decides the race), then the Noise handshake on the winner.
   * The diagnosis is fed per STEP, and only for steps the RACE still owned: an
   * abandoned loser records nothing (`abandon` is silent), and a loser whose OPEN
   * fails after the race was decided records nothing either — `firstAnswering`
   * drops it (`steps.failed`, review round 1 finding 2). Otherwise a LAN connect
   * error arriving behind an authenticated `denied` would overwrite `revoked`
   * with `unreachable`, and the row would lose its Remove action.
   */
  const steps = {
    open: async (address: string): Promise<ByteCarrier> => {
      current = address;
      closeCodes.delete(address);
      // No `observe` here: whether this failure may be reported at all is the
      // race's call (`failed` below), because only the race knows if it had
      // already been decided when the rejection arrived.
      // The raw byte carrier (E2E v2: binary frames, docs/feat/noise-binary-carrier.md).
      let channel: ByteCarrier;
      try {
        channel = await webSocketCarrierFactory(address, {}, factoryDeps)();
      } catch (error) {
        phase("dial-open", { ...slotOf(address), ok: false });
        throw error;
      }
      phase("dial-open", { ...slotOf(address), ok: true });
      addressOf.set(channel, address);
      return channel;
    },
    /**
     * An `open` that failed while its race was still undecided: a path that is
     * down, which says nothing about identity.
     */
    failed: (failure: DialFailure): void => {
      diagnosis.observe({ opened: false, error: failure.error });
    },
    /**
     * A loser of the race, closed BEFORE any handshake: the relay's stream closes
     * pre-handshake (its limiter slot and per-ip stream go back with it), and no
     * daemon-side state is created — the reason the race is decided at open.
     */
    abandon: (channel: ByteCarrier): void => {
      channel.close();
    },
    confirm: async (channel: ByteCarrier): Promise<DuplexChannel> => {
      try {
        // `secureChannelFactory` maps a failed handshake itself (`denied` →
        // `unauthorized`, the authenticated verdict the diagnosis reads).
        const secure = await secureChannelFactory(async () => channel, {
          staticKey: deviceKey,
          remoteStatic,
          random: deps.random,
          kem: deps.kem,
          remotePqId: pq.remotePqId,
          identity: pq.identity,
          verify: pq.verify,
        })();
        phase("dial-confirm", { ok: true });
        return secure;
      } catch (error) {
        phase("dial-confirm", { ok: false });
        // The relay's `4404` (no daemon registered for that id): the socket's
        // close listener ran before the channel's, so the code is already here.
        const address = addressOf.get(channel);
        const absent =
          address !== undefined && closeCodes.get(address) === RELAY_CLOSE_UNREGISTERED;
        diagnosis.observe({ opened: true, error, ...(absent ? { absent: true } : {}) });
        throw error;
      }
    },
  };

  /**
   * The factory the client redials with: the staggered race over the address list
   * (R6), starting at the remembered good one.
   */
  const dial = async (): Promise<DuplexChannel> => {
    dialStartedAt = Date.now();
    // Bounded per round, as the CLI's dial is (`connect-device.ts`): a socket
    // that never opens must not wait for iOS's TCP timeout (~63 s). The first
    // dial is awaited before any client exists, so no link deadline covers it.
    let channel: DuplexChannel;
    try {
      channel = await firstAnswering(computer.addresses, steps, memory, {
        openDeadlineMs: PAIRING_OPEN_DEADLINE_MS,
        ...deps.race,
      });
    } catch (error) {
      // The phone could not sign with its own key (SE key after a restore):
      // a local fact, so the row says "Re-pair", not "unreachable".
      if (pq.lost()) throw lostKey(computer);
      throw error;
    }
    diagnosis.ok();
    const winner = memory.lastGood === undefined ? undefined : computer.addresses[memory.lastGood];
    if (winner !== undefined && winner !== answered) {
      answered = winner;
      try {
        void Promise.resolve(deps.onAnswered?.(winner)).catch(() => {});
      } catch {
        // best effort (2b): never fails the dial
      }
    }
    return channel;
  };

  return linkOver(dial, {
    log,
    diagnosis,
    address: () => current,
    // The name this phone PAIRED under (see the `hostLabel` note in `linkOver`).
    hostLabel: () => computer.thisDeviceName,
    onError: deps.onError,
    onInit: () => phase("dial-init", {}),
  });
}

/** What a link needs besides its channel factory (`linkOver`). */
export interface LinkOverOptions {
  readonly log: AppLog;
  readonly diagnosis: LinkDiagnoser;
  /** Which address the link is dialling (reported by `ComputerLink.address`). */
  readonly address: () => string;
  /** This phone's own label for the daemon's `askedOn`/`by` stamps; `undefined` → none sent. */
  readonly hostLabel: () => string | undefined;
  readonly onError?: (error: Error) => void;
  /** After `initialize` answered (the real link's `dial-init` timing). */
  readonly onInit?: () => void;
}

/**
 * The ONE place a `ComputerLink` is built (docs/feat/mobile-demo-mode.md
 * Design 3): the `RemoteClient` with `APP_CLIENT_OPTIONS`, its ONE broker, the
 * foreground gate and `initialize`, over whatever channel factory the caller
 * dials — the network race for a paired computer (`openComputer`), the
 * in-memory demo peer for the demo (`openDemoComputer`). A second construction
 * site could quietly forget an option (AGENTS §7: one session path).
 */
export async function linkOver(
  dial: () => Promise<DuplexChannel>,
  opts: LinkOverOptions,
): Promise<ComputerLink> {
  const { log } = opts;
  // The gate wraps the ONE factory the client dials with: `suspend` closes the
  // live socket and holds the redial, `resume` releases it (12a.4). The client
  // then takes its ordinary drop + redial + re-attach path — no new recovery
  // code (AGENTS §7 "one session path").
  const gate = createForegroundGate(() => dial());
  const channel = await gate.dial();
  const broker = createLinkBroker();
  const client = new RemoteClient(channel, broker, undefined, {
    ...APP_CLIENT_OPTIONS,
    // Project hooks (docs/feat/serve-mcp.md S4): a phone turn in a project with
    // hooks must be able to run them. The ask goes through THIS link's broker to
    // a person, never auto-accepted, and nothing is stored here — the folder is
    // on the computer (`serve-hooks-trust.ts` checks its own trust file first).
    // It is per link because it needs the broker, so it is not in
    // `APP_CLIENT_OPTIONS` (which carries only broker-free bits).
    hooksTrust: phoneHooksTrust(broker),
    // This phone's own label, so the daemon can stamp an ask's `askedOn` and an
    // `auto_accept` update's `by` with it (docs/feat/session-auto-accept.md
    // D7). The name this phone PAIRED under — what the computer lists it as, so
    // the label matches on both ends (a record an older build wrote has none,
    // and then this phone simply sends no label). `node:os` is NOT how this is
    // read: the phone has no such module (Review round 1, HIGH 2).
    hostLabel: opts.hostLabel,
    // …and the handshake that carries it. The daemon reads `host` from
    // `initialize` alone (picked once, `connection.ts:627`), so without a
    // `clientInfo` the seam above never reaches the wire — D7's phone half. The
    // `host` itself is NOT set here: `wireClientInfo` adds it from `hostLabel`,
    // which is what keeps the trust bit the ONE gate (a `host` written here
    // would ride an untrusted client's frame too).
    clientInfo: { name: "tentacle-app", version: "0" },
    channelFactory: gate.dial,
    onError: (error) => {
      // P4/F16: a client error message is daemon text (an endpoint body, a frame,
      // a pod's own model name) — the CLASS and the code go in, the text does not.
      log.log("error", "client-error", clientErrorFields(error));
      opts.onError?.(error);
    },
  });
  try {
    const init = await client.initialize();
    opts.onInit?.();
    return {
      client,
      permissions: broker,
      init,
      onStatus: (listener) => client.onLinkStatus(listener),
      diagnosis: opts.diagnosis,
      address: opts.address,
      suspend: () => gate.suspend(),
      resume: () => {
        const was = gate.isSuspended;
        gate.resume();
        if (was) client.redialNow();
      },
      hold: (ms: number) => gate.hold(ms),
      // DETACH, never close (12a.2; see `leaveComputer`).
      close: () => leaveComputer(client),
    };
  } catch (error) {
    // A half-open client would keep re-dialling after the screen is gone.
    await client.drain().catch(() => {});
    client.close();
    throw error;
  }
}

export interface OpenDemoDeps {
  readonly log?: AppLog;
  /** The demo peer's timers (tests drive them; default: the real ones). */
  readonly clock?: DemoClock;
  /** Built here when absent; injected by tests that inspect it. */
  readonly world?: DemoWorld;
}

/**
 * The demo computer's link (docs/feat/mobile-demo-mode.md Design 3, F1): the
 * SAME `linkOver` as a paired computer, over an in-memory channel to the
 * scripted peer. It takes no `WebSocket`, no `kem`, no signers — the network is
 * not in scope — and every redial (`redialNow`, a resume) is `world.dial()`
 * again, a fresh in-memory channel to the same state. Closing it ends the demo:
 * the peer's timers and state go with it (OD4).
 */
export async function openDemoComputer(deps: OpenDemoDeps = {}): Promise<ComputerLink> {
  const world =
    deps.world ??
    createDemoWorld({
      sha256: sha256Hex,
      ...(deps.clock === undefined ? {} : { clock: deps.clock }),
    });
  let link: ComputerLink;
  try {
    link = await linkOver(() => world.dial(), {
      log: deps.log ?? fallbackLog(),
      diagnosis: createLinkDiagnoser(),
      address: () => "demo",
      hostLabel: () => undefined,
    });
  } catch (error) {
    world.close();
    throw error;
  }
  return {
    ...link,
    close: async () => {
      try {
        await link.close();
      } finally {
        world.close();
      }
    },
  };
}
