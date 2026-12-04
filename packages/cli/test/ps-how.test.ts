/**
 * `ps-how.ts`: the command that opens a row, a daemon's paired name, and what
 * `connect <x>` answers for a name that is no paired computer
 * (docs/feat/ps-how-to-reach.md T2, T3, T8).
 */
import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import {
  type Opener,
  type PairedComputer,
  connectHint,
  howOf,
  howWorkload,
  pairedNameOf,
  shellFolder,
} from "../src/ps-how.ts";
import type { PsSession } from "../src/ps-view.ts";

const HOME = "/Users/me";

describe("howOf: every row kind (T2)", () => {
  const paired: Opener = { kind: "daemon", cwd: `${HOME}/blog`, name: "blog" };
  const loopback: Opener = { kind: "daemon", cwd: `${HOME}/work` };
  const refused: Opener = { kind: "daemon", cwd: `${HOME}/assistant`, refused: true };

  test("each D2 row", () => {
    expect(howOf({ kind: "window" }, undefined, HOME)).toBe(
      "from that window (or /remote-control there)",
    );
    expect(howOf(paired, "a41f9c", HOME)).toBe("tentacle attach blog --resume a41f9c");
    expect(howOf(paired, undefined, HOME)).toBe("tentacle attach blog");
    expect(howOf(loopback, "9b07e1", HOME)).toBe("tentacle attach 9b07e1");
    expect(howOf(loopback, undefined, HOME)).toBe("tentacle attach ~/work");
    expect(howOf(refused, undefined, HOME)).toBe("pair it: cd ~/assistant && tentacle pair");
    expect(howOf({ kind: "pod", name: "ssa" }, "dcc0ce", HOME)).toBe("tentacle attach ssa");
    expect(howOf({ kind: "none" }, undefined, HOME)).toBe("—");
  });

  test("a paired name wins over the loopback / pair command", () => {
    expect(howOf({ ...refused, name: "assistant" }, undefined, HOME)).toBe(
      "tentacle attach assistant",
    );
  });

  test("the folder is a shell argument: quoted when it needs it, `~/` kept literal", () => {
    expect(shellFolder(`${HOME}/a b`, HOME)).toBe("~/'a b'");
    expect(shellFolder(`${HOME}/it's`, HOME)).toBe("~/'it'\\''s'");
    expect(shellFolder("/x;rm", HOME)).toBe("'/x;rm'");
    expect(shellFolder(HOME, HOME)).toBe("~");
    expect(shellFolder(`${HOME}/ok-1_x.y`, HOME)).toBe("~/ok-1_x.y");
    expect(howOf({ kind: "daemon", cwd: `${HOME}/a b` }, undefined, HOME)).toBe(
      "tentacle attach ~/'a b'",
    );
  });

  test("text untrustedText would alter, or an unsafe word, is `—`, never another command", () => {
    // Mutation: print the raw cwd / name → a control byte or a `;` reaches a command.
    expect(howOf({ kind: "daemon", cwd: `${HOME}/x\u001b[2J` }, undefined, HOME)).toBe("—");
    expect(howOf({ kind: "pod", name: "a;b" }, undefined, HOME)).toBe("—");
    expect(howOf({ kind: "pod", name: "a\u0007" }, undefined, HOME)).toBe("—");
    expect(howOf({ kind: "daemon", cwd: `${HOME}/ok` }, "zz; rm", HOME)).toBe("—");
    // A paired name with a space is not a word: falls to the loopback command.
    expect(howOf({ kind: "daemon", cwd: `${HOME}/ok`, name: "a b" }, undefined, HOME)).toBe(
      "tentacle attach ~/ok",
    );
  });

  test("workloads: running / live relay, unreachable fix, gone, other", () => {
    const base = { name: "w", engine: "docker" as const, live: false };
    const state = (s: string) => ({ kind: "state" as const, state: s, labels: {} });
    expect(howWorkload({ ...base, status: state("running") })).toBe("tentacle attach w");
    expect(howWorkload({ ...base, live: true, status: state("exited") })).toBe("tentacle attach w");
    expect(howWorkload({ ...base, status: state("exited") })).toBe("—");
    expect(howWorkload({ ...base, status: { kind: "gone" } })).toBe("tentacle rm w");
    const down = "Docker engine socket not found at /x.sock";
    expect(
      howWorkload({ ...base, engine: "podman", status: { kind: "unreachable", reason: down } }),
    ).toBe("podman machine start");
    expect(howWorkload({ ...base, status: { kind: "unreachable", reason: down } })).toBe(
      "start Docker Desktop",
    );
    expect(howWorkload({ ...base, status: { kind: "unreachable", reason: "boom" } })).toBe("—");
    expect(howWorkload({ ...base, status: { kind: "foreign" } })).toBe("—");
  });
});

