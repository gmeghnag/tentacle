/**
 * Push registration (docs/feat/mobile-push.md slice P9, Design 7). Every rule is
 * a pure decision or a runner over fakes — no simulator, no Keychain, no OS.
 *
 * Each test names the mutation that must turn it red (§9); Execution records the
 * mutations being run.
 */
import { describe, expect, test } from "bun:test";
import { type PushEnvironment, type PushRegisterStatus, encodeBase64Url } from "@tentacle/protocol";
import { pushPskTag } from "../src/push-psk.ts";
import {
  METHOD_NOT_FOUND,
  type PushFacts,
  type PushMemory,
  type PushPermission,
  type PushRegistration,
  type PushSink,
  type PushState,
  createPushRegistrar,
  initialPushState,
  isDaemonTooOld,
  isPushEnvironment,
  phaseOfStatus,
  planPushRegistration,
  pushFactsHash,
  pushPhaseText,
  shouldAskNotificationPermission,
} from "../src/push-registration.ts";

const TOKEN = "a".repeat(64);
const KEY = "k".repeat(43);
const PSK = encodeBase64Url(new Uint8Array(32).fill(21));
const facts = (over: Partial<PushFacts> = {}): PushFacts => ({
  token: TOKEN,
  env: "sandbox" as PushEnvironment,
  key: KEY,
  psk: PSK,
  ...over,
});

/** A sink that records every call, and answers what the test says. */
interface SpySink extends PushSink {
  readonly calls: readonly { op: "register"; facts: PushFacts }[];
  readonly unregisters: () => number;
}

function spySink(
  answer: () => Promise<{ push: PushRegisterStatus; graceSeconds: number }> = async () => ({
    push: "on",
    graceSeconds: 30,
  }),
): SpySink {
  const calls: { op: "register"; facts: PushFacts }[] = [];
  let unregisters = 0;
  return {
    calls,
    unregisters: () => unregisters,
    register: async (seen) => {
      calls.push({ op: "register", facts: seen });
      return answer();
    },
    unregister: async () => {
      unregisters += 1;
    },
  };
}

/** The per-computer memory, in a Map: the Keychain item's `push` field. */
function memory(
  initial?: PushRegistration,
): PushMemory & { readonly written: () => PushRegistration | undefined } {
  let value = initial;
  return {
    read: async () => value,
    write: async (_id, next) => {
      value = next;
    },
    written: () => value,
  };
}

function registrar(
  options: {
    readonly permission?: PushPermission;
    readonly facts?: PushFacts | undefined;
    readonly last?: PushRegistration;
    readonly initial?: PushState;
  } = {},
) {
  const store = memory(options.last);
  const states: PushState[] = [];
  const created = createPushRegistrar({
    computerId: "c1",
    memory: store,
    permission: async () => options.permission ?? "granted",
    facts: async () => ("facts" in options ? options.facts : facts()),
    now: () => 1_000,
    onChange: (state) => states.push(state),
    ...(options.initial === undefined ? {} : { initial: options.initial }),
  });
  return { created, store, states };
}

describe("pushFactsHash: the fingerprint is `(token, env, key)`", () => {
  test("the same triple is the same hash; each field alone changes it", () => {
    const base = pushFactsHash(facts());
    expect(pushFactsHash(facts())).toBe(base);
    expect(pushFactsHash(facts({ token: "b".repeat(64) }))).not.toBe(base);
    expect(pushFactsHash(facts({ env: "production" }))).not.toBe(base);
    expect(pushFactsHash(facts({ key: "j".repeat(43) }))).not.toBe(base);
    // The push secret counts too, but only as its tag: the fingerprint is copied
    // into the computer's record. Mutation: put the raw secret in → red.
    const other = encodeBase64Url(new Uint8Array(32).fill(23));
    expect(pushFactsHash(facts({ psk: other }))).not.toBe(base);
    expect(base).not.toContain(PSK);
    expect(base.endsWith(`|12:${pushPskTag(PSK)}`)).toBe(true);
  });

  test("fields are length-prefixed, so a shifted boundary is a different hash (mutation: plain concat → red)", () => {
    // `("ab","c")` and `("a","bc")` concatenate identically; the fingerprint must not.
    const left = pushFactsHash({ token: "ab", env: "sandbox", key: "c", psk: PSK });
    const right = pushFactsHash({ token: "a", env: "sandbox", key: "bc", psk: PSK });
    expect(left).not.toBe(right);
  });

  test("isPushEnvironment accepts exactly the two wire environments", () => {
    expect(isPushEnvironment("sandbox")).toBe(true);
    expect(isPushEnvironment("production")).toBe(true);
    expect(isPushEnvironment("staging")).toBe(false);
    expect(isPushEnvironment(undefined)).toBe(false);
  });
});

