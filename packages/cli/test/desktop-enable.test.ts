/**
 * docs/fix/desktop-setup-enable.md: the desktop tools are OFF until
 * `tools.enabled` names them, so a successful `desktop setup` OFFERS to turn them
 * on (writing through the config editor), and `status` says whether they are on.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseConfigText } from "@tentacle/config";
import { DESKTOP_HELPER_PROTOCOL } from "@tentacle/tools";
import { type DesktopCmdDeps, type ProbeReport, desktopCommand } from "../src/desktop-cmd.ts";
import { createVoice } from "../src/say.ts";

const HELPER = resolve("/opt/bin/tentacle-desktop");
const OK: ProbeReport = {
  kind: "probe",
  probe: {
    protocol: DESKTOP_HELPER_PROTOCOL,
    os: "darwin",
    state: "ok",
    grants: { screenRecording: true, accessibility: true },
    controls: { hotkey: true, inputTap: true },
  } as never,
};
const NO_GRANT: ProbeReport = {
  kind: "probe",
  probe: {
    protocol: DESKTOP_HELPER_PROTOCOL,
    os: "darwin",
    state: "no_permission",
    grants: { screenRecording: false, accessibility: false },
  } as never,
};

const jsonc = (text: string): unknown => {
  const parsed = parseConfigText(text);
  return parsed.ok ? parsed.value : undefined;
};

const COMMENTED = `{
  // my provider
  "model": { "model": "x" }, // keep me
  "profiles": { "gab": { "tools": { "enabled": { "shell": true } } } }
}
`;

function setup(over: Partial<DesktopCmdDeps> = {}, text: string | undefined = COMMENTED) {
  const dir = mkdtempSync(join(tmpdir(), "desktop-enable-"));
  const configPath = join(dir, "config.jsonc");
  if (text !== undefined) writeFileSync(configPath, text);
  const out: string[] = [];
  const err: string[] = [];
  const questions: string[] = [];
  const d: DesktopCmdDeps = {
    configDir: dir,
    execPath: "/opt/bin/tentacle",
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    say: createVoice({ colour: false }),
    runHelper: async () => 0,
    probe: async () => OK,
    exists: (p) => p === HELPER,
    platform: "darwin",
    cwd: "/work",
    configPath,
    ...over,
  };
  return { d, out, err, questions, configPath, read: () => readFileSync(configPath, "utf8") };
}
const answer = (text: string | Error, asked: string[]) => async (q: string) => {
  asked.push(q);
  if (text instanceof Error) throw text;
  return text;
};

describe("desktop setup offers the tools", () => {
  test("yes: writes tools.enabled.desktop, keeps comments, says what and how to pick it up", async () => {
    const t = setup();
    t.d = { ...t.d, ask: answer("y", t.questions) };
    expect(await desktopCommand(["setup"], t.d)).toBe(0);
    expect(t.questions).toEqual(["Turn on the desktop tools? [y/N] "]);
    const text = t.read();
    expect(text).toContain("// my provider");
    expect(text).toContain("// keep me");
    expect(text).toMatch(/"desktop":\s*true/);
    // top level, not under the profile
    expect(JSON.stringify(jsonc(text))).toContain('"tools":{"enabled":{"desktop":true}}');
    const printed = t.out.join("");
    expect(printed).toContain("tools.enabled.desktop");
    expect(printed).toContain("restarted `tentacle daemon`");
  });

  for (const [label, reply] of [
    ["no", "n"],
    ["empty", ""],
    ["EOF (ask throws)", new Error("eof")],
  ] as const) {
    test(`${label}: writes nothing, prints the one command`, async () => {
      const t = setup();
      t.d = { ...t.d, ask: answer(reply, t.questions) };
      expect(await desktopCommand(["setup"], t.d)).toBe(0);
      expect(t.read()).toBe(COMMENTED);
      expect(t.out.join("")).toContain("tentacle config set tools.enabled.desktop true");
    });
  }

  test("--yes answers yes without asking", async () => {
    const t = setup({ yes: true });
    expect(await desktopCommand(["setup"], t.d)).toBe(0);
    expect(t.read()).toMatch(/"desktop":\s*true/);
  });

  test("no terminal (no ask): never writes, prints the command", async () => {
    const t = setup();
    expect(await desktopCommand(["setup"], t.d)).toBe(0);
    expect(t.read()).toBe(COMMENTED);
    expect(t.out.join("")).toContain("tentacle config set tools.enabled.desktop true");
  });

  test("already enabled (effective): no question, no write", async () => {
    const t = setup({ toolsEnabled: { desktop: true } });
    t.d = { ...t.d, ask: answer("y", t.questions) };
    expect(await desktopCommand(["setup"], t.d)).toBe(0);
    expect(t.questions).toEqual([]);
    expect(t.read()).toBe(COMMENTED);
  });

  test("the already-set-up path asks too (tools still off)", async () => {
    const t = setup();
    t.d = { ...t.d, ask: answer("yes", t.questions) };
    expect(await desktopCommand(["setup"], t.d)).toBe(0);
    expect(t.out.join("")).toContain("already set up");
    expect(t.questions.length).toBe(1);
    expect(t.read()).toMatch(/"desktop":\s*true/);
  });

  test("a setup that did not succeed asks nothing", async () => {
    const t = setup({ probe: async () => NO_GRANT });
    t.d = { ...t.d, ask: answer("y", t.questions), setupTimeoutMs: 0, sleep: async () => {} };
    expect(await desktopCommand(["setup"], t.d)).toBe(1);
    expect(t.questions).toEqual([]);
    expect(t.read()).toBe(COMMENTED);
  });

  test("Windows: the offer follows the guide", async () => {
    const t = setup({
      platform: "win32",
      exists: (p) => p === resolve("/opt/bin/tentacle-desktop.exe"),
      probe: async () =>
        ({
          kind: "probe",
          probe: { ...(OK as never as { probe: object }).probe, os: "win32", grants: undefined },
        }) as never,
      yes: true,
    });
    // already usable → "already set up" path on Windows too
    expect(await desktopCommand(["setup"], t.d)).toBe(0);
    expect(t.read()).toMatch(/"desktop":\s*true/);
  });

  test("profile whose own map names desktop: the edit goes THERE (a top-level true would be shadowed)", async () => {
    const text = `{ "profiles": { "gab": { "tools": { "enabled": { "desktop": false } } } } }\n`;
    const t = setup({ profile: "gab", yes: true }, text);
    expect(await desktopCommand(["setup"], t.d)).toBe(0);
    const parsed = jsonc(t.read()) as {
      tools?: unknown;
      profiles: { gab: { tools: { enabled: { desktop: boolean } } } };
    };
    expect(parsed.profiles.gab.tools.enabled.desktop).toBe(true);
    expect(parsed.tools).toBeUndefined();
  });

  test("a profile without its own desktop key: top level, and the later command has no --profile", async () => {
    const t = setup({ profile: "gab", yes: true });
    expect(await desktopCommand(["setup"], t.d)).toBe(0);
    const parsed = jsonc(t.read()) as { tools: { enabled: { desktop: boolean } } };
    expect(parsed.tools.enabled.desktop).toBe(true);
  });

  test("no config file yet: it is created", async () => {
    const t = setup({ yes: true }, undefined);
    expect(await desktopCommand(["setup"], t.d)).toBe(0);
    expect(t.read()).toMatch(/"desktop":\s*true/);
  });

  test("a config the editor refuses: nothing written, the command is shown, exit stays 0", async () => {
    const t = setup({ yes: true }, "{ not json");
    expect(await desktopCommand(["setup"], t.d)).toBe(0);
    expect(t.read()).toBe("{ not json");
    expect(t.err.join("")).toContain("tentacle config set tools.enabled.desktop true");
  });
});

describe("desktop status says whether the tools are on", () => {
  test("off: the line and the next command", async () => {
    const t = setup();
    expect(await desktopCommand(["status"], t.d)).toBe(0);
    expect(t.out.join("")).toContain(
      "desktop tools: off — turn them on with: tentacle config set tools.enabled.desktop true",
    );
  });
  test("on", async () => {
    const t = setup({ toolsEnabled: { desktop: true } });
    expect(await desktopCommand(["status"], t.d)).toBe(0);
    expect(t.out.join("")).toContain("desktop tools: on");
    expect(t.out.join("")).not.toContain("desktop tools: off");
  });
  test("status writes nothing and asks nothing", async () => {
    const t = setup();
    t.d = { ...t.d, ask: answer("y", t.questions) };
    await desktopCommand(["status"], t.d);
    expect(t.questions).toEqual([]);
    expect(t.read()).toBe(COMMENTED);
  });
});
