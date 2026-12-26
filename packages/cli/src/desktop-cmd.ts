/**
 * `tentacle desktop setup|status` (docs/feat/desktop-control-d2.md B).
 *
 * Both run OUTSIDE Ink, so plain printing and inherited stdio are allowed here
 * (the AGENTS §7 rule is about the alt-screen, and no TUI is mounted in this
 * path) — the `voice-cmd.ts` precedent.
 *
 * `setup` asks the OS for the two grants (the helper does the asking: it is the
 * DISCLAIMED process, so the prompts register `tentacle-desktop`, not the
 * terminal — decision 1), then reports. `status` spawns the helper once, sends
 * one `probe` and prints what it says; the verdict strings are `offerVerdict`'s
 * (D1's single table), never a second opinion invented here.
 *
 * The deciding lives in `statusReport` (pure, no child, no clock), so the whole
 * table is unit-tested without a helper.
 */
import { existsSync } from "node:fs";
import {
  DESKTOP_HELPER_PROTOCOL,
  DesktopProbeResult,
  encodeDesktopRequest,
  offerVerdict,
  parseDesktopReply,
} from "@tentacle/tools";
import type { Subprocess } from "bun";
import type { ConfigFs } from "./config-run.ts";
import {
  desktopEnableCommand,
  desktopEnableTarget,
  desktopToolsOn,
  enableDesktopTools,
} from "./desktop-enable.ts";
import { desktopHelperBinaryName, desktopHelperCandidates } from "./desktop-link.ts";
import {
  SETUP_INTERRUPTED_LINE,
  SETUP_POLL_MS,
  SETUP_TIMEOUT_MS,
  type SetupGrants,
  setupStep,
  setupTimeoutLines,
} from "./desktop-setup-view.ts";
import { EXIT } from "./exit-code.ts";
import { tildePath } from "./pod-stderr-log.ts";
import { type Message, type Voice, msg } from "./say.ts";
import {
  DESKTOP_BY_HAND_MAC,
  DESKTOP_BY_HAND_WIN,
  type DesktopFacts,
  desktopRow,
  nextLine,
  rowExit,
  runRemove,
} from "./setup-status-view.ts";

/** The usage line, so `main`, `flags.ts` and the tests agree on one string. */
export const DESKTOP_USAGE = "tentacle desktop setup [--yes] | status | remove [--yes]";

/** What one probe of the helper ended in (`status`'s only input besides the path). */
export type ProbeReport =
  | { readonly kind: "probe"; readonly probe: DesktopProbeResult }
  | { readonly kind: "timeout" }
  | { readonly kind: "error"; readonly code: string; readonly message: string };

export interface DesktopCmdDeps {
  readonly configDir: string;
  readonly execPath: string;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  /** The ONE voice (docs/feat/cli-voice-subcommands.md OD1). */
  readonly say: Voice;
  /** Run the helper with inherited stdio (setup); its exit code. */
  readonly runHelper: (path: string, args: readonly string[]) => Promise<number>;
  /** setup: run the helper with its output captured and ignored (falls back to `runHelper`). */
  readonly runHelperQuiet?: (path: string, args: readonly string[]) => Promise<unknown>;
  /** setup's wait: injectable clock, pause and Ctrl+C (tests; production defaults). */
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
  readonly signal?: AbortSignal;
  readonly setupTimeoutMs?: number;
  readonly setupPollMs?: number;
  /** One probe of the helper (a child in production, a stub in a test). */
  readonly probe: (path: string) => Promise<ProbeReport>;
  readonly exists?: (path: string) => boolean;
  readonly platform?: string;
  /** The project directory: a Windows logon task's working directory (OD14). */
  readonly cwd?: string;
  /** `--yes` as the parser saw it (accepted everywhere; tentacle asks nothing of its own). */
  readonly yes?: boolean;
  /** A terminal to confirm on (`remove`, the enable offer); none → refuse / never write. */
  readonly ask?: (question: string) => Promise<string>;
  /**
   * The desktop tools' switch (docs/fix/desktop-setup-enable.md): the user's
   * `config.jsonc`, the active profile, and the EFFECTIVE `tools.enabled`. Without
   * `configPath` the offer and the status line are skipped.
   */
  readonly configPath?: string;
  readonly profile?: string;
  readonly toolsEnabled?: Readonly<Record<string, boolean>>;
  readonly configFs?: ConfigFs;
}

