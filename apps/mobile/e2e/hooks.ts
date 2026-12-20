/**
 * The harness's control hooks, extended by 13d (docs/feat/mobile-compose.md):
 * `queue-state`, `laptop-enqueue`, `laptop-cancel`, `laptop-detach` and the
 * per-message history a photo flow asserts on. Same purpose as 11a's and 12c's
 * six: a flow changes the world MID-run, and the flow's last step asserts DAEMON
 * truth (RN shows XCUITest no text, plan P9).
 *
 * The actions are injected, so this module stays the tiny HTTP surface and is
 * testable without a simulator.
 */
import { DESKTOP_STATES, type DesktopState, isDesktopState } from "./desktop-fixture.ts";
import { settleEscapeHits } from "./escape-probes.ts";
import { promptLine } from "./mock-model.ts";

export type HookName =
  | "add-delta"
  | "stop-serve"
  | "start-serve"
  /**
   * Flow 11b (docs/fix/mobile-stale-running.md): put the PHONE's leg behind a
   * small TCP proxy in front of `serve`'s `/e2e`, so a later cut can drop it
   * while the daemon keeps its turn running (stopping `serve` would be flow 11's
   * world). Call it BEFORE `_pair`, which then carries the proxy's address.
   */
  | "phone-proxy"
  /**
   * Flow 11b: cut the phone's leg — every live pair dropped and new ones refused
   * — for as long as the flow keeps it cut. The daemon is untouched, so its turn
   * runs on, and the app sees the drop (banner `reconnecting`). `phone-restore`
   * ends it, and the app re-attaches by itself.
   */
  | "phone-cut"
  /** Flow 11b: the phone's leg answers again (the app redials and re-attaches). */
  | "phone-restore"
  /**
   * Flow 37 (docs/feat/mobile-projects.md): a SECOND project's `serve` (another
   * cwd, the same config dir), started and stopped on its own.
   */
  | "project-b-start"
  | "project-b-stop"
  | "laptop-prompt"
  /** Flow 17: one laptop turn on a SIDE `serve` while the phone's is down. */
  | "laptop-offline-turn"
  | "laptop-answer"
  | "session-state"
  /** Flow 25 (docs/feat/session-capabilities.md S5): the daemon's MCP/skill switches. */
  | "session-capabilities"
  | "history"
  | "file-exists"
  | "model-prompts"
  /**
   * Flow 54 (docs/fix/mobile-turn-error.md, review round 1 finding 2): wait —
   * server-side — until the mock was really asked `prompt` AND the session
   * stopped running. A failing turn is over in ~3 s, which a Maestro
   * `turn-running` snapshot can miss (it did), so the flow waits on this DURABLE
   * daemon truth instead of on the screen's transient spinner.
   */
  | "turn-settled"
  /** Ends the mock's waiting `GATED` turn (flow 12, docs/fix/mobile-e2e-reds.md). */
  | "model-release"
  | "model-replies"
  | "edit-calls"
  | "desktop-helper"
  | "desktop-ops"
  /** `?name=hotkey`: something a person does at the computer (flow 51c). */
  | "desktop-event"
  | "queue-state"
  | "laptop-enqueue"
  | "laptop-cancel"
  | "laptop-detach"
  | "pair-start"
  | "pair-confirm"
  | "pair-answer"
  | "pair-revoke"
  | "pair-reset"
  | "pair-claimed"
  | "pair-device-id"
  /** docs/feat/mobile-lock.md Step 0: enroll a face on the simulator (idempotent). */
  | "faceid-enroll"
  /** A matching face while the system prompt is up (`notifyutil …pearl.match`). */
  | "faceid-match"
  /** A NON-matching face (real device only: the simulator's promise hangs — Step 0). */
  | "faceid-nomatch"
  /** Read the app container's log file, so flow 09 asserts what was really written. */
  | "log-file"
  /**
   * The PAYLOAD the last `pair` printed (docs/feat/mobile-relay.md R6): flow 22's
   * daemon-truth step. A flow cannot see inside a pasted QR, and "the app paired"
   * is true for every path — so the harness answers what the `pair` line actually
   * carried, and the flow throws unless the relay is its ONLY address.
   */
  | "relay-qr"
  /**
   * docs/feat/mobile-push.md P10: hand the simulator the daemon's OWN sealed
   * push, exactly as APNs would deliver it, so the banner the flow asserts is
   * the real chain's output and not a hand-written payload.
   */
  | "push-payload"
  /**
   * docs/feat/mobile-push.md P10: register + push + place, in ONE step, so the
   * flow does not have to orchestrate three hooks around a 30 s deadline.
   */
  | "push-place"
  /**
   * Flip the simulator to `?name=light|dark` (mobile-ui-polish slice 6): flow 24
   * shoots every screen in both appearances in one walk.
   */
  | "appearance"
  /**
   * docs/feat/mobile-notifications.md N8: seal one `PushMessage` of the flow's
   * choosing to the simulator's push key and place it (`simctl push`), so a flow
   * can exercise an ask it can reply to — or a forged one — on cue.
   * `?kind=ask|ask_resolved|turn_done|turn_failed&forged=1&reply=1&hostile-aps=1`.
   */
  | "seal-push"
  /**
   * docs/feat/mobile-notifications.md N8 (Owner Q7): inject a notification
   * RESPONSE into the app's dispatcher (a dev-build-only hook — Maestro cannot
   * long-press a system banner). `?action=approve|deny|reply|open&text=…&forged=1`
   * acts on the LAST `seal-push` the flow placed; the app then runs the real
   * path (Face ID prompt included).
   */
  | "notify-respond"
  /**
   * docs/feat/mobile-notifications.md N8: the asks the daemon has PENDING on a
   * session (`?session=…`), read from the harness's own client. A notification
   * flow names one of these so its injected action answers the daemon's real ask.
   */
  | "pending-ask"
  /** docs/feat/mobile-notifications.md N8: the payload the last `seal-push` placed. */
  | "notify-payload"
  /**
   * docs/feat/model-artifacts.md T8.1 (flow 30): the probe names that actually
   * reached the e2e host's listener — the escape suite's only real evidence.
   */
  | "escape-hits";

