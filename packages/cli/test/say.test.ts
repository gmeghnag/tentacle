// docs/feat/cli-voice.md — the ONE voice outside the chat (D1–D3, D5).
import { describe, expect, test } from "bun:test";
import { SAY_CODES, createVoice, msg, splitWhat, toJson, whyOf, withSubject } from "../src/say.ts";

const plain = createVoice({ colour: false });
const tty = createVoice({ colour: true });
// biome-ignore lint/suspicious/noControlCharactersInRegex: asserting its absence is the point
const ESC = /\x1b/;
const DIM = (s: string) => `\x1b[2m${s}\x1b[22m`;

describe("say — text, no colour", () => {
  test("error: word, ⎿ why with errno, dim usage, dim next — no blank line before", () => {
    const out = plain.error("usage.invalid", {
      what: "Couldn't load the config",
      why: "file already exists",
      errno: "EEXIST",
      usage: "tentacle ps",
      next: "tentacle doctor",
      exit: 2,
    });
    expect(out).toBe(
      "Error · Couldn't load the config\n  ⎿ file already exists (EEXIST)\nusage: tentacle ps\ntentacle doctor\n",
    );
    expect(ESC.test(out)).toBe(false);
  });

  test("warning: word + ⎿ why", () => {
    expect(
      plain.warning("usage.invalid", { what: "TLS verification is off", why: "not verified" }),
    ).toBe("Warning · TLS verification is off\n  ⎿ not verified\n");
  });

  test("info / progress / command are the bare text", () => {
    expect(plain.info("usage.invalid", "Session on the daemon")).toBe("Session on the daemon\n");
    expect(plain.progress("usage.invalid", "Saving session abcd1234…")).toBe(
      "Saving session abcd1234…\n",
    );
    expect(plain.command("usage.invalid", "tentacle attach x")).toBe("tentacle attach x\n");
  });

  test("empty why / usage / next print no line", () => {
    expect(plain.error("usage.invalid", { what: "x", why: "", usage: "", next: "", exit: 2 })).toBe(
      "Error · x\n",
    );
    expect(plain.warning("usage.invalid", { what: "y" })).toBe("Warning · y\n");
  });

  test("multi-line why: ⎿ on the first line, the others indented by 4, errno at the end", () => {
    const out = plain.error("usage.invalid", {
      what: "Couldn't start the local agent",
      why: "worker spawn: boom\n  Check Bun\n\nDetails: ~/log",
      errno: "ENOENT",
      exit: 1,
    });
    expect(out).toBe(
      "Error · Couldn't start the local agent\n  ⎿ worker spawn: boom\n    Check Bun\n    Details: ~/log (ENOENT)\n",
    );
  });

  test("render concatenates messages in order", () => {
    const out = plain.render([
      msg.info("usage.invalid", "Detached · the session runs in the daemon"),
      msg.command("usage.invalid", "tentacle attach u-1"),
    ]);
    expect(out).toBe("Detached · the session runs in the daemon\ntentacle attach u-1\n");
    expect(plain.render(msg.info("usage.invalid", "one"))).toBe("one\n");
  });

  test("log: HH:MM:SS event k=v, no colour even on a tty", () => {
    const at = new Date(2026, 11, 9, 7, 5, 3);
    const line = tty.log("usage.invalid", "session.open", { id: "abcd1234", n: 2 }, at);
    expect(line).toBe("07:05:03 session.open id=abcd1234 n=2\n");
  });

  test('log: a value with a space, = or ", or an empty one, is quoted (OD2)', () => {
    const at = new Date(2026, 11, 9, 7, 5, 3);
    const line = plain.log(
      "daemon.log",
      "turn-error",
      { why: "could not connect", title: "", a: "b=c", q: 'say "hi"', id: "abcd1234" },
      at,
    );
    expect(line).toBe(
      '07:05:03 turn-error why="could not connect" title="" a="b=c" q="say \\"hi\\"" id=abcd1234\n',
    );
    // A newline is a space (one event, one line), so the value is quoted; no fields, no trailing space.
    expect(plain.log("daemon.log", "x", { why: "two\nlines" }, at)).toBe(
      '07:05:03 x why="two lines"\n',
    );
    expect(plain.log("daemon.log", "listening", {}, at)).toBe("07:05:03 listening\n");
  });
});