/** What `status` / `tentacle status` read: ONE gather, two views. */
export interface DesktopGathered {
  readonly facts: DesktopFacts;
  /** The helper found, when there is one. */
  readonly helper?: string;
  readonly searched: readonly string[];
}

/** Platform check + helper lookup + one probe (the facts `desktopRow` decides on). */
export async function desktopFacts(
  deps: Pick<DesktopCmdDeps, "configDir" | "execPath" | "probe" | "exists" | "platform">,
): Promise<DesktopGathered> {
  const platform = deps.platform ?? process.platform;
  if (platform !== "darwin" && platform !== "win32") {
    return { facts: { kind: "unsupported" }, searched: [] };
  }
  const searched = desktopHelperCandidates({
    execPath: deps.execPath,
    configDir: deps.configDir,
    platform,
  });
  const exists = deps.exists ?? existsSync;
  const helper = searched.find((path) => exists(path));
  if (helper === undefined) return { facts: { kind: "absent", platform }, searched };
  return {
    facts: { kind: "probed", platform, report: await deps.probe(helper) },
    helper,
    searched,
  };
}

/** The notice a missing helper earns: what the user can DO, never a silent exit. */
export function desktopHelperMissingNotice(
  searched: readonly string[],
  platform: string = process.platform,
): Message {
  return msg.error("desktop.helper_missing", {
    what: `Desktop helper (${desktopHelperBinaryName(platform)}) not found`,
    why: [
      `searched: ${searched.map((p) => tildePath(p, undefined, platform)).join(", ")}`,
      // One installer per platform (feat d5, OD15): `sh` does not run on Windows.
      platform === "win32"
        ? "install: irm https://tentacle.so/install.ps1 | iex (from source: bun run desktop:build:win)"
        : "install: curl -fsSL tentacle.so/install | sh (from source: bun run desktop:build)",
    ].join("\n"),
    exit: EXIT.failed,
  });
}

/** The installer is the only thing that ships the helper (decision 6), one per platform. */
export const reinstallHint = (windows: boolean): string =>
  windows
    ? "reinstall it with: irm https://tentacle.so/install.ps1 | iex"
    : "reinstall it with: curl -fsSL tentacle.so/install | sh";

/**
 * The stale-grant line, on `no_permission` only. The helper is ad-hoc signed, so
 * every rebuild (every CLI release replaces it, `scripts/install.sh`) is a
 * different cdhash — a DIFFERENT binary to macOS — while System Settings still
 * shows the old entry ticked ON; `setup` then may not re-prompt. Toggling the
 * pane off and on (or removing and re-adding `tentacle-desktop`) registers this
 * binary (decision 2, and the failure-mode table's "helper rebuilt" row).
 */
export const STALE_GRANT_HINT =
  "if System Settings already shows tentacle-desktop ON, toggle it off and on (a rebuilt helper is a new binary to macOS)";

/**
 * macOS's own prompt about direct screen capture (OD9). `setup` prints it, so
 * the person meets it knowing what it is.
 */
export const PICKER_PROMPT_NOTE =
  'macOS may ask "… requesting to bypass the system private window picker and directly access your screen": expected — tentacle captures one window directly instead of through the system picker. Answer Allow; macOS asks again from time to time.';

const grantLine = (label: string, granted: boolean): string =>
  `${label}: ${granted ? "granted" : "NOT granted"}`;

/**
 * The `status` report: the lines to print and whether the desktop is usable.
 * Pure — every branch is a table row in `desktop-cmd.test.ts`.
 */
