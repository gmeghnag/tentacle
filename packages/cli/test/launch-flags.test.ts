// docs/feat/remote-access-pair.md OD5–OD9: the launch flags' table, parsed by
// the REAL `ARGS` specs (so a flag missing from a table is red here too).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { SessionRecord } from "@tentacle/agent";
import { LogSessionStore } from "@tentacle/daemon";
import { ARGS, parseArgs } from "../src/flags.ts";
import {
  type LaunchEnv,
  type LaunchPlan,
  launchPlan,
  resolveDaemonSession,
} from "../src/launch-flags.ts";
import type { ResumeScope } from "../src/session-resume.ts";
import { saveFixture } from "./session-fixture.ts";

const errno = (code: string) => Object.assign(new Error(`${code}: boom`), { code });
const env = (over: Partial<LaunchEnv> = {}): LaunchEnv => ({
  cwd: "/w",
  canAsk: true,
  canPick: true,
  stat: (p) => {
    // `launchPlan` hands over `resolve(cwd, dir)`: the host's spelling (drive, separators).
    if (p === resolve("/w/d") || p === resolve("/abs")) return { isDirectory: () => true };
    if (p === resolve("/w/file")) return { isDirectory: () => false };
    if (p === resolve("/w/locked")) throw errno("EACCES");
    if (p === resolve("/w/file/sub")) throw errno("ENOTDIR");
    throw errno("ENOENT");
  },
  ...over,
});

function plan(mode: "tui" | "daemon", args: string[], e: LaunchEnv = env()): LaunchPlan {
  const parsed = parseArgs(mode === "tui" ? args : args.slice(1), ARGS[mode]);
  if (!parsed.ok) return { ok: false, error: `parse: ${parsed.error}` };
  return launchPlan(mode, parsed, e);
}
const errorOf = (p: LaunchPlan) => (p.ok ? "(accepted)" : p.error);

