import { type AskOrigin, type AutoAcceptLink, askOrigin } from "@tentacle/client";
/**
 * The permission sheet (docs/feat/mobile-session-view.md 12c): the phone's
 * `PermissionRequester`. Pure and React-free (AGENTS §7) — the screen renders
 * `view(now)` and calls `answer`, so every rule below is tested without a
 * simulator.
 *
 * Rules this module owns:
 * - **One ask at a time, FIFO.** The client's router already serialises its
 *   prompts (`permission-router.ts`), and this queue makes a second one wait
 *   even if a future caller does not.
 * - **Age guard (plan P10).** A tap within `ARM_MS` of an ask APPEARING (or of
 *   the sheet changing to the next one) is ignored: the daemon's ask can land
 *   the instant a person's finger is already moving, and the TUI's open item
 *   (3) is exactly that stray tap approving a request nobody read (P10). The
 *   person taps again.
 * - **The options are the daemon's.** They reach the requester as
 *   `options.ask` and are laid out by their fields (`ask-options.ts`); an answer
 *   names the chosen option's id. A `danger` option is answered only through
 *   `openDanger` + `confirmDanger` (docs/feat/generic-ask-phone.md).
 * - **A withdrawn ask sends NOTHING.** The requester's `signal` (answered on
 *   another device, its turn cancelled, this client detached) resolves
 *   `DISMISSED`, which the router maps to no frame at all (P3): the request
 *   stays pending for another client.
 * - **The person's words are never lost.** `onAnswerLost` (a reply that did not
 *   reach the agent) hands them back into the sheet's refusal field, with the
 *   reason said once (`permission-reply.ts`'s own wording, reused).
 */
import type {
  AnswerLostCause,
  AskView,
  PermissionRequest,
  PermissionRequestOptions,
  PermissionRequester,
  PermissionResponse,
} from "@tentacle/core";
import {
  DISMISSED,
  autoApproves,
  fieldDigits,
  otherDevicesAsked,
  ownRequest,
  parseFieldValue,
  standardOptions,
  wireOption,
} from "@tentacle/core";
import { type PermissionOption, type SessionCapabilitiesWire, quickOf } from "@tentacle/protocol";
import { stripAnsi } from "./ansi.ts";
import { DANGER_HOLD_MS, askLayout, bandOption } from "./ask-options.ts";
import type { SwitchPhase } from "./switch-phase.ts";

/**
 * How long a freshly-shown ask ignores taps (plan P10; the TUI's open item 3 is
 * the bug this exists to prevent). Short enough not to feel broken, long enough
 * to outlast a thumb already in motion.
 */
export const ARM_MS = 400;

/**
 * How an answer picked WITHOUT looking at the options names itself (a workflow
 * card, OD7): the quick allow, the quick deny, or the reply option.
 */
export type AskPick = "allow" | "deny" | "reply";

/** The danger option whose second step is open. */
export interface DangerStepState {
  readonly optionId: string;
  /** False until `ARM_MS` after the step opened: a hold started before does not count. */
  readonly armed: boolean;
  readonly armedInMs: number;
}