export function statusReport(input: {
  readonly helperPath: string;
  readonly report: ProbeReport;
  /** Default `darwin`: Windows has no TCC, so it gets no grant line (OD14). */
  readonly platform?: string;
}): { readonly ok: boolean; readonly lines: readonly string[] } {
  const windows = (input.platform ?? "darwin") === "win32";
  const lines: string[] = [`desktop helper: ${input.helperPath}`];
  const { report } = input;
  if (report.kind === "timeout") {
    return {
      ok: false,
      lines: [
        ...lines,
        "desktop control: NOT available — the helper did not answer",
        reinstallHint(windows),
      ],
    };
  }
  if (report.kind === "error") {
    return {
      ok: false,
      lines: [
        ...lines,
        `desktop control: NOT available — helper error: ${report.message}`,
        reinstallHint(windows),
      ],
    };
  }

  const { probe } = report;
  // Windows asks for no grant at all (no TCC), so it prints no grant line —
  // never "the helper did not report them", which would read as a missing one.
  if (!windows) {
    // An older helper omits `grants` entirely (the field is additive): say so
    // rather than claim a grant we were not told about.
    lines.push(
      probe.grants === undefined
        ? "grants: the helper did not report them (an older helper?)"
        : grantLine("Screen Recording", probe.grants.screenRecording),
    );
    if (probe.grants !== undefined)
      lines.push(grantLine("Accessibility", probe.grants.accessibility));
    // Only the ACTING tools need it; an older helper does not report it (no line).
    if (probe.grants?.inputMonitoring !== undefined)
      lines.push(grantLine("Input Monitoring", probe.grants.inputMonitoring));
  }
  if (probe.protocol !== DESKTOP_HELPER_PROTOCOL) {
    lines.push(`protocol: helper ${probe.protocol}, tentacle ${DESKTOP_HELPER_PROTOCOL}`);
  }

  const verdict = offerVerdict({ kind: "probe", probe });
  if (verdict.offered) {
    // d3b (O4): the acting seven are a SECOND question — a helper nothing can
    // stop is offered, read-only, and this line says which control is missing.
    lines.push(
      verdict.actions
        ? "desktop actions: ready"
        : `desktop actions: off — ${verdict.actionsReason ?? "kill switch unavailable"}`,
    );
    if (verdict.actions) return { ok: true, lines: [...lines, "desktop control: ready"] };
    // OD3: «ready» only when the acting tools work; otherwise say what is left.
    lines.push(
      `desktop control: read-only — ${verdict.actionsReason ?? "kill switch unavailable"}`,
    );
    if (!windows && probe.grants?.inputMonitoring === false) {
      lines.push("grant it with `tentacle desktop setup`, then restart `tentacle daemon`");
    }
    return { ok: false, lines };
  }

  lines.push(`desktop control: NOT available — ${verdict.reason}`);
  // The one next step per reason: a mismatch is fixed by reinstalling, a grant by
  // `setup`, a lock by the person, an ssh session not at all.
  if (probe.protocol !== DESKTOP_HELPER_PROTOCOL) lines.push(reinstallHint(windows));
  else if (probe.state === "no_permission" && !windows) {
    lines.push("grant it with `tentacle desktop setup`, then restart `tentacle daemon`");
    // A grant that System Settings already shows ON but the helper cannot see is
    // the post-upgrade stale entry: `setup` alone will not fix it.
    lines.push(STALE_GRANT_HINT);
  } else if (probe.state === "locked") {
    lines.push("unlock the screen and run this again");
  } else if (probe.state === "no_desktop") {
    lines.push(
      windows
        ? "run `tentacle daemon` in a desktop session on the PC itself — an ssh session or a service has no desktop"
        : "run this in a graphical login session on the Mac itself (not over ssh)",
    );
  }
  return { ok: false, lines };
}

/**
 * Windows' `setup` (feat d5, OD14): there is NO grant to ask for — no TCC, no
 * System Settings — so the whole setup is a PRINTED logon guide plus the
 * Startup-folder alternative. tentacle never creates the task: that is an
 * OS-persistent change with no `undo` in this slice, so the person pastes it.
 *
 * Pure: the paths come in, the lines come out, one row per line.
 */
