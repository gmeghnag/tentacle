/**
 * The app's ONE push wiring (docs/feat/mobile-push.md slice P9, Design 7).
 *
 * This module is the seam between the pure decisions (`push-registration.ts`)
 * and the app: it builds each computer's registrar, feeds it the link's own two
 * calls, and exposes the Settings row's view-model. `App.tsx` only calls it
 * (like `computer-memory.ts`, it exists so the wiring can be tested at all —
 * `App.tsx` imports React Native and no test can load it).
 *
 * How a computer registers, end to end:
 *  - its link coming UP is the trigger (`followLinkUp`: the freshly opened link
 *    and every later `up`), and with it the one automatic permission ask
 *    (`askOnce`): a phone only registers with a computer it is actually talking
 *    to, over the same authenticated Noise channel as everything else (AGENTS §7,
 *    one session path);
 *  - the registrar decides from `(token, env, pushKey, psk tag)` + the store's stored
 *    fingerprint, so a reconnect storm, a remount or a daemon restart sends
 *    NOTHING, while a rotated token or a regenerated key sends one;
 *  - the memory is the computer's own Keychain record (`setPush`), so the fact
 *    survives an app restart — the daemon keeps its file either way.
 */
import type { PushRegisterStatus } from "@tentacle/protocol";
import type { StoredComputer } from "./computer-store.ts";
import {
  PUSH_ASK_ROW_TEXT,
  type PushFacts,
  type PushMemory,
  type PushPermission,
  type PushRegistrar,
  type PushRegistration,
  type PushSink,
  type PushState,
  createPushRegistrar,
  pushPhaseText,
  shouldAskNotificationPermission,
} from "./push-registration.ts";
import type { PushToggleStore } from "./push-toggle-store.ts";
import {
  type PushLog,
  type PushTimer,
  type PushTraceDeps,
  tracedPushPlatform,
  tracedPushSink,
} from "./push-trace.ts";

/** The store calls the memory needs (`KEYCHAIN_STORE` and its `setPush`). */
export interface PushMemoryStore {
  get(id: string): Promise<StoredComputer | undefined>;
  /**
   * The value type is the REGISTRAR's own `PushRegistration`, not a narrower
   * literal: review round 2 (R2-1) found that a hand-written `{hash,
   * registeredAt}` here let the caller write `off` while `computer-store.ts`
   * dropped it on read, with TS silent about it. Naming the one type both ends
   * use is what keeps the debt round-tripping.
   */
  setPush(id: string, value: PushRegistration | undefined): Promise<void>;
}

/** The link's two calls (`RemoteClient.pushRegister` / `pushUnregister`). */
export interface PushClient {
  pushRegister(facts: PushFacts): Promise<{
    readonly push: PushRegisterStatus;
    readonly graceSeconds: number;
  }>;
  pushUnregister(): Promise<void>;
}

/** The OS side, injected (the app passes `push-expo.ts`). */
export interface PushPlatform {
  readonly permission: () => Promise<PushPermission>;
  readonly request: () => Promise<PushPermission>;
  /** Whether THIS INSTALL already ran its automatic ask (not the OS status). */
  readonly asked: () => Promise<boolean>;
  readonly markAsked: () => Promise<void>;
  /** The explainer before the OS sheet; `true` = Continue. */
  readonly explain: () => Promise<boolean>;
  /** Per computer: its pinned key picks the secret the two share (`push-psk.ts`). */
  readonly facts: (computerKey: string) => Promise<PushFacts | undefined>;
}

/** Why a sync ran, for the log. */
export type PushSyncReason = "link-open" | "link-up" | "toggle";

/** `PushMemory` over the Keychain, keyed by ONE computer id. */
export function keychainPushMemory(store: PushMemoryStore, computerId: string): PushMemory {
  return {
    // `store.get` returning `undefined` (an unreadable record) reads as "never
    // registered" — the fingerprint is not worth blocking a registration on.
    read: async (id) => (await store.get(id))?.push,
    write: async (id, value) => store.setPush(id, value),
  };
}

/** The link, as a `PushSink`. Built per call so a re-dial hands over a NEW client. */
export function linkPushSink(link: () => PushClient | undefined): PushSink {
  return {
    register: async (facts) => {
      const client = link();
      if (client === undefined) {
        throw new Error("no link to register with");
      }
      return client.pushRegister(facts);
    },
    unregister: async () => {
      // A missing link THROWS, exactly like `register` (review round 1, H2). It
      // used to be `await link()?.pushUnregister()`, which resolves when there is
      // no client: the registrar then believed the daemon had been told, forgot
      // its fingerprint, and the phone kept being pushed to. A throw is what
      // makes the toggle-off leave a debt for the next connect instead.
      const client = link();
      if (client === undefined) {
        throw new Error("no link to unregister with");
      }
      await client.pushUnregister();
    },
  };
}