/** The hooks that take a query parameter (`?session=…&prompt=…`). */
export interface HookQuery {
  readonly session?: string;
  readonly prompt?: string;
  readonly answer?: string;
  readonly file?: string;
  /** `desktop-helper`: one of `DESKTOP_STATES`. */
  readonly state?: string;
  /** `laptop-enqueue`: the text the LAPTOP queues into the running turn. */
  readonly text?: string;
  /** `pair-start`'s window length (flow 07 needs a short one). */
  readonly ttlMs?: string;
  /** `pair-start`: `b` pairs flow 37's second project (its own `serve`). */
  readonly project?: string;
  /** `pair-revoke`'s device name (what `tentacle devices revoke` matches). */
  readonly name?: string;
  /** `seal-push`: which plaintext to seal (`ask` by default). */
  readonly kind?: string;
  /** `seal-push`/`notify-respond`: seal with a NON-pinned sender key (F4/F5). */
  readonly forged?: string;
  /** `seal-push`: an ask that offers a reply (the reply flow). */
  readonly reply?: string;
  /** `seal-push`: a rewritten outer `aps` (F5). */
  readonly "hostile-aps"?: string;
  /** `escape-hits` (flow 30): `none` or `fetch`, what the check expects (`settleEscapeHits`). */
  readonly expect?: string;
  /** `notify-respond`: the action to inject (`approve`/`deny`/`reply`/`open`). */
  readonly action?: string;
  /** `seal-push`: the REAL pending ask's `requestId`. */
  readonly request?: string;
}

export interface Hooks {
  /** Bind on an ephemeral 127.0.0.1 port; resolves once the port is real. */
  readonly ready: Promise<void>;
  /** `127.0.0.1:<port>` — what the flows' scripts call. */
  readonly address: string;
  stop(): Promise<void>;
}