describe("planPushRegistration: when one connect registers", () => {
  test("first connect with a granted permission and a token → register", () => {
    const plan = planPushRegistration({
      state: initialPushState(),
      permission: "granted",
      facts: facts(),
      last: undefined,
    });
    expect(plan).toEqual({ kind: "register", hash: pushFactsHash(facts()) });
  });

  test("the SAME fingerprint already registered in THIS run → skip `same` (mutation: register regardless → red)", () => {
    const plan = planPushRegistration({
      state: { enabled: true, phase: "on", registeredHash: pushFactsHash(facts()) },
      permission: "granted",
      facts: facts(),
      last: { hash: pushFactsHash(facts()), registeredAt: 1 },
    });
    expect(plan).toEqual({ kind: "skip", reason: "same" });
  });

  test("a fingerprint only the KEYCHAIN knows does not skip: a launch re-registers (the self-heal)", () => {
    // The property root cause 2 was: `last` (the persisted record) outlives the
    // daemon's copy, so it can never say the daemon still holds one.
    const plan = planPushRegistration({
      state: initialPushState(),
      permission: "granted",
      facts: facts(),
      last: { hash: pushFactsHash(facts()), registeredAt: 1 },
    });
    expect(plan).toEqual({ kind: "register", hash: pushFactsHash(facts()) });
  });

  test("a rotated TOKEN re-registers (F11)", () => {
    const plan = planPushRegistration({
      state: { enabled: true, phase: "on", registeredHash: pushFactsHash(facts()) },
      permission: "granted",
      facts: facts({ token: "c".repeat(64) }),
      last: { hash: pushFactsHash(facts()), registeredAt: 1 },
    });
    expect(plan.kind).toBe("register");
  });

  test("a regenerated push KEY re-registers, and so does a different environment (F12)", () => {
    for (const changed of [facts({ key: "j".repeat(43) }), facts({ env: "production" })]) {
      expect(
        planPushRegistration({
          state: { enabled: true, phase: "on", registeredHash: pushFactsHash(facts()) },
          permission: "granted",
          facts: changed,
          last: { hash: pushFactsHash(facts()), registeredAt: 1 },
        }).kind,
      ).toBe("register");
    }
  });

  test("the toggle off skips `disabled`, and `daemon too old` is terminal (F16)", () => {
    expect(
      planPushRegistration({
        state: { enabled: false, phase: "unknown" },
        permission: "granted",
        facts: facts(),
        last: undefined,
      }),
    ).toEqual({ kind: "skip", reason: "disabled" });
    // Even a NEW token does not re-ask: an older daemon never grows the method.
    expect(
      planPushRegistration({
        state: { enabled: true, phase: "daemon-too-old" },
        permission: "granted",
        facts: facts({ token: "d".repeat(64) }),
        last: undefined,
      }),
    ).toEqual({ kind: "skip", reason: "daemon-too-old" });
  });

  test("no permission or no token skips instead of sending a half registration (F26)", () => {
    for (const permission of ["denied", "undetermined", "unavailable"] as const) {
      expect(
        planPushRegistration({
          state: initialPushState(),
          permission,
          facts: facts(),
          last: undefined,
        }),
      ).toEqual({ kind: "skip", reason: "no-permission" });
    }
    expect(
      planPushRegistration({
        state: initialPushState(),
        permission: "granted",
        facts: undefined,
        last: undefined,
      }),
    ).toEqual({ kind: "skip", reason: "no-token" });
  });
});