/** The row's view-model, or `undefined` while there is nothing to show. */
export interface NotificationsView {
  readonly enabled: boolean;
  readonly detail: string;
  readonly switchable: boolean;
}

/**
 * What the Settings row shows for one computer's state.
 *
 * `switchable` is false in exactly the cases where flipping the switch would be
 * a lie: the person has no permission in iOS (only the Settings app can grant
 * it) or the computer is too old to listen (nothing changes until it updates).
 */
export function notificationsView(
  state: PushState,
  computerName: string,
  permission: PushPermission,
): NotificationsView {
  // iOS has no entry for an app that never asked: the row offers the ask. A
  // failed step keeps its own copy, so a hung read is never dressed up as this.
  if (permission === "undetermined" && state.phase !== "failed") {
    return { enabled: false, detail: PUSH_ASK_ROW_TEXT, switchable: true };
  }
  const blocked =
    state.phase === "daemon-too-old" || permission === "denied" || permission === "unavailable";
  const detail =
    permission === "denied" || permission === "unavailable"
      ? pushPhaseText("notifications-off")
      : pushPhaseText(state.phase, computerName);
  return { enabled: state.enabled, detail, switchable: !blocked };
}

/**
 * The app's ONE push manager: a registrar per computer, and the Settings row's
 * state for the computer on screen.
 *
 * Deliberately NOT a singleton with global state: every method takes the
 * computer id, and the whole thing keeps nothing but the registrars (one per
 * computer, so a switch between computers cannot cross their fingerprints).
 */
export interface PushManager {
  /** Called whenever a computer's link is UP. Idempotent: the registrar decides. */
  sync(
    computerId: string,
    link: () => PushClient | undefined,
    reason?: PushSyncReason,
  ): Promise<void>;
  /** The OS permission through the logged, bounded seam (rejects if it never settles). */
  permission(): Promise<PushPermission>;
  /** The Settings toggle for one computer. */
  setEnabled(
    computerId: string,
    enabled: boolean,
    link: () => PushClient | undefined,
  ): Promise<void>;
  /**
   * The Settings toggle for EVERY paired computer. Settings is one screen for the
   * phone, so "Notifications" is the phone's decision, not a computer's: turning
   * it off unregisters from all of them (and on registers on each next connect).
   */
  setEnabledForAll(
    computers: readonly { readonly id: string }[],
    enabled: boolean,
    linkOf: (computerId: string) => () => PushClient | undefined,
  ): Promise<void>;
  /** The row for one computer (the Settings screen's props), or `undefined`. */
  view(
    computerId: string,
    computerName: string,
    permission: PushPermission,
  ): NotificationsView | undefined;
  /**
   * The ONE row Settings shows, over every paired computer: the person's toggle,
   * and the most informative status among them (an old daemon or a relay without
   * push is worth more than "on" — it is the reason nothing will arrive).
   */
  viewForAll(
    computers: readonly { readonly id: string; readonly name: string }[],
    permission: PushPermission,
  ): NotificationsView;
  /** The state, for a test and for a re-render. */
  stateOf(computerId: string): PushState | undefined;
  /** A pairing succeeded: the same once-per-install ask as a link-up (decision 10). */
  paired(computerId: string, hasComputer: boolean): Promise<void>;
  /** Forget a computer's registrar (Remove / a re-pair). */
  forget(computerId: string): void;
  /**
   * The phone-wide switch has been read from the Keychain. `App` awaits it before
   * it trusts the row's `enabled` (H1); every method below awaits it too.
   */
  ready(): Promise<void>;
}

export interface PushManagerDeps {
  readonly store: PushMemoryStore;
  readonly platform: PushPlatform;
  /**
   * The phone-wide switch, on disk (review round 1, H1). REQUIRED: leaving it out
   * is what made "off" last only until the app was relaunched, so no caller gets
   * to forget it.
   */
  readonly toggle: PushToggleStore;
  readonly now?: () => number;
  /** Where every push step is recorded (the app log); omitted = nowhere. */
  readonly log?: PushLog;
  /** The bound on native calls (tests inject one; omitted = `setTimeout`). */
  readonly timer?: PushTimer;
  /** Re-render hook: called with the computer whose state changed. */
  readonly onChange?: (computerId: string, state: PushState) => void;
}