export function windowsLogonGuide(input: {
  readonly exePath: string;
  readonly cwd: string;
}): readonly string[] {
  // PowerShell single-quoted strings: one quote is escaped by doubling it.
  const ps = (value: string): string => `'${value.split("'").join("''")}'`;
  return [
    "macOS needs two grants; Windows needs none. What Windows needs is a desktop SESSION:",
    "start `tentacle daemon` in your own logged-on session, not from ssh or a service.",
    "",
    "tentacle never installs anything persistent for you (there is no `undo` in this release).",
    "To start the daemon at every logon, run this once in PowerShell, as yourself:",
    "",
    `  $action = New-ScheduledTaskAction -Execute ${ps(input.exePath)} -Argument 'daemon' -WorkingDirectory ${ps(input.cwd)}`,
    "  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME",
    "  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit 0",
    "  $principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive",
    "  Register-ScheduledTask -TaskName 'tentacle-daemon' -Action $action -Trigger $trigger -Settings $settings -Principal $principal",
    "",
    "The battery settings matter on a laptop: Windows would otherwise refuse to start this task on",
    "battery and stop it when the PC goes unplugged.",
    "",
    "Simpler alternative, no scheduled task: put a shortcut to",
    `  ${input.exePath} daemon`,
    "in your Startup folder (Win+R → shell:startup).",
    "",
    "Then check it with `tentacle desktop status`; the tray icon shows when a window is leased.",
  ];
}

/**
 * Dispatch `tentacle desktop <verb>`. Returns the process exit code: 0 only when
 * the desktop is actually usable (or `setup` was granted both), 1 otherwise.
 */
export async function desktopCommand(
  positional: readonly string[],
  deps: DesktopCmdDeps,
): Promise<number> {
  const [verb, ...rest] = positional;
  if (verb !== "setup" && verb !== "status" && verb !== "remove") {
    deps.err(
      deps.say.error("usage.invalid", {
        what: verb === undefined ? "Missing argument" : `Unknown argument ${JSON.stringify(verb)}`,
        usage: DESKTOP_USAGE,
        exit: EXIT.usage,
      }),
    );
    return EXIT.usage;
  }
  // A stray word after the verb is an error, not something to guess at.
  if (rest.length > 0) {
    deps.err(
      deps.say.error("usage.invalid", {
        what: `Unexpected argument ${JSON.stringify(rest[0])}`,
        usage: DESKTOP_USAGE,
        exit: EXIT.usage,
      }),
    );
    return EXIT.usage;
  }
  const platform = deps.platform ?? process.platform;
  if (platform !== "darwin" && platform !== "win32") {
    // Not an error: the setting exists, the platform cannot honour it.
    deps.err(
      "desktop control is a macOS and Windows feature (the helper captures this machine's own windows)\n",
    );
    return 1;
  }
  const windows = platform === "win32";

  if (verb === "remove") {
    // The helper ships with tentacle and `setup` writes nothing on disk: nothing
    // to delete, only what the person revokes by hand (D5).
    return runRemove(
      "desktop",
      { paths: [], byHand: windows ? DESKTOP_BY_HAND_WIN : DESKTOP_BY_HAND_MAC },
      {
        out: deps.out,
        err: deps.err,
        remove: () => {},
        ...(deps.yes === true ? { yes: true } : {}),
        ...(deps.ask === undefined ? {} : { ask: deps.ask }),
      },
    );
  }

  const gathered = await desktopFacts(deps);
  const helper = gathered.helper;
  if (helper === undefined || gathered.facts.kind !== "probed") {
    deps.err(deps.say.render(desktopHelperMissingNotice(gathered.searched, platform)));
    return 1;
  }
  // Both verbs end by printing the report and the row's next step.
  const finish = (facts: DesktopFacts, report: ProbeReport): number => {
    const printed = statusReport({ helperPath: helper, report, platform });
    const next = nextLine(desktopRow(facts));
    const tools = toolsLine(deps);
    deps.out(
      `${printed.lines.join("\n")}\n${tools === undefined || verb !== "status" ? "" : `${tools}\n`}${next === undefined ? "" : `${next}\n`}`,
    );
    return rowExit(desktopRow(facts));
  };
  if (verb === "status") return finish(gathered.facts, gathered.facts.report);
  // `setup` is idempotent: already usable → say so, ask the helper for nothing.
  if (rowExit(desktopRow(gathered.facts)) === 0) {
    deps.out("desktop: already set up\n");
    const code = finish(gathered.facts, gathered.facts.report);
    if (code === 0) await offerEnable(deps);
    return code;
  }

  if (windows) {
    // OD14: nothing to ask the helper for — the guide IS the setup.
    deps.out(
      `${windowsLogonGuide({ exePath: deps.execPath, cwd: deps.cwd ?? process.cwd() }).join("\n")}\n`,
    );
    const after = await deps.probe(helper);
    const code = finish({ kind: "probed", platform, report: after }, after);
    if (code === 0) await offerEnable(deps);
    return code;
  }
  const code = await setupMac(helper, deps);
  if (code === 0) await offerEnable(deps);
  return code;
}