describe("launchPlan refusals (before config, model or daemon)", () => {
  test("--path: missing, a file, under a file, unenterable", () => {
    for (const mode of ["tui", "daemon"] as const) {
      const pre = mode === "daemon" ? ["daemon"] : [];
      expect(errorOf(plan(mode, [...pre, "--path", "nope"]))).toBe(
        "--path nope: no such directory",
      );
      expect(errorOf(plan(mode, [...pre, "--path", "file"]))).toBe(
        "--path file: is not a directory",
      );
      expect(errorOf(plan(mode, [...pre, "--path", "file/sub"]))).toBe(
        "--path file/sub: is not a directory",
      );
      expect(errorOf(plan(mode, [...pre, "--path", "locked"]))).toBe(
        "--path locked: cannot be entered: EACCES: boom",
      );
    }
  });

  test("each new flag × each pod-daemon mode is refused, without touching the filesystem", () => {
    // Mutation: drop the pod check → `--pair --stdio` is accepted.
    const stat = () => {
      throw new Error("stat must not run");
    };
    const flags: string[][] = [
      ["--pair"],
      ["--continue"],
      ["--resume"],
      ["--resume", "abcd1234"],
      ["--path", "d"],
      ["--remote-control"],
    ];
    for (const pod of [
      "--stdio",
      "--bridge",
      "--resident",
      "--resident-status",
      "--resident-stop",
    ]) {
      for (const f of flags) {
        const name = (f[0] ?? "").slice(2);
        expect(errorOf(plan("daemon", ["daemon", pod, ...f], env({ stat })))).toBe(
          `--${name} is not for a pod daemon`,
        );
      }
    }
  });

  test("daemon --remote-control is refused with the TUI command", () => {
    expect(errorOf(plan("daemon", ["daemon", "--remote-control"]))).toBe(
      "--remote-control is a TUI flag — the daemon IS what remote control connects to; to expose a session: tentacle --remote-control",
    );
  });

  test("daemon --pair without a terminal; daemon --resume without an id and no picker", () => {
    expect(errorOf(plan("daemon", ["daemon", "--pair"], env({ canAsk: false })))).toBe(
      "--pair needs a terminal to confirm the phone",
    );
    expect(errorOf(plan("daemon", ["daemon", "--resume"], env({ canPick: false })))).toBe(
      "--resume needs an id here",
    );
    // With an id no picker is needed.
    expect(plan("daemon", ["daemon", "--resume", "abcd1234"], env({ canPick: false })).ok).toBe(
      true,
    );
  });

  test("--pair with --pair-code-file is refused, and --pair-until/--pair-max need the code file (docs/feat/review-pairing-code.md)", () => {
    // Mutation: drop the conflict / the orphan check -> a review code silently
    // opens a window next to the `[y/N]` one, or a limit applies to nothing.
    expect(
      errorOf(
        plan("daemon", [
          "daemon",
          "--pair",
          "--pair-code-file",
          "code",
          "--pair-until",
          "2026-12-29T00:00:00Z",
        ]),
      ),
    ).toStartWith("parse: ");
    expect(errorOf(plan("daemon", ["daemon", "--pair-until", "2026-12-29T00:00:00Z"]))).toBe(
      "--pair-until needs --pair-code-file",
    );
    expect(errorOf(plan("daemon", ["daemon", "--pair-max", "2"]))).toBe(
      "--pair-max needs --pair-code-file",
    );
    // The three together are accepted WITHOUT a terminal (`--pair-code-file`
    // needs none: nobody is at the review computer).
    expect(
      plan(
        "daemon",
        [
          "daemon",
          "--pair-code-file",
          "code",
          "--pair-until",
          "2026-12-29T00:00:00Z",
          "--pair-max",
          "2",
        ],
        env({ canAsk: false, canPick: false }),
      ).ok,
    ).toBe(true);
  });

  test("a pod daemon given any review flag is refused (launch-flags: it persists nothing)", () => {
    // Mutation: drop one from LAUNCH_FLAGS -> a pod daemon accepts an operator's
    // one-time code it can never honour.
    for (const argv of [
      ["--stdio", "--pair-code-file", "code"],
      ["--bridge", "--pair-until", "2026-12-29T00:00:00Z"],
      ["--resident", "--pair-max", "2"],
    ]) {
      expect(errorOf(plan("daemon", ["daemon", ...argv]))).toStartWith("--pair-");
      expect(errorOf(plan("daemon", ["daemon", ...argv]))).toEndWith("is not for a pod daemon");
    }
  });

  test("`--continue` with `--resume` is refused on both (the RESUME_CONFLICTS)", () => {
    expect(errorOf(plan("tui", ["--continue", "--resume"]))).toStartWith("parse: ");
    expect(errorOf(plan("daemon", ["daemon", "--continue", "--resume"]))).toStartWith("parse: ");
  });
});

describe("launchPlan accepted combinations", () => {
  test("tentacle --continue --remote-control", () => {
    expect(plan("tui", ["--continue", "--remote-control"])).toEqual({
      ok: true,
      startup: { remoteControl: true, pair: false },
    });
  });

  test("tentacle --remote-control --pair --path d (resolved against the launch cwd)", () => {
    expect(plan("tui", ["--remote-control", "--pair", "--path", "d"])).toEqual({
      ok: true,
      path: resolve("/w/d"),
      startup: { remoteControl: true, pair: true },
    });
    expect(plan("tui", ["--path", "/abs"])).toMatchObject({ ok: true, path: resolve("/abs") });
  });

  test("tentacle daemon --pair --continue --path d", () => {
    expect(plan("daemon", ["daemon", "--pair", "--continue", "--path", "d"])).toEqual({
      ok: true,
      path: resolve("/w/d"),
      startup: { remoteControl: false, pair: false },
      daemon: { pair: true, select: { latest: true } },
    });
  });

  test("daemon --resume <id> / --resume (picker) / nothing", () => {
    expect(plan("daemon", ["daemon", "--resume", "abcd1234"])).toMatchObject({
      daemon: { pair: false, select: { id: "abcd1234" } },
    });
    expect(plan("daemon", ["daemon", "--resume"])).toMatchObject({
      daemon: { pair: false, select: { pick: true } },
    });
    expect(plan("daemon", ["daemon"])).toEqual({
      ok: true,
      startup: { remoteControl: false, pair: false },
      daemon: { pair: false },
    });
  });
});

