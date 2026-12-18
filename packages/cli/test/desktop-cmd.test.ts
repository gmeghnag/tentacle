/**
 * `tentacle desktop setup|status` (docs/feat/desktop-control-d2.md B). No child
 * process: `runHelper` and `probe` are injected, so every row of the table is a
 * case here — the `voice-cmd` shape.
 */
import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { DESKTOP_HELPER_PROTOCOL } from "@tentacle/tools";
import {
  type DesktopCmdDeps,
  PICKER_PROMPT_NOTE,
  type ProbeReport,
  desktopCommand,
} from "../src/desktop-cmd.ts";
import { SETUP_READY_LINE } from "../src/desktop-setup-view.ts";
import { createVoice } from "../src/say.ts";

// Host paths: the source builds its candidates with `resolve` (drive + `\` on win32).
const HELPER = resolve("/opt/bin/tentacle-desktop");
/** The same helper on Windows (feat d5, OD15): the `.exe` suffix, found by name. */
const HELPER_WIN = resolve("/opt/bin/tentacle-desktop.exe");
const CONFIG_HELPER = resolve("/home/u/.tentacle/desktop/bin/tentacle-desktop");

const probe = (over: Record<string, unknown> = {}): ProbeReport => ({
  kind: "probe",
  probe: {
    protocol: DESKTOP_HELPER_PROTOCOL,
    os: "darwin",
    state: "ok",
    grants: { screenRecording: true, accessibility: true },
    // d3b (O4): a live kill switch by default, so the acting line reads ready.
    controls: { hotkey: true, inputTap: true },
    ...over,
  } as never,
});

/** A probe stub that answers each call in turn (the last answer repeats). */
const seq = (reports: ProbeReport[]): (() => Promise<ProbeReport>) => {
  let i = 0;
  return async () => reports[Math.min(i++, reports.length - 1)] as ProbeReport;
};
/** Before `setup`: the grants are not there yet. */
const NO_GRANT = probe({
  state: "no_permission",
  grants: { screenRecording: false, accessibility: false },
});

function deps(
  over: Partial<DesktopCmdDeps> = {},
  report: ProbeReport = probe(),
): { deps: DesktopCmdDeps; out: string[]; err: string[]; runHelper: string[][] } {
  const out: string[] = [];
  const err: string[] = [];
  const runHelper: string[][] = [];
  const combined: DesktopCmdDeps = {
    configDir: "/home/u/.tentacle",
    execPath: "/opt/bin/tentacle",
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    say: createVoice({ colour: false }),
    runHelper: async (path, args) => {
      runHelper.push([path, ...args]);
      return 0;
    },
    probe: async () => report,
    exists: (path) => path === HELPER || path === HELPER_WIN,
    platform: "darwin",
    cwd: "/work/notes",
    ...over,
  };
  return { deps: combined, out, err, runHelper };
}

/**
 * Windows (feat d5, OD14): there is NO TCC to ask for, so `setup` is a printed
 * logon guide (tentacle never creates an OS-persistent task), and `status` must
 * not talk about System Settings or a Mac.
 */