describe("say — colour", () => {
  test("Error bold red, usage and next dim, the rest plain", () => {
    const out = tty.error("usage.invalid", {
      what: "boom",
      why: "w",
      usage: "u",
      next: "n",
      exit: 2,
    });
    expect(out).toBe(`\x1b[1;31mError\x1b[22;39m · boom\n  ⎿ w\n${DIM("usage: u")}\n${DIM("n")}\n`);
  });

  test("Warning bold yellow; info / progress / command dim", () => {
    expect(tty.warning("usage.invalid", { what: "w" })).toBe("\x1b[1;33mWarning\x1b[22;39m · w\n");
    expect(tty.info("usage.invalid", "i")).toBe(`${DIM("i")}\n`);
    expect(tty.progress("usage.invalid", "p…")).toBe(`${DIM("p…")}\n`);
    expect(tty.command("usage.invalid", "c")).toBe(`${DIM("c")}\n`);
  });
});

describe("say — D5 field hygiene", () => {
  test("a hostile what cannot inject SGR nor forge a second Error line", () => {
    const out = plain.error("usage.invalid", { what: "a\x1b[31mb\nError · x\r", exit: 1 });
    expect(out).toBe("Error · a[31mb Error · x\n");
    expect(ESC.test(out)).toBe(false);
    expect(out.split("\n").filter((l) => l.startsWith("Error ·"))).toHaveLength(1);
  });

  test("controls are stripped in every field; only why keeps its newline; C1 too", () => {
    const out = plain.render([
      msg.warning("usage.invalid", { what: "w\x07", why: "a\x1b]0;t\x07\nb\x9b2J", next: "n\nm" }),
      msg.info("usage.invalid", "i\x1bc\nj"),
      msg.command("usage.invalid", "tentacle\x00 attach\nx"),
    ]);
    expect(out).toBe("Warning · w\n  ⎿ a]0;t\n    b2J\nn m\nic j\ntentacle attach x\n");
    // biome-ignore lint/suspicious/noControlCharactersInRegex: asserting their absence is the point
    expect(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/.test(out)).toBe(false);
  });

  test("with colour, the only escapes are the renderer's own", () => {
    const out = tty.info("usage.invalid", "x\x1b[2Jy");
    expect(out).toBe(`${DIM("x[2Jy")}\n`);
  });
});

describe("whyOf", () => {
  test("an errno error: the prefix is stripped and returned as errno", () => {
    const e = Object.assign(new Error("EEXIST: file already exists, mkdir '~/.config/tentacle'"), {
      code: "EEXIST",
    });
    expect(whyOf(e)).toEqual({
      why: "file already exists, mkdir '~/.config/tentacle'",
      errno: "EEXIST",
    });
  });

  test("an errno code the message does not start with: message kept, errno still given", () => {
    const e = Object.assign(new Error("no such file"), { code: "ENOENT" });
    expect(whyOf(e)).toEqual({ why: "no such file", errno: "ENOENT" });
  });

  test("a plain string, a plain error, a non-errno code", () => {
    expect(whyOf("boom")).toEqual({ why: "boom" });
    expect(whyOf(new Error("bad"))).toEqual({ why: "bad" });
    expect(whyOf(Object.assign(new Error("x"), { code: "ERR_THING" }))).toEqual({ why: "x" });
  });
});