// OD9 + P6: `daemon --continue|--resume` only ever makes a DAEMON-owned session live.
describe("resolveDaemonSession", () => {
  const HOSTED = "ab12cd34-0000-4000-8000-0000000000d1";
  const LOCAL = "cd34ef56-0000-4000-8000-0000000000a1";
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "daemon-select-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const rec = (id: string, updatedAt: number): SessionRecord => ({
    id,
    cwd: "/w",
    model: "m",
    createdAt: 1,
    updatedAt,
    title: `title ${id.slice(0, 4)}`,
    messages: [{ role: "user", content: `title ${id.slice(0, 4)}` }],
  });
  const scope: ResumeScope = {
    cwd: "/w",
    key: "k",
    elsewhere: async () => ({ status: "absent" }),
    matchElsewhere: async () => [],
  };
  async function store(name: string, sessions: { hosted?: number; local?: number }) {
    const s = new LogSessionStore(join(dir, name), { laptop: true });
    if (sessions.hosted !== undefined) {
      await saveFixture(s, rec(HOSTED, sessions.hosted));
      await s.handToDaemon(HOSTED);
    }
    if (sessions.local !== undefined) await saveFixture(s, rec(LOCAL, sessions.local));
    return s;
  }

  test("--continue, the newest is daemon-owned → reopen it, one hosting line", async () => {
    const s = await store("c-hosted", { hosted: 50, local: 1 });
    const at = new Date(2026, 11, 10, 9, 8, 7);
    const r = await resolveDaemonSession({ latest: true }, s, scope, undefined, undefined, at);
    // The daemon's log frame (eval Q4): time, event, k=v; no `[daemon]` tag.
    expect(r).toEqual({
      reopen: HOSTED,
      lines: ['09:08:07 session-open id=ab12cd title="title ab12"\n'],
    });
  });

  test("--continue, the newest is laptop-owned → refused before start, naming the TUI command", async () => {
    // Mutation: start on it (a headless hand-over, OD10 rejected) → no exit here.
    const s = await store("c-local", { hosted: 1, local: 50 });
    const r = await resolveDaemonSession({ latest: true }, s, scope, undefined);
    expect("exit" in r ? r.exit : -1).toBe(1);
    expect(r.lines.join("")).toStartWith("Error · Couldn't host session cd34ef\n");
    expect(r.lines.join("")).toContain("is a local session");
    expect(r.lines.join("")).toContain("tentacle --resume cd34ef --remote-control");
  });

  test("--continue with nothing → starts with none, one line", async () => {
    const s = await store("c-none", {});
    const at = new Date(2026, 11, 10, 9, 8, 7);
    expect(
      await resolveDaemonSession({ latest: true }, s, scope, undefined, undefined, at),
    ).toEqual({ lines: ["09:08:07 session-none cwd=/w\n"] });
  });

  test("--resume <id>: daemon-owned → reopen; unknown → refused", async () => {
    const s = await store("r-id", { hosted: 1 });
    expect(
      await resolveDaemonSession({ id: HOSTED.slice(0, 6) }, s, scope, undefined),
    ).toMatchObject({ reopen: HOSTED });
    const unknown = await resolveDaemonSession(
      { id: "ffffffff-0000-4000-8000-000000000000" },
      s,
      scope,
      undefined,
    );
    expect("exit" in unknown ? unknown.exit : -1).toBe(1);
  });

  test("--resume (picker) lists the daemon's sessions only", async () => {
    const s = await store("p", { hosted: 1, local: 50 });
    const offered: string[][] = [];
    const r = await resolveDaemonSession({ pick: true }, s, scope, async (choices) => {
      offered.push(choices.map((c) => c.id));
      return choices[0]?.id ?? null;
    });
    expect(offered).toEqual([[HOSTED]]);
    expect(r).toMatchObject({ reopen: HOSTED });
  });
});