describe("Windows (feat d5, OD14)", () => {
  const winProbe = (over: Record<string, unknown> = {}): ProbeReport =>
    probe({ os: "win32", grants: undefined, ...over });

  // Mutation: refuse win32 as before → a Windows user has no way to set the
  // helper up at all → red.
  test("setup prints the logon task and the Startup alternative, exit 0 when the probe is ok", async () => {
    const {
      deps: d,
      out,
      err,
      runHelper,
    } = deps(
      {
        platform: "win32",
        cwd: "/work/notes",
        probe: seq([winProbe({ state: "no_desktop" }), winProbe()]),
      },
      winProbe(),
    );
    expect(await desktopCommand(["setup"], d)).toBe(0);
    const text = out.join("");
    expect(text).toContain("-AllowStartIfOnBatteries");
    expect(text).toContain("-DontStopIfGoingOnBatteries");
    expect(text).toContain("ExecutionTimeLimit");
    expect(text).toContain("LogonType Interactive");
    expect(text).toContain("AtLogOn");
    expect(text).toContain("-Execute");
    expect(text).toContain("daemon");
    // The project cwd is the task's working directory: `serve` is per project.
    expect(text).toContain("/work/notes");
    // The simpler alternative, and the honest "we do not install it".
    expect(text).toContain("shell:startup");
    expect(text).toContain("never");
    // No TCC on Windows: no grant line, no System Settings advice.
    expect(text).not.toContain("Screen Recording");
    expect(text).not.toContain("System Settings");
    // Nothing to ask the helper, so it is not run with macOS's `--setup`.
    expect(runHelper).toEqual([]);
    expect(err).toEqual([]);
  });

  // Lesson 1 of the eval: an ssh session has no desktop. The line must say so on
  // Windows too, and never send the person to a Mac.
  test("status explains an ssh/service session, in Windows' own terms", async () => {
    const { deps: d, out } = deps(
      { platform: "win32" },
      winProbe({ state: "no_desktop", detail: "session 0" }),
    );
    expect(await desktopCommand(["status"], d)).toBe(1);
    const text = out.join("");
    expect(text).toContain("NOT available");
    expect(text).toContain("ssh");
    expect(text).not.toContain("Screen Recording");
    expect(text).not.toContain("System Settings");
    expect(text).not.toContain("Mac");
  });

  // A ready Windows host: the helper path and the state, nothing about grants.
  test("status on a ready win32 host is ok, with no grant lines", async () => {
    const { deps: d, out } = deps({ platform: "win32" }, winProbe());
    expect(await desktopCommand(["status"], d)).toBe(0);
    const text = out.join("");
    expect(text).toContain("desktop control: ready");
    expect(text).not.toContain("grants");
    expect(text).not.toContain("Screen Recording");
  });
});

describe("dispatch and the platform", () => {
  // Mutation: return 0 on a platform that has no helper → a script that checks
  // the exit code believes the desktop works → red.
  test("neither Mac nor Windows → one line, exit 1, nothing spawned", async () => {
    const { deps: d, err, runHelper } = deps({ platform: "linux" });
    expect(await desktopCommand(["status"], d)).toBe(1);
    expect(err.join("")).toContain("desktop control is a macOS and Windows feature");
    expect(runHelper).toEqual([]);
  });

  test("no verb, an unknown verb and a stray word are usage errors", async () => {
    expect(await desktopCommand([], deps().deps)).toBe(2);
    expect(await desktopCommand(["enable"], deps().deps)).toBe(2);
    const stray = deps();
    expect(await desktopCommand(["status", "now"], stray.deps)).toBe(2);
    expect(stray.err.join("")).toContain("Unexpected argument");
    expect(stray.err.join("")).toContain(
      "tentacle desktop setup [--yes] | status | remove [--yes]",
    );
  });

  // Mutation: exit 0 with no helper → `status` claims a desktop that cannot
  // answer → red.
  test("no helper installed → the paths searched and the installer, exit 1", async () => {
    const { deps: d, err } = deps({ exists: () => false });
    expect(await desktopCommand(["status"], d)).toBe(1);
    const text = err.join("");
    expect(text).toContain("tentacle-desktop");
    expect(text).toContain(HELPER);
    expect(text).toContain(CONFIG_HELPER);
    expect(text).toContain("curl -fsSL tentacle.so/install | sh");
  });
});