describe("the runner: one registration per fingerprint per computer", () => {
  test("two syncs with the same facts send ONE register (mutation: drop the stored hash → red)", async () => {
    const { created, store } = registrar();
    const sink = spySink();
    await created.sync(sink);
    await created.sync(sink);
    expect(sink.calls.length).toBe(1);
    expect(store.written()?.hash).toBe(pushFactsHash(facts()));
    expect(created.state().phase).toBe("on");
  });

  test("a token change after a successful registration re-registers, with the new token", async () => {
    let current = facts();
    const store = memory();
    const created = createPushRegistrar({
      computerId: "c1",
      memory: store,
      permission: async () => "granted",
      facts: async () => current,
      now: () => 1_000,
      onChange: () => {},
    });
    const sink = spySink();
    await created.sync(sink);
    current = facts({ token: "e".repeat(64) });
    await created.sync(sink);
    expect(sink.calls.length).toBe(2);
    expect(sink.calls[1]?.facts.token).toBe("e".repeat(64));
  });

  test("a daemon-side delete heals on the next launch (mutation: dedupe on the Keychain → red)", async () => {
    // The bug this pins (docs/fix/mobile-push-not-registered.md, root cause 2):
    // the fingerprint lives in the Keychain ACROSS launches, so a registration
    // the daemon deleted (an APNs `gone`, a hand-deleted file, a re-adoption)
    // was invisible to the phone — every later launch skipped `same` and the
    // device stayed unregistered for ever. The dedupe is per PROCESS now: the
    // first sync of a launch registers whenever the facts exist.
    const store = memory();
    const launch = () =>
      createPushRegistrar({
        computerId: "c1",
        memory: store,
        permission: async () => "granted",
        facts: async () => facts(),
        now: () => 1_000,
        onChange: () => {},
      });
    const first = spySink();
    await launch().sync(first);
    expect(first.calls.length).toBe(1);
    // The daemon forgets: a `gone` deleted the store row. The Keychain record —
    // the phone's own memory — still says `on`.
    expect(store.written()?.hash).toBe(pushFactsHash(facts()));
    const second = spySink();
    const warmed = launch();
    await warmed.sync(second);
    await warmed.sync(second);
    await warmed.sync(second);
    // Exactly ONE more register: the launch heals the loss, the two re-connects
    // in that same process send nothing (the reconnect-storm guard is kept).
    expect(second.calls.length).toBe(1);
    expect(second.calls[0]?.facts).toEqual(facts());
  });

  test("a toggle-off DEBT still drains before the launch's register, and both land (H2 + the heal)", async () => {
    // The two fixes must compose: a debt says the daemon may still hold a row
    // (`off: true`), and the self-heal says a launch registers whenever the facts
    // exist. One connect therefore has to do BOTH, in that order, or a person who
    // turned notifications off while the computer was away would either keep
    // being buzzed (debt lost) or stay unregistered for ever (heal lost).
    const store = memory();
    store.write("c1", { hash: "", registeredAt: 1, off: true });
    const created = createPushRegistrar({
      computerId: "c1",
      memory: store,
      permission: async () => "granted",
      facts: async () => facts(),
      now: () => 1_000,
      onChange: () => {},
    });
    const sink = spySink();
    await created.sync(sink);
    // The debt was sent…
    expect(sink.unregisters()).toBe(1);
    // …and the registration followed it (the heal), so the daemon ends up holding
    // a live row rather than nothing.
    expect(sink.calls.length).toBe(1);
    expect(store.written()?.hash).toBe(pushFactsHash(facts()));
    expect(created.state().phase).toBe("on");
  });

  test("concurrent syncs do not double-register (mutation: drop the queue → red)", async () => {
    const { created } = registrar();
    const sink = spySink();
    await Promise.all([created.sync(sink), created.sync(sink), created.sync(sink)]);
    expect(sink.calls.length).toBe(1);
  });

  test("a REFUSED status is not remembered, so the next connect asks again (F3/F4)", async () => {
    let answer: PushRegisterStatus = "relay-no-push";
    const { created, store } = registrar();
    const sink = spySink(async () => ({ push: answer, graceSeconds: 30 }));
    await created.sync(sink);
    expect(created.state().phase).toBe("relay-no-push");
    expect(store.written()).toBeUndefined();
    answer = "on";
    await created.sync(sink);
    expect(sink.calls.length).toBe(2);
    expect(created.state().phase).toBe("on");
  });

  test("a denied permission is shown as `notifications-off` and nothing is sent", async () => {
    const { created } = registrar({ permission: "denied" });
    const sink = spySink();
    await created.sync(sink);
    expect(sink.calls).toEqual([]);
    expect(created.state().phase).toBe("notifications-off");
  });

  test("no token (a build with no entitlement) sends nothing and claims nothing", async () => {
    const { created } = registrar({ facts: undefined });
    const sink = spySink();
    await created.sync(sink);
    expect(sink.calls).toEqual([]);
    // Not `on`: the row must not promise notifications this build cannot get.
    expect(created.state().phase).toBe("unknown");
  });
});

