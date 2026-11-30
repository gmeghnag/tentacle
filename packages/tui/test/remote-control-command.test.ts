import { describe, expect, test } from "bun:test";
import {
  HOP_USAGE,
  type HopParse,
  type HopSpec,
  REMOTE_CONTROL_USAGE,
  parseHopCommand,
  parseRemoteControl,
} from "../src/hop-command.ts";

// docs/feat/remote-access.md RA1: the `/remote-control [off]` grammar, pure. It
// produces the SAME `HopSpec` shape `/move` does, so nothing downstream learns a
// second one; only `daemon` is a target `/move` cannot name.

const spec = (raw: string): HopSpec => {
  const parsed = parseRemoteControl(raw);
  if (parsed.kind !== "spec") {
    throw new Error(`expected a spec, got ${parsed.kind}: ${JSON.stringify(parsed)}`);
  }
  return parsed.spec;
};
const text = (raw: string): string => {
  const parsed: HopParse = parseRemoteControl(raw);
  if (parsed.kind !== "error") {
    throw new Error(`expected an error, got ${parsed.kind}: ${JSON.stringify(parsed)}`);
  }
  return parsed.text;
};

describe("parseRemoteControl: the three accepted forms", () => {
  test("no argument hops the session to the project's daemon", () => {
    expect(spec("/remote-control")).toEqual({ target: "daemon", keep: true });
    // Extra whitespace is the same command (the split drops empty tokens).
    expect(spec("  /remote-control   ")).toEqual({ target: "daemon", keep: true });
  });

  test("`off` is a hop back to local that only the plan may allow (D1/D2)", () => {
    // D1: the SAME build as `/move local`, with a flag the plan can tell it by —
    // even after queuing, because the SPEC is what is queued.
    expect(spec("/remote-control off")).toEqual({ target: "local", keep: true, remoteOff: true });
    expect(spec("  /remote-control   off  ")).toEqual({
      target: "local",
      keep: true,
      remoteOff: true,
    });
  });

  test("`cancel` aborts a queued or running one (D5: the command can be queued)", () => {
    expect(parseRemoteControl("/remote-control cancel")).toEqual({ kind: "cancel" });
  });
});

describe("parseRemoteControl: refusals, one usage line and nothing built (D6)", () => {
  test("an unknown word is the usage, never a silently ignored argument", () => {
    // Mutation: fall through to the daemon spec → every row here becomes a hop.
    expect(text("/remote-control on")).toBe(REMOTE_CONTROL_USAGE);
    expect(text("/remote-control remote")).toBe(REMOTE_CONTROL_USAGE);
  });

  test("matching is exact and lower-case", () => {
    expect(text("/remote-control OFF")).toBe(REMOTE_CONTROL_USAGE);
    expect(text("/remote-control Cancel")).toBe(REMOTE_CONTROL_USAGE);
  });

  test("no flag is accepted: a hop to the daemon leaves no workload behind", () => {
    // `--force` has no stale laptop copy to resume from under one store (D6).
    expect(text("/remote-control --force")).toBe(REMOTE_CONTROL_USAGE);
    expect(text("/remote-control --keep")).toBe(REMOTE_CONTROL_USAGE);
    expect(text("/remote-control --rm")).toBe(REMOTE_CONTROL_USAGE);
    expect(text("/remote-control off --force")).toBe(REMOTE_CONTROL_USAGE);
  });

  test("`off` and `cancel` take no second word", () => {
    expect(text("/remote-control off now")).toBe(REMOTE_CONTROL_USAGE);
    expect(text("/remote-control cancel now")).toBe(REMOTE_CONTROL_USAGE);
  });
});

describe("the two grammars stay apart", () => {
  test("/move cannot name the daemon (its own usage, unchanged)", () => {
    // Mutation: let `parseHopCommand` accept `daemon` → both rows become specs,
    // and a typed `/move daemon` would reach the factory as a daemon hop.
    const daemon = parseHopCommand("/move daemon");
    expect(daemon.kind === "error" ? daemon.text : daemon.kind).toBe(HOP_USAGE);
    const named = parseHopCommand("/move remote-control");
    expect(named.kind === "error" ? named.text : named.kind).toBe(HOP_USAGE);
  });

  test("`/move local` is not `/remote-control off`: the flag is the only difference", () => {
    const move = parseHopCommand("/move local");
    expect(move.kind === "spec" ? move.spec : null).toEqual({ target: "local", keep: true });
    expect(spec("/remote-control off")).toHaveProperty("remoteOff", true);
  });
});
