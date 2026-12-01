/**
 * `tentacle attach <x>`'s resolution order (docs/eval/session-verbs.md, slice A):
 * ONE verb for "put this terminal on a live session, wherever it lives". Every
 * rule of the order, and every refusal, is a case here — the module is pure, so
 * this file needs no daemon, no engine and no terminal.
 */
import { describe, expect, test } from "bun:test";
import type { DaemonRecord } from "@tentacle/daemon";
import { type AttachIndexes, connectAliasArgs, routeAttach } from "../src/attach-route.ts";
import type { PsSession } from "../src/ps-view.ts";

const HOME = "/Users/me";

function daemon(over: Partial<DaemonRecord> = {}): DaemonRecord {
  return {
    pid: 41,
    host: "127.0.0.1",
    port: 7321,
    tls: false,
    cwd: "/work/blog",
    startedAt: 1,
    ...over,
  };
}

function session(over: Partial<PsSession> = {}): PsSession {
  return {
    id: "a1b2c3d4e5f6a7b8",
    title: "t",
    what: "on daemon blog",
    state: "idle",
    clients: "—",
    opener: { kind: "daemon", cwd: "/work/blog" },
    ...over,
  };
}

function indexes(over: Partial<AttachIndexes> = {}): AttachIndexes {
  return {
    cwd: "/work/blog",
    home: HOME,
    workloads: [],
    computers: [],
    daemons: [],
    alive: () => true,
    sessions: [],
    shorts: new Map(),
    ...over,
  };
}

const route = (
  arg: string,
  idx: AttachIndexes,
  flags = new Map<string, string>(),
  bools = new Set<string>(),
) => routeAttach(arg, { flags, bools }, idx);

describe("rule 0: no argument = this folder's daemon (D4)", () => {
  test("a daemon runs here: its URL", () => {
    expect(route("", indexes({ daemons: [daemon()] }))).toEqual({
      kind: "url",
      url: "ws://127.0.0.1:7321",
    });
  });

  test("no daemon: refuse, and name the command that starts one — never auto-start", () => {
    const got = route("", indexes());
    expect(got.kind).toBe("error");
    if (got.kind !== "error") return;
    expect(got.message).toContain("no daemon runs for this folder");
    expect(got.message).toContain("tentacle daemon");
  });

  test("a daemon this laptop cannot authenticate against says so, and names attach <url>", () => {
    const got = route("", indexes({ daemons: [daemon({ host: "0.0.0.0" })] }));
    expect(got.kind).toBe("error");
    if (got.kind !== "error") return;
    expect(got.message).toContain("token");
    expect(got.message).toContain("tentacle attach ws://");
  });
});

describe("rule 1: a ws(s) URL is that daemon", () => {
  test("the URL is the target", () => {
    expect(route("wss://box.example:8443", indexes())).toEqual({
      kind: "url",
      url: "wss://box.example:8443",
    });
  });

  test("a URL takes the token flags, and no engine flag", () => {
    expect(route("ws://box:1", indexes(), new Map([["token", "T"]]))).toEqual({
      kind: "url",
      url: "ws://box:1",
    });
    const got = route("ws://box:1", indexes(), new Map(), new Set(["insecure-docker-tcp"]));
    expect(got.kind).toBe("error");
    if (got.kind !== "error") return;
    expect(got.code).toBe(2);
    expect(got.message).toContain("--insecure-docker-tcp");
  });
});

describe("rule 2: a folder is the daemon running for it", () => {
  test("the folder's daemon URL, from wherever the command runs", () => {
    expect(route("/work/blog", indexes({ daemons: [daemon()] }))).toEqual({
      kind: "url",
      url: "ws://127.0.0.1:7321",
    });
    // `~` is the laptop's own expansion, never the shell's.
    expect(
      route("~/work/blog", indexes({ daemons: [daemon({ cwd: "/Users/me/work/blog" })] })),
    ).toEqual({ kind: "url", url: "ws://127.0.0.1:7321" });
  });

  test("a folder with no daemon is refused, naming the folder and the command", () => {
    const got = route("./elsewhere", indexes({ daemons: [daemon()] }));
    expect(got.kind).toBe("error");
    if (got.kind !== "error") return;
    expect(got.message).toContain("/work/blog/elsewhere");
    expect(got.message).toContain("tentacle daemon");
  });
});

describe("rule 3: <engine>:<name> names the kind only (D5)", () => {
  test("daemon:<name> is a paired computer", () => {
    expect(route("daemon:api", indexes({ computers: ["api"] }))).toEqual({
      kind: "computer",
      name: "api",
    });
  });

  test("docker:/podman:/kubernetes: are workloads, engine named", () => {
    expect(route("docker:web", indexes())).toEqual({
      kind: "workload",
      name: "web",
      engine: "docker",
    });
    expect(route("kubernetes:web", indexes())).toEqual({
      kind: "workload",
      name: "web",
      engine: "kubernetes",
    });
  });

  test("an engine word attach does not know is not a qualifier", () => {
    // `foo:web` is a name (rule 6), never a silent engine.
    expect(route("foo:web", indexes())).toEqual({ kind: "workload", name: "foo:web" });
  });
});

