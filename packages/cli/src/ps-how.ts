/**
 * `tentacle ps`'s HOW TO OPEN IT (docs/feat/ps-how-to-reach.md D2/D3/D6), pure:
 * the exact command that opens a row, a daemon's paired NAME, and what
 * `tentacle connect <x>` answers for an `x` that is not a paired computer.
 *
 * Trust (AGENTS §7): every cell is display. A command is printed only when it is
 * EXACTLY the one that works — text that `untrustedText` would alter, or that is
 * not a plain word, makes the cell `—`, never a different command.
 */
import { resolve } from "node:path";
import { type KeptStatus, formatMount, unreachableFix } from "./kept.ts";
import type { PsSession } from "./ps-view.ts";
import { untrustedText } from "./untrusted-text.ts";

/** What `ps` needs of one paired computer (`connect-store.ts`'s record). */
export interface PairedComputer {
  readonly name: string;
  readonly addresses: readonly string[];
}

/** Where a row is opened from: the data `howOf` turns into a command. */
export type Opener =
  /** A TUI of another terminal on this Mac. */
  | { readonly kind: "window" }
  /** A session a daemon serves. `refused`: ps cannot dial that daemon. */
  | {
      readonly kind: "daemon";
      readonly cwd: string;
      readonly name?: string;
      readonly refused?: boolean;
    }
  /** `engine`: set when the kept index cannot resolve the name alone. */
  | { readonly kind: "pod"; readonly name: string; readonly engine?: string }
  | { readonly kind: "none" };

export const NO_HOW = "—";
const WINDOW_HOW = "from that window (or /remote-control there)";
/** A name or an id that may sit in a command as it is. */
const PLAIN_WORD = /^[A-Za-z0-9._-]+$/;
const SHORT_ID = /^[0-9a-f-]+$/i;

const plain = (word: string): boolean => untrustedText(word) === word && PLAIN_WORD.test(word);

/**
 * `cwd` as a shell argument: `~/` kept literal, the rest single-quoted when it
 * holds anything outside `[A-Za-z0-9_./-]`. `undefined` when `untrustedText`
 * would change it (never a command that is not the exact one).
 */
export function shellFolder(cwd: string, home: string): string | undefined {
  const shown = formatMount(cwd, home);
  if (shown === "—" || untrustedText(shown) !== shown) {
    return undefined;
  }
  if (shown === "~") {
    return shown;
  }
  const prefix = shown.startsWith("~/") ? "~/" : "";
  const rest = shown.slice(prefix.length);
  return /[^A-Za-z0-9_./-]/.test(rest) ? `${prefix}'${rest.replaceAll("'", "'\\''")}'` : shown;
}

/**
 * The paired name of the daemon with `serveId`: the laptop's own record whose
 * addresses hold `…/s/<serveId>/e2e` or `…/d/<serveId>/e2e`; two → the first by
 * name; none (or no `serveId`) → `undefined`.
 */
export function pairedNameOf(
  serveId: string | undefined,
  computers: readonly PairedComputer[],
): string | undefined {
  if (serveId === undefined || serveId === "") {
    return undefined;
  }
  const direct = `/s/${serveId}/e2e`;
  const relayed = `/d/${serveId}/e2e`;
  return computers
    .filter((c) => c.addresses.some((a) => a.endsWith(direct) || a.endsWith(relayed)))
    .map((c) => c.name)
    .sort()[0];
}

const ENGINES: readonly string[] = ["kubernetes", "docker", "podman"];

/**
 * `tentacle attach <name>`, with `--engine` when the name alone would not resolve
 * (a workload in no kept index falls back to the default engine). An engine
 * `attach` does not know makes no command.
 */
function attachHow(name: string, engine?: string): string {
  if (!plain(name) || (engine !== undefined && !ENGINES.includes(engine))) {
    return NO_HOW;
  }
  return `tentacle attach ${name}${engine !== undefined ? ` --engine ${engine}` : ""}`;
}

/** The command that opens `opener`; `short` names one session of it (`--resume`). */
export function howOf(opener: Opener, short: string | undefined, home: string): string {
  switch (opener.kind) {
    case "window":
      return WINDOW_HOW;
    case "pod":
      return attachHow(opener.name, opener.engine);
    case "none":
      return NO_HOW;
    case "daemon": {
      // A uid comes from the daemon: one that is not an id never reaches a command.
      if (short !== undefined && !SHORT_ID.test(short)) {
        return NO_HOW;
      }
      if (opener.name !== undefined && plain(opener.name)) {
        return `tentacle attach ${opener.name}${short !== undefined ? ` --resume ${short}` : ""}`;
      }
      const folder = shellFolder(opener.cwd, home);
      if (folder === undefined) {
        return NO_HOW;
      }
      if (opener.refused === true) {
        return `pair it: cd ${folder} && tentacle pair`;
      }
      // ONE verb (docs/eval/session-verbs.md): an id opens that session from
      // anywhere; a daemon row opens as the folder it serves.
      return short !== undefined ? `tentacle attach ${short}` : `tentacle attach ${folder}`;
    }
  }
}

