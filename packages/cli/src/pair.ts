/**
 * `tentacle pair` (docs/feat/device-pairing.md 9d): print a QR (and a pasteable
 * line) carrying this computer's key, name, one-time code and reachable
 * addresses; wait for a phone to claim the code; ask the human, showing the
 * compare code; on `y` add the device to the registry.
 *
 * The exchange itself (message 1 … `device/pair` …) is 9c's, in the daemon. This
 * program is the HUMAN's half, and nothing more: it opens the window, watches
 * for the claim, and writes the answer. That split is why the one-time code
 * never leaves the terminal except inside the QR, and why the host's `y` is the
 * only thing that turns a claim into a device (decision 2: "the link addresses,
 * it never authorises").
 *
 * Ordering is load-bearing (F3): the registry entry is written BEFORE the
 * decision file. A `pair` that dies in between still paired the phone — the
 * daemon accepts a claim whose key the registry already holds — while the
 * reverse order would leave a decision with no device behind it.
 *
 * Plain stdout/stderr, never Ink (AGENTS §7: nothing writes raw to a terminal
 * Ink owns — there is no Ink here).
 */
import { hostname as osHostname } from "node:os";
import { resolve } from "node:path";
import { projectKey } from "@tentacle/agent";
import {
  type AddDeviceResult,
  type DaemonRecord,
  type DeviceProjectRef,
  type DeviceStoreFailure,
  type PairingResponder,
  type PairingResponderOptions,
  type StoreLock,
  acquireStoreLock,
  addDevice,
  bunRelayDialer,
  closePairing,
  computerPq,
  deviceIdOf,
  loadOrCreateIdentity,
  openPairing,
  projectLabel,
  readClaim,
  readDaemonRecords,
  startPairingResponder,
  sweepDeadDaemonRecords,
  writePairingDecision,
} from "@tentacle/daemon";
import {
  PAIRING_CODE_ALPHABET,
  PAIRING_CODE_LENGTH,
  formatPairingPayload,
  normalizePairingCode,
  relayAddress,
} from "@tentacle/protocol";
import { type Random, formatPairingSas, systemRandom } from "@tentacle/transport/noise";
import { relayIdOf } from "@tentacle/transport/relay-id";
import { renderUnicodeCompact } from "uqr";
import { DEFAULT_STALE_AFTER_MS } from "./discovery.ts";
import { EXIT } from "./exit-code.ts";
import {
  type InterfaceEntry,
  REACHABLE_HINT,
  machineInterfaces,
  pairAddresses,
} from "./pair-addresses.ts";
import { PLAIN_STYLE, type PairStyle, layoutPairConfirm, layoutPairWindow } from "./pair-layout.ts";
import { tildePath } from "./pod-stderr-log.ts";
import { readRelaySecret } from "./relay-secret.ts";
import { type Voice, splitWhat } from "./say.ts";
import { type RelayOptions, relayChoice } from "./serve-relay.ts";
import { daemonStoreDir } from "./serve.ts";
import { untrustedText } from "./untrusted-text.ts";
import { isYes } from "./workspace-mount.ts";

/** How often the window is checked for a claim: fast enough to feel instant, cheap enough to leave running. */
export const PAIR_POLL_MS = 250;

/**
 * What a `pair` window IS, as data (docs/feat/remote-access-pair.md S1.1): the
 * payload line, its QR (empty when the caller asked for none), and the facts the
 * two instruction lines carry. A host paints it; `pair` decides nothing about
 * how (AGENTS §7).
 */
export interface PairShow {
  /** The paste line, verbatim (`formatPairingPayload`). */
  readonly payload: string;
  /** `renderUnicodeCompact` of the payload, or `""` (a pipe, `qr: false`). */
  readonly qr: string;
  /** The project's label (`p=`), what the phone shows before the human answers. */
  readonly label: string;
  /** The project's folder. */
  readonly cwd: string;
  /** When the window closes (epoch ms). */
  readonly expiresAt: number;
  /** The offline path's relay URL: a future daemon there must use the same one. */
  readonly offlineRelay?: string;
}