describe("SAY_CODES", () => {
  test("unique, <area>.<snake_case>", () => {
    expect(new Set(SAY_CODES).size).toBe(SAY_CODES.length);
    for (const code of SAY_CODES) expect(code).toMatch(/^[a-z]+(\.[a-z_]+)+$/);
  });

  test("pinned: a rename or removal is a visible edit here (the JSON form makes them stable)", () => {
    // biome-ignore format: one code per row reads as the registry it is
    expect([...SAY_CODES]).toEqual([
      "usage.invalid", "detach.daemon", "detach.workload", "run.kept", "session.not_saved",
      "local.worker_failed", "mcp.connect_failed", "resume.invalid_id", "resume.not_found",
      "resume.failed", "resume.unreadable", "resume.other_project", "resume.skipped",
      "resume.none_saved", "resume.short_ref", "resume.ambiguous", "resume.no_match",
      "resume.resuming", "resume.hosted", "resume.no_picker", "resume.picker_failed",
      "session.saving", "resume.hosted_failed", "attach.peer_error", "attach.tls_unverified",
      "attach.way_back", "attach.queued", "config.read_failed", "attach.key_store", "pair.compare",
      "launch.path_failed", "attach.failed", "attach.refused", "attach.ambiguous",
      "attach.elsewhere", "attach.closing", "pair.paste", "pair.failed", "pair.forget_failed",
      "config.load_failed", "config.profile_failed", "config.diagnostic", "usage.model_alias",
      "usage.network_kubernetes", "usage.image_missing", "model.unknown", "daemon.start_failed",
      "run.mount_refused", "run.mount", "run.not_confirmed", "run.not_recorded", "remote.phase",
      "remote.on_daemon", "resume.way_back", "mcp.tool_name", "output.unknown_format", "cli.text",
      "config.unknown_key",
      "explain.not_found",
      "config.bad_key",
      "config.secret_on_argv",
      "config.unreadable",
      "config.not_a_file",
      "config.write_failed",
      "config.plan_refused",
      "config.no_stdin",
      "config.needs_object",
      "config.bad_value",
      "config.not_set",
      "confirm.needs_yes",
      "confirm.declined",
      "config.changed_meanwhile",
      "config.world_readable",
      "config.no_file",
      "config.no_settings",
      "config.no_profile",
      "config.not_object",
      "config.ignored_key",
      "config.migrate_refused",
      "rm.not_found",
      "rm.ambiguous",
      "rm.unreachable",
      "rm.in_use",
      "rm.stop_failed",
      "rm.index_not_dropped",
      "rm.failed",
      "rm.not_kept",
      "devices.registry_unreadable",
      "devices.not_found",
      "devices.ambiguous",
      "devices.write_failed",
      "devices.disconnect_failed",
      "pair.refused",
      "pair.identity_unreadable",
      "pair.name_ignored",
      "pair.bad_address",
      "pair.window_failed",
      "pair.offline",
      "pair.expired",
      "pair.no_terminal",
      "pair.daemon_not_told",
      "update.source_build",
      "update.not_writable",
      "update.failed",
      "update.helper_skipped",
      "update.helper_replaced",
      "voice.helper_missing",
      "desktop.helper_missing",
      "desktop.setup_unconfirmed",
      "package.bad_source",
      "package.git_failed",
      "package.invalid",
      "package.installed",
      "package.disabled",
      "package.failed",
      "package.not_found",
      "package.not_git",
      "package.now_invalid",
      "package.none",
      "hooks.none",
      "hooks.not_found",
      "logs.bad_id",
      "logs.no_session",
      "logs.run_refused",
      "logs.needs_id",
      "logs.file_only",
      "logs.file",
      "logs.older_segments",
      "logs.segment",
      "logs.following",
      "logs.turn_running",
      "logs.unreachable",
      "logs.refused",
      "logs.no_engine",
      "logs.unsupported_update",
      "logs.daemon_newer",
      "logs.closed",
      "logs.overflow",
      "logs.evicted",
      "daemon.log",
      "relay.log",
      "pod.log",
      "daemon.local_session",
      "daemon.no_session",
      "run.phase",
      "run.daemon_stopped",
      "run.stays_up",
      "attach.moved",
      "run.failed",
      "attach.not_listed",
      "engine.setup_failed",
      "run.detach_failed",
      "run.relay_slow",
      "attach.waiting",
      "attach.session_ended",
      "run.not_removed",
      "run.removed",
      "daemon.stop_failed",
      "daemon.none",
      "attach.deprecated",
      "turn.failed",
      "run.usage",
      "logs.no_usage",
    ]);
  });
});

