import { describe, expect, test } from "bun:test";
import { DESKTOP_HELPER_PROTOCOL } from "@tentacle/tools";
import type { ProbeReport } from "../src/desktop-cmd.ts";
import {
  type StatusRow,
  browserRow,
  desktopRow,
  nextLine,
  parseVoiceStatus,
  rowExit,
  runRemove,
  statusExit,
  statusTable,
  voiceRow,
} from "../src/setup-status-view.ts";

const probe = (over: Record<string, unknown> = {}): ProbeReport => ({
  kind: "probe",
  probe: {
    protocol: DESKTOP_HELPER_PROTOCOL,
    os: "darwin",
    state: "ok",
    grants: { screenRecording: true, accessibility: true },
    controls: { hotkey: true, inputTap: true },
    ...over,
  } as never,
});
const d = (report: ProbeReport, platform = "darwin") =>
  desktopRow({ kind: "probed", platform, report });
const brief = (r: StatusRow) => [r.health, r.state, r.next];

describe("desktopRow", () => {
  test("rows", () => {
    expect(brief(desktopRow({ kind: "unsupported" }))).toEqual([
      "unsupported",
      "not supported on this OS",
      undefined,
    ]);
    expect(brief(desktopRow({ kind: "absent", platform: "darwin" }))).toEqual([
      "absent",
      "not installed",
      "curl -fsSL tentacle.so/install | sh",
    ]);
    expect(desktopRow({ kind: "absent", platform: "win32" }).next).toContain("install.ps1");
    expect(brief(d({ kind: "timeout" }))).toEqual([
      "broken",
      "broken: helper did not answer",
      "curl -fsSL tentacle.so/install | sh",
    ]);
    expect(d({ kind: "error", code: "x", message: "m" }).state).toBe("broken: helper error");
    expect(d(probe({ protocol: DESKTOP_HELPER_PROTOCOL + 1 })).state).toBe(
      "broken: version mismatch",
    );
    expect(
      brief(
        d(
          probe({
            state: "no_permission",
            grants: { screenRecording: true, accessibility: false },
          }),
        ),
      ),
    ).toEqual(["missing", "missing: Accessibility", "tentacle desktop setup"]);
    expect(
      d(probe({ state: "no_permission", grants: { screenRecording: false, accessibility: false } }))
        .state,
    ).toBe("missing: Screen Recording, Accessibility");
    expect(brief(d(probe({ state: "locked" })))[0]).toBe("missing");
    expect(d(probe({ state: "no_desktop" })).state).toBe("missing: desktop session");
    expect(brief(d(probe()))).toEqual(["ready", "ready", undefined]);
    // fix/desktop-input-monitoring OD3: read-only is not «ready»; no setup step
    // for a cause `setup` cannot fix.
    const off = d(probe({ controls: { hotkey: false, inputTap: true } }));
    expect(off.health).toBe("missing");
    expect(off.state).toBe("missing: kill switch unavailable (hotkey)");
    expect(off.next).toBeUndefined();
    expect(rowExit(off)).toBe(1);
    // Input Monitoring denied: the one cause `setup` fixes.
    const im = d(
      probe({
        grants: { screenRecording: true, accessibility: true, inputMonitoring: false },
        controls: { hotkey: true, inputTap: false },
      }),
    );
    expect(brief(im)).toEqual(["missing", "missing: Input Monitoring", "tentacle desktop setup"]);
  });
});

describe("voice", () => {
  const run = (stdout: string, code = 0) => ({ code, stdout });
  const f = (r: ReturnType<typeof run> | null, enabled = true) =>
    voiceRow({ kind: "helper", enabled, run: r });
  test("parseVoiceStatus on the helper's literal lines", () => {
    const base = "engine: apple\nsupported locales: 3\n";
    expect(parseVoiceStatus(`${base}microphone: granted\nmodels dir: /x\n`)).toEqual({
      recogniser: true,
      mic: "granted",
    });
    expect(
      parseVoiceStatus(
        `${base}microphone: DENIED (System Settings > Privacy & Security > Microphone)\n`,
      )?.mic,
    ).toBe("denied");
    expect(parseVoiceStatus(`${base}microphone: restricted\n`)?.mic).toBe("restricted");
    expect(
      parseVoiceStatus(`${base}microphone: not asked yet (the first Ctrl+R asks)\n`)?.mic,
    ).toBe("not_asked");
    expect(
      parseVoiceStatus("engine: apple\nspeech recogniser: NOT available on this Mac\n")?.recogniser,
    ).toBe(false);
    expect(parseVoiceStatus("garbage")).toBeNull();
    expect(parseVoiceStatus("microphone: wat\n")).toBeNull();
  });
  test("rows", () => {
    expect(voiceRow({ kind: "unsupported" }).health).toBe("unsupported");
    expect(brief(voiceRow({ kind: "absent" }))[1]).toBe("not installed");
    expect(brief(f(run("x"), false))).toEqual([
      "absent",
      "off",
      "tentacle config set voice.enabled true",
    ]);
    expect(f(run("speech recogniser: NOT available on this Mac\n", 1)).state).toBe(
      "broken: no speech recogniser on this Mac",
    );
    expect(f(null).state).toBe("broken: voice helper status unreadable");
    expect(f(run("garbage")).health).toBe("broken");
    expect(brief(f(run("microphone: DENIED (x)\n")))).toEqual([
      "missing",
      "missing: Microphone",
      expect.stringContaining("Microphone"),
    ]);
    expect(f(run("microphone: not asked yet (x)\n")).state).toBe(
      "ready (microphone asked on first Ctrl+R)",
    );
    expect(brief(f(run("microphone: granted\n")))).toEqual(["ready", "ready", undefined]);
  });
});