/** The ask on screen (or the one whose reply came back). */
export type SheetState =
  | { readonly kind: "idle" }
  | {
      readonly kind: "asking";
      /** A monotonic id per presented ask: React keys, and the "the ask CHANGED" arm test. */
      readonly seq: number;
      /**
       * The daemon's id for this ask (`PermissionRequestOptions.requestId`),
       * when the requester had one: the sheet's route param keys the presented
       * sheet on it, so one ask is told from the next
       * (docs/feat/mobile-native-sheets.md D5). Null: a local ask, no id.
       */
      readonly requestId: string | null;
      readonly request: PermissionRequest;
      readonly options: AskView;
      /** The open second step of a danger option (absent: step 1). */
      readonly dangerStep?: DangerStepState;
      /** The words the person is typing into the refusal field ("" until they do). */
      readonly replyText: string;
      /** The reply option was chosen: the refusal field is open (F7's path). */
      readonly replyOpen: boolean;
      /** False while the age guard holds: the screen dims every option (P10). */
      readonly armed: boolean;
      /**
       * Milliseconds until the guard releases (0 once armed). The screen needs it
       * to re-render when the window ends: `armed` is computed from the clock, and
       * nothing else would wake the sheet up (found on the simulator — the options
       * stayed dimmed and disabled for ever).
       */
      readonly armedInMs: number;
      /** The sub-agent that asked, when the daemon said so (display only). */
      readonly agent: { readonly type: string; readonly description: string } | null;
      /**
       * The asker's own id when the daemon gave one (a workflow step's ask is
       * `"<runId>.<stepId>"`, the run's hash approval `"<runId>"`): what a workflow
       * card pairs the ask with (`askForStep`, docs/feat/workflows-ui.md D4). Null
       * otherwise. Display/pairing only.
       */
      readonly agentId: string | null;
      /**
       * The call the ask is for (docs/feat/mobile-tool-group-live.md D5): the
       * asking call's own id when the call asked for ITSELF, else null (a
       * sub-agent's ask points at its `agent_task`, which has its own row).
       * Display only — it picks the row that reads «waiting for you»; the sheet
       * is what decides.
       */
      readonly callId: string | null;
      /**
       * Who asked, from the structured fields only (`askOrigin`: workflow beats
       * agent; nothing parsed out of text). Display only — it feeds no decision.
       */
      readonly origin?: AskOrigin;
      /**
       * The OTHER devices this ask also reached (docs/feat/session-auto-accept.md
       * D7): each a bounded, sanitized label, this phone's own already dropped.
       * Empty when nobody else was asked. Display only; the first answer wins.
       */
      readonly alsoAsked: readonly string[];
      /**
       * The person swiped the sheet away (docs/fix/mobile-ask-surfaces.md): the ask
       * is still pending and answerable, only its sheet is down (a banner shows).
       */
      readonly parked: boolean;
      /**
       * The picture of the window a desktop ask is about
       * (docs/feat/desktop-control-d4.md O6): its size from the daemon's
       * marker, `uri` once pulled (`null` before, or when it could not be).
       * Absent: the daemon offered none.
       */
      readonly preview?: {
        readonly width: number;
        readonly height: number;
        readonly uri: string | null;
      };
      /**
       * The person brought this ask up from a banner
       * (docs/fix/mobile-workflows-landing-v2.md D1): over the Workflows landing
       * only such an ask is a sheet (`askPresentable`). Born false, set by
       * `unpark()`; a swipe keeps it. Presentation only — it sends nothing.
       */
      readonly reviewed: boolean;
      /**
       * The number field's text (the lease's MINUTES,
       * docs/feat/desktop-control-d4c.md OD5), prefilled with its default:
       * present ONLY when the view says `fieldEditable` (the laptop's trust
       * bit — never for a pod's ask). Absent: the fixed «Allow 10 min».
       */
      readonly leaseMinutes?: string;
      /**
       * The number picked in the option's own band (feat/desktop-whole-pc D9),
       * born its default: present ONLY under the same trust bit.
       */
      readonly picked?: number;
    }
  | {
      /**
       * A reply came back: the ask was settled elsewhere (or could not be
       * answered at all), and the person's words are in the field again.
       */
      readonly kind: "returned";
      readonly text: string;
      readonly cause: AnswerLostCause;
      readonly notice: string;
    };

/**
 * The scheduler the age guard's release rides (`setTimeout` in the app): a
 * CLOCK event, so it is injected — and it is what makes `armed` become true
 * without the screen having to poll. Without it the options stayed dimmed and
 * `disabled` for ever on the simulator (found by flow 08).
 */
export type SheetSchedule = (fn: () => void, ms: number) => { cancel(): void };

/**
 * The session's «act without asking» switch as the ask sheet reads it
 * (docs/feat/browser-ask-switch.md D2): the SAME caps the Browser page and
 * Session info draw (`browserAutoSwitch`), plus the setter and its refusal.
 */
export interface BrowserSwitchLink {
  readonly caps: SessionCapabilitiesWire | undefined;
  readonly phase: SwitchPhase;
  /** A refused set, until the next attempt. */
  readonly error: string | null;
  set(on: boolean): Promise<void>;
}