/** One message of a session's history, as a `history` hook reports it. */
export interface HistoryMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
  /** The image refs the message names (flow 18: two photos, png + jpeg). */
  readonly images: readonly { readonly mimeType: string; readonly name?: string }[];
}

export interface HookActions {
  /** Creates a session with a finished turn; returns its id (flow 03). */
  readonly addDelta: () => Promise<string>;
  readonly stopServe: () => Promise<void>;
  readonly startServe: () => Promise<void>;
  /** Flow 11b: start the phone's leg proxy (idempotent; the pairing carries it). */
  readonly phoneProxy: () => Promise<void>;
  /** Flow 11b: drop every live pair and refuse new ones; answers how many dropped. */
  readonly phoneCut: () => Promise<{ readonly dropped: number }>;
  /** Flow 11b: let the phone's leg answer again (the local relay is back too). */
  readonly phoneRestore: () => Promise<void>;
  /** Flow 37: start (or restart) project B's `serve`; resolves once it listens. */
  readonly projectBStart: () => Promise<void>;
  /** Flow 37: stop project B's `serve` (A's keeps running). */
  readonly projectBStop: () => Promise<void>;
  readonly laptopOfflineTurn: (sessionId: string, prompt: string) => Promise<void>;
  readonly laptopPrompt: (
    sessionId: string,
    prompt: string,
    answer: LaptopAnswer | null,
  ) => Promise<{ readonly turnId: string }>;
  readonly laptopAnswer: (sessionId: string, answer: LaptopAnswer) => Promise<void>;
  readonly sessionState: (sessionId: string) => Promise<{
    readonly attached: number;
    readonly running: boolean;
    readonly archived: boolean;
    /** The daemon's title now (flow 25: the phone's rename reached the computer). */
    readonly title: string;
  } | null>;
  /** The daemon's MCP/skill switches of a session, or `null` (it reported none). */
  readonly capabilities: (sessionId: string) => Promise<{
    readonly disabledMcp: readonly string[];
    readonly disabledSkills: readonly string[];
  } | null>;
  /** Every message of the session, oldest first, with the refs each one names. */
  readonly history: (sessionId: string) => Promise<{
    readonly messages: readonly HistoryMessage[];
    /** The LAST user and assistant text (12c's flows: the shape they were written to). */
    readonly user: string | null;
    readonly assistant: string | null;
  }>;
  readonly fileExists: (file: string) => Promise<boolean>;
  readonly modelPrompts: () => readonly string[];
  /** Release the mock's `GATED` turn; false when none was waiting. */
  readonly modelRelease: () => boolean;
  readonly modelReplies: () => readonly string[];
  readonly editCalls: () => readonly string[];
  /** The daemon's queue for a session (flow 12/14/15): every writer's rows. */
  readonly queueState: (sessionId: string) => Promise<{
    readonly entries: readonly { readonly id: string; readonly text: string }[];
    readonly returned: readonly {
      readonly id: string;
      readonly text: string;
      readonly cause: string;
    }[];
  }>;
  /** A LAPTOP steer into the session's RUNNING turn (flow 15's another-device row). */ readonly laptopEnqueue: (
    sessionId: string,
    text: string,
  ) => Promise<{ readonly id: string }>;
  /** The LAPTOP stops the running turn (flow 14: my queued row comes back). */
  readonly laptopCancel: (sessionId: string) => Promise<void>;
  /** The LAPTOP detaches (flow 15: the writer goes away, its row stays returned). */
  readonly laptopDetach: (sessionId: string) => Promise<void>;
  /** Open a pairing window (11b.1's `_pair` subflow): the payload the flow pastes. */
  readonly pairStart: (options: {
    readonly ttlMs?: number;
    /** Flow 37: pair project B's `serve` instead of the harness's own. */
    readonly project?: "b";
  }) => Promise<{
    readonly payload: string;
    readonly computerId: string;
    /**
     * Set by the harness when this window is the RELAY-ONLY one (flow 22): `serve`
     * is restarted with `--no-relay` for the flow's duration, so the record has the
     * relay address and NO bind-derived one (`pair-addresses.ts`: a loopback bind
     * contributes none). The flow can then prove the relay is the only path.
     */
    readonly relayOnly: boolean;
  }>;
  /** Wait for the phone's claim and return the compare code the terminal shows. */
  readonly pairConfirm: () => Promise<{ readonly sas: string }>;
  /** Answer the computer's `[y/N]` AFTER the two codes were compared. */
  readonly pairAnswer: (value: "y" | "n") => Promise<{ readonly answered: "y" | "n" }>;
  /** `tentacle devices revoke <name>`: the phone's next dial is denied. */
  readonly pairRevoke: (name: string) => Promise<number>;
  /** `tentacle devices reset`: the pinned key is wrong from now on. */
  readonly pairReset: () => Promise<number>;
  /** Did the phone claim the open window's code yet? (a negative assertion's truth) */
  readonly pairClaimed: () => boolean;
  /** The device id the last completed pairing registered (flow 15 revokes exactly it). */
  readonly pairDeviceId: () => string | undefined;
  /** Enrol a face on THIS simulator (`notifyutil …enrollmentChanged`). Idempotent. */
  readonly faceIdEnroll: () => Promise<void>;
  /** Present a matching face; the pending `authenticateAsync` resolves success. */
  readonly faceIdMatch: () => Promise<void>;
  /** Present a NON-matching face (a real device; the simulator hangs — Step 0). */
  readonly faceIdNoMatch: () => Promise<void>;
  /** The app's log file text from its container (`""` when there is none). */
  readonly logFile: () => Promise<string>;
  /**
   * The pairing PAYLOAD the last `pair` printed (flow 22): the harness knows what
   * the QR carried, and a phone cannot show a URL. Throws when no window has
   * printed one yet, so a flow cannot read a stale run's line.
   */
  readonly relayQr: () => Promise<{ readonly payload: string }>;
  /**
   * The LAST push the daemon sent through the relay, as the APNs payload its
   * delivery would carry — plus the alarm's `deviceToken`. `undefined` = no
   * push has been sent yet, which a flow must distinguish from an empty one.
   */
  readonly pushPayload: () => Promise<{
    readonly payload: { readonly aps: unknown; readonly tp: unknown };
    readonly token: string;
  }>;
  /**
   * Register a push key for the paired device, make the daemon push once and
   * place that envelope on the simulator (docs/feat/mobile-push.md P10).
   */
  readonly pushPlace: () => Promise<{
    readonly payload: { readonly aps: unknown; readonly tp: unknown };
    readonly token: string;
  }>;
  /** Set THIS simulator's appearance (`simctl ui <udid> appearance …`). */
  readonly appearance: (name: Appearance) => Promise<void>;
  /**
   * Seal one plaintext to the paired device's push key and place it
   * (docs/feat/mobile-notifications.md N8). Returns the payload it placed.
   */
  readonly sealPush: (options: {
    readonly kind: string;
    readonly forged?: boolean;
    readonly reply?: boolean;
    readonly hostileAps?: boolean;
    /** The REAL session the plaintext names (so an injected action answers it). */
    readonly session?: string;
    /** The REAL pending ask's `requestId` (from `laptop.pendingAsks`). */
    readonly request?: string;
  }) => Promise<{ readonly payload: { readonly aps: unknown; readonly tp: unknown } }>;
  /**
   * Inject a notification response for the last placed push (N8, Owner Q7). The
   * app runs the real dispatcher: Face ID, the answer, the fallback.
   */
  /** What the last `seal-push` placed, so a flow can end on the real payload. */
  readonly notifyPayload: () => Promise<{
    readonly payload: { readonly aps: unknown; readonly tp: unknown };
  }>;
  /**
   * Flow 51: install or remove the FAKE desktop helper and restart `serve`
   * (it probes its helper once, at start-up).
   */
  readonly desktopHelper: (state: DesktopState) => Promise<void>;
  /** Flow 51c: what a person does at the computer, told to the fake helper. */
  readonly desktopEvent: (name: string) => void;
  /** The requests the fake desktop helper accepted: the daemon's side of flow 51. */
  readonly desktopOps: () => readonly string[];
  /** The real pending asks on a session, oldest first (a flow names one). */
  readonly pendingAsk: (sessionId: string) => Promise<readonly string[]>;
  /**
   * docs/feat/model-artifacts.md T8.1 (flow 30): the probe names that actually
   * reached the e2e host's listener. A screen claim cannot prove an escape did
   * not happen; the listener can — this is the escape suite's only real evidence.
   */
  readonly escapeHits: () => {
    readonly hits: readonly string[];
    readonly strays?: readonly string[];
  };
  readonly notifyRespond: (options: {
    readonly action: string;
    readonly text?: string;
    readonly forged?: boolean;
  }) => Promise<{ readonly accepted: boolean }>;
}