export interface PairOptions {
  /** `<configDir>` — the store lives in `<configDir>/devices`. */
  readonly configDir: string;
  /** The ONE voice (docs/feat/cli-voice-subcommands.md OD1). */
  readonly say: Voice;
  /**
   * The project to pair (docs/feat/mobile-projects.md §5, Owner Q6): `--project
   * <dir>`, else the folder `pair` runs in. The phone gets THAT folder's live
   * `serve`; with none running there it takes the OFFLINE path
   * (docs/feat/pair-offline.md) — this process opens a pairing-only window over
   * the project's relay, so the first daemon started there accepts the phone.
   */
  readonly projectDir?: string;
  /** `--address`, in the order given: appended after the daemon records' own. */
  readonly extraAddresses?: readonly string[];
  /** `--name`: this computer's display name, used when the identity is created. */
  readonly name?: string;
  /** `os.hostname()`; the default computer name. */
  readonly hostname?: string;
  readonly now?: number;
  readonly ttlMs?: number;
  readonly pollMs?: number;
  readonly random?: Random;
  readonly alive?: (pid: number) => boolean;
  /** `os.networkInterfaces()`, flat. Default: `machineInterfaces()`. */
  readonly interfaces?: readonly InterfaceEntry[];
  /** Draw the QR (a terminal). A pipe gets the pasteable line, which is the point of it. */
  readonly qr?: boolean;
  /** Colour and width of the terminal the window is drawn on (default: plain, unknown width). */
  readonly term?: () => PairStyle;
  /** STDOUT: the payload line and the outcome — data, no prose. */
  readonly out: (text: string) => void;
  /** STDERR: instructions, the question, refusals. */
  readonly err: (text: string) => void;
  /** The `[y/N]`, when there is a terminal. Absent = nobody can confirm, so the claim is declined. */
  readonly ask?: (prompt: string) => Promise<string>;
  /**
   * The REVIEW computer's grant (docs/feat/review-pairing-code.md): a code the
   * operator generated, its pinned end, and the slot reservation. When set the
   * window uses THIS code and TTL instead of a fresh one, and a claim is
   * auto-accepted through `accept` — the human's check of WHICH phone is the
   * only thing dropped, and only inside this window (§7).
   */
  readonly review?: PairReview;
  /**
   * Cancel the window from outside (docs/feat/remote-access-pair.md S1.1): a
   * TUI the person leaves, or a daemon shutting down. Checked while waiting for
   * a claim and raced against the `[y/N]`. The `finally` still closes the
   * window, stops the responder and releases the lock — the caller cancels, it
   * never cleans up.
   */
  readonly signal?: AbortSignal;
  /**
   * Hand the QR, the paste line and the window's facts over as DATA instead of
   * writing them to `out`/`err` (docs/feat/remote-access-pair.md S1.1). A TUI
   * must never write to the terminal it does not own (AGENTS §7). Errors, the
   * question and the outcome stay on `err`/`out`/`ask`: one-liners a host shows
   * as notices. Absent (the CLI) → byte-identical output.
   */
  readonly show?: (view: PairShow) => void;
  /**
   * Refuse when this project has no live daemon record instead of taking the
   * OFFLINE path (docs/feat/remote-access-pair.md S1.1). `daemon --pair` sets
   * it: the offline path would take the store lock the very daemon holding it
   * owns.
   */
  readonly requireLive?: boolean;
  /**
   * The config file's `relay` section, for the OFFLINE path: `relayChoice` decides
   * whether `pair` may carry the relay address, and refuses a URL it cannot use.
   * Absent = no config section (on, `DEFAULT_RELAY_URL`).
   */
  readonly relay?: RelayOptions["config"];
  /**
   * This project's daemon store (`<configDir>/daemon/<projectKey>`, the SAME as a
   * later daemon's `daemonStoreDir`): its `relay.json` is the address a future
   * daemon answers on, and its `.lock` is taken for the window.
   * Default: `daemonStoreDir({configDir, cwd: <the target folder>})`.
   */
  readonly storeDir?: string;
  /**
   * Start the pairing-only responder (default `startPairingResponder`). Injected
   * because a test must pair without a relay on the network: the spy records that
   * `pair` started it, and where.
   */
  readonly responder?: (options: PairingResponderOptions) => PairingResponder;
  /** The audit lines the responder reports (a refusal, a registered id). */
  readonly onAudit?: (line: string) => void;
  /** Default: `setTimeout`. */
  readonly sleep?: (ms: number) => Promise<void>;
  /** Default: a cancellable `setTimeout`. Bounds the `[y/N]` by the window. */
  readonly timer?: (ms: number) => PairTimer;
  /** Default: 9a's `addDevice` / `writePairingDecision` for this window (F3). */
  readonly writes?: PairWrites;
  /**
   * Register a cleanup for a `pair` that is killed (F2). Main passes a hook on
   * `exit`/SIGINT/SIGTERM; without it the window is closed only on the normal
   * path (a crash then leaves the files, which the pid check and the sweep of
   * both `pair` and the daemon already refuse).
   *
   * RETURN a disposer: `pair` calls it when it returns, so a finished `pair`
   * leaves the process exactly as it found it. Without this the hooks
   * outlive the command and a later signal in the same process runs a cleanup
   * for a window that is long gone (and re-raises, killing the host).
   */
  readonly exitHooks?: (cleanup: () => void) => (() => void) | undefined;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** A cancellable "later", so the human's window can bound the question. */
export interface PairTimer {
  readonly elapsed: Promise<void>;
  readonly cancel: () => void;
}

/**
 * The two writes a pairing makes, in ONE object: the registry entry FIRST and
 * the decision second (F3). Injected because the order between them is
 * load-bearing and otherwise unobservable — both writes are synchronous and the
 * window is deleted on the way out, so no test can interleave between them.
 * With this seam the test can watch the decision write and see whether the
 * registry already held the key (mutation: swap the two → red).
 */
export interface PairWrites {
  readonly add: (device: {
    readonly publicKey: Uint8Array;
    /** The device's ML-DSA-65 fingerprint, from the claim (the channel's, never params). */
    readonly pqId: Uint8Array;
    readonly name: string;
    /** The project the key opens (the window's): one entry = one key = one serve. */
    readonly project: DeviceProjectRef;
  }) => AddDeviceResult;
  readonly decide: (accepted: boolean) => DeviceStoreFailure | { readonly ok: true };
}

/**
 * The REVIEW computer's grant (docs/feat/review-pairing-code.md): a code the
 * operator generated, the end it was pinned to, and the slot reservation.
 * When present `pair` uses THIS code and TTL, and a claim is answered without
 * the `[y/N]` — `accept` is the human's place, and it is the ONLY thing that
 * differs from a normal `pair`.
 */
export interface PairReview {
  readonly code: string;
  /** Epoch ms, from the state: the window never outlives it. */
  readonly expiresAt: number;
  /** Reserve a slot (state first) and accept/refuse THIS claim. */
  readonly accept: (claim: { readonly id: string; readonly name: string }) => boolean;
}

const defaultTimer = (ms: number): PairTimer => {
  let handle: ReturnType<typeof setTimeout> | undefined;
  let cancel = (): void => {};
  const elapsed = new Promise<void>((resolve) => {
    handle = setTimeout(resolve, ms);
    cancel = () => {
      if (handle !== undefined) {
        clearTimeout(handle);
        resolve();
      }
    };
  });
  return { elapsed, cancel };
};

/**
 * A fresh pairing code: 10 Crockford base32 characters (50 bits). Rejection-free
 * because 256 is a multiple of 32 — each byte's low five bits are uniform, so no
 * modulo bias can shrink the code's space below 50 bits (F6).
 */
export function newPairingCode(random: Random): string {
  let code = "";
  while (code.length < PAIRING_CODE_LENGTH) {
    for (const byte of random(PAIRING_CODE_LENGTH)) {
      code += PAIRING_CODE_ALPHABET.charAt(byte & 31);
      if (code.length === PAIRING_CODE_LENGTH) {
        break;
      }
    }
  }
  // `PAIRING_CODE_ALPHABET` is exactly the accepted alphabet, so this cannot
  // fail; asserting it anyway keeps a changed alphabet from shipping silently.
  const canonical = normalizePairingCode(code);
  if (canonical === undefined) {
    throw new Error("pair: the generated code is not a pairing code");
  }
  return canonical;
}

/**
 * The ONE live `serve` of the project at `dir` (docs/feat/mobile-projects.md §5,
 * F6): records are matched by `projectKey(cwd)` — the same key the serve's store
 * and authority use, so a symlinked path or a trailing slash still matches — and
 * only among fresh ones (the heartbeat, `DEFAULT_STALE_AFTER_MS`: a crashed
 * serve whose pid a stranger holds is not offered). Several (one serve per
 * project is the store lock's rule, so only a stale twin): the newest start.
 */
export function projectRecordOf(
  records: readonly DaemonRecord[],
  dir: string,
): DaemonRecord | undefined {
  const key = projectKey(dir);
  const matches = records.filter((record) => projectKey(record.cwd) === key);
  return matches.reduce<DaemonRecord | undefined>(
    (best, record) => (best === undefined || record.startedAt >= best.startedAt ? record : best),
    undefined,
  );
}

/** Why `pair` cannot target a project: no live `serve` runs there. */
export type PairTarget =
  | { readonly ok: true; readonly record: DaemonRecord; readonly project: DeviceProjectRef }
  | { readonly ok: false; readonly reason: "no_serve"; readonly dir: string };

/** The project `pair` targets: `--project <dir>` or the cwd, and its live serve. */
export function pairTargetOf(
  configDir: string,
  options: Pick<PairOptions, "projectDir" | "alive" | "now">,
): PairTarget {
  const dir = resolve(options.projectDir ?? process.cwd());
  let records: DaemonRecord[];
  try {
    const liveness = {
      freshWithinMs: DEFAULT_STALE_AFTER_MS,
      ...(options.alive !== undefined ? { alive: options.alive } : {}),
    };
    sweepDeadDaemonRecords(configDir, liveness);
    records = readDaemonRecords(configDir, liveness);
  } catch {
    records = [];
  }
  const record = projectRecordOf(records, dir);
  if (record === undefined) {
    return { ok: false, reason: "no_serve", dir };
  }
  // The project as the SERVE knows it (its own `cwd`): the window's key and the
  // label are then exactly what its authority and its `device/pair` result say.
  return { ok: true, record, project: { key: projectKey(record.cwd), cwd: record.cwd } };
}

/**
 * What `pair` found to say: the addresses of ONE serve (the target project's)
 * plus `--address` — never a sibling's (the repro's (4), inverted). Pure, so the
 * wording is testable without a terminal.
 */
export function pairAddressesOf(
  record: DaemonRecord,
  options: Pick<PairOptions, "extraAddresses" | "interfaces">,
): ReturnType<typeof pairAddresses> {
  return pairAddresses({
    records: [record],
    // NOT `[]`: a `0.0.0.0` bind expands to these, and a default of none would
    // make `pair` refuse the very `serve` REACHABLE_HINT tells the user to run
    // (review round 1, finding 1).
    interfaces: options.interfaces ?? machineInterfaces(),
    ...(options.extraAddresses !== undefined ? { extra: options.extraAddresses } : {}),
  });
}

/**
 * The question the human answers, naming the project the device would open.
 * The name is PEER-CHOSEN, so it is untrusted text (F17); the label is a folder
 * name, printed the same way.
 */
export function pairPrompt(name: string, sas: string, project: string, style?: PairStyle): string {
  return layoutPairConfirm(name, sas, project, style);
}

/** The refusal when the target folder has no live `serve` (Owner Q6). */
export function noServeHint(dir: string): string {
  return `No \`tentacle daemon\` is running in ${untrustedText(dir)} — start it there first, then run \`tentacle pair\` again.`;
}

/** What a `pair` with NO daemon running needs to pair one phone. */
export interface OfflinePairing {
  readonly project: DeviceProjectRef;
  /** The QR's addresses: `--address` ones, then the relay's (OD2 — no LAN guess). */
  readonly addresses: readonly string[];
  /** The relay URL the id came from (printed: a later daemon must use the same one). */
  readonly relayUrl: string;
  readonly storeDir: string;
  /**
   * Start the pairing-only responder — AFTER the window is open: the link dials
   * only while the authority says something wants it reachable, and an open
   * window of this project is exactly that.
   */
  readonly start: () => PairingResponder;
  /** Stop the responder and release the project's store lock. Idempotent. */
  readonly stop: () => Promise<void>;
}

export type OfflinePairingResult =
  | { readonly ok: true; readonly pairing: OfflinePairing }
  /** Refused BEFORE anything was written: the message `pair` prints. */
  | { readonly ok: false; readonly message: string };

/**
 * The offline half of `pair` (docs/feat/pair-offline.md Design 2–5): the relay
 * decision, the project's store lock, its `relay.json`, and the addresses — the
 * SAME id and file a daemon started later reads, so the address in the QR is one
 * that daemon will answer on.
 *
 * Every refusal here happens before anything is written, and releases the lock
 * it may have taken. The window is NOT opened yet: this function only decides
 * and prepares, so a refusal leaves no trace at all.
 */
export function openOfflinePairing(input: {
  readonly configDir: string;
  readonly dir: string;
  readonly extraAddresses?: readonly string[];
  readonly relay?: RelayOptions["config"];
  readonly storeDir?: string;
  readonly responder?: (options: PairingResponderOptions) => PairingResponder;
  readonly onAudit?: (line: string) => void;
}): OfflinePairingResult {
  const choice = relayChoice(input.relay !== undefined ? { config: input.relay } : {});
  if (choice.kind === "off") {
    // Without a relay an offline `pair` has no address a future daemon answers
    // on (OD2): the honest instruction is the live path's own.
    return { ok: false, message: noServeHint(input.dir) };
  }
  if (choice.kind === "refused") {
    return { ok: false, message: `no daemon here, and ${choice.reason}` };
  }
  const storeDir = input.storeDir ?? daemonStoreDir({ configDir: input.configDir, cwd: input.dir });
  let lock: StoreLock;
  try {
    lock = acquireStoreLock(storeDir);
  } catch (error) {
    // A live holder (a daemon starting, or another `pair`): its own message
    // already names the pid and the lock file.
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
  const secret = readRelaySecret(storeDir);
  if (!secret.ok) {
    lock.release();
    return {
      ok: false,
      message: `the relay identity cannot be used: ${secret.detail} (a daemon would refuse it too)`,
    };
  }
  // The relay address and any `--address`, and NOTHING guessed: a future
  // daemon's LAN port is its own choice (`serve-start.ts` binds `--port 0`).
  const found = pairAddresses({
    records: [],
    interfaces: [],
    extra: [...(input.extraAddresses ?? []), relayAddress(choice.url, relayIdOf(secret.secret))],
  });
  if (!found.ok) {
    lock.release();
    return {
      ok: false,
      message:
        found.reason === "invalid"
          ? `not an address a phone can dial (a ws(s) URL ending in /e2e): ${found.invalid
              .map((a) => untrustedText(a))
              .join(", ")}`
          : `too many addresses for one QR code (${found.count}); keep at most 8`,
    };
  }
  const project: DeviceProjectRef = { key: projectKey(input.dir), cwd: input.dir };
  let responder: PairingResponder | undefined;
  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) {
      return;
    }
    stopped = true;
    await responder?.stop();
    lock.release();
  };
  return {
    ok: true,
    pairing: {
      project,
      addresses: found.addresses,
      relayUrl: choice.url,
      storeDir,
      start: () => {
        const started = (input.responder ?? startPairingResponder)({
          configDir: input.configDir,
          project,
          relayUrl: choice.url,
          secret: secret.secret,
          dial: bunRelayDialer(),
          ...(input.onAudit !== undefined ? { onAudit: input.onAudit } : {}),
        });
        responder = started;
        return started;
      },
      stop,
    },
  };
}

