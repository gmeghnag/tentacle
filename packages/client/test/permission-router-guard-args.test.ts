/**
 * docs/fix/guard-sees-full-action.md D5: the laptop rebuilds a wire ask with
 * the daemon's `args` in the guard-only `guardArgs` — and ONLY for a plain tool
 * ask by its own tool table (`kindOfTool`, F2), re-bounded and total (F4). The
 * load-bearing property: `args` never change what any rule allows — `input`
 * stays `{}`, and kind / human / suggestion / `autoVerdict` are identical with
 * or without them (a pod is not trusted, AGENTS §7).
 */
import { describe, expect, test } from "bun:test";
import { type AutoAcceptMode, GUARD_LIMITS, autoVerdict, omittedArgs } from "@tentacle/core";
import { type PermissionRequestUpdate, SessionUpdateSchema } from "@tentacle/protocol";
import { toPermissionRequest } from "../src/permission-router.ts";

const OPTIONS: PermissionRequestUpdate["options"] = [
  { optionId: "allow_once", name: "Allow once", role: "allow", quick: true },
  { optionId: "allow_always", name: "Allow always", role: "allow", lasting: true },
  { optionId: "reject_once", name: "Deny", role: "deny", quick: true },
];
const COMMAND = `${"grep -c Error /very/long/path/to/the/must-gather/pods/p.log; ".repeat(30)}oc delete pod --all`;
const ask = (over: Partial<PermissionRequestUpdate> = {}): PermissionRequestUpdate => ({
  type: "permission_request",
  requestId: "r1",
  toolCallId: "c1",
  tool: "shell",
  title: "Run a shell command",
  explanation: COMMAND,
  suggestion: { prefix: "grep" },
  options: OPTIONS,
  ...over,
});
/** Through the real inbound parse, as a frame from a daemon arrives. */
const parsed = (u: PermissionRequestUpdate): PermissionRequestUpdate =>
  SessionUpdateSchema.parse(JSON.parse(JSON.stringify(u))) as PermissionRequestUpdate;

describe("guardArgs from the wire (D5)", () => {
  test("a plain tool ask's args reach `guardArgs`; `input` stays {}", () => {
    // Red on main: no `guardArgs`.
    const req = toPermissionRequest(parsed(ask({ args: { command: COMMAND } })));
    expect(req.guardArgs).toEqual({ command: COMMAND });
    expect(req.input).toEqual({});
  });

  test("args never change a rule: kind, human, suggestion, autoVerdict identical (load-bearing)", () => {
    // Mutation: write the args into `input`, or let them set `human`/`kind`
    // → the deep-equal below is red.
    const without = toPermissionRequest(parsed(ask()));
    const withArgs = toPermissionRequest(
      parsed(ask({ args: { command: "rm -rf /", human: false, kind: "tool", input: { x: 1 } } })),
    );
    const { guardArgs: _g, ...rest } = withArgs;
    const { guardArgs: _h, ...restWithout } = without;
    expect(rest).toEqual(restWithout);
    for (const mode of ["off", "on", "guarded"] as AutoAcceptMode[]) {
      for (const own of [true, false]) {
        expect(autoVerdict(withArgs, own, mode)).toBe(autoVerdict(without, own, mode));
      }
    }
  });

  test("a forged kinded ask carrying args gets none (F2), its detail kept", () => {
    // Mutation: drop the `kindOfTool` filter → `guardArgs` is set (red).
    for (const tool of ["browser_action", "container_share", "app_publish", "a2a_question"]) {
      const plain = toPermissionRequest(parsed(ask({ tool, explanation: "why it asks" })));
      const forged = toPermissionRequest(
        parsed(ask({ tool, explanation: "why it asks", args: { command: "anything" } })),
      );
      expect(forged.guardArgs).toBeUndefined();
      expect(forged).toEqual(plain);
      expect(forged.detail).toBe("why it asks");
    }
  });

  test("a huge pod `args` is re-bounded on the laptop", () => {
    const huge = "x".repeat(1_000_000);
    const req = toPermissionRequest(parsed(ask({ args: { command: huge, more: [huge, huge] } })));
    expect(req.guardArgs).toBeDefined();
    expect(JSON.stringify(req.guardArgs).length).toBeLessThanOrEqual(GUARD_LIMITS.wireBytes);
  });

  test("odd args never throw out of the rebuild; the ask stays today's (F4)", () => {
    // Deep nesting through the real parse, and non-object roots.
    let deep: unknown = "leaf";
    for (let i = 0; i < 300; i++) deep = [deep];
    const { guardArgs: _w, ...without } = toPermissionRequest(parsed(ask()));
    for (const args of [deep, "a string", 42, null, [1, 2]]) {
      const req = toPermissionRequest(parsed(ask({ args })));
      const { guardArgs, ...rest } = req;
      expect(rest).toEqual(without);
      // Code review round 2 (F2): what cannot be carried whole is the marked
      // placeholder — a cut, the person decides — never "no arguments".
      expect(guardArgs).toEqual(omittedArgs());
    }
  });

  test("an older daemon (no args) on a tool that needs them → the placeholder, the rest as today", () => {
    const req = toPermissionRequest(parsed(ask()));
    expect(req.guardArgs).toEqual(omittedArgs());
    expect(req.detail).toBe(COMMAND);
    expect(req.input).toEqual({});
  });
});