/** `status`'s one line about the switch; nothing without a config to read. */
function toolsLine(deps: DesktopCmdDeps): string | undefined {
  if (deps.configPath === undefined) return undefined;
  if (desktopToolsOn(deps.toolsEnabled)) return "desktop tools: on";
  return `desktop tools: off — turn them on with: ${enableCommandFor(deps)}`;
}

function enableCommandFor(deps: DesktopCmdDeps): string {
  const profile =
    deps.configPath === undefined
      ? undefined
      : desktopEnableTarget({
          configPath: deps.configPath,
          ...(deps.profile !== undefined ? { profile: deps.profile } : {}),
          ...(deps.configFs !== undefined ? { fs: deps.configFs } : {}),
        });
  return desktopEnableCommand(profile);
}

/**
 * After a SUCCESSFUL setup (docs/fix/desktop-setup-enable.md): the tools are off
 * until `tools.enabled` names them, so ask once. `--yes` answers yes; a missing
 * `ask` (stdin is not a terminal) never writes — it prints the command. No, empty,
 * EOF or an ask that fails write nothing.
 */
async function offerEnable(deps: DesktopCmdDeps): Promise<void> {
  if (deps.configPath === undefined || desktopToolsOn(deps.toolsEnabled)) return;
  const command = enableCommandFor(deps);
  let yes = deps.yes === true;
  if (!yes && deps.ask !== undefined) {
    let answer = "";
    try {
      answer = await deps.ask("Turn on the desktop tools? [y/N] ");
    } catch {
      // EOF / closed stdin: same as no
    }
    yes = /^\s*y(es)?\s*$/i.test(answer);
  }
  if (!yes) {
    deps.out(`desktop tools stay off. Turn them on later with: ${command}\n`);
    return;
  }
  const done = await enableDesktopTools({
    configPath: deps.configPath,
    ...(deps.profile !== undefined ? { profile: deps.profile } : {}),
    ...(deps.configFs !== undefined ? { fs: deps.configFs } : {}),
  });
  if (!done.ok) {
    deps.err(
      `could not write ${deps.configPath}: ${done.error ?? "unknown error"}\nTurn them on with: ${command}\n`,
    );
    return;
  }
  deps.out(
    `desktop tools: on — wrote ${done.where} = true to ${deps.configPath} (comments kept).\nA new session, or a restarted \`tentacle daemon\`, picks it up.\n`,
  );
}

/** The helper's probe detail when it is still attributed to the terminal (`Probe.swift`). */
const UNISOLATED_DETAIL = "could not take its own permission identity";

/**
 * macOS `setup`: run the helper once with its narration captured (it still
 * registers the app with TCC and opens the panes), then wait on the probe,
 * which is the truth about the grants (fix/desktop-setup-concise). Append-only
 * output, so it reads the same piped. Never prints `status`'s `next:` row.
 */