/** A kept workload as the HOW cell reads it. */
export interface WorkloadHow {
  readonly name: string;
  readonly engine: Parameters<typeof unreachableFix>[0];
  readonly status: KeptStatus;
  /** Its relay is alive (`KeptRelay.pid`). */
  readonly live: boolean;
  /** The name is kept on more than one engine: the command names this one. */
  readonly scoped?: boolean;
}

export function howWorkload(w: WorkloadHow): string {
  switch (w.status.kind) {
    case "unreachable":
      return unreachableFix(w.engine, w.status.reason)?.how ?? NO_HOW;
    case "gone":
      return plain(w.name) ? `tentacle rm ${w.name}` : NO_HOW;
    case "state":
      return w.live || w.status.state === "running"
        ? attachHow(w.name, w.scoped === true ? w.engine : undefined)
        : NO_HOW;
    default:
      return NO_HOW;
  }
}

const INDENT = "        ";

/**
 * What the `attach`/pairing hints say for an `arg` that names no paired
 * computer, or `undefined` when it matches nothing `ps` knows. `sessions` is `liveSessions`
 * (one per uid), `shorts` their short ids as `ps` prints them, `daemons` the
 * openers of the running daemons.
 */
export function connectHint(
  arg: string,
  ctx: {
    readonly sessions: readonly PsSession[];
    readonly shorts: ReadonlyMap<string, string>;
    readonly daemons: readonly Opener[];
    readonly home: string;
    readonly cwd: string;
  },
): string | undefined {
  const shown = untrustedText(arg);
  if (isIdArg(arg)) {
    const prefix = arg.toLowerCase();
    const matches = ctx.sessions.filter((s) => s.id.toLowerCase().startsWith(prefix));
    const short = (s: PsSession): string => ctx.shorts.get(s.id) ?? s.id;
    if (matches.length > 1) {
      const ids = matches.map(short).join(", ");
      return `${shown} matches ${matches.length} sessions (${ids}) — give more characters`;
    }
    const match = matches[0];
    if (match !== undefined) {
      return sessionHint(shown, match, short(match), ctx.home);
    }
  }
  if (isPathArg(arg)) {
    const target = resolve(ctx.cwd, arg.startsWith("~") ? ctx.home + arg.slice(1) : arg);
    // The shell already expanded a typed `~`: an absolute folder reads `~/…` again.
    const said = arg.startsWith("/") ? untrustedText(formatMount(target, ctx.home)) : shown;
    const daemon = ctx.daemons.find(
      (d): d is Opener & { kind: "daemon" } => d.kind === "daemon" && resolve(d.cwd) === target,
    );
    if (daemon === undefined) {
      const folder = shellFolder(target, ctx.home);
      return folder === undefined
        ? undefined
        : `${said} is a folder with no daemon running\n${INDENT}start one: cd ${folder} && tentacle daemon, then: tentacle attach ${folder}`;
    }
    const paired =
      daemon.name !== undefined && plain(daemon.name)
        ? `its daemon is paired as '${daemon.name}'`
        : "its daemon is not paired with this computer";
    const how = howOf(daemon, undefined, ctx.home);
    return `${said} is a folder; ${paired}\n${INDENT}open it with: ${how}`;
  }
  return undefined;
}

/** A ≥4-character hex prefix: a `ps` ID. */
export const isIdArg = (arg: string): boolean => /^[0-9a-f]{4,}$/i.test(arg);
/** A folder as typed: it holds a `/` or starts with `~` or `.`. */
export const isPathArg = (arg: string): boolean => arg.includes("/") || /^[~.]/.test(arg);

/** Only an id- or path-shaped argument is worth asking the daemons about (OD5). */
export const hintable = (arg: string): boolean => isIdArg(arg) || isPathArg(arg);

function sessionHint(
  shown: string,
  session: PsSession,
  short: string,
  home: string,
): string | undefined {
  const { opener, terminal } = session;
  if (opener.kind === "window") {
    const where =
      terminal === undefined
        ? ""
        : ` (${terminal.tty !== undefined ? `${terminal.tty}, ` : ""}pid ${terminal.pid})`;
    return [
      `${shown} is open in another terminal${where}`,
      `${INDENT}open it from that window, or type /remote-control there to reach it`,
      `${INDENT}from here and from your phone`,
    ].join("\n");
  }
  const how = howOf(opener, short, home);
  if (opener.kind === "daemon") {
    const folder = untrustedText(formatMount(opener.cwd, home));
    return `${shown} is a session on daemon ${folder}, not a paired computer\n${INDENT}open it with: ${how}`;
  }
  if (opener.kind === "pod") {
    const engine = session.engine ?? "container";
    const noun = engine === "kubernetes" ? "pod" : "container";
    const name = untrustedText(opener.name);
    return `${shown} is a session in the ${engine} ${noun} ${name}, not a paired computer\n${INDENT}open it with: ${how}`;
  }
  return undefined;
}