/**
 * Run `pair`. Returns the exit code: 0 paired, 1 refused/expired, 130 declined or cancelled.
 * Every path closes the window it opened.
 */
export async function pairCommand(options: PairOptions): Promise<number> {
  const { configDir, out, err, say } = options;
  const now = options.now ?? Date.now();
  const random = options.random ?? systemRandom;
  const sleep = options.sleep ?? defaultSleep;
  const alive = options.alive;
  // A review window opens on the operator's code, and its TTL is what is left
  // of the pinned end (never the 5-minute default).
  const ttlMs =
    options.review !== undefined ? Math.max(0, options.review.expiresAt - now) : options.ttlMs;

  const computerName = options.name ?? options.hostname ?? osHostname();
  const identity = loadOrCreateIdentity(configDir, { name: computerName, random, now });
  if (!identity.ok) {
    // F14: never overwritten, never guessed at — the file is named.
    err(
      say.error("pair.identity_unreadable", {
        what: "Couldn't read this computer's identity",
        why: `${identity.reason} (${tildePath(identity.path)})`,
        exit: EXIT.failed,
      }),
    );
    return EXIT.failed;
  }
  if (options.name !== undefined && identity.identity.name !== options.name) {
    // The name is part of the identity (`identity.json`), written once and only
    // replaced by `devices reset` — silently renaming would hand phones a
    // different computer name than they paired with.
    err(
      say.warning("pair.name_ignored", {
        what: `--name ignored · this computer is already named ${untrustedText(identity.identity.name)}`,
        why: "the name is set when the identity is created",
        next: "tentacle devices reset",
      }),
    );
  }
  // The QR pins the computer's ML-DSA-65 fingerprint (O4), derived from the
  // seed `loadOrCreateIdentity` just read (or created): the same derivation the
  // responder signs with, so the two can never disagree.
  const computerPqId = (await computerPq(identity.identity.pqSeed)).pqId;

  // The target project FIRST (Owner Q6): with a live serve in that folder, the
  // phone pairs with IT — today's path, unchanged. With none, the OFFLINE path
  // (docs/feat/pair-offline.md): the relay address of the project's own
  // `relay.json`, served by this process's pairing-only responder, so the entry
  // written here is accepted by the first daemon that starts there.
  const target = pairTargetOf(configDir, {
    ...(options.projectDir !== undefined ? { projectDir: options.projectDir } : {}),
    ...(alive !== undefined ? { alive } : {}),
  });
  let project: DeviceProjectRef;
  let addresses: readonly string[];
  let offline: OfflinePairing | undefined;
  if (target.ok) {
    project = target.project;
    const found = pairAddressesOf(target.record, {
      ...(options.extraAddresses !== undefined ? { extraAddresses: options.extraAddresses } : {}),
      ...(options.interfaces !== undefined ? { interfaces: options.interfaces } : {}),
    });
    if (!found.ok) {
      if (found.reason === "invalid") {
        err(
          say.error("pair.bad_address", {
            what: `${found.invalid.map((a) => untrustedText(a)).join(", ")} is not an address a phone can dial`,
            why: "a ws(s) URL ending in /e2e",
            exit: EXIT.usage,
          }),
        );
        return EXIT.usage;
      }
      err(
        say.error("pair.bad_address", {
          what: `Too many addresses (${found.count}) · at most 8`,
          exit: EXIT.usage,
        }),
      );
      return EXIT.usage;
    }
    if (found.addresses.length === 0) {
      err(
        say.error("pair.refused", {
          ...splitWhat(`Couldn't pair\n${REACHABLE_HINT}`),
          exit: EXIT.failed,
        }),
      );
      return EXIT.failed;
    }
    addresses = found.addresses;
  } else {
    if (options.requireLive === true) {
      // `daemon --pair` (S1.1): the offline path would take the store lock this
      // daemon already holds, so it must refuse instead of guessing.
      err(
        say.error("pair.refused", {
          what: "Couldn't pair",
          why: "this daemon's record is not readable",
          next: "tentacle pair",
          exit: EXIT.failed,
        }),
      );
      return EXIT.failed;
    }
    const prepared = openOfflinePairing({
      configDir,
      dir: target.dir,
      ...(options.extraAddresses !== undefined ? { extraAddresses: options.extraAddresses } : {}),
      ...(options.relay !== undefined ? { relay: options.relay } : {}),
      ...(options.storeDir !== undefined ? { storeDir: options.storeDir } : {}),
      ...(options.responder !== undefined ? { responder: options.responder } : {}),
      ...(options.onAudit !== undefined ? { onAudit: options.onAudit } : {}),
    });
    if (!prepared.ok) {
      err(
        say.error("pair.refused", {
          what: "Couldn't pair",
          why: prepared.message,
          exit: EXIT.failed,
        }),
      );
      return EXIT.failed;
    }
    offline = prepared.pairing;
    project = offline.project;
    addresses = offline.addresses;
  }
  const label = projectLabel(project);

  const code = options.review?.code ?? newPairingCode(random);
  const opened = openPairing(configDir, {
    code,
    // Only this project's serve admits a stranger on this window (F12).
    project,
    now,
    random,
    ...(ttlMs !== undefined ? { ttlMs } : {}),
  });
  if (!opened.ok) {
    err(
      say.error("pair.window_failed", {
        what: "Couldn't open a pairing window",
        why: `${opened.reason} (${tildePath(opened.path)})`,
        exit: EXIT.failed,
      }),
    );
    // The offline path holds the project's store lock: a refusal must not leak it.
    await offline?.stop();
    return EXIT.failed;
  }
  const session = opened.session;
  let closed = false;
  const close = (): void => {
    if (!closed) {
      closed = true;
      closePairing(configDir, session.sid);
    }
  };
  let dispose: (() => void) | undefined;
  try {
    dispose = options.exitHooks?.(close);
    // The responder starts with the WINDOW open: its authority dials the relay
    // only while something wants this daemon reachable, and an open window of
    // this project is exactly that (`wantsReachability`).
    offline?.start();
    const payload = formatPairingPayload({
      v: 1,
      key: identity.identity.publicKey,
      // `q=`: the fingerprint of the ML-DSA-65 key the computer signs with (O4).
      pqId: computerPqId,
      computer: identity.identity.name,
      code,
      addresses,
      // `p=`: the phone shows it before the human answers, and refuses a
      // pairing whose result names another project (F17).
      project: label,
    });
    // The QR is the phone's path in; the line below it is the paste form (an
    // app that cannot scan, a terminal that cannot draw).
    const qr = options.qr ? renderUnicodeCompact(payload) : "";
    if (options.show !== undefined) {
      // A host paints the window (S1.1): the QR, the line and the two facts go
      // over as DATA, and nothing touches `out`/`err` here.
      options.show({
        payload,
        qr,
        label,
        cwd: project.cwd,
        expiresAt: session.expiresAt,
        ...(offline !== undefined ? { offlineRelay: offline.relayUrl } : {}),
      });
    } else {
      const win = layoutPairWindow(
        {
          qr,
          label,
          cwd: project.cwd,
          minutes: Math.round((session.expiresAt - now) / 60_000),
        },
        options.term?.() ?? PLAIN_STYLE,
      );
      err(`${win.before.join("\n")}\n`);
      out(`${payload}\n`);
      err(`${win.after.join("\n")}\n`);
      if (offline !== undefined) {
        // Named, not hidden: a daemon later started with another `--relay` URL
        // has a different address, and the phone would only find it by discovery.
        err(
          say.info(
            "pair.offline",
            `No daemon runs in ${tildePath(untrustedText(project.cwd))} · the phone reaches it through the relay ${untrustedText(offline.relayUrl)} once one does`,
          ),
        );
      }
    }

    const verdict = await waitForClaim(session.sid, session.expiresAt, {
      configDir,
      computerName: identity.identity.name,
      project,
      label,
      ...(options.pollMs !== undefined ? { pollMs: options.pollMs } : {}),
      sleep,
      timer: options.timer ?? defaultTimer,
      ...(options.writes !== undefined ? { writes: options.writes } : {}),
      ...(options.review !== undefined ? { review: options.review } : {}),
      now: Date.now,
      ...(options.ask !== undefined ? { ask: options.ask } : {}),
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
      ...(options.term !== undefined ? { term: options.term } : {}),
      out,
      err,
      say,
    });
    if (verdict === 0 && offline !== undefined) {
      err(
        say.info(
          "pair.offline",
          "No daemon runs here · the phone shows the project offline until one does",
        ),
      );
      err(say.command("pair.offline", "tentacle daemon"));
    }
    return verdict;
  } finally {
    close();
    // Window first, then the responder (it must stop registering before the
    // store lock is released: another `pair`/daemon takes it next), then the
    // lock. Awaiting a Promise in a `finally` keeps `pair`'s exit code intact.
    await offline?.stop();
    // The window is closed, so the hooks have nothing left to do: detach them
    // or a later SIGINT in this process would run a stale cleanup (and, in
    // main, re-raise the signal at a host that no longer expects it).
    dispose?.();
  }
}