async function setupMac(helper: string, deps: DesktopCmdDeps): Promise<number> {
  const platform = "darwin";
  await (deps.runHelperQuiet ?? deps.runHelper)(helper, ["--setup"]);
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? Date.now;
  const timeoutMs = deps.setupTimeoutMs ?? SETUP_TIMEOUT_MS;
  const start = now();
  const printReport = (report: ProbeReport): number => {
    const printed = statusReport({ helperPath: helper, report, platform });
    deps.out(`${printed.lines.join("\n")}\n`);
    return 1;
  };
  let prev: SetupGrants | undefined;
  for (;;) {
    if (deps.signal?.aborted === true) {
      deps.out(`${SETUP_INTERRUPTED_LINE}\n`);
      return 130;
    }
    const report = await deps.probe(helper);
    // A helper error, a timeout or an older helper without `grants`: nothing to wait on.
    if (report.kind !== "probe" || report.probe.grants === undefined) return printReport(report);
    const grants = report.probe.grants;
    // A helper that could not take its own identity refuses `--setup`: no toggle fixes it, so end with its detail.
    if (report.probe.detail?.includes(UNISOLATED_DETAIL) === true) return printReport(report);
    const usable = rowExit(desktopRow({ kind: "probed", platform, report })) === 0;
    // `undefined` (an older helper) counts as granted: nothing to wait on.
    if (
      grants.screenRecording &&
      grants.accessibility &&
      grants.inputMonitoring !== false &&
      !usable
    )
      return printReport(report);
    const lines = setupStep(prev, grants, PICKER_PROMPT_NOTE);
    if (lines.length > 0) deps.out(`${lines.join("\n")}\n`);
    if (usable) return 0;
    prev = grants;
    if (now() - start >= timeoutMs) {
      deps.out(`${setupTimeoutLines(grants, Math.round(timeoutMs / 60_000)).join("\n")}\n`);
      return 1;
    }
    await sleep(deps.setupPollMs ?? SETUP_POLL_MS);
  }
}

/**
 * One `probe` on the helper, bounded — the CLI's own child (`status` runs outside
 * any daemon, and the link's job is the daemon's long-lived one). stdin EOF is
 * how the helper is asked to leave, the same rule the daemon uses.
 */
export async function probeWithHelper(path: string, timeoutMs = 2000): Promise<ProbeReport> {
  let proc: Subprocess<"pipe", "pipe", "pipe">;
  try {
    proc = Bun.spawn([path], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  } catch (error) {
    return { kind: "error", code: "internal", message: `cannot start the helper: ${error}` };
  }
  try {
    // `stdin: "pipe"` always yields a sink (the type says so); no null branch is needed.
    const stdin = proc.stdin;
    stdin.write(encodeDesktopRequest({ id: 1, op: "probe", protocol: DESKTOP_HELPER_PROTOCOL }));
    stdin.flush();
    const line = await firstLine(proc.stdout, timeoutMs);
    if (line === undefined) return { kind: "timeout" };
    const reply = parseDesktopReply(line);
    if (reply === null) {
      return {
        kind: "error",
        code: "internal",
        message: "the desktop helper sent a malformed reply",
      };
    }
    if (!reply.ok) return { kind: "error", code: reply.error.code, message: reply.error.message };
    const parsed = DesktopProbeResult.safeParse(reply.result);
    if (!parsed.success) {
      return {
        kind: "error",
        code: "internal",
        message: "the desktop helper sent a malformed probe",
      };
    }
    return { kind: "probe", probe: parsed.data };
  } finally {
    try {
      proc.stdin?.end();
    } catch {
      // already closed
    }
    proc.kill();
  }
}

/** The first complete line of a stream, or `undefined` on the timeout. */
async function firstLine(
  stream: ReadableStream<Uint8Array> | null,
  timeoutMs: number,
): Promise<string | undefined> {
  if (stream === null) return undefined;
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const read = (async (): Promise<string | undefined> => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return undefined;
      buffer += decoder.decode(value, { stream: true });
      const newline = buffer.indexOf("\n");
      if (newline >= 0) return buffer.slice(0, newline);
    }
  })();
  const timer = new Promise<undefined>((resolve) => {
    setTimeout(() => resolve(undefined), timeoutMs).unref?.();
  });
  try {
    return await Promise.race([read, timer]);
  } finally {
    void reader.cancel().catch(() => {});
  }
}
