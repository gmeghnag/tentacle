/**
 * docs/feat/mobile-notifications.md Design 7 / slice N7: what the app DOES with
 * one notification response, as one pure dispatcher over the already-tested
 * pieces. `notifications-expo.ts` only converts expo's shapes and calls this, so
 * the whole route (open → navigate; answer → authenticate → hold → dial →
 * answer) is understood in one place and tested without a simulator.
 *
 * Nothing here trusts the notification: the plaintext is re-opened
 * (`notification-action.ts` `openNotification`) with this phone's keys and the
 * pinned computer key, and every id used comes from it.
 */
import type { NotificationAnswerOutcome } from "@tentacle/client";
import { decodeBase64Url } from "@tentacle/protocol";
import {
  type ActionDecision,
  type PinnedComputer,
  type PushKeyMaterial,
  type SeenAnswers,
  type UnopenedReason,
  decideAction,
} from "./notification-action.ts";
import type { AnswerAction, AnswerDeps, AnswerOutcome } from "./notification-answer.ts";
import { NotificationAnswerer } from "./notification-answer.ts";
import type { SessionRoute } from "./routes.ts";

/** What the dispatcher may use, injected. */
export interface NotificationDispatchDeps {
  /** This phone's paired computers (id + pinned key). */
  readonly computers: () => Promise<readonly PinnedComputer[]>;
  /** This phone's push private keys (current, then ≤ 24 h retired). */
  readonly pushKeys: () => Promise<readonly PushKeyMaterial[]>;
  /** The asks already answered from here (`notification-action.ts` `SeenAnswers`). */
  readonly answered: SeenAnswers;
  readonly now: () => number;
  /** The answer sequence's own deps (link, gate, Face ID, fallback, notices). */
  readonly answer: AnswerDeps;
  /** Go to a route; `unopened` = the tap could not be read, and the landing says so. */
  readonly navigate: (route: SessionRoute | "computers", options?: UnopenedLanding) => void;
  /** One `app-log` line (kinds + ids, never text). */
  readonly log?: (line: string) => void;
  /**
   * Say why an action was refused (Design 3: "This notification could not be
   * verified"). One line, never the notification's text.
   */
  readonly refuse?: (
    why: "unverified" | "expired" | "no-option" | "empty-reply" | "answered",
  ) => void;
  /** The app lock's "this Face ID success also clears the lock" hook. */
  readonly unlockApp?: () => void;
}

/** A landing on the list because the notification could not be read. */
export interface UnopenedLanding {
  readonly unopened: UnopenedReason;
}

/** What the person is told on such a landing. The reason is logged, never shown. */
export function unopenedNotice(_reason: UnopenedReason): {
  readonly title: string;
  readonly message: string;
} {
  return {
    title: "Couldn't open this notification",
    message: "It isn't readable on this phone. Open the session from the list.",
  };
}

/** The `tn.kind` of the app's own «tap to answer» local notification. */
export const FALLBACK_NOTICE_KIND = "fallback";

/**
 * Is this the app's own fallback notice? It carries no envelope by design, so a
 * tap on it is not an unreadable push. `triggerType` is iOS's own: a remote push
 * is `push`, so a relay cannot pose as the local notice by copying `data`. It
 * only silences the notice: the route still never comes from `tn`.
 */
export function isOwnFallbackNotice(triggerType: unknown, data: unknown): boolean {
  const tn = (data as { tn?: { kind?: unknown } } | null | undefined)?.tn;
  return triggerType === "timeInterval" && tn?.kind === FALLBACK_NOTICE_KIND;
}

/** What a dispatch came to (display/tests). */
export type DispatchOutcome =
  | { readonly kind: "navigated"; readonly route: SessionRoute | "computers" }
  | { readonly kind: "answered"; readonly outcome: AnswerOutcome }
  | { readonly kind: "refused"; readonly why: string }
  | { readonly kind: "ignored" };

/**
 * Handle one response. `actionId`: the tapped action (`notification-categories.ts`
 * ids, or `default` for a plain tap), `userInfo`: the notification's payload.
 */
export async function dispatchNotification(
  response: {
    readonly actionId: string;
    readonly userInfo: unknown;
    readonly userText?: string;
    /** `cold`: the response that launched the app (the drain), else the listener's. */
    readonly source?: "cold" | "warm";
    /** `isOwnFallbackNotice`: nothing to report when it does not open. */
    readonly ownNotice?: boolean;
  },
  deps: NotificationDispatchDeps,
  answerer: NotificationAnswerer = new NotificationAnswerer(deps.answer),
): Promise<DispatchOutcome> {
  deps.log?.(`tap ${response.actionId} ${response.source ?? "warm"}`);
  const [computers, pushKeys] = await Promise.all([deps.computers(), deps.pushKeys()]);
  const decision: ActionDecision = decideAction({
    userInfo: response.userInfo,
    actionId: response.actionId,
    ...(response.userText !== undefined ? { userText: response.userText } : {}),
    computers,
    pushKeys,
    answered: deps.answered,
    now: deps.now(),
    onOpened: (opened) =>
      deps.log?.(opened.ok ? `open ok ${opened.computer.id}` : `open fail ${opened.reason}`),
  });

  if (decision.do === "refuse") {
    deps.refuse?.(decision.why);
    // A tap on a notification that cannot be verified still OPENS the app: the
    // person must land somewhere sensible, with the list in front of them.
    if (response.actionId === "default" || response.actionId === "tentacle.open") {
      deps.navigate("computers");
      return { kind: "navigated", route: "computers" };
    }
    return { kind: "refused", why: decision.why };
  }

  if (decision.do === "open") {
    deps.log?.(`route ${decision.route === "computers" ? "computers" : "session"}`);
    if (decision.unopened === undefined || response.ownNotice === true) {
      deps.navigate(decision.route);
    } else {
      // A tap that could not be read is never silent: one refusal line, and the
      // landing tells the person.
      deps.refuse?.("unverified");
      deps.navigate(decision.route, { unopened: decision.unopened });
    }
    return { kind: "navigated", route: decision.route };
  }

  // An ANSWER. The answered-set records the attempt BEFORE the send, so a
  // duplicate tap during the run is refused here and the daemon's own
  // first-wins is the second net (F18).
  deps.answered.add(decision.computerId, decision.requestId);
  const outcome = await answerer.run(decision as AnswerAction);
  return { kind: "answered", outcome };
}

/**
 * The "answered" bookkeeping item: ids the app has already tried to answer, so a
 * duplicated notification cannot answer twice (`notification-access.ts` in the
 * real app keeps it in the shared Keychain next to the NSE's seen-set).
 */
export class MemoryAnswers implements SeenAnswers {
  private readonly ids = new Set<string>();
  has(computerId: string, requestId: string): boolean {
    return this.ids.has(`${computerId}\u0000${requestId}`);
  }
  add(computerId: string, requestId: string): void {
    this.ids.add(`${computerId}\u0000${requestId}`);
  }
}

/** Re-exported so the app has ONE name for "an answer came to this". */
export type { NotificationAnswerOutcome, AnswerAction };

/** base64url decode, re-exported for the wiring's key material. */
export { decodeBase64Url };