/** One claim's outcome, as `pair` reports it. */
type Verdict = 0 | 1 | typeof EXIT.interrupted;

/** The sentinel an aborted window resolves with: whoever cancelled, nothing paired. */
const ABORTED = Symbol("pair-cancelled");

/**
 * `signal` as something to RACE the `[y/N]` against (S1.1), plus the disposer
 * that detaches the listener: without it a cancelled window leaves one behind on
 * a signal the host keeps (the TUI's, the daemon's).
 */
function abortRace(signal: AbortSignal | undefined): {
  readonly promise: Promise<typeof ABORTED>;
  readonly cancel: () => void;
} {
  let listener: (() => void) | undefined;
  let settled = false;
  const promise = new Promise<typeof ABORTED>((resolve) => {
    if (signal === undefined) {
      return;
    }
    if (signal.aborted) {
      resolve(ABORTED);
      return;
    }
    listener = () => {
      if (!settled) {
        settled = true;
        resolve(ABORTED);
      }
    };
    signal.addEventListener("abort", listener, { once: true });
  });
  return {
    promise,
    cancel: () => {
      settled = true;
      if (signal !== undefined && listener !== undefined) {
        signal.removeEventListener("abort", listener);
      }
    },
  };
}

/**
 * Watch the window until a phone claims it, the human answers, or it expires.
 * The claim file is the daemon's (9c writes it exclusively, taking the key from
 * the channel), so watching the file is watching the handshake's result — this
 * program never parses a frame and needs no second RPC path (§7 "one session
 * path").
 */
