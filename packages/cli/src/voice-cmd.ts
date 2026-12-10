/**
 * `tentacle voice setup|status` (docs/feat/voice-dictation.md §6).
 *
 * Both run OUTSIDE Ink, so plain printing and inherited stdio are allowed here —
 * the AGENTS §7 rule ("never write raw to the terminal while Ink owns it") is
 * about the alt-screen, and no TUI is mounted in this path.
 *
 * The work itself is the helper's: `setup` downloads the models (Parakeet only —
 * Apple's engine needs no download for the Mac's own language), `status` prints
 * what is installed. This module owns the dispatch, the not-found notice and the
 * usage errors, and nothing else; the deciding lives in `voice-cmd.ts`'s helpers
 * so it is testable without a child process.
 */
import { existsSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { helperPathCandidates } from "@tentacle/tui";
import type { VoiceConfig } from "@tentacle/tui";
import type { Subprocess } from "bun";
import { EXIT } from "./exit-code.ts";
import { tildePath } from "./pod-stderr-log.ts";
import { type Message, type Voice, msg } from "./say.ts";
import {
  VOICE_BY_HAND,
  type VoiceFacts,
  nextLine,
  rowExit,
  runRemove,
  voiceRow,
} from "./setup-status-view.ts";

/** What `setup`/`status` need from the outside world (injectable for a test). */
export interface VoiceCmdDeps {
  readonly configDir: string;
  readonly execPath: string;
  readonly config: VoiceConfig;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  /** The ONE voice (docs/feat/cli-voice-subcommands.md OD1). */
  readonly say: Voice;
  /** Run the helper with inherited stdio and return its exit code. */
  readonly runHelper: (path: string, args: readonly string[]) => Promise<number>;
  /** Does this path exist? (`existsSync` in production.) */
  readonly exists?: (path: string) => boolean;
  /** Is this a Mac at all? Voice is a macOS feature. */
  readonly platform?: string;
  /**
   * `--yes` as the PARSER saw it. `ARGS.voice` declares it a bool, so it never
   * reaches `positional`; without this the flag was silently dropped and
   * `setup` prompted anyway (Review round 1, MEDIUM 7).
   */
  readonly yes?: boolean;
  /**
   * Run the helper with stdout CAPTURED (read-only `status`); `null` = it timed
   * out or could not start. Production: `runHelperCaptured`.
   */
  readonly capture: (
    path: string,
    args: readonly string[],
  ) => Promise<{ readonly code: number; readonly stdout: string } | null>;
  /** A terminal to confirm `remove` on; none → refuse. */
  readonly ask?: (question: string) => Promise<string>;
  /** Delete one path (`rmSync` recursive in production). */
  readonly removePath?: (path: string) => void;
}

/** The usage line, so `main` and the tests agree on one string. */
export const VOICE_USAGE = "tentacle voice setup [--yes] | status | remove [--yes]";

/** What `voice status` / `tentacle status` read: the facts `voiceRow` decides on. */
export async function voiceFacts(
  deps: Pick<VoiceCmdDeps, "configDir" | "execPath" | "config" | "capture" | "exists" | "platform">,
): Promise<{
  readonly facts: VoiceFacts;
  readonly helper?: string;
  readonly searched: readonly string[];
}> {
  if ((deps.platform ?? process.platform) !== "darwin") {
    return { facts: { kind: "unsupported" }, searched: [] };
  }
  const searched = helperPathCandidates({
    execPath: deps.execPath,
    configDir: deps.configDir,
    config: deps.config,
  });
  const exists = deps.exists ?? existsSync;
  const helper = searched.find((path) => exists(path));
  if (helper === undefined) return { facts: { kind: "absent" }, searched };
  const run = await deps.capture(helper, statusArgs(deps.config));
  return { facts: { kind: "helper", enabled: deps.config.enabled, run }, helper, searched };
}

function statusArgs(config: VoiceConfig): string[] {
  return [
    "status",
    ...(config.modelsDir === undefined ? [] : ["--models-dir", config.modelsDir]),
    "--engine",
    config.engine,
  ];
}

/** The notice a missing helper earns: what the user can DO, never a silent exit. */
export function helperMissingNotice(searched: readonly string[]): Message {
  return msg.error("voice.helper_missing", {
    what: "Voice helper not found",
    why: [
      `searched: ${searched.map((p) => tildePath(p)).join(", ")}`,
      "install: curl -fsSL tentacle.so/install | sh (from source: bun run voice:build, or set voice.helperPath)",
    ].join("\n"),
    exit: EXIT.failed,
  });
}

/**
 * Dispatch `tentacle voice <verb>`. Returns the process exit code.
 *
 * Unknown or missing verb → usage on stderr and 1, like every other subcommand
 * (`tentacle devices`' `unknown argument`, `main.ts:238-266`).
 */
export async function voiceCommand(
  positional: readonly string[],
  deps: VoiceCmdDeps,
): Promise<number> {
  const [verb, ...rest] = positional;
  if (verb !== "setup" && verb !== "status" && verb !== "remove") {
    deps.err(
      deps.say.error("usage.invalid", {
        what: verb === undefined ? "Missing argument" : `Unknown argument ${JSON.stringify(verb)}`,
        usage: VOICE_USAGE,
        exit: EXIT.usage,
      }),
    );
    return EXIT.usage;
  }
  // A stray word after the verb is an error, not something to guess at.
  if (verb === "status" && rest.length > 0) {
    deps.err(
      deps.say.error("usage.invalid", {
        what: `Unexpected argument ${JSON.stringify(rest[0])}`,
        usage: VOICE_USAGE,
        exit: EXIT.usage,
      }),
    );
    return EXIT.usage;
  }
  if (verb !== "status" && rest.some((word) => word !== "--yes" && word !== "-y")) {
    const bad = rest.find((word) => word !== "--yes" && word !== "-y");
    deps.err(
      deps.say.error("usage.invalid", {
        what: `Unexpected argument ${JSON.stringify(bad)}`,
        usage: VOICE_USAGE,
        exit: EXIT.usage,
      }),
    );
    return EXIT.usage;
  }
  // The confirmation, from EITHER the parser's bools or a literal word: `main`
  // passes `--yes` through `bools`, a direct caller may still type it.
  const yes = deps.yes === true || rest.includes("--yes") || rest.includes("-y");

  if ((deps.platform ?? process.platform) !== "darwin") {
    // Not an error: the setting exists, the platform cannot honour it.
    deps.err("voice dictation is a macOS feature (the helper captures the Mac's microphone)\n");
    return 1;
  }

  if (verb === "remove") {
    // Only what `setup` wrote: the downloaded models. Never the config (D5).
    const dir = modelsDirFor(deps.configDir, deps.config);
    return runRemove(
      "voice",
      { paths: (deps.exists ?? existsSync)(dir) ? [dir] : [], byHand: VOICE_BY_HAND },
      {
        out: deps.out,
        err: deps.err,
        remove: deps.removePath ?? ((p) => rmSync(p, { recursive: true, force: true })),
        ...(yes ? { yes: true } : {}),
        ...(deps.ask === undefined ? {} : { ask: deps.ask }),
      },
    );
  }

  const candidates = helperPathCandidates({
    execPath: deps.execPath,
    configDir: deps.configDir,
    config: deps.config,
  });
  // The switch itself, before the helper's own report: voice ships OFF
  // (feat/voice-off-by-default), so `status` — the command a user runs when it
  // is not working — is where they learn the key to turn it on.
  if (verb === "status") {
    deps.out(
      deps.config.enabled
        ? "voice: enabled\n"
        : 'voice: disabled — set "voice": { "enabled": true } in the config\n',
    );
  }
  const exists = deps.exists ?? existsSync;
  const helper = candidates.find((path) => exists(path));
  if (helper === undefined) {
    deps.err(deps.say.render(helperMissingNotice(candidates)));
    return 1;
  }

  if (verb === "setup") {
    // Inherited stdio: the helper's prompts are what the person answers.
    const code = await deps.runHelper(helper, [
      "setup",
      ...(yes ? ["--yes"] : []),
      ...(deps.config.modelsDir === undefined ? [] : ["--models-dir", deps.config.modelsDir]),
    ]);
    if (code !== 0) return code;
    // Then one read-only status: the row, and how the microphone gets asked (D4).
    const run = await deps.capture(helper, statusArgs(deps.config));
    const row = voiceRow({ kind: "helper", enabled: deps.config.enabled, run });
    const next = nextLine(row);
    deps.out(`voice: ${row.state}\n${next === undefined ? "" : `${next}\n`}`);
    return 0;
  }

  // `status`: the SAME helper status, captured, re-printed verbatim, then the row's next step.
  const run = await deps.capture(helper, statusArgs(deps.config));
  if (run !== null) deps.out(run.stdout.endsWith("\n") ? run.stdout : `${run.stdout}\n`);
  const row = voiceRow({ kind: "helper", enabled: deps.config.enabled, run });
  const next = nextLine(row);
  if (row.health === "broken") deps.out(`voice: ${row.state}\n`);
  if (next !== undefined) deps.out(`${next}\n`);
  return rowExit(row);
}

/** The helper's read-only runner: stdout captured, bounded; `null` = timeout / cannot start. */
export async function runHelperCaptured(
  path: string,
  args: readonly string[],
  timeoutMs = 5000,
): Promise<{ code: number; stdout: string } | null> {
  let proc: Subprocess<"ignore", "pipe", "ignore">;
  try {
    proc = Bun.spawn([path, ...args], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  } catch {
    return null;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  const done = (async () => {
    const stdout = await new Response(proc.stdout as ReadableStream).text();
    return { code: await proc.exited, stdout };
  })();
  try {
    const result = await Promise.race([done, timeout]);
    if (result === null) proc.kill();
    return result;
  } finally {
    clearTimeout(timer);
  }
}

/** The helper's real runner: inherited stdio, no Ink mounted (safe, see header). */
export async function runHelperInherited(path: string, args: readonly string[]): Promise<number> {
  const proc = Bun.spawn([path, ...args], {
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });
  return proc.exited;
}

/** Where `voice setup`'s models land, for the size line it prints first. */
export function modelsDirFor(configDir: string, config: VoiceConfig): string {
  return config.modelsDir ?? resolve(configDir, "voice", "models");
}