describe("pairedNameOf (T3)", () => {
  const computers: PairedComputer[] = [
    { name: "zeta", addresses: ["wss://r/d/ID1/e2e"] },
    { name: "blog", addresses: ["ws://h:1/s/ID1/e2e", "wss://r/d/ID1/e2e"] },
    { name: "other", addresses: ["wss://r/d/ID2/e2e"] },
  ];
  test("/s/ and /d/ both match; two matches → the first by name", () => {
    expect(pairedNameOf("ID2", computers)).toBe("other");
    expect(pairedNameOf("ID1", [computers[0] as PairedComputer])).toBe("zeta");
    expect(pairedNameOf("ID1", [{ name: "d", addresses: ["ws://h:1/s/ID1/e2e"] }])).toBe("d");
    expect(pairedNameOf("ID1", computers)).toBe("blog");
  });
  test("no serveId, or another project's id → undefined", () => {
    expect(pairedNameOf(undefined, computers)).toBeUndefined();
    expect(pairedNameOf("NOPE", computers)).toBeUndefined();
    // A suffix is not a match: `…/d/XID1/e2e` is another id.
    expect(pairedNameOf("ID1", [{ name: "x", addresses: ["wss://r/d/XID1/e2e"] }])).toBeUndefined();
  });
});

describe("connectHint: the frames of D6 (T8)", () => {
  const session = (id: string, opener: Opener, over: Partial<PsSession> = {}): PsSession => ({
    id,
    title: "t",
    what: "",
    state: "",
    clients: "",
    opener,
    ...over,
  });
  const sessions: PsSession[] = [
    session(
      "dcc0ce00-0000-4000-8000-000000000004",
      { kind: "pod", name: "ssa" },
      { engine: "docker" },
    ),
    session("a41f9c00-0000-4000-8000-000000000001", {
      kind: "daemon",
      cwd: `${HOME}/blog`,
      name: "blog",
    }),
    session(
      "6d821d00-0000-4000-8000-000000000003",
      { kind: "window" },
      { terminal: { pid: 95199, tty: "ttys000" } },
    ),
    session("abcd1200-0000-4000-8000-000000000005", { kind: "window" }),
    session("abcd1300-0000-4000-8000-000000000006", { kind: "window" }),
  ];
  const ctx = {
    sessions,
    shorts: new Map(sessions.map((s) => [s.id, s.id.slice(0, 6)])),
    daemons: [
      { kind: "daemon", cwd: `${HOME}/assistant`, name: "assistant" },
      { kind: "daemon", cwd: `${HOME}/work` },
      { kind: "daemon", cwd: `${HOME}/locked`, refused: true },
    ] satisfies Opener[],
    home: HOME,
    cwd: `${HOME}/elsewhere`,
  };

  test("a pod session, a daemon session, a terminal session", () => {
    expect(connectHint("dcc0ce", ctx)).toBe(
      "dcc0ce is a session in the docker container ssa, not a paired computer\n        open it with: tentacle attach ssa",
    );
    expect(connectHint("a41f9c", ctx)).toBe(
      "a41f9c is a session on daemon ~/blog, not a paired computer\n        open it with: tentacle attach blog --resume a41f9c",
    );
    expect(connectHint("6d821d", ctx)).toBe(
      "6d821d is open in another terminal (ttys000, pid 95199)\n        open it from that window, or type /remote-control there to reach it\n        from here and from your phone",
    );
  });

  test("an ambiguous prefix is listed, never picked", () => {
    expect(connectHint("abcd1", ctx)).toBe(
      "abcd1 matches 2 sessions (abcd12, abcd13) — give more characters",
    );
  });

  test("a folder: paired, unpaired, TLS/token (pair it), no daemon", () => {
    expect(connectHint("~/assistant", ctx)).toBe(
      "~/assistant is a folder; its daemon is paired as 'assistant'\n        open it with: tentacle attach assistant",
    );
    expect(connectHint("~/work", ctx)).toBe(
      "~/work is a folder; its daemon is not paired with this computer\n        open it with: tentacle attach ~/work",
    );
    expect(connectHint("~/locked", ctx)).toContain(
      "open it with: pair it: cd ~/locked && tentacle pair",
    );
    // The start command names the folder as the shell reaches it. `ctx.home` is
    // a POSIX fixture, so on win32 the product cannot fold it to `~` and prints
    // the resolved path, quoted (the real CLI hands over a resolved home).
    const folder = process.platform === "win32" ? `'${resolve(`${HOME}/empty`)}'` : "~/empty";
    expect(connectHint("~/empty", ctx)).toBe(
      `~/empty is a folder with no daemon running\n        start one: cd ${folder} && tentacle daemon, then: tentacle attach ${folder}`,
    );
    // Relative to the cwd.
    expect(connectHint("../work", ctx)).toContain("its daemon is not paired");
    // What the shell hands over for a typed `~/assistant` — spelled back the way
    // it arrived: `~/assistant` on POSIX, the resolved path on win32 (same
    // fixture limit as `folder` above).
    const spelled = process.platform === "win32" ? resolve(`${HOME}/assistant`) : "~/assistant";
    expect(connectHint(`${HOME}/assistant`, ctx)).toStartWith(`${spelled} is a folder;`);
  });

  test("nothing matches → undefined", () => {
    expect(connectHint("zzzz", ctx)).toBeUndefined();
    expect(connectHint("ffff", ctx)).toBeUndefined();
    expect(connectHint("blogg", ctx)).toBeUndefined();
  });
});