export function createPushManager(deps: PushManagerDeps): PushManager {
  const registrars = new Map<string, PushRegistrar>();
  const now = deps.now ?? Date.now;
  // Step durations read the real clock: `now` stamps the stored records.
  const trace: PushTraceDeps = { log: deps.log, timer: deps.timer };
  const platform = tracedPushPlatform(deps.platform, trace);
  /**
   * The phone-wide decision, as last read from (or written to) the Keychain. It
   * is the row's `enabled` for every computer, including one whose link has never
   * come up — otherwise a relaunch would show "on" to a person who turned it off.
   */
  let enabled = true;
  /**
   * Whether the stored switch may be overwritten. `false` for a record this build
   * cannot read (an unknown `v`, garbage bytes, a read error): `PushToggleRead`
   * says so, and `push-toggle-store.ts` promises that record is left untouched —
   * a promise the manager has to keep, since it is the only writer (review round
   * 2, R2-2). The decision still lives in memory for the session.
   */
  let writable = false;
  let hydration: Promise<void> | undefined;

  /**
   * Read the switch ONCE, and never again: after that the memory is authoritative
   * (a write that failed is the session's decision, exactly like the app-lock
   * setting's preserved-record rule), so one unreadable Keychain cannot flip a
   * person's toggle back on mid-session.
   */
  const ready = (): Promise<void> => {
    hydration ??= (async () => {
      const read = await deps.toggle.read().catch(() => undefined);
      if (read !== undefined) {
        enabled = read.enabled;
        writable = read.writable;
      }
    })();
    return hydration;
  };
  // Fired at creation so the first render (which is synchronous) sees the stored
  // value as soon as it can, and every operation below awaits it before acting.
  void ready();

  /** The state a computer starts from: the PHONE's decision, nothing read yet. */
  const initialState = (): PushState => ({ enabled, phase: enabled ? "unknown" : "off" });

  /** One registrar per computer, created on first use with the phone's switch. */
  const registrarOf = (computerId: string): PushRegistrar => {
    const known = registrars.get(computerId);
    if (known !== undefined) {
      return known;
    }
    const created = createPushRegistrar({
      computerId,
      memory: keychainPushMemory(deps.store, computerId),
      permission: () => platform.permission(),
      facts: async () => {
        // A record that is gone is a computer being removed: nothing to register,
        // and no secret is made for it.
        const record = await deps.store.get(computerId);
        return record === undefined ? undefined : platform.facts(record.computerKey);
      },
      now,
      onChange: (state) => deps.onChange?.(computerId, state),
      initial: initialState(),
    });
    registrars.set(computerId, created);
    return created;
  };

  /** Persist the switch. A failure keeps the session's decision (the next launch
   * reads what is on disk, which is the honest thing to say), and a record this
   * build cannot read is NEVER written over (R2-2) — the decision is the
   * session's alone, and the newer build's record survives. */
  const rememberEnabled = async (next: boolean): Promise<void> => {
    enabled = next;
    if (!writable) {
      return;
    }
    await deps.toggle.write(next).catch(() => {});
  };

  /**
   * The sink for a toggle, but ONLY when a client is dialable now.
   *
   * A toggle-off with no link must take the debt path rather than pretending it
   * sent something (H2), and a toggle-on with no link must stay `unknown` for the
   * next connect instead of turning a disconnected computer's row into `failed`
   * (which would also outrank a genuinely `on` computer in the one Settings row).
   */
  const toggleSink = (link: () => PushClient | undefined): PushSink | undefined => {
    const client = link();
    if (client === undefined) {
      return undefined;
    }
    const sink = linkPushSink(() => client);
    return tracedPushSink(sink, trace);
  };

  /** The one permission ask in flight, for the whole manager. */
  let asking: Promise<void> | undefined;
  /** An ask ran this launch: holds even when the flag's write failed. */
  let askedThisSession = false;

  /** Run `work` as THE ask in flight, after any other one has finished. */
  const exclusiveAsk = async (work: () => Promise<void>): Promise<void> => {
    while (asking !== undefined) {
      await asking;
    }
    // A failed step is already logged; the registrar reports the row's state.
    const run = work()
      .catch(() => {})
      .finally(() => {
        asking = undefined;
      });
    asking = run;
    return run;
  };

  const markAsked = async (): Promise<void> => {
    askedThisSession = true;
    await platform.markAsked().catch(() => {});
  };

  /**
   * The automatic ask: at most once per install, and ONE for every caller that
   * arrives while it runs. The flag is written BEFORE the explainer shows, so a
   * kill mid-ask never nags again (Settings still offers the ask).
   */
  const askOnce = (computerId: string, hasComputer: boolean): Promise<void> =>
    asking ??
    exclusiveAsk(async () => {
      if (askedThisSession) {
        return;
      }
      const permission = await platform.permission();
      const askedThisInstall = await platform.asked().catch(() => true);
      if (
        !shouldAskNotificationPermission({ hasComputer, enabled, permission, askedThisInstall })
      ) {
        return;
      }
      await markAsked();
      if (await platform.explain()) {
        await platform.request();
      }
      deps.onChange?.(computerId, registrarOf(computerId).state());
    });

  /**
   * The Settings flip ON while iOS was never asked: the tap and the row's text
   * are the explanation, so it requests directly.
   */
  const askFromSettings = (): Promise<void> =>
    exclusiveAsk(async () => {
      if ((await platform.permission()) !== "undetermined") {
        return;
      }
      await markAsked();
      await platform.request();
    });

  return {
    ready,

    permission: () => platform.permission(),

    async sync(computerId, link, reason = "link-up") {
      deps.log?.("info", { step: "sync", reason });
      await ready();
      await askOnce(computerId, true);
      await registrarOf(computerId).sync(tracedPushSink(linkPushSink(link), trace));
    },

    async setEnabled(computerId, next, link) {
      deps.log?.("info", { step: "sync", reason: "toggle" });
      await ready();
      await registrarOf(computerId).setEnabled(next, toggleSink(link));
      await rememberEnabled(next);
    },

    view(computerId, computerName, permission) {
      const registrar = registrars.get(computerId);
      // No registrar = no link has come up yet for this computer: the row says
      // what the TOGGLE is (the stored decision) without claiming a status nobody
      // read.
      const state = registrar?.state() ?? initialState();
      return notificationsView(state, computerName, permission);
    },

    async setEnabledForAll(computers, next, linkOf) {
      deps.log?.("info", { step: "sync", reason: "toggle" });
      await ready();
      if (next && computers.length > 0) {
        await askFromSettings();
      }
      for (const computer of computers) {
        await registrarOf(computer.id).setEnabled(next, toggleSink(linkOf(computer.id)));
      }
      // Persisted ONCE for the phone, after the computers were told: the switch is
      // one decision, not one per computer (H1).
      await rememberEnabled(next);
    },

    viewForAll(computers, permission) {
      if (computers.length === 0) {
        // Nothing to register WITH: the switch is shown (it explains why) and is
        // not operable — a tap would have no computer to reach.
        // No reason to ask yet either, so no ask is offered.
        const shownPermission = permission === "undetermined" ? "granted" : permission;
        return {
          ...notificationsView(initialState(), "this computer", shownPermission),
          switchable: false,
        };
      }
      // ONE row for the phone: it is on iff any computer will push to it, and its
      // detail is the most informative status among them (a computer that cannot
      // deliver is the reason nothing arrives, so it outranks "on").
      const rank: Record<string, number> = {
        "daemon-too-old": 6,
        failed: 5,
        "relay-no-push": 4,
        "relay-off": 3,
        "notifications-off": 2,
        off: 1,
        unknown: 1,
        on: 0,
      };
      // Read-ONLY: a view never creates a registrar (a render is not the place to
      // start one), so a computer whose link never came up reads as the phone's
      // own decision, with no status claimed.
      const states = computers.map(
        (computer) => registrars.get(computer.id)?.state() ?? initialState(),
      );
      const worst = states.reduce((a, b) => ((rank[b.phase] ?? 0) > (rank[a.phase] ?? 0) ? b : a));
      const name =
        computers.find((_, index) => states[index] === worst)?.name ??
        computers[0]?.name ??
        "this computer";
      // The row speaks for the PHONE: while the switch is off it says off, not
      // the status of a computer nothing is being sent to.
      const shown = enabled ? worst : { enabled: false, phase: "off" as const };
      const view = notificationsView(shown, name, permission);
      // `notificationsView`'s `daemon-too-old` rule is a ONE-computer rule ("the
      // switch would be a lie: nothing changes until it updates"). Applied to the
      // phone's single row it is a trap — one old daemon would make the row
      // unswitchable, so a person could not turn notifications off for the
      // computers that DO deliver (review round 1, H4). The phone-wide switch can
      // always be flipped; only the OS's own refusal stops it.
      const switchable = !(permission === "denied" || permission === "unavailable");
      // The ask's row is already the phone's: off (nothing can arrive), operable.
      return view.detail === PUSH_ASK_ROW_TEXT ? view : { ...view, enabled, switchable };
    },

    stateOf(computerId) {
      return registrars.get(computerId)?.state();
    },

    async paired(computerId, hasComputer) {
      await ready();
      await askOnce(computerId, hasComputer);
      // The registrar reads the permission again on the next sync, so a grant
      // registers at once on the next connect (and a denial shows its copy).
      deps.onChange?.(computerId, registrarOf(computerId).state());
    },

    forget(computerId) {
      registrars.delete(computerId);
    },
  };
}