describe("an older daemon is terminal, never a loop (F16)", () => {
  test("MethodNotFound → `daemon too old`, and later syncs send NOTHING (mutation: treat it as transient → red)", async () => {
    const { created } = registrar();
    let attempts = 0;
    const sink: PushSink = {
      register: async () => {
        attempts += 1;
        throw Object.assign(new Error("no such method"), { code: METHOD_NOT_FOUND });
      },
      unregister: async () => {},
    };
    await created.sync(sink);
    expect(created.state().phase).toBe("daemon-too-old");
    await created.sync(sink);
    await created.sync(sink);
    expect(attempts).toBe(1);
    expect(pushPhaseText(created.state().phase, "MacBook")).toContain("Update tentacle on MacBook");
  });

  test("a TRANSIENT failure says `failed` and the next connect retries (F25)", async () => {
    let fail = true;
    const { created, store } = registrar();
    const sink = spySink(async () => {
      if (fail) {
        throw new Error("every push registration failed");
      }
      return { push: "on", graceSeconds: 30 };
    });
    await created.sync(sink);
    expect(created.state().phase).toBe("failed");
    expect(store.written()).toBeUndefined();
    fail = false;
    await created.sync(sink);
    expect(sink.calls.length).toBe(2);
    expect(created.state().phase).toBe("on");
  });

  test("isDaemonTooOld is the exact code, not a message match", () => {
    expect(isDaemonTooOld({ code: METHOD_NOT_FOUND })).toBe(true);
    expect(isDaemonTooOld(new Error("MethodNotFound"))).toBe(false);
    expect(isDaemonTooOld({ code: -32001 })).toBe(false);
    expect(isDaemonTooOld(undefined)).toBe(false);
  });
});

describe("the Settings toggle", () => {
  test("off UNREGISTERS and forgets the fingerprint (mutation: only flip the flag → red)", async () => {
    const { created, store } = registrar();
    const sink = spySink();
    await created.sync(sink);
    expect(store.written()).toBeDefined();
    await created.setEnabled(false, sink);
    expect(sink.unregisters()).toBe(1);
    expect(store.written()).toBeUndefined();
    expect(created.state()).toEqual({ enabled: false, phase: "off" });
    // And a sync while off sends nothing.
    await created.sync(sink);
    expect(sink.calls.length).toBe(1);
  });

  test("off with no link keeps a DEBT for the next connect, and forgets the fingerprint", async () => {
    const { created, store } = registrar({
      last: { hash: pushFactsHash(facts()), registeredAt: 1 },
    });
    await created.setEnabled(false, undefined);
    // Review round 1 (H2): the OLD fingerprint is gone (so turning it back on
    // registers), but the daemon still had to be told — that debt is written.
    expect(store.written()).toEqual({ hash: "", registeredAt: 1_000, off: true });
  });

  test("back on with a live link registers AT ONCE; with none it stays `unknown` (H3)", async () => {
    const { created } = registrar();
    const sink = spySink();
    await created.sync(sink);
    await created.setEnabled(false, sink);
    // No link: no claim about the daemon, just the person's decision.
    await created.setEnabled(true, undefined);
    expect(created.state().phase).toBe("unknown");
    // A live link: the toggle registers now (H3), so the row gets the real answer
    // instead of `unknown` for the rest of the session.
    await created.setEnabled(true, sink);
    expect(created.state().phase).toBe("on");
    expect(sink.calls.length).toBe(2);
  });
});

describe("the permission prompt is asked once per install, with a reason (decision 10)", () => {
  const due = {
    hasComputer: true,
    enabled: true,
    permission: "undetermined" as const,
    askedThisInstall: false,
  };

  test("R1: due with NO pairing in this session (the pairings were already stored)", () => {
    expect(shouldAskNotificationPermission(due)).toBe(true);
  });

  test("never without a computer, with the switch off, twice, or once decided (mutation: drop `askedThisInstall` → red)", () => {
    expect(shouldAskNotificationPermission({ ...due, hasComputer: false })).toBe(false);
    expect(shouldAskNotificationPermission({ ...due, enabled: false })).toBe(false);
    expect(shouldAskNotificationPermission({ ...due, askedThisInstall: true })).toBe(false);
    for (const permission of ["granted", "denied", "unavailable"] as const) {
      expect(shouldAskNotificationPermission({ ...due, permission })).toBe(false);
    }
  });
});

describe("the row's copy", () => {
  test("every phase says something a person can act on", () => {
    expect(pushPhaseText("on")).toContain("On");
    expect(pushPhaseText("relay-off")).toContain("no relay");
    expect(pushPhaseText("daemon-too-old", "Mac")).toContain("Mac");
    // A status this build does not know is `failed`, never a guess.
    expect(phaseOfStatus("maybe")).toBe("failed");
    expect(phaseOfStatus("relay-no-push")).toBe("relay-no-push");
  });
});