export interface PermissionSheetDeps {
  /** The clock (injected: the age guard is tested without waiting). */
  readonly now: () => number;
  /** Override the arm window (the plan's mutation is `0`). */
  readonly armMs?: number;
  /** Told whenever the state changes: the screen re-renders. */
  readonly onChange?: (state: SheetState) => void;
  /** How the arm window's end is delivered (defaults to the host's `setTimeout`). */
  readonly schedule?: SheetSchedule;
  /**
   * The session's SHARED auto-accept (docs/feat/session-auto-accept.md D6): the
   * phone's `AutoAcceptLink`. A FUNCTION, because the handle (and so the link)
   * only exists after the attach — the sheet is built first. Absent, or returning
   * undefined (a handle with no link, an older client) → no switch and no
   * automatic answer: the sheet behaves exactly as before.
   */
  readonly autoAccept?: () => AutoAcceptLink | undefined;
  /**
   * The session's browser switch, for the ask's own row
   * (docs/feat/browser-ask-switch.md D2): its live caps, the phase, a refused
   * set and the setter. Same late binding as `autoAccept` — the handle exists
   * only after the attach. Absent → a browser ask draws no switch row.
   */
  readonly browserAuto?: () => BrowserSwitchLink | undefined;
  /**
   * THIS phone's own device label (`ClientInfo.host`) when it declared one, so
   * an ask's "also asked on" note never names the device it is shown on
   * (docs/feat/session-auto-accept.md D7). Absent → nothing is dropped.
   */
  readonly ownHost?: () => string | undefined;
  /**
   * The session's own-vs-foreign test — the WIDEST it offers
   * (`RemoteSession.autoAcceptsTurn`), the same one a terminal feeds
   * `autoApproves` (`autoAcceptTest`, docs/fix/autoaccept-wake-turns.md A5).
   * Absent: a NAMED turn is this app's, and an ask with NO turn id is never
   * auto-answered (docs/feat/session-auto-accept.md D4 — one rule on every
   * device, and the terminal's is the stricter one).
   */
  readonly autoAcceptsTurn?: (turnId: string) => boolean;
  /**
   * Was this daemon ask PARKED by the person before (a re-delivery after a
   * detach, a session switch)? True → it opens parked, never as a surprise sheet
   * (`ask-park.ts`'s `ASK_PARKS.has`). Absent → every ask opens presented.
   */
  readonly wasParked?: (requestId: string) => boolean;
  /**
   * A daemon ask was ANSWERED here (a tap, a card, a sent reply): its park note is
   * spent. Never called on a withdrawal (a detach, `permission_resolved`, a
   * dismiss) — a detach's replay must still find the note
   * (docs/fix/mobile-ask-surfaces.md, Review S4–S7b finding 1).
   */
  readonly onSettled?: (requestId: string) => void;
  /**
   * Pull a desktop ask's window picture (`session/desktop_thumbnail {ask}`),
   * as a `data:` URI. Called ONCE per ask that carries the marker; a failure
   * leaves the ask as it is.
   */
  readonly pullPreview?: (requestId: string) => Promise<string | null>;
}

/**
 * The auto-answer's shape: `allow_once`, never a stored approval — the same
 * answer a terminal's Shift+Tab gives (`autoApproves` + scope `"once"`).
 */
export const AUTO_ACCEPT_RESPONSE: PermissionResponse = { allowed: true, scope: "once" };

export interface PermissionSheet {
  /** The `PermissionRequester` the client's ONE broker gets on mount. */
  readonly requester: PermissionRequester;
  /** The state, with `armed` computed for `now`. */
  view(now?: number): SheetState;
  /**
   * A tap on one of the drawn options, by its id. `ignored` while the age guard
   * holds, and for a `danger`, undrawn or unknown id.
   */
  answer(optionId: string, now?: number): "sent" | "typing" | "ignored";
  /** A tap on a danger row: opens its second step. Sends nothing. */
  openDanger(optionId: string, now?: number): "opened" | "ignored";
  /** «Back»: the second step closes, the ask stays. */
  closeDanger(): void;
  /**
   * The hold on the second step's button ended at `now`, having started at
   * `pressedAt`. Sends the option only for a full hold that STARTED after the
   * step armed (OD8).
   */
  confirmDanger(pressedAt: number, now?: number): "sent" | "ignored";
  /**
   * A workflow card's answer (docs/feat/workflows-ui.md D4), by role (OD7):
   * only when the ask on screen IS `requestId` — a card left over from an ask that
   * was settled elsewhere must never answer the one that replaced it. The same
   * settle path as a tap (never a second resolve path) and the same age guard.
   * `"reply"` is the exception: opening the text field settles nothing, so it is
   * not guarded and not sent (docs/fix/a2a-question-workflow-label.md D5) — it
   * unparks and opens the field, and `sendReply` stays the guarded send. A field
   * already open keeps the words typed in it (a swiped-down ask parks with its
   * draft), so a second open only unparks.
   */
  answerFor(requestId: string, pick: AskPick, now?: number): "sent" | "typing" | "ignored";
  /** The refusal field's text (only while the reply option is open). */
  setReplyText(text: string): void;
  /** The lease's minutes field text (only for an ask that offers it; digits kept, ≤ 3). */
  setLeaseMinutes(text: string): void;
  /** Pick the band's number; a value the option does not offer changes nothing. */
  pick(value: number): void;
  /** Send the refusal with the person's words (`reject_once` + `message`). */
  sendReply(now?: number): "sent" | "ignored";
  /**
   * The person swiped the ask down: it stays pending (nothing resolved, nothing
   * sent) and only its sheet goes. No-op unless an ask is on screen.
   */
  park(): void;
  /**
   * The banner was tapped: bring a parked ask back and mark it `reviewed`. No-op
   * unless an ask is on screen, or on one already up and reviewed. Sends nothing.
   */
  unpark(): void;
  /** The screen went away: withdraw the ask, send nothing (`reset()` on the broker). */
  dismiss(): void;
  /** Clear a returned reply (its notice was read and its text reused or dropped). */
  clearReturned(): void;
  /** Whether an ask is on screen. */
  readonly asking: boolean;
  /** Asks waiting behind the one on screen (the banner's «+1»). */
  readonly queued: number;
  /**
   * The session's shared auto-accept, for the screen's switch (`null`: this
   * computer does not share it — the switch is disabled with a reason).
   */
  readonly autoAccept: AutoAcceptLink | null;
  /**
   * The session's browser switch, for a browser ask's own row (`null`: this
   * host reported no browser, so no row is drawn — browser-ask-switch D2).
   */
  readonly browserAuto: BrowserSwitchLink | null;
  /**
   * The line a recent automatic answer left in the sheet (`auto-accepted ·
   * <tool>`), or null. Display only, and the TOOL name only: never the
   * command, never the person's text (the app log's P4 rule).
   */
  readonly autoAccepted: string | null;
}