describe("status", () => {
  // Mutation: `ok` without reading `grants` → a granted helper with no
  // Accessibility is reported ready and `desktop_tree` fails at first use → red.
  test("ok with both grants → both granted lines, ready, exit 0", async () => {
    const { deps: d, out } = deps();
    expect(await desktopCommand(["status"], d)).toBe(0);
    const text = out.join("");
    expect(text).toContain(`desktop helper: ${HELPER}`);
    expect(text).toContain("Screen Recording: granted");
    expect(text).toContain("Accessibility: granted");
    expect(text).toContain("desktop control: ready");
    expect(text).toContain("desktop actions: ready");
  });

  // d3b (O4): the acting seven are a SECOND question. A helper nothing can stop
  // is still offered, read-only — and this line is the only place that says why.
  // feat/never-capture-origins: the tools send the person here. Mutation: drop the
  // line → a helper that looks at no browser is «ready» with no word about it → red.
  test("a helper that cannot report pages: what is off, and how to update it", async () => {
    const old = deps();
    await desktopCommand(["status"], old.deps);
    expect(old.out.join("")).toContain("browser windows: not looked at");
    expect(old.out.join("")).toContain("reinstall it with");
    const now = deps({}, probe({ page: true }));
    await desktopCommand(["status"], now.deps);
    expect(now.out.join("")).not.toContain("browser windows");
  });

  // Mutation: print `actions: ready` whenever the helper is offered → the person
  // turns on `desktop_type` and every call fails → red.
  // fix/desktop-input-monitoring OD3: read-only is not «ready» (and exits 1).
  test("the actions line names each missing control, and the control is read-only, not ready", async () => {
    const both = deps({}, probe({ controls: { hotkey: false, inputTap: false } }));
    expect(await desktopCommand(["status"], both.deps)).toBe(1);
    expect(both.out.join("")).toContain(
      "desktop actions: off — kill switch unavailable (hotkey, event tap)",
    );
    expect(both.out.join("")).toContain(
      "desktop control: read-only — kill switch unavailable (hotkey, event tap)",
    );
    expect(both.out.join("")).not.toContain("desktop control: ready");

    const tap = deps({}, probe({ controls: { hotkey: true, inputTap: false } }));
    expect(await desktopCommand(["status"], tap.deps)).toBe(1);
    expect(tap.out.join("")).toContain(
      "desktop actions: off — kill switch unavailable (event tap)",
    );
    // No Input Monitoring cause reported: no setup hint, no `next:` row.
    expect(tap.out.join("")).not.toContain("desktop setup");

    // A helper from before S4 reports no `controls` at all: same read-only three.
    const older = deps({}, probe({ controls: undefined }));
    expect(await desktopCommand(["status"], older.deps)).toBe(1);
    expect(older.out.join("")).toContain("desktop actions: off — kill switch unavailable");
    expect(older.out.join("")).not.toContain("desktop control: ready");
  });

  // Owner's Mac, 2026-12-17: SR + AX granted, Input Monitoring not → «ready» and
  // every action failed. Mutation: print «ready» for a dead tap → red.
  test("Input Monitoring NOT granted: its own line, read-only, no «ready», exit 1", async () => {
    const im = deps(
      {},
      probe({
        grants: { screenRecording: true, accessibility: true, inputMonitoring: false },
        controls: { hotkey: true, inputTap: false },
      }),
    );
    expect(await desktopCommand(["status"], im.deps)).toBe(1);
    const text = im.out.join("");
    expect(text).toContain("Input Monitoring: NOT granted");
    expect(text).toContain("desktop control: read-only — kill switch unavailable (event tap)");
    expect(text).toContain("Input Monitoring not granted");
    expect(text).toContain("tentacle desktop setup");
    expect(text).not.toContain("desktop control: ready");

    // Granted, or not reported (an older helper): a line only when reported.
    const granted = deps(
      {},
      probe({ grants: { screenRecording: true, accessibility: true, inputMonitoring: true } }),
    );
    expect(await desktopCommand(["status"], granted.deps)).toBe(0);
    expect(granted.out.join("")).toContain("Input Monitoring: granted");
    expect(granted.out.join("")).toContain("desktop control: ready");
    const quiet = deps({}, probe());
    expect(await desktopCommand(["status"], quiet.deps)).toBe(0);
    expect(quiet.out.join("")).not.toContain("Input Monitoring");
  });

  // Mutation: treat one grant as enough (decision 3) → the group is offered and
  // half its ops fail → red. The line must name `setup`.
  test("no_permission with accessibility:false → that line names setup, exit 1", async () => {
    const { deps: d, out } = deps(
      {},
      probe({
        state: "no_permission",
        detail: "Accessibility",
        grants: { screenRecording: true, accessibility: false },
      }),
    );
    expect(await desktopCommand(["status"], d)).toBe(1);
    const text = out.join("");
    expect(text).toContain("Screen Recording: granted");
    expect(text).toContain("Accessibility: NOT granted");
    expect(text).toContain("permission missing: Accessibility");
    expect(text).toContain("tentacle desktop setup");
    expect(text).not.toContain("desktop control: ready");
  });

  // Mutation: drop the stale-grant line → every CLI upgrade rebuilds the ad-hoc
  // helper, whose cdhash (and so its grants) changes while System Settings still
  // shows the toggle ON, so `setup` never re-prompts and the person is stuck at
  // "NOT granted" with the pane already on → red (decision 2, doc:186, :283).
  test("no_permission also says to toggle an already-ON pane off and on", async () => {
    const stale = deps(
      {},
      probe({
        state: "no_permission",
        detail: "Screen Recording",
        grants: { screenRecording: false, accessibility: true },
      }),
    );
    expect(await desktopCommand(["status"], stale.deps)).toBe(1);
    expect(stale.out.join("")).toContain("toggle it off and on");
    // Not on every failing state: a locked screen, a protocol mismatch or a
    // working desktop must not send the person into System Settings.
    const locked = deps({}, probe({ state: "locked" }));
    await desktopCommand(["status"], locked.deps);
    expect(locked.out.join("")).not.toContain("toggle it off and on");
    const ready = deps();
    await desktopCommand(["status"], ready.deps);
    expect(ready.out.join("")).not.toContain("toggle it off and on");
  });

  // Mutation: print only one protocol number → the person cannot tell which side
  // is old → red.
  test("a protocol mismatch names both numbers and says reinstall", async () => {
    const other = DESKTOP_HELPER_PROTOCOL + 1;
    const { deps: d, out } = deps({}, probe({ protocol: other }));
    expect(await desktopCommand(["status"], d)).toBe(1);
    const text = out.join("");
    expect(text).toContain(`helper protocol ${other}, tentacle speaks ${DESKTOP_HELPER_PROTOCOL}`);
    expect(text).toContain("reinstall it with: curl -fsSL tentacle.so/install | sh");
    expect(text).not.toContain("desktop control: ready");
  });

  // Mutation: print the Mac line everywhere → a command Windows cannot run → red.
  test("…with the command that works on Windows, on Windows", async () => {
    const old = probe({ os: "win32", grants: undefined, protocol: DESKTOP_HELPER_PROTOCOL - 1 });
    const { deps: d, out } = deps({ platform: "win32" }, old);
    expect(await desktopCommand(["status"], d)).toBe(1);
    const text = out.join("");
    expect(text).toContain("reinstall it with: irm https://tentacle.so/install.ps1 | iex");
    expect(text).not.toContain("curl");
  });

  test("locked and ssh sessions each get their own next step", async () => {
    const locked = deps({}, probe({ state: "locked" }));
    expect(await desktopCommand(["status"], locked.deps)).toBe(1);
    expect(locked.out.join("")).toContain("unlock the screen");
    const ssh = deps({}, probe({ state: "no_desktop" }));
    expect(await desktopCommand(["status"], ssh.deps)).toBe(1);
    expect(ssh.out.join("")).toContain("not over ssh");
  });

  // Mutation: crash on a silent helper, or claim ready → a wedged helper looks
  // like a working desktop → red.
  test("a silent helper and a helper error are NOT available, not a crash", async () => {
    const silent = deps({}, { kind: "timeout" });
    expect(await desktopCommand(["status"], silent.deps)).toBe(1);
    expect(silent.out.join("")).toContain("the helper did not answer");
    const broken = deps({}, { kind: "error", code: "internal", message: "boom" });
    expect(await desktopCommand(["status"], broken.deps)).toBe(1);
    expect(broken.out.join("")).toContain("helper error: boom");
  });

  // An older helper (D1) omits `grants`; its `state: ok` ALREADY means both
  // grants (that is where decision 3's rule lives), so it is ready — but the
  // grant lines must say they were not reported rather than invent them.
  test("a helper that reports no grants says so, and its ok still stands", async () => {
    const { deps: d, out } = deps(
      {},
      {
        kind: "probe",
        probe: {
          protocol: DESKTOP_HELPER_PROTOCOL,
          os: "darwin",
          state: "ok",
          controls: { hotkey: true, inputTap: true },
        } as never,
      },
    );
    expect(await desktopCommand(["status"], d)).toBe(0);
    expect(out.join("")).toContain("the helper did not report them");
    expect(out.join("")).toContain("desktop control: ready");
  });
});