/** The simulator appearances the `appearance` hook sets. */
export type Appearance = "light" | "dark";

/** `light` / `dark`, or undefined for anything else (the hook then answers 400). */
export function appearanceOf(value: string | undefined): Appearance | undefined {
  return value === "light" || value === "dark" ? value : undefined;
}

/** What a laptop requester answers: `allow` (once) or `deny`. */
export type LaptopAnswer = "allow" | "deny";

/** The action a request's path names, or undefined for anything unknown. */
export function hookFor(path: string): HookName | undefined {
  const name = path.replace(/^\/+/, "").replace(/\/+$/, "");
  switch (name) {
    case "add-delta":
    case "stop-serve":
    case "start-serve":
    case "phone-proxy":
    case "phone-cut":
    case "phone-restore":
    case "project-b-start":
    case "project-b-stop":
    case "laptop-prompt":
    case "laptop-offline-turn":
    case "laptop-answer":
    case "session-state":
    case "session-capabilities":
    case "history":
    case "file-exists":
    case "model-prompts":
    case "turn-settled":
    case "model-release":
    case "model-replies":
    case "edit-calls":
    case "desktop-helper":
    case "desktop-ops":
    case "desktop-event":
    // Handled below but never routed until the first gate run found flows 13–15
    // dying on `404 unknown hook` (docs/feat/mobile-e2e-gate.md).
    case "queue-state":
    case "laptop-enqueue":
    case "laptop-cancel":
    case "laptop-detach":
    case "pair-start":
    case "pair-confirm":
    case "pair-answer":
    case "pair-revoke":
    case "pair-reset":
    case "pair-claimed":
    case "pair-device-id":
    case "faceid-enroll":
    case "faceid-match":
    case "faceid-nomatch":
    case "log-file":
    case "relay-qr":
    case "appearance":
      return name;
    case "push-payload":
      return name;
    case "push-place":
      return name;
    case "seal-push":
      return name;
    case "notify-respond":
      return name;
    case "pending-ask":
      return name;
    case "notify-payload":
      return name;
    case "escape-hits":
      return name;
    default:
      return undefined;
  }
}