/** Why a returned reply came back, in the TUI's own words (`permission-reply.ts`). */
export function returnedNotice(cause: AnswerLostCause): string {
  switch (cause) {
    case "settled":
      return "Your reply did not reach the agent (the request was already settled): it is back here";
    case "unreplyable":
      return "Your reply was not sent (this computer does not take a reply): it is back here";
    case "session-lost":
      return "Your reply may not have reached the agent (the session was lost): it is back here";
    default:
      return "Your reply could not be sent: it is back here";
  }
}

/** The number the first safe allow with a TYPED field takes; `undefined` = none. */
export function fieldOf(view: AskView): PermissionOption["field"] {
  return view.options.find(
    (o) =>
      o.role === "allow" &&
      o.field !== undefined &&
      o.field.choices === undefined &&
      o.danger === undefined,
  )?.field;
}

/** The response a tapped (non-reply, non-danger) option sends: by ROLE, with its id. */
function tapResponse(
  option: PermissionOption,
  field: boolean,
  minutesText: string | undefined,
): PermissionResponse | null {
  if (option.role === "deny") {
    return { allowed: false, optionId: option.optionId };
  }
  if (option.role !== "allow") {
    return null;
  }
  if (!field) {
    return { allowed: true, scope: "once", optionId: option.optionId };
  }
  // The typed number (the lease's minutes, docs/feat/desktop-control-d4c.md
  // OD5): an invalid or empty field sends nothing.
  const bounds = option.field;
  const value =
    bounds === undefined ? null : parseFieldValue(bounds, minutesText ?? String(bounds.default));
  return value === null ? null : { allowed: true, scope: "once", optionId: option.optionId, value };
}

/**
 * What the sheet draws an ask from (docs/feat/generic-ask-phone.md OD1): the
 * router's view of the daemon's options, or — a local request, which has no
 * update — the request's own set through the same projection.
 */
function viewOf(req: PermissionRequest, options: PermissionRequestOptions | undefined): AskView {
  if (options?.ask !== undefined) {
    return options.ask;
  }
  // The request's own reply words when it names them (a remote agent's
  // question: «Your answer», docs/feat/generic-ask-questions.md).
  const placeholder = req.reply?.placeholder;
  const send = req.reply?.send;
  return {
    options: (req.options ?? standardOptions(req, req.reply !== undefined)).map(wireOption),
    undrawn: 0,
    ...(placeholder !== undefined || send !== undefined
      ? {
          reply: {
            ...(placeholder !== undefined ? { placeholder } : {}),
            ...(send !== undefined ? { send } : {}),
          },
        }
      : {}),
  };
}

/** The option of `id` as a one-tap answer: drawn as a capsule or in «…», never danger. */
function drawnOption(view: AskView, id: string): PermissionOption | undefined {
  const layout = askLayout(view, { leaseField: false });
  const drawn = [...layout.capsules, ...layout.menu].some((o) => o.optionId === id);
  return drawn ? view.options.find((o) => o.optionId === id && o.danger === undefined) : undefined;
}

interface Pending {
  readonly req: PermissionRequest;
  readonly options: PermissionRequestOptions | undefined;
  readonly resolve: (response: PermissionResponse) => void;
  readonly reject: (error: unknown) => void;
  readonly detach: () => void;
}