async function waitForClaim(
  sid: string,
  expiresAt: number,
  io: {
    readonly configDir: string;
    readonly computerName: string;
    readonly project: DeviceProjectRef;
    readonly label: string;
    readonly pollMs?: number;
    readonly sleep: (ms: number) => Promise<void>;
    readonly timer: (ms: number) => PairTimer;
    readonly writes?: PairWrites;
    readonly now: () => number;
    readonly ask?: (prompt: string) => Promise<string>;
    readonly review?: PairReview;
    readonly signal?: AbortSignal;
    readonly term?: () => PairStyle;
    readonly out: (text: string) => void;
    readonly err: (text: string) => void;
    readonly say: Voice;
  },
): Promise<Verdict> {
  const pollMs = io.pollMs ?? PAIR_POLL_MS;
  for (;;) {
    // Cancelled from outside (S1.1): a claim that arrived in the same tick is
    // NOT answered — the person closed the window, so nothing pairs.
    if (io.signal?.aborted === true) {
      io.err(io.say.info("confirm.declined", "Pairing cancelled"));
      return EXIT.interrupted;
    }
    const claim = readClaim(io.configDir, sid);
    if (claim !== undefined) {
      return answerClaim(sid, claim, expiresAt, io);
    }
    if (io.now() >= expiresAt) {
      io.err(
        io.say.error("pair.expired", {
          what: "The code expired",
          next: "tentacle pair",
          exit: EXIT.failed,
        }),
      );
      return EXIT.failed;
    }
    await io.sleep(pollMs);
  }
}