describe("flags and the call site", () => {
  // Mutation: leave `desktop` out of `cliMode`'s list or of `ARGS` → the word
  // falls through to the one-shot prompt path and `tentacle desktop status`
  // sends "desktop status" to the MODEL → red.
  test("`desktop status` is the `desktop` mode, one word only", async () => {
    const { ARGS, cliMode, parseArgs } = await import("../src/flags.ts");
    expect(cliMode(["desktop", "status"])).toBe("desktop");
    expect(cliMode(["desktop", "setup"])).toBe("desktop");
    // A second word is refused by the spec, not guessed at.
    const two = parseArgs(["status", "now"], ARGS.desktop);
    expect(two.ok).toBe(false);
  });

  // Mutation: drop `probe`/`runHelper` from the deps object at the call site →
  // `status` cannot answer and `setup` cannot prompt. There is no seam that sees
  // the object from `main`, so it is pinned as text (`voice-cmd.test.ts` does the
  // same for `--yes`).
  test("`main` hands the real child runner and prober to desktopCommand", async () => {
    const main = await Bun.file(`${import.meta.dir}/../src/main.ts`).text();
    const block = main.slice(main.indexOf('if (mode === "desktop") {'));
    const call = block.slice(0, block.indexOf("});") + 3);
    expect(call).toContain("runHelper: runHelperInherited,");
    expect(call).toContain("runHelperQuiet: runHelperCaptured,");
    expect(call).toContain("probe: (path) => probeWithHelper(path),");
  });
});

