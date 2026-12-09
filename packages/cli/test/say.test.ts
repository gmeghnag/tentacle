// docs/feat/cli-voice.md — the ONE voice outside the chat (D1–D3, D5).
import { describe, expect, test } from "bun:test";
import { SAY_CODES, createVoice, msg, splitWhat, whyOf, withSubject } from "../src/say.ts";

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
      exit: 1,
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
});

describe("say — colour", () => {
  test("Error bold red, usage and next dim, the rest plain", () => {
    const out = tty.error("usage.invalid", {
      what: "boom",
      why: "w",
      usage: "u",
      next: "n",
      exit: 1,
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
      "remote.on_daemon", "resume.way_back", "mcp.tool_name",
    ]);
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