describe("say — JSON (docs/feat/cli-voice-json.md D2)", () => {
  const json = createVoice({ colour: true, format: "json" });
  const parse = (line: string): Record<string, unknown> => JSON.parse(line.trimEnd());
  // biome-ignore lint/suspicious/noControlCharactersInRegex: asserting their absence is the point
  const CTRL = /[\x00-\x1f\x7f-\x9f]/;

  test("error: keys in order, usage absent, exit set", () => {
    const line = json.error("usage.invalid", {
      what: "Couldn't load",
      why: "a\nb",
      errno: "EEXIST",
      usage: "tentacle ps",
      next: "tentacle doctor",
      exit: 2,
    });
    expect(line.endsWith("\n")).toBe(true);
    expect(line.trimEnd().split("\n")).toHaveLength(1);
    expect(Object.keys(parse(line))).toEqual([
      "level",
      "code",
      "what",
      "why",
      "errno",
      "next",
      "exit",
    ]);
    expect(parse(line)).toEqual({
      level: "error",
      code: "usage.invalid",
      what: "Couldn't load",
      why: "a\nb",
      errno: "EEXIST",
      next: "tentacle doctor",
      exit: 2,
    });
  });

  test("errno only when present; null for the missing", () => {
    const o = parse(json.error("usage.invalid", { what: "x", exit: 1 }));
    expect("errno" in o).toBe(false);
    expect(o).toEqual({
      level: "error",
      code: "usage.invalid",
      what: "x",
      why: null,
      next: null,
      exit: 1,
    });
  });

  test("warning, info, progress, command: exit null; a command's command is `next`", () => {
    expect(parse(json.warning("config.diagnostic", { what: "w", why: "y" }))).toEqual({
      level: "warning",
      code: "config.diagnostic",
      what: "w",
      why: "y",
      next: null,
      exit: null,
    });
    expect(parse(json.info("pair.paste", "hello"))).toEqual({
      level: "info",
      code: "pair.paste",
      what: "hello",
      why: null,
      next: null,
      exit: null,
    });
    expect(parse(json.progress("remote.phase", "working")).level).toBe("progress");
    expect(parse(json.command("run.kept", "tentacle rm x"))).toEqual({
      level: "command",
      code: "run.kept",
      what: null,
      why: null,
      next: "tentacle rm x",
      exit: null,
    });
  });

  test("log adds at (UTC ISO) and fields after exit", () => {
    const o = parse(
      json.log(
        "daemon.start_failed",
        "started",
        { n: 3, k: "v" },
        new Date(Date.UTC(2026, 0, 2, 3, 4, 5)),
      ),
    );
    expect(Object.keys(o)).toEqual([
      "level",
      "code",
      "what",
      "why",
      "next",
      "exit",
      "at",
      "fields",
    ]);
    expect(o.at).toBe("2026-01-02T03:04:05.000Z");
    expect(o.fields).toEqual({ n: 3, k: "v" });
  });

  test("C0 and C1 controls never reach the line (one line, no escape)", () => {
    const line = json.error("usage.invalid", {
      what: "a\x1b[31mb\x85c\x9bd",
      why: "x\x07y\x90z\nsecond\u0085line",
      errno: "E\x1bX",
      next: "n\x9fn",
      exit: 1,
    });
    expect(line.trimEnd().split("\n")).toHaveLength(1);
    expect(CTRL.test(line.replace(/\n$/, ""))).toBe(false);
    expect(ESC.test(line)).toBe(false);
    expect(parse(line).what).toBe("a[31mbcd");
  });

  test("ignores colour", () => {
    const a = createVoice({ colour: true, format: "json" }).info("pair.paste", "x");
    const b = createVoice({ colour: false, format: "json" }).info("pair.paste", "x");
    expect(a).toBe(b);
  });

  test("toJson is exported and text stays the default", () => {
    expect(toJson(msg.info("pair.paste", "t")).what).toBe("t");
    expect(plain.info("pair.paste", "t")).toBe("t\n");
  });
});

describe("withSubject / splitWhat", () => {
  test("a line naming its subject keeps it (capital first); else the subject leads", () => {
    expect(withSubject("Skills", "skipped skill at x: no description")).toBe(
      "Skipped skill at x: no description",
    );
    expect(withSubject("Hooks", "bad wiring in y")).toBe("Hooks · bad wiring in y");
    // A key path keeps its case.
    expect(withSubject("Agents", "subagents.types.r: no sub-agent type")).toBe(
      "subagents.types.r: no sub-agent type",
    );
  });

  test("the first line is the what (its closing colon dropped), the rest the why", () => {
    expect(splitWhat("one line")).toEqual({ what: "one line" });
    expect(splitWhat("x names 2:\n  a\n  b")).toEqual({ what: "x names 2", why: "  a\n  b" });
  });
});