/** The human's `[y/N]`, then registry FIRST and decision second (F3). */
async function answerClaim(
  sid: string,
  claim: {
    readonly publicKey: Uint8Array;
    readonly pqId: Uint8Array;
    readonly name: string;
    readonly sas: string;
  },
  expiresAt: number,
  io: {
    readonly configDir: string;
    readonly computerName: string;
    readonly project: DeviceProjectRef;
    readonly label: string;
    readonly timer: (ms: number) => PairTimer;
    readonly writes?: PairWrites;
    readonly now: () => number;
    readonly ask?: (prompt: string) => Promise<string>;
    readonly review?: PairReview;
    readonly signal?: AbortSignal;
    readonly term?: () => PairStyle;
    readonly out: (text: string) => void;
    readonly err: (text: string) => void;
    readonly say: Voice;
  },
): Promise<Verdict> {
  const writes: PairWrites = io.writes ?? {
    add: (device) => addDevice(io.configDir, device),
    decide: (accepted) => writePairingDecision(io.configDir, sid, accepted),
  };
  if (io.review !== undefined) {
    return answerReviewClaim(claim, expiresAt, io.review, writes, io);
  }
  if (io.ask === undefined) {
    // No terminal, no human: a claim is never auto-accepted (decision 2). The
    // answer is written so a waiting daemon stops at once instead of at expiry.
    io.err(
      io.say.error("pair.no_terminal", {
        what: "A device is trying to pair",
        why: "no terminal to confirm it",
        exit: EXIT.failed,
      }),
    );
    refuse(writes, false);
    return EXIT.failed;
  }
  if (io.signal?.aborted === true) {
    // Already cancelled: never even put the question up (S1.1).
    io.err(io.say.info("confirm.declined", "Pairing cancelled"));
    refuse(writes, false);
    return EXIT.interrupted;
  }
  // The question is bounded by the window: a prompt nobody answers must not
  // hold `pair` past the expiry (the F-table's "N / timeout / Ctrl+C →
  // declined"), while the daemon has already told the phone `timeout`.
  const deadline = io.timer(Math.max(0, expiresAt - io.now()));
  // The window timer AND the host's cancel race the question (S1.1): neither may
  // hold `pair` past its own end.
  const aborted = abortRace(io.signal);
  const answer = await Promise.race([
    io.ask(pairPrompt(claim.name, claim.sas, io.label, io.term?.())),
    deadline.elapsed,
    aborted.promise,
  ]);
  deadline.cancel();
  aborted.cancel();
  if (answer === ABORTED) {
    // Cancelled while asking: the decline is WRITTEN (a waiting daemon stops
    // now, not at expiry) and nothing is added to the registry.
    io.err(io.say.info("confirm.declined", "Pairing cancelled"));
    refuse(writes, false);
    return EXIT.interrupted;
  }
  // Checked AFTER the human's answer, not only before it: a `y` typed after the
  // window closed must not pair the phone the daemon already told `timeout`
  // (review round 1, finding 2 — the registry would then hold a device the
  // phone was told failed). `undefined` is the timer winning the race.
  if (answer === undefined || io.now() >= expiresAt) {
    return expiredBeforeAnswer(writes, io.err, io.say);
  }
  if (!isYes(answer)) {
    io.err(io.say.info("confirm.declined", "Not paired"));
    refuse(writes, false);
    return EXIT.interrupted;
  }
  const added = writes.add({
    publicKey: claim.publicKey,
    pqId: claim.pqId,
    name: claim.name,
    project: io.project,
  });
  if (!added.ok) {
    io.err(
      io.say.error("devices.write_failed", {
        what: "Couldn't write the device registry",
        why: `${added.reason} (${tildePath(added.path)})`,
        exit: EXIT.failed,
      }),
    );
    refuse(writes, false);
    return EXIT.failed;
  }
  for (const gone of added.dropped) {
    // O6: the same device's pre-v4 entry (already denied) is replaced, said once.
    io.out(
      `Removed the old entry ${untrustedText(gone.name)} (${gone.id}) · it needed pairing again\n`,
    );
  }
  const decided = writes.decide(true);
  if (!decided.ok) {
    // The registry already holds the key, so the phone is paired even if the
    // daemon never reads this (F3). Say so rather than pretending otherwise.
    io.err(
      io.say.warning("pair.daemon_not_told", {
        what: "Paired, but the daemon was not told",
        why: `${decided.reason} (${tildePath(decided.path)})`,
      }),
    );
  }
  io.out(
    `Paired '${untrustedText(added.device.name)}' (${added.device.id}). It can now connect to project ${untrustedText(io.label)} (${untrustedText(io.project.cwd)}) on "${untrustedText(io.computerName)}" — run \`tentacle pair\` in another project's folder to add that one.\n`,
  );
  return 0;
}

