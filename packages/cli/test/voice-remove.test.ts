import { describe, expect, test } from "bun:test";
import { VOICE_DEFAULTS } from "@tentacle/tui";
import { createVoice } from "../src/say.ts";
import { type VoiceCmdDeps, voiceCommand } from "../src/voice-cmd.ts";

/** `tentacle voice remove` (docs/feat/tentacle-doctor.md): only the models dir, confirmed. */
const dir = "/m/models";

function setup(
  over: Partial<VoiceCmdDeps> = {},
  exists: (p: string) => boolean = (p) => p === dir || p === "/h",
) {
  const out: string[] = [];
  const err: string[] = [];
  const removed: string[] = [];
  const args: VoiceCmdDeps = {
    configDir: "/c",
    execPath: "/bin/tentacle",
    config: { ...VOICE_DEFAULTS, helperPath: "/h", modelsDir: dir },
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    say: createVoice({ colour: false }),
    runHelper: async () => 0,
    capture: async () => null,
    removePath: (p) => {
      removed.push(p);
    },
    exists,
    platform: "darwin",
    ...over,
  };
  return { out, err, removed, args };
}

describe("voice remove", () => {
  test("--yes deletes the models dir and names the by-hand steps", async () => {
    const s = setup();
    expect(await voiceCommand(["remove", "--yes"], s.args)).toBe(0);
    expect(s.removed).toEqual([dir]);
    expect(s.out.join("")).toContain("Microphone");
    expect(s.out.join("")).toContain("config unset voice.enabled");
  });

  test("no terminal and no --yes: refused, dir kept", async () => {
    const s = setup();
    expect(await voiceCommand(["remove"], s.args)).toBe(2);
    expect(s.removed).toEqual([]);
    expect(s.err.join("")).toContain("needs a terminal");
  });

  test("ask n keeps; ask y deletes", async () => {
    const n = setup({ ask: async () => "n" });
    expect(await voiceCommand(["remove"], n.args)).toBe(130);
    expect(n.removed).toEqual([]);
    const y = setup({ ask: async () => "y" });
    expect(await voiceCommand(["remove"], y.args)).toBe(0);
    expect(y.removed).toEqual([dir]);
  });

  test("no models dir: nothing to remove, no prompt", async () => {
    const s = setup(
      {
        ask: async () => {
          throw new Error("asked");
        },
      },
      () => false,
    );
    expect(await voiceCommand(["remove"], s.args)).toBe(0);
    expect(s.removed).toEqual([]);
    expect(s.out.join("")).toContain("nothing tentacle installed");
  });
});
