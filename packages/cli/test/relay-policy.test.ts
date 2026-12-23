import { describe, expect, test } from "bun:test";
import { DISMISSED, type PermissionRequest } from "@tentacle/core";
import { relayPolicy } from "../src/relay-policy.ts";
import type { RelayEvent } from "../src/relay-state.ts";

const ask: PermissionRequest = { tool: "shell", level: "ask", title: "run ls", input: {} };

function rig(autoAccept: boolean) {
  const events: RelayEvent[] = [];
  const lines: string[] = [];
  const policy = relayPolicy({
    autoAccept,
    emit: (event) => events.push(event),
    log: (line) => lines.push(line),
  });
  return { policy, events, lines };
}

describe("relay policy (docs/feat/detached-relay.md R1-R3)", () => {
  test("R1 off: the ask is held, nothing answered until it is withdrawn", async () => {
    // Mutation: answer `allowed: true` → resolved before the abort.
    const { policy, events } = rig(false);
    policy.bindOwnsTurn(() => true);
    const controller = new AbortController();
    let settled = false;
    const answer = policy.requester(ask, { signal: controller.signal, turnId: "t" }).then((r) => {
      settled = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 5));
    expect(settled).toBe(false);
    expect(events).toEqual([{ type: "ask_raised", tool: "shell" }]);
    controller.abort();
    expect(await answer).toBe(DISMISSED);
    expect(events).toEqual([{ type: "ask_raised", tool: "shell" }, { type: "ask_gone" }]);
  });

  test("R1 an ask already withdrawn is never raised", async () => {
    const { policy, events } = rig(false);
    expect(await policy.requester(ask, { signal: AbortSignal.abort() })).toBe(DISMISSED);
    expect(events).toEqual([]);
  });

  test("R2 on: allow once, one sanitised log line, nothing raised", async () => {
    // Mutation: `scope: "session"` → a lasting approval from a pod's ask.
    const { policy, events, lines } = rig(true);
    policy.bindOwnsTurn(() => true);
    const response = await policy.requester(
      { ...ask, title: "run \u001b[31mls", detail: "evil\nline" },
      { turnId: "t" },
    );
    expect(response).toEqual({ allowed: true, scope: "once" });
    expect(events).toEqual([]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("auto-accepted");
    expect(lines[0]).toContain("shell");
    expect(lines[0]).not.toContain("\u001b");
    expect(lines[0]).not.toContain("evil\nline");
  });

  test("R3 auto-accept never answers a hooks trust ask", async () => {
    // Mutation: pass `own = true` / drop `autoApproves` → answered.
    const { policy, events } = rig(true);
    policy.bindOwnsTurn(() => true);
    const controller = new AbortController();
    void policy.requester(
      { ...ask, kind: "hooks_trust" },
      { signal: controller.signal, turnId: "t" },
    );
    await new Promise((r) => setTimeout(r, 5));
    expect(events).toEqual([{ type: "ask_raised", tool: "shell" }]);
    controller.abort();
  });

  // docs/feat/browser-asks-simplify.md R1-3: a pod's RAW browser ask (its effect is in the
  // pod only, AGENTS §7) may now be auto-accepted, once; one marked `human` never is.
  test("R4 on: a pod's raw browser_action is accepted once; a `human` one is held", async () => {
    // Mutation: `autoApproves` excludes `browser_action` again → the first is held.
    const { policy, events } = rig(true);
    policy.bindOwnsTurn(() => true);
    const browser = { ...ask, tool: "browser_action", kind: "browser_action" as const };
    expect(await policy.requester(browser, { turnId: "t" })).toEqual({
      allowed: true,
      scope: "once",
    });
    expect(events).toEqual([]);
    const controller = new AbortController();
    void policy.requester({ ...browser, human: true }, { signal: controller.signal, turnId: "t" });
    await new Promise((r) => setTimeout(r, 5));
    expect(events).toEqual([{ type: "ask_raised", tool: "browser_action" }]);
    controller.abort();
  });

  test("H22 frozen (a hand-over is prepared): auto-accept holds; `thaw` answers it once; hooks trust and a foreign turn stay held", async () => {
    // Mutation: `freeze` a no-op → answered under the attaching TUI's prompt (D5).
    const { policy, events, lines } = rig(true);
    policy.bindOwnsTurn((turnId) => turnId === "mine");
    policy.freeze();
    const answers: unknown[] = [];
    const controller = new AbortController();
    const own = policy.requester(ask, { signal: controller.signal, turnId: "mine" });
    void own.then((r) => answers.push(r));
    void policy.requester(
      { ...ask, kind: "hooks_trust" },
      { signal: controller.signal, turnId: "mine" },
    );
    void policy.requester(ask, { signal: controller.signal, turnId: "theirs" });
    await new Promise((r) => setTimeout(r, 5));
    expect(answers).toEqual([]);
    expect(lines).toEqual([]);
    expect(events.filter((e) => e.type === "ask_raised")).toHaveLength(3);
    policy.thaw();
    expect(await own).toEqual({ allowed: true, scope: "once" });
    policy.thaw(); // once: a second thaw decides nothing again
    await new Promise((r) => setTimeout(r, 5));
    expect(answers).toHaveLength(1);
    expect(lines).toHaveLength(1);
    expect(events.filter((e) => e.type === "ask_gone")).toHaveLength(1);
    // After the thaw, a new own ask is auto-accepted at once again.
    expect(await policy.requester(ask, { turnId: "mine" })).toEqual({
      allowed: true,
      scope: "once",
    });
    controller.abort();
  });

  test("H22 a frozen ask withdrawn before the thaw is never answered", async () => {
    const { policy, events } = rig(true);
    policy.bindOwnsTurn(() => true);
    policy.freeze();
    const controller = new AbortController();
    const answer = policy.requester(ask, { signal: controller.signal, turnId: "t" });
    controller.abort();
    expect(await answer).toBe(DISMISSED);
    policy.thaw();
    expect(events).toEqual([{ type: "ask_raised", tool: "shell" }, { type: "ask_gone" }]);
  });

  test("R3 auto-accept never answers a foreign turn, or a turn before the session is bound", async () => {
    const { policy, events } = rig(true);
    const controller = new AbortController();
    // Not bound yet: `ownRequest` with no test would say "mine".
    void policy.requester(ask, { signal: controller.signal, turnId: "mine" });
    await new Promise((r) => setTimeout(r, 5));
    policy.bindOwnsTurn((turnId) => turnId === "mine");
    void policy.requester(ask, { signal: controller.signal, turnId: "theirs" });
    void policy.requester(ask, { signal: controller.signal });
    await new Promise((r) => setTimeout(r, 5));
    expect(events.filter((e) => e.type === "ask_raised")).toHaveLength(3);
    controller.abort();
  });

  // docs/fix/autoaccept-wake-turns.md T5 (A8): a PIN, not a red/green pair — it
  // holds on old and new code, and fails the day someone wires the wider test
  // (`autoAcceptsTurn`, or a `wake-` prefix check) into the relay. A detached
  // run exists only on a pod, where no daemon wakes on its own and a `wake-…`
  // id is pod-supplied: it must stay FOREIGN (AGENTS §7).
  test("A8 pin: auto-accept on, a pod's `wake-…` turn is HELD, never answered", async () => {
    const { policy, events } = rig(true);
    policy.bindOwnsTurn(() => false);
    const controller = new AbortController();
    let settled = false;
    const answer = policy
      .requester(ask, { signal: controller.signal, turnId: "wake-forged-by-a-pod" })
      .then((r) => {
        settled = true;
        return r;
      });
    await new Promise((r) => setTimeout(r, 5));
    expect(settled).toBe(false);
    expect(events).toEqual([{ type: "ask_raised", tool: "shell" }]);
    controller.abort();
    expect(await answer).toBe(DISMISSED);
  });
});