/** The query parameters a hook reads (`?session=…&prompt=…&text=…`). */
/**
 * Every parameter `HookQuery` declares, by name — ONE list, so a new hook
 * parameter cannot be declared and silently never read (it was: six of them,
 * docs/fix/mobile-e2e-reds.md).
 */
const HOOK_QUERY_KEYS = [
  "session",
  "prompt",
  "answer",
  "file",
  "state",
  "text",
  "ttlMs",
  "project",
  "name",
  "kind",
  "forged",
  "reply",
  "hostile-aps",
  "action",
  "request",
  "expect",
] as const satisfies readonly (keyof HookQuery)[];
/** Compile-time: a `HookQuery` key missing from the list above fails `tsc`. */
const HOOK_QUERY_COMPLETE: Exclude<keyof HookQuery, (typeof HOOK_QUERY_KEYS)[number]> extends never
  ? true
  : never = true;
void HOOK_QUERY_COMPLETE;

export function queryOf(url: URL): HookQuery {
  const query: Record<string, string> = {};
  for (const key of HOOK_QUERY_KEYS) {
    const value = url.searchParams.get(key);
    if (value !== null) {
      query[key] = value;
    }
  }
  return query as HookQuery;
}

/** A required parameter, or a 400 the flow's script surfaces. */
function required<T>(value: T | undefined, name: string): T {
  if (value === undefined || value === "") {
    throw new Error(`the ${name} parameter is required`);
  }
  return value;
}