describe("browserRow", () => {
  test("rows", () => {
    expect(browserRow({ host: "unsupported", linked: false }).health).toBe("unsupported");
    expect(brief(browserRow({ host: "no_browser", linked: false }))).toEqual([
      "absent",
      "not installed (no Chrome found)",
      "start Chrome once, then tentacle browser setup",
    ]);
    expect(brief(browserRow({ host: "absent", linked: false }))).toEqual([
      "absent",
      "not installed",
      "tentacle browser setup",
    ]);
    expect(brief(browserRow({ host: "stale", linked: false }))).toEqual([
      "broken",
      "broken: stale host manifest",
      "tentacle browser setup",
    ]);
    expect(browserRow({ host: "installed", linked: false }).state).toBe(
      "ready (extension not connected — open Chrome)",
    );
    expect(brief(browserRow({ host: "installed", linked: true }))).toEqual([
      "ready",
      "ready",
      undefined,
    ]);
  });
});

describe("exit rules", () => {
  const mk = (health: StatusRow["health"]): StatusRow => ({ name: "x", health, state: "s" });
  test("statusExit is 1 iff a broken row", () => {
    expect(statusExit([mk("absent"), mk("missing"), mk("unsupported"), mk("ready")])).toBe(0);
    expect(statusExit([mk("ready"), mk("broken")])).toBe(1);
    expect(statusExit([])).toBe(0);
  });
  test("rowExit / nextLine", () => {
    expect(rowExit(mk("ready"))).toBe(0);
    expect(rowExit(mk("absent"))).toBe(1);
    expect(nextLine({ ...mk("missing"), next: "do it" })).toBe("next: do it");
    expect(nextLine({ ...mk("ready"), next: "do it" })).toBeUndefined();
    expect(nextLine(mk("broken"))).toBeUndefined();
  });
  test("statusTable aligns columns", () => {
    const t = statusTable([
      { name: "desktop", health: "ready", state: "ready" },
      { name: "browser", health: "absent", state: "not installed", next: "tentacle browser setup" },
    ]);
    expect(t[0]).toStartWith("NAME");
    const col = t[0]?.indexOf("STATE") ?? -1;
    expect(t[1]?.indexOf("ready") ?? -2).toBe(col);
    expect(t[2]?.indexOf("not installed") ?? -2).toBe(col);
    expect(t[2]).toEndWith("tentacle browser setup");
  });
});

describe("runRemove", () => {
  const setup = (over: Partial<Parameters<typeof runRemove>[2]> = {}) => {
    const out: string[] = [];
    const err: string[] = [];
    const removed: string[] = [];
    return {
      out,
      err,
      removed,
      io: {
        out: (t: string) => out.push(t),
        err: (t: string) => err.push(t),
        remove: (p: string) => removed.push(p),
        ...over,
      },
    };
  };
  const plan = { paths: ["/a"], byHand: ["by hand"] };
  test("nothing to delete: no prompt, exit 0, byHand printed", async () => {
    const s = setup({
      ask: async () => {
        throw new Error("asked");
      },
    });
    expect(await runRemove("x", { paths: [], byHand: ["by hand"] }, s.io)).toBe(0);
    expect(s.out.join("")).toContain("by hand");
  });
  test("--yes deletes without asking", async () => {
    const s = setup({ yes: true });
    expect(await runRemove("x", plan, s.io)).toBe(0);
    expect(s.removed).toEqual(["/a"]);
    expect(s.out.join("")).toContain("by hand");
  });
  test("no terminal, no --yes: refused, nothing deleted", async () => {
    const s = setup();
    expect(await runRemove("x", plan, s.io)).toBe(2);
    expect(s.removed).toEqual([]);
    expect(s.err.join("")).toContain("needs a terminal");
  });
  test("ask n keeps, ask y deletes", async () => {
    const n = setup({ ask: async () => "n" });
    expect(await runRemove("x", plan, n.io)).toBe(130);
    expect(n.removed).toEqual([]);
    const y = setup({ ask: async () => "y" });
    expect(await runRemove("x", plan, y.io)).toBe(0);
    expect(y.removed).toEqual(["/a"]);
  });
});