describe("rule 4: an exact NAME in this laptop's indexes", () => {
  test("a kept workload", () => {
    expect(route("web", indexes({ workloads: [{ name: "web", engine: "docker" }] }))).toEqual({
      kind: "workload",
      name: "web",
    });
  });

  test("a paired computer", () => {
    expect(route("api", indexes({ computers: ["api"] }))).toEqual({
      kind: "computer",
      name: "api",
    });
  });

  test("both: refuse, printing the two qualified commands — never guess", () => {
    const got = route(
      "api",
      indexes({ computers: ["api"], workloads: [{ name: "api", engine: "docker" }] }),
    );
    expect(got.kind).toBe("error");
    if (got.kind !== "error") return;
    expect(got.message).toContain("tentacle attach docker:api");
    expect(got.message).toContain("tentacle attach daemon:api");
  });
});

describe("rule 5: a session id (>=4 hex) that fits exactly one live session", () => {
  const two = indexes({
    daemons: [daemon()],
    sessions: [
      session(),
      session({ id: "a1b2ffff00000000", opener: { kind: "pod", name: "web" }, engine: "docker" }),
    ],
    shorts: new Map([
      ["a1b2c3d4e5f6a7b8", "a1b2c3"],
      ["a1b2ffff00000000", "a1b2ff"],
    ]),
  });

  test("one match on a local daemon: that daemon, resuming the FULL id", () => {
    expect(route("a1b2c3", two)).toEqual({
      kind: "url",
      url: "ws://127.0.0.1:7321",
      id: "a1b2c3d4e5f6a7b8",
    });
  });

  test("one match in a workload: the workload, with --resume", () => {
    expect(route("a1b2ffff", two)).toEqual({
      kind: "workload",
      name: "web",
      engine: "docker",
      id: "a1b2ffff00000000",
    });
  });

  test("several: 'give more characters', with the short ids", () => {
    const got = route("a1b2", two);
    expect(got.kind).toBe("error");
    if (got.kind !== "error") return;
    expect(got.message).toContain("2 sessions");
    expect(got.message).toContain("give more characters");
  });

  test("a session open in another terminal is REFUSED, never taken over (one writer class)", () => {
    const got = route(
      "cccc",
      indexes({ sessions: [session({ id: "cccc1111", opener: { kind: "window" } })] }),
    );
    expect(got.kind).toBe("error");
    if (got.kind !== "error") return;
    // The hint must name a command THIS TUI has (`/remote-control` hands the
    // session to a daemon); `/detach` is feat/tui-detach's, not merged here.
    expect(got.message).toContain("/remote-control");
    expect(got.message).not.toContain("/detach");
    expect(got.message).toContain("tentacle attach cccc1111");
  });

  test("a match on a PAIRED daemon is that computer", () => {
    expect(
      route(
        "dddd",
        indexes({
          computers: ["api"],
          sessions: [
            session({ id: "dddd2222", opener: { kind: "daemon", cwd: "/x", name: "api" } }),
          ],
        }),
      ),
    ).toEqual({ kind: "computer", name: "api", id: "dddd2222" });
  });

  test("an id that matches nothing falls back to rule 6, not an error", () => {
    expect(route("beef", indexes())).toEqual({ kind: "workload", name: "beef" });
  });
});

describe("rule 6: anything else is a workload on the default engine", () => {
  test("a user's own pod keeps working", () => {
    expect(route("mypod", indexes())).toEqual({ kind: "workload", name: "mypod" });
  });

  test("a workload takes --engine/-n/-c, and no token flag", () => {
    expect(route("mypod", indexes(), new Map([["namespace", "dev"]]))).toEqual({
      kind: "workload",
      name: "mypod",
    });
    const got = route("mypod", indexes(), new Map([["token", "T"]]));
    expect(got.kind).toBe("error");
    if (got.kind !== "error") return;
    expect(got.message).toContain("--token");
  });
});

describe("names before ids (D4): an id-shaped NAME is never shadowed", () => {
  test("a kept workload called 'cafe' wins over a session id starting with cafe", () => {
    const idx = indexes({
      workloads: [{ name: "cafe", engine: "docker" }],
      sessions: [session({ id: "cafe1234", opener: { kind: "window" } })],
    });
    expect(route("cafe", idx)).toEqual({ kind: "workload", name: "cafe" });
  });
});

describe("D1/D2: `connect`'s arguments, carried to the verb that owns them", () => {
  test("no pairing flag: `attach`, arguments untouched", () => {
    expect(connectAliasArgs(["app"])).toEqual(["attach", "app"]);
    expect(connectAliasArgs([])).toEqual(["attach"]);
    expect(connectAliasArgs(["ws://h:1", "--resume"])).toEqual(["attach", "ws://h:1", "--resume"]);
  });

  test("`--pair <line>`: `pair` with the line as its POSITIONAL", () => {
    // Mutation: leaving `--pair` in the argv → `pair --pair x`, which is not a
    // `pair` flag (and would print a code instead of pairing).
    expect(connectAliasArgs(["--pair", "tentacle://pair?x"])).toEqual([
      "pair",
      "tentacle://pair?x",
    ]);
    expect(connectAliasArgs(["--pair=tentacle://pair?x"])).toEqual(["pair", "tentacle://pair?x"]);
    // No line: `pair` alone, never a dangling flag.
    expect(connectAliasArgs(["--pair"])).toEqual(["pair"]);
  });

  test("`--forget <name>` keeps its word: `pair` takes it too", () => {
    expect(connectAliasArgs(["--forget", "app"])).toEqual(["pair", "--forget", "app"]);
    expect(connectAliasArgs(["--forget=app"])).toEqual(["pair", "--forget=app"]);
  });
});