/** The answer a `laptop-answer`/`laptop-prompt` query names, or null for "wait". */
export function answerOf(value: string | undefined): LaptopAnswer | null {
  if (value === "allow") {
    return "allow";
  }
  return value === "deny" ? "deny" : null;
}

/** How long a `turn-settled` wait runs before it THROWS (a flow bounds it too). */
export const SETTLED_TIMEOUT_MS = 90_000;
/** How often it re-reads the daemon's truth while it waits. */
const SETTLED_POLL_MS = 200;

/**
 * Poll `settled` until it answers true and report how long that took; THROW when
 * `timeoutMs` runs out. The repo's rule for a wait (AGENTS §9): poll the very
 * fact the next assertion reads, with a timeout that throws — never a fixed
 * sleep as a synchronisation point. The clock and the sleep are injectable, so it
 * is tested without real time.
 */
export async function untilSettled(
  settled: () => Promise<boolean>,
  what: string,
  options: {
    readonly timeoutMs?: number;
    readonly now?: () => number;
    readonly sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<{ readonly waitedMs: number }> {
  const timeoutMs = options.timeoutMs ?? SETTLED_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => Bun.sleep(ms));
  const startedAt = now();
  for (;;) {
    if (await settled()) {
      return { waitedMs: now() - startedAt };
    }
    if (now() - startedAt >= timeoutMs) {
      throw new Error(`${what} never settled within ${timeoutMs} ms`);
    }
    await sleep(SETTLED_POLL_MS);
  }
}

export function startHooks(deps: { readonly actions: HookActions }): Hooks {
  let ready: () => void = () => {};
  const bound = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    // A hook may wait longer than Bun's 10 s default: `laptop-prompt` right after
    // `start-serve` waits for the laptop client to reconnect, and Bun then closed
    // the socket mid-request (flow 17: "unexpected end of stream",
    // docs/fix/mobile-e2e-reds.md). The flow timeout bounds a hung hook.
    idleTimeout: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const hook = hookFor(url.pathname);
      if (hook === undefined) {
        return Response.json({ error: "unknown hook" }, { status: 404 });
      }
      const query = queryOf(url);
      try {
        switch (hook) {
          case "add-delta": {
            const sessionId = await deps.actions.addDelta();
            return Response.json({ ok: true, hook, sessionId });
          }
          case "stop-serve":
            await deps.actions.stopServe();
            return Response.json({ ok: true, hook });
          case "start-serve":
            await deps.actions.startServe();
            return Response.json({ ok: true, hook });
          case "phone-proxy":
            await deps.actions.phoneProxy();
            return Response.json({ ok: true, hook });
          case "phone-cut": {
            const cut = await deps.actions.phoneCut();
            return Response.json({ ok: true, hook, ...cut });
          }
          case "phone-restore":
            await deps.actions.phoneRestore();
            return Response.json({ ok: true, hook });
          case "project-b-start":
            await deps.actions.projectBStart();
            return Response.json({ ok: true, hook });
          case "project-b-stop":
            await deps.actions.projectBStop();
            return Response.json({ ok: true, hook });
          case "laptop-prompt": {
            const session = required(query.session, "session");
            const prompt = required(query.prompt, "prompt");
            const started = await deps.actions.laptopPrompt(
              session,
              prompt,
              answerOf(query.answer),
            );
            return Response.json({ ok: true, hook, turnId: started.turnId });
          }
          case "laptop-offline-turn": {
            const session = required(query.session, "session");
            const prompt = required(query.prompt, "prompt");
            await deps.actions.laptopOfflineTurn(session, prompt);
            return Response.json({ ok: true, hook });
          }
          case "laptop-answer": {
            const session = required(query.session, "session");
            const answer = answerOf(query.answer);
            if (answer === null) {
              throw new Error("the answer parameter must be allow or deny");
            }
            await deps.actions.laptopAnswer(session, answer);
            return Response.json({ ok: true, hook });
          }
          case "session-state": {
            const session = required(query.session, "session");
            const state = await deps.actions.sessionState(session);
            return Response.json({ ok: true, hook, state });
          }
          case "session-capabilities": {
            const session = required(query.session, "session");
            const capabilities = await deps.actions.capabilities(session);
            return Response.json({ ok: true, hook, capabilities });
          }
          case "history": {
            const session = required(query.session, "session");
            const history = await deps.actions.history(session);
            return Response.json({ ok: true, hook, history });
          }
          case "file-exists": {
            const file = required(query.file, "file");
            return Response.json({ ok: true, exists: await deps.actions.fileExists(file) });
          }
          case "model-prompts":
            return Response.json({ ok: true, hook, prompts: deps.actions.modelPrompts() });
          case "turn-settled": {
            const session = required(query.session, "session");
            const prompt = required(query.prompt, "prompt");
            const waited = await untilSettled(
              async () => {
                // The mock records a prompt when the request ARRIVES (before it
                // answers the failure), so "asked" says the turn really started;
                // `running` then says it is over.
                const asked = deps.actions.modelPrompts().some((seen) => promptLine(seen, prompt));
                return asked && (await deps.actions.sessionState(session))?.running !== true;
              },
              `the turn ${JSON.stringify(prompt)} (asked at the mock, then gone from its running state)`,
            );
            return Response.json({ ok: true, hook, waitedMs: waited.waitedMs });
          }
          case "model-release":
            return Response.json({ ok: true, hook, released: deps.actions.modelRelease() });
          case "desktop-helper": {
            const state = required(query.state, "state");
            if (!isDesktopState(state)) {
              throw new Error(`the state parameter must be one of ${DESKTOP_STATES.join(", ")}`);
            }
            await deps.actions.desktopHelper(state);
            return Response.json({ ok: true, hook, state });
          }
          case "desktop-event":
            deps.actions.desktopEvent(required(query.name, "name"));
            return Response.json({ ok: true, hook });
          case "desktop-ops":
            return Response.json({ ok: true, hook, ops: deps.actions.desktopOps() });
          case "model-replies":
            return Response.json({ ok: true, hook, replies: deps.actions.modelReplies() });
          case "edit-calls":
            return Response.json({ ok: true, hook, calls: deps.actions.editCalls() });
          case "queue-state": {
            const session = required(query.session, "session");
            const state = await deps.actions.queueState(session);
            return Response.json({ ok: true, hook, state });
          }
          case "laptop-enqueue": {
            const session = required(query.session, "session");
            const text = required(query.text, "text");
            const queued = await deps.actions.laptopEnqueue(session, text);
            return Response.json({ ok: true, hook, id: queued.id });
          }
          case "laptop-cancel": {
            const session = required(query.session, "session");
            await deps.actions.laptopCancel(session);
            return Response.json({ ok: true, hook });
          }
          case "laptop-detach": {
            const session = required(query.session, "session");
            await deps.actions.laptopDetach(session);
            return Response.json({ ok: true, hook });
          }
          case "pair-start": {
            const ttlMs = query.ttlMs === undefined ? undefined : Number(query.ttlMs);
            const started = await deps.actions.pairStart({
              ...(ttlMs === undefined ? {} : { ttlMs }),
              ...(query.project === "b" ? { project: "b" as const } : {}),
            });
            return Response.json({ ok: true, hook, ...started });
          }
          case "pair-confirm": {
            const confirmed = await deps.actions.pairConfirm();
            return Response.json({ ok: true, hook, sas: confirmed.sas });
          }
          case "pair-answer": {
            // `answer=y|n`; the flow answers ONLY after comparing both codes.
            const value = query.answer === "y" ? "y" : query.answer === "n" ? "n" : undefined;
            if (value === undefined) {
              throw new Error("the answer parameter must be y or n");
            }
            const answered = await deps.actions.pairAnswer(value);
            return Response.json({ ok: true, hook, answered: answered.answered });
          }
          case "pair-revoke": {
            const name = required(query.name, "name");
            return Response.json({ ok: true, hook, code: await deps.actions.pairRevoke(name) });
          }
          case "pair-reset":
            return Response.json({ ok: true, hook, code: await deps.actions.pairReset() });
          case "pair-claimed":
            return Response.json({ ok: true, hook, claimed: deps.actions.pairClaimed() });
          case "pair-device-id": {
            const deviceId = deps.actions.pairDeviceId();
            if (deviceId === undefined) {
              throw new Error("no pairing has completed yet");
            }
            return Response.json({ ok: true, hook, deviceId });
          }
          case "faceid-enroll":
            await deps.actions.faceIdEnroll();
            return Response.json({ ok: true, hook });
          case "faceid-match":
            await deps.actions.faceIdMatch();
            return Response.json({ ok: true, hook });
          case "faceid-nomatch":
            await deps.actions.faceIdNoMatch();
            return Response.json({ ok: true, hook });
          case "log-file":
            return Response.json({ ok: true, hook, text: await deps.actions.logFile() });
          case "relay-qr": {
            return Response.json({ ok: true, hook, ...(await deps.actions.relayQr()) });
          }
          case "push-payload": {
            return Response.json({ ok: true, hook, ...(await deps.actions.pushPayload()) });
          }
          case "push-place": {
            return Response.json({ ok: true, hook, ...(await deps.actions.pushPlace()) });
          }
          case "seal-push": {
            const payload = await deps.actions.sealPush({
              kind: query.kind ?? "ask",
              ...(query.session !== undefined ? { session: query.session } : {}),
              ...(query.request !== undefined ? { request: query.request } : {}),
              ...(query.forged !== undefined ? { forged: query.forged !== "0" } : {}),
              ...(query.reply !== undefined ? { reply: query.reply !== "0" } : {}),
              ...(query["hostile-aps"] !== undefined
                ? { hostileAps: query["hostile-aps"] !== "0" }
                : {}),
            });
            return Response.json({ ok: true, hook, ...payload });
          }
          case "notify-payload":
            return Response.json({ ok: true, hook, ...(await deps.actions.notifyPayload()) });
          case "escape-hits": {
            // Flow 30 asks with its expectation; the answer waits until it is decided.
            const hits = await settleEscapeHits(() => deps.actions.escapeHits().hits, query.expect);
            return Response.json({ ok: true, hook, ...deps.actions.escapeHits(), hits });
          }
          case "pending-ask": {
            const session = query.session;
            if (session === undefined) {
              return Response.json({ ok: false, error: "session is required" }, { status: 400 });
            }
            return Response.json({
              ok: true,
              hook,
              requests: await deps.actions.pendingAsk(session),
            });
          }
          case "notify-respond": {
            const action = query.action;
            if (action === undefined) {
              return Response.json(
                { ok: false, error: "action is required (approve|deny|reply|open)" },
                { status: 400 },
              );
            }
            const result = await deps.actions.notifyRespond({
              action,
              ...(query.text !== undefined ? { text: query.text } : {}),
              ...(query.forged !== undefined ? { forged: query.forged !== "0" } : {}),
            });
            return Response.json({ ok: true, hook, ...result });
          }
          case "appearance": {
            const name = appearanceOf(query.name);
            if (name === undefined) {
              return Response.json(
                { ok: false, error: "name must be light or dark" },
                { status: 400 },
              );
            }
            await deps.actions.appearance(name);
            return Response.json({ ok: true, hook, name });
          }
        }
        return Response.json({ error: "unknown hook" }, { status: 404 });
      } catch (error) {
        return Response.json(
          { ok: false, error: error instanceof Error ? error.message : String(error) },
          { status: 500 },
        );
      }
    },
  });
  ready();
  return {
    address: `127.0.0.1:${server.port}`,
    ready: bound,
    stop: async () => {
      await server.stop();
    },
  };
}