/**
 * The review branch (docs/feat/review-pairing-code.md): no terminal, no
 * compare — the operator's code IS the gate, and each acceptance is audited.
 * Order is fixed: `accept` reserves the slot (state written), then the
 * registry entry, then the decision (F3: the registry is the authority).
 */
function answerReviewClaim(
  claim: {
    readonly publicKey: Uint8Array;
    readonly pqId: Uint8Array;
    readonly name: string;
    readonly sas: string;
  },
  expiresAt: number,
  review: PairReview,
  writes: PairWrites,
  io: {
    readonly configDir: string;
    readonly computerName: string;
    readonly project: DeviceProjectRef;
    readonly label: string;
    readonly now: () => number;
    readonly signal?: AbortSignal;
    readonly out: (text: string) => void;
    readonly err: (text: string) => void;
    readonly say: Voice;
  },
): Verdict {
  if (io.signal?.aborted === true) {
    // Shutdown during a claim pairs nobody: the decline stops a waiting daemon now.
    io.err(io.say.info("confirm.declined", "Pairing cancelled"));
    refuse(writes, false);
    return EXIT.interrupted;
  }
  if (io.now() >= expiresAt) {
    return expiredBeforeAnswer(writes, io.err, io.say);
  }
  const id = deviceIdOf(claim.publicKey);
  if (!review.accept({ id, name: claim.name })) {
    // Used up, expired or closed: the phone is told the code is not usable,
    // which is exactly what a missing window says (`invalid_code`).
    io.err(io.say.info("confirm.declined", "Not paired"));
    refuse(writes, false);
    return EXIT.failed;
  }
  const added = writes.add({
    publicKey: claim.publicKey,
    pqId: claim.pqId,
    name: claim.name,
    project: io.project,
  });
  if (!added.ok) {
    // The slot is already reserved, so this fails CLOSED (never an (N+1)th phone).
    io.err(
      io.say.error("devices.write_failed", {
        what: "Couldn't write the device registry",
        why: `${added.reason} (${tildePath(added.path)})`,
        exit: EXIT.failed,
      }),
    );
    io.err(
      io.say.log(
        "daemon.log",
        "review-pairing-registry-failed",
        { id, why: `${added.reason} (${tildePath(added.path)})` },
        new Date(io.now()),
      ),
    );
    refuse(writes, false);
    return EXIT.failed;
  }
  for (const gone of added.dropped) {
    io.out(
      `Removed the old entry ${untrustedText(gone.name)} (${gone.id}) · it needed pairing again\n`,
    );
  }
  const decided = writes.decide(true);
  if (!decided.ok) {
    // Registered is paired (F3); say the daemon was not told rather than pretend.
    io.err(
      io.say.warning("pair.daemon_not_told", {
        what: "Paired, but the daemon was not told",
        why: `${decided.reason} (${tildePath(decided.path)})`,
      }),
    );
  }
  // The audit trail the review notes point at: one line per acceptance.
  io.err(
    io.say.log(
      "daemon.log",
      "review-pairing-accepted",
      { id: added.device.id, name: untrustedText(claim.name) },
      new Date(io.now()),
    ),
  );
  io.out(
    `Paired '${untrustedText(added.device.name)}' (${added.device.id}). It can now connect to project ${untrustedText(io.label)} (${untrustedText(io.project.cwd)}) on "${untrustedText(io.computerName)}" — run 'tentacle pair' in another project's folder to add that one.\n`,
  );
  return 0;
}

/**
 * The window closed before the human's `[y/N]` was answered: pair nobody, and
 * write the decline so a daemon still waiting stops now instead of at expiry.
 */
function expiredBeforeAnswer(writes: PairWrites, err: (text: string) => void, say: Voice): Verdict {
  err(
    say.error("pair.expired", {
      what: "The code expired before you answered",
      exit: EXIT.failed,
    }),
  );
  refuse(writes, false);
  return EXIT.failed;
}

/** Write a `declined` decision, best effort: the daemon also stops at expiry. */
function refuse(writes: PairWrites, accepted: boolean): void {
  writes.decide(accepted);
}