export function createPermissionSheet(deps: PermissionSheetDeps): PermissionSheet {
  const armMs = deps.armMs ?? ARM_MS;
  const schedule: SheetSchedule =
    deps.schedule ??
    ((fn, ms) => {
      const timer = setTimeout(fn, ms);
      return { cancel: () => clearTimeout(timer) };
    });
  let state: SheetState = { kind: "idle" };
  /** The ask the person can answer, when one is on screen. */
  let current: Pending | null = null;
  /** Asks waiting behind it (FIFO: the router serialises, this is the guard). */
  const queue: Pending[] = [];
  /** When the ask on screen appeared (or the sheet changed to it): the age guard. */
  let armedAt = 0;
  /** The pending release of the age guard (cancelled when the ask changes). */
  let armRelease: { cancel(): void } | null = null;
  let seq = 0;
  /** The reply option the person chose (still typing), or null. */
  let replyId: string | null = null;
  /** The open second step of a danger option, on the ask on screen. */
  let step: { readonly optionId: string; readonly armedAt: number } | null = null;
  let stepRelease: { cancel(): void } | null = null;
  /** The words of the answer that came back (its `onAnswerLost`). */
  let lostText = "";
  /** The pulled window pictures by ask id (`null`: asked, none yet). Bounded. */
  const pictures = new Map<string, string | null>();

  /** The ask's picture as the state carries it, pulling it once. */
  function previewOf(entry: Pending): Extract<SheetState, { kind: "asking" }>["preview"] {
    const marker = entry.options?.preview;
    const id = entry.options?.requestId;
    const pull = deps.pullPreview;
    if (marker === undefined || id === undefined || pull === undefined) return undefined;
    if (!pictures.has(id)) {
      pictures.set(id, null);
      const oldest = pictures.keys().next().value;
      if (pictures.size > 8 && oldest !== undefined) pictures.delete(oldest);
      void pull(id).then(
        (uri) => {
          pictures.set(id, uri);
          // Only onto the SAME ask: a late picture never lands under another.
          if (uri === null || state.kind !== "asking" || state.requestId !== id) return;
          commit({ ...state, preview: { width: marker.width, height: marker.height, uri } });
        },
        () => {},
      );
    }
    return { width: marker.width, height: marker.height, uri: pictures.get(id) ?? null };
  }

  const now = (at?: number): number => at ?? deps.now();

  function commit(next: SheetState): void {
    state = next;
    deps.onChange?.(next);
  }

  /** Show `entry` (or go idle when none is left), arming its age guard. */
  function present(entry: Pending | null): void {
    armRelease?.cancel();
    armRelease = null;
    stepRelease?.cancel();
    stepRelease = null;
    step = null;
    current = entry;
    replyId = null;
    if (entry === null) {
      commit({ kind: "idle" });
      return;
    }
    armedAt = now();
    seq += 1;
    const preview = previewOf(entry);
    commit({
      ...(preview === undefined ? {} : { preview }),
      kind: "asking",
      seq,
      requestId: entry.options?.requestId ?? null,
      request: entry.req,
      options: viewOf(entry.req, entry.options),
      replyText: "",
      replyOpen: false,
      armed: armMs <= 0,
      armedInMs: Math.max(0, armMs),
      agent:
        entry.options?.agent !== undefined
          ? {
              type: entry.options.agent.type,
              description: entry.options.agent.description,
            }
          : null,
      agentId: entry.options?.agent?.id ?? null,
      callId: entry.options?.agent === undefined ? (entry.options?.toolCallId ?? null) : null,
      origin: askOrigin({
        ...(entry.options?.agent === undefined ? {} : { agent: entry.options.agent }),
        ...(entry.options?.workflow === undefined ? {} : { workflow: entry.options.workflow }),
      }),
      // The daemon's list of who else was asked, minus this phone's own label
      // (docs/feat/session-auto-accept.md D7). Display only, and the labels come
      // from a daemon that may be a pod: bounded and stripped, never trusted.
      alsoAsked: otherDevicesAsked(entry.options?.askedOn, deps.ownHost?.()).map((label) =>
        stripAnsi(label).replace(/\s+/g, " ").trim().slice(0, 40),
      ),
      parked:
        entry.options?.requestId !== undefined &&
        deps.wasParked?.(entry.options.requestId) === true,
      reviewed: false,
      ...fieldText(viewOf(entry.req, entry.options)),
    });
    if (armMs > 0 && entry === current) {
      // The window's END is a state change, not a guess: the sheet says so once,
      // through the same `onChange` every other change uses (so the screen never
      // has to poll a clock — the bug flow 08 found).
      armRelease = schedule(() => {
        armRelease = null;
        if (current === entry) {
          commit({
            ...(state as Extract<SheetState, { kind: "asking" }>),
            armed: true,
            armedInMs: 0,
          });
        }
      }, armMs);
    }
  }

  /** The field's prefilled text, only where this laptop lets it be edited (OD5). */
  function fieldText(view: AskView): { readonly leaseMinutes?: string; readonly picked?: number } {
    if (!view.fieldEditable) return {};
    const field = fieldOf(view);
    const pick = bandOption(view)?.field;
    return {
      ...(field === undefined ? {} : { leaseMinutes: String(field.default) }),
      ...(pick === undefined ? {} : { picked: pick.default }),
    };
  }

  /** Settle the ask on screen and move to the next one. */
  function settle(response: PermissionResponse): void {
    const entry = current;
    detach(entry);
    const next = queue.shift() ?? null;
    present(next);
    const id = entry?.options?.requestId;
    if (id !== undefined) {
      deps.onSettled?.(id);
    }
    entry?.resolve(response);
  }

  function detach(entry: Pending | null): void {
    entry?.detach();
  }

  /** The requester: queue, present, and resolve from a tap or from the signal. */
  const requester: PermissionRequester = (req, options) =>
    new Promise<PermissionResponse>((resolve, reject) => {
      if (options?.signal?.aborted === true) {
        // Withdrawn before it was ever shown: no ask, no frame (P3).
        resolve(DISMISSED);
        return;
      }
      // The session's auto-accept (docs/feat/session-auto-accept.md D6): with
      // it ON, an ask this device may answer is answered `allow_once` at once —
      // never shown, never `allow_always`, and the age guard does not apply (it
      // exists for a stray TAP, and no finger is involved).
      if (eligible(req, options)) {
        noteAutoAccepted(req);
        // THE quick allow, by its id, where the ask came with its options (OD9).
        const quick =
          options?.ask !== undefined ? quickOf(options.ask.options, "allow") : undefined;
        resolve(
          quick !== undefined
            ? { ...AUTO_ACCEPT_RESPONSE, optionId: quick.optionId }
            : AUTO_ACCEPT_RESPONSE,
        );
        return;
      }
      const entry: Pending = {
        req,
        options,
        resolve,
        reject,
        detach: () => options?.signal?.removeEventListener("abort", onAbort),
      };
      function onAbort(): void {
        // Answered elsewhere / its turn was cancelled / this client detached:
        // the sheet closes and NOTHING is sent — the request stays pending for
        // whoever can still answer it (`permission-router.ts`'s dismissed rule).
        const wasCurrent = current === entry;
        const at = queue.indexOf(entry);
        if (at >= 0) {
          queue.splice(at, 1);
        }
        entry.detach();
        if (wasCurrent) {
          const next = queue.shift() ?? null;
          present(next);
        } else if (at >= 0) {
          commit(state); // the queue shrank: the «+1» is re-read
        }
        resolve(DISMISSED);
      }
      options?.signal?.addEventListener("abort", onAbort, { once: true });
      if (current === null) {
        present(entry);
      } else {
        queue.push(entry);
        commit(state); // the queue grew: the «+1» is re-read
      }
    });

  /** Whether a tap is allowed right now: the age guard (P10). */
  function armed(at: number): boolean {
    return armMs <= 0 || at - armedAt >= armMs;
  }

  /** The line an automatic answer leaves (display only; the tool, never the command). */
  let autoAccepted: string | null = null;

  function noteAutoAccepted(req: PermissionRequest): void {
    // biome-ignore lint/suspicious/noControlCharactersInRegex: removing them is the point
    const printable = stripAnsi(req.tool).replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
    autoAccepted = `auto-accepted · ${printable.slice(0, 40)}`;
    commit(state);
  }

  /**
   * May this ask be answered automatically? The SAME rule every surface uses —
   * `autoApproves` (moved to `@tentacle/core`, so the phone and a terminal can
   * never disagree) over the session's own-turn test, and the session's shared
   * switch is ON. A `hooks_trust` or `session_hop` ask, and another device's
   * turn, always reach a person.
   */
  function eligible(
    req: PermissionRequest,
    options: PermissionRequestOptions | undefined,
  ): boolean {
    const link = deps.autoAccept?.();
    if (link === undefined || !link.shared() || !link.current()) {
      return false;
    }
    if (options?.ask !== undefined && quickOf(options.ask.options, "allow") === undefined) {
      return false;
    }
    // The session's own-turn test, or — with none wired — "a NAMED turn is this
    // app's". Either way an ask with NO turn id is not mine, which is the rule
    // a terminal applies too (D4; Review round 1, MEDIUM 4): the switch must
    // never grant an ask no device can attribute to a turn.
    const owns = deps.autoAcceptsTurn ?? (() => true);
    return autoApproves(req, ownRequest(options?.turnId, owns));
  }

  /** The person's reply did not reach the agent: their words come back. */
  function returnReply(cause: AnswerLostCause): void {
    const text = lostText;
    lostText = "";
    commit({ kind: "returned", text, cause, notice: returnedNotice(cause) });
  }

  return {
    requester,
    get asking() {
      return state.kind === "asking";
    },
    get queued() {
      return queue.length;
    },
    get autoAccept() {
      return deps.autoAccept?.() ?? null;
    },
    get browserAuto() {
      return deps.browserAuto?.() ?? null;
    },
    get autoAccepted() {
      return autoAccepted;
    },
    view(at) {
      const when = now(at);
      if (state.kind !== "asking") {
        return state;
      }
      const isArmed = armed(when);
      const armedInMs = isArmed ? 0 : Math.max(0, armedAt + armMs - when);
      if (step !== null) {
        const stepInMs = Math.max(0, step.armedAt + armMs - when);
        return {
          ...state,
          armed: isArmed,
          armedInMs,
          dangerStep: { optionId: step.optionId, armed: stepInMs === 0, armedInMs: stepInMs },
        };
      }
      return isArmed === state.armed && armedInMs === state.armedInMs
        ? state
        : { ...state, armed: isArmed, armedInMs };
    },
    openDanger(optionId, at) {
      const entry = current;
      if (entry === null || state.kind !== "asking" || state.parked || !armed(now(at))) {
        return "ignored";
      }
      const offered = state.options.options.some(
        (o) => o.optionId === optionId && o.danger !== undefined,
      );
      if (!offered) {
        return "ignored";
      }
      stepRelease?.cancel();
      stepRelease = null;
      step = { optionId, armedAt: now(at) };
      replyId = null;
      commit({ ...state, replyOpen: false, replyText: "" });
      if (armMs > 0) {
        stepRelease = schedule(() => {
          stepRelease = null;
          if (current === entry && step !== null) {
            commit({ ...state });
          }
        }, armMs);
      }
      return "opened";
    },
    closeDanger() {
      if (step === null) {
        return;
      }
      stepRelease?.cancel();
      stepRelease = null;
      step = null;
      commit({ ...state });
    },
    confirmDanger(pressedAt, at) {
      const entry = current;
      if (entry === null || state.kind !== "asking" || state.parked || step === null) {
        return "ignored";
      }
      // The press must have STARTED after step 2 armed: a thumb still down from
      // step 1 never carries over (OD8).
      if (pressedAt - step.armedAt < armMs || now(at) - pressedAt < DANGER_HOLD_MS) {
        return "ignored";
      }
      // Re-read: the id must still be offered, and still be a danger option.
      const id = step.optionId;
      const option = viewOf(entry.req, entry.options).options.find(
        (o) => o.optionId === id && o.danger !== undefined,
      );
      const response = option === undefined ? null : tapResponse(option, false, undefined);
      if (response === null) {
        return "ignored";
      }
      settle(response);
      return "sent";
    },
    answer(optionId, at) {
      const entry = current;
      if (entry === null || state.kind !== "asking") {
        return "ignored";
      }
      if (!armed(now(at))) {
        // The stray tap the age guard exists for (P10): nothing happens, and the
        // ask stays where it is.
        return "ignored";
      }
      const option = drawnOption(state.options, optionId);
      if (option === undefined) {
        return "ignored";
      }
      if (option.role === "reply") {
        // Not an answer yet: the refusal field opens with the ask still pending.
        replyId = option.optionId;
        commit({ ...state, replyOpen: true, replyText: "" });
        return "typing";
      }
      const banded = bandOption(state.options) === option && state.picked !== undefined;
      const field =
        option.field !== undefined &&
        option.field.choices === undefined &&
        state.leaseMinutes !== undefined;
      const response: PermissionResponse | null = banded
        ? { allowed: true, scope: "once", optionId: option.optionId, value: state.picked }
        : tapResponse(option, field, state.leaseMinutes);
      if (response === null) {
        return "ignored";
      }
      settle(response);
      return "sent";
    },
    answerFor(requestId, pick, at) {
      if (state.kind !== "asking" || state.requestId !== requestId) {
        return "ignored";
      }
      const entry = current;
      if (entry === null) {
        return "ignored";
      }
      const view = state.options;
      if (pick === "reply") {
        // Opening the field sends nothing, so the age guard does not apply (it
        // protects a DECISION from a stray tap); `sendReply` stays guarded. Keyed
        // on `requestId`, it can never touch another ask.
        const reply = view.options.find((o) => o.role === "reply" && o.danger === undefined);
        if (reply === undefined || drawnOption(view, reply.optionId) === undefined) {
          return "ignored";
        }
        replyId = reply.optionId;
        step = null;
        // A draft already typed survives this tap: a sheet swiped down while
        // asking keeps its field open and its words, so opening it twice must
        // only bring it back (`Review`/`unpark` does the same).
        commit(
          state.replyOpen
            ? { ...state, parked: false }
            : { ...state, parked: false, replyOpen: true, replyText: "" },
        );
        return "typing";
      }
      if (!armed(now(at))) {
        return "ignored";
      }
      // THE quick option of the role: never a danger one, none when ambiguous.
      const option = quickOf(view.options, pick);
      const response = option === undefined ? null : tapResponse(option, false, undefined);
      if (response === null) {
        return "ignored";
      }
      settle(response);
      return "sent";
    },
    setReplyText(text) {
      if (state.kind !== "asking" || replyId === null) {
        return;
      }
      commit({ ...state, replyText: text });
    },
    setLeaseMinutes(text) {
      // Only an ask that offers the field has one (no field is ever created here).
      if (state.kind !== "asking" || state.leaseMinutes === undefined) {
        return;
      }
      const field = fieldOf(state.options);
      const digits = field === undefined ? 0 : fieldDigits(field);
      commit({ ...state, leaseMinutes: text.replace(/\D/g, "").slice(0, digits) });
    },
    pick(value) {
      if (state.kind !== "asking" || state.picked === undefined) {
        return;
      }
      if (bandOption(state.options)?.field?.choices?.includes(value) === true) {
        commit({ ...state, picked: value });
      }
    },
    sendReply(at) {
      const entry = current;
      if (entry === null || state.kind !== "asking" || replyId === null) {
        return "ignored";
      }
      if (!armed(now(at))) {
        return "ignored";
      }
      const text = state.replyText;
      if (text.trim() === "") {
        return "ignored"; // nothing typed: the words would go as a bare No (owner Q2)
      }
      lostText = text;
      // The person's words come back if they never reach the agent.
      settle({ allowed: false, message: text, optionId: replyId, onAnswerLost: returnReply });
      return "sent";
    },
    park() {
      // A swiped-down sheet never comes back mid-confirmation (OD8).
      stepRelease?.cancel();
      stepRelease = null;
      step = null;
      if (state.kind === "asking" && !state.parked) {
        commit({ ...state, parked: true });
      }
    },
    unpark() {
      if (state.kind === "asking" && (state.parked || !state.reviewed)) {
        commit({ ...state, parked: false, reviewed: true });
      }
    },
    dismiss() {
      // Everything the sheet holds is withdrawn: the ask on screen AND the ones
      // queued behind it. Nothing is sent (each resolves `DISMISSED`), so every
      // request stays pending for a client that can still answer it.
      const entries = [current, ...queue.splice(0)].filter((e): e is Pending => e !== null);
      current = null;
      present(null);
      for (const entry of entries) {
        entry.detach();
        entry.resolve(DISMISSED);
      }
    },
    clearReturned() {
      if (state.kind === "returned") {
        commit({ kind: "idle" });
      }
    },
  };
}

export interface LabelRun {
  readonly text: string;
  readonly code: boolean;
}

/**
 * A label's `code` spans, so the sheet shows `bun test` in mono instead of with
 * literal backticks (B3's class). Only PAIRED backticks open a run; an unpaired
 * one stays text.
 */
export function labelRuns(label: string): readonly LabelRun[] {
  const parts = label.split("`");
  if (parts.length < 3) {
    return [{ text: label, code: false }];
  }
  const runs: LabelRun[] = [];
  const paired = parts.length % 2 === 1 ? parts.length : parts.length - 1;
  for (let at = 0; at < paired; at += 1) {
    const text = parts[at] ?? "";
    if (text !== "") {
      runs.push({ text, code: at % 2 === 1 });
    }
  }
  if (paired < parts.length) {
    // An odd backtick out: the rest is text, the backtick included.
    const rest = `\`${parts.slice(paired).join("`")}`;
    const last = runs.at(-1);
    if (last !== undefined && !last.code) {
      runs[runs.length - 1] = { text: last.text + rest, code: false };
    } else {
      runs.push({ text: rest, code: false });
    }
  }
  return runs;
}