describe("setup", () => {
  // Mutation: run `setup` without passing `--setup`, or never probe after it →
  // the person toggles grants with no feedback → red.
  test("runs the helper ONCE, quietly, with --setup (never the inherited runner), then waits on the probe", async () => {
    const quiet: string[][] = [];
    const {
      deps: d,
      out,
      runHelper,
    } = deps({
      probe: seq([
        probe({ state: "no_permission", grants: { screenRecording: false, accessibility: false } }),
        probe(),
      ]),
      runHelperQuiet: async (path, args) => {
        quiet.push([path, ...args]);
        return null;
      },
      sleep: async () => {},
    });
    expect(await desktopCommand(["setup"], d)).toBe(0);
    expect(quiet).toEqual([[HELPER, "--setup"]]);
    expect(runHelper).toEqual([]);
    expect(out.join("").trimEnd().split("\n").at(-1)).toBe(SETUP_READY_LINE);
  });

  /** A fake clock: `sleep` advances `now`; every probe is counted. */
  const waiting = (reports: ProbeReport[], over: Partial<DesktopCmdDeps> = {}) => {
    let t = 0;
    let probes = 0;
    const next = seq(reports);
    const h = deps({
      probe: async () => {
        probes++;
        return next();
      },
      runHelperQuiet: async () => null,
      sleep: async (ms) => {
        t += ms;
      },
      now: () => t,
      ...over,
    });
    return { ...h, probes: () => probes };
  };
  const ONLY_SR = probe({
    state: "no_permission",
    grants: { screenRecording: true, accessibility: false },
  });

  // Mutation: restore `finish()` for setup → `next: tentacle desktop setup` returns → red.
  test("waits through N polls, prints only what changed, never a `next:` row", async () => {
    const w = waiting([NO_GRANT, NO_GRANT, ONLY_SR, ONLY_SR, probe()]);
    // The first probe in `desktopFacts` is call 1; the loop probes after the helper.
    expect(await desktopCommand(["setup"], w.deps)).toBe(0);
    const text = w.out.join("");
    expect(text).not.toContain("next: tentacle desktop setup");
    expect(text).not.toContain("NOT granted");
    expect(text.split("Screen Recording: missing").length - 1).toBe(1);
    expect(text.split(PICKER_PROMPT_NOTE).length - 1).toBe(1);
    expect(text.indexOf(PICKER_PROMPT_NOTE)).toBeGreaterThan(
      text.indexOf("Screen Recording: granted"),
    );
    expect(w.err.join("")).toBe("");
    expect(text.trimEnd().split("\n").at(-1)).toBe(SETUP_READY_LINE);
  });

  test("Screen Recording already granted at start → no picker note", async () => {
    const w = waiting([ONLY_SR, ONLY_SR, probe()]);
    expect(await desktopCommand(["setup"], w.deps)).toBe(0);
    expect(w.out.join("")).not.toContain(PICKER_PROMPT_NOTE);
  });

  // Owner's Mac: SR + AX granted, Input Monitoring not → setup said «already set
  // up» (exit 0). Mutation: ignore `inputMonitoring` in `setupMac`/`desktopRow` → red.
  test("Input Monitoring missing: setup waits on it, then ready, exit 0", async () => {
    const NO_IM = probe({
      grants: { screenRecording: true, accessibility: true, inputMonitoring: false },
      controls: { hotkey: true, inputTap: false },
    });
    const IM = probe({
      grants: { screenRecording: true, accessibility: true, inputMonitoring: true },
    });
    const w = waiting([NO_IM, NO_IM, NO_IM, IM]);
    expect(await desktopCommand(["setup"], w.deps)).toBe(0);
    const text = w.out.join("");
    expect(text).not.toContain("already set up");
    expect(text).toContain("waiting for 1 grant");
    expect(text.split("  Input Monitoring: missing").length - 1).toBe(1);
    expect(text).toContain("  Input Monitoring: granted");
    expect(text.trimEnd().split("\n").at(-1)).toBe(SETUP_READY_LINE);
  });

  // Granted but the tap is still dead (another cause): nothing to wait on.
  test("Input Monitoring granted, tap still dead: prints the report, exit 1, no loop", async () => {
    const DEAD = probe({
      grants: { screenRecording: true, accessibility: true, inputMonitoring: true },
      controls: { hotkey: true, inputTap: false },
    });
    const w = waiting([DEAD]);
    expect(await desktopCommand(["setup"], w.deps)).toBe(1);
    const text = w.out.join("");
    expect(text).toContain("desktop control: read-only");
    expect(text).not.toContain("desktop control: ready");
    expect(w.probes()).toBeLessThanOrEqual(3);
  });

  // Mutation: drop the timeout check → never returns (the test would hang) → red.
  test("timeout: exit 1, names what is missing, bounded probes", async () => {
    const w = waiting([NO_GRANT], { setupTimeoutMs: 60_000, setupPollMs: 1_000 });
    expect(await desktopCommand(["setup"], w.deps)).toBe(1);
    const text = w.out.join("");
    expect(text).toContain("timed out after 1 min");
    expect(text).toContain("Screen Recording, Accessibility");
    expect(text).not.toContain("next: tentacle desktop setup");
    // 1 gather probe + the loop's (timeout/poll + 1).
    expect(w.probes()).toBeLessThanOrEqual(1 + 60 + 1);
  });

  // Mutation: ignore the signal → keeps probing after Ctrl+C → red.
  test("Ctrl+C mid-wait: exit 130, one interrupted line, no further probes", async () => {
    const ctl = new AbortController();
    let probes = 0;
    const w = waiting([NO_GRANT], { signal: ctl.signal });
    const inner = w.deps.probe;
    w.deps = {
      ...w.deps,
      probe: async (p) => {
        probes++;
        return inner(p);
      },
      sleep: async () => ctl.abort(),
    };
    expect(await desktopCommand(["setup"], w.deps)).toBe(130);
    const lines = w.out.join("").split("\n");
    expect(lines.filter((l) => l.includes("interrupted"))).toHaveLength(1);
    expect(probes).toBe(2); // gather + one loop probe, then aborted before the next
  });

  test("a probe error mid-wait ends setup with the helper text, exit 1, no loop", async () => {
    const w = waiting([NO_GRANT, NO_GRANT, { kind: "error", code: "x", message: "boom" }]);
    expect(await desktopCommand(["setup"], w.deps)).toBe(1);
    expect(w.out.join("")).toContain("helper error: boom");
    expect(w.probes()).toBe(3);
  });

  // Mutation: drop the already-ready short-circuit → the helper is run again → red.
  test("already ready: says so, does NOT run the helper, exit 0", async () => {
    const { deps: d, out, runHelper } = deps();
    expect(await desktopCommand(["setup", "--yes"].slice(0, 1), d)).toBe(0);
    expect(runHelper).toEqual([]);
    expect(out.join("")).toContain("desktop: already set up");
    expect(out.join("")).toContain("desktop control: ready");
  });

  test("status on no_permission ends with the next command, exit 1", async () => {
    const { deps: d, out } = deps({}, NO_GRANT);
    expect(await desktopCommand(["status"], d)).toBe(1);
    expect(out.join("").trimEnd().split("\n").at(-1)).toBe("next: tentacle desktop setup");
  });

  test("remove: nothing to delete, asks nothing, names the two panes (mac) / the task (win32)", async () => {
    const mac = deps({
      ask: async () => {
        throw new Error("asked");
      },
    });
    expect(await desktopCommand(["remove"], mac.deps)).toBe(0);
    expect(mac.out.join("")).toContain("Screen Recording");
    expect(mac.out.join("")).toContain("Accessibility");
    expect(mac.runHelper).toEqual([]);
    const win = deps({ platform: "win32" });
    expect(await desktopCommand(["remove"], win.deps)).toBe(0);
    expect(win.out.join("")).toContain("Unregister-ScheduledTask");
  });

  // OD9. Mutations: print it on every OS, or on `status` too → red.
  test("macOS setup explains the private window picker prompt; Windows and status do not", async () => {
    const mac = deps({
      probe: seq([NO_GRANT, NO_GRANT, ONLY_SR, probe()]),
      sleep: async () => {},
    });
    await desktopCommand(["setup"], mac.deps);
    expect(mac.out.join("")).toContain(PICKER_PROMPT_NOTE);
    expect(PICKER_PROMPT_NOTE).toContain("bypass the system private window picker");

    const status = deps();
    await desktopCommand(["status"], status.deps);
    expect(status.out.join("")).not.toContain("private window picker");

    const windows = deps({
      platform: "win32",
      cwd: "/work/notes",
      probe: seq([
        probe({ os: "win32", grants: undefined, state: "no_desktop" }),
        probe({ os: "win32", grants: undefined }),
      ]),
    });
    await desktopCommand(["setup"], windows.deps);
    expect(windows.out.join("")).not.toContain("private window picker");
  });

  // Mutation: return the helper's code as if it were the verdict → a helper that
  // exited 1 while the grants are fine reports failure → red.
  test("a helper that exits non-zero is ignored, the probe still decides, no note", async () => {
    const {
      deps: d,
      out,
      err,
    } = deps({
      runHelperQuiet: async () => ({ code: 1, stdout: "" }),
      probe: seq([NO_GRANT, probe()]),
    });
    expect(await desktopCommand(["setup"], d)).toBe(0);
    expect(err.join("")).toBe("");
    expect(out.join("")).toContain(SETUP_READY_LINE);
  });

  // Review round 1 #1. Mutation: drop the unisolated check → waits to the timeout (probes > 2) → red.
  test("an unisolated helper ends setup at once and prints the probe detail", async () => {
    const UNISOLATED = probe({
      state: "no_permission",
      detail: "could not take its own permission identity",
      grants: { screenRecording: false, accessibility: false },
    });
    const w = waiting([UNISOLATED]);
    expect(await desktopCommand(["setup"], w.deps)).toBe(1);
    expect(w.probes()).toBeLessThanOrEqual(2);
    expect(w.out.join("")).toContain("could not take its own permission identity");
  });
});
