/**
 * `tentacle attach <x>` — WHERE the target is, and nothing else
 * (docs/eval/session-verbs.md, slice A): ONE verb for "put this terminal on a
 * live session, wherever it lives". Pure: every index it reads is a fact this
 * laptop already holds (the kept index, the paired-computer store, the daemon
 * records, `ps`'s live sessions), so unification adds a ROUTER — never a new
 * session path and never a trust source a pod could supply (AGENTS §7).
 *
 * The order is the plan's, first rule that applies wins. `main` dispatches on
 * the answer: `url` and `computer` go to today's `connect` bodies, `workload` to
 * today's `attach` body, `error` is one line (and, for a wrong-kind flag, exit 2
 * — nothing is dialled).
 */
import type { DaemonRecord } from "@tentacle/daemon";
import { formatMount } from "./kept.ts";
import { isIdArg, isPathArg, shellFolder } from "./ps-how.ts";
import type { PsSession } from "./ps-view.ts";
import { type Voice, createVoice } from "./say.ts";
import { pickDaemon } from "./serve-pick.ts";
import { untrustedText } from "./untrusted-text.ts";

/** The engine words a `<engine>:<name>` qualifier may name (`ps`'s ENGINE column). */
export const QUALIFIER_ENGINES: readonly string[] = ["daemon", "docker", "podman", "kubernetes"];

/** A token path's flags: a paired computer takes none of them. */
const TOKEN_FLAGS = ["token", "token-command", "ca-cert", "insecure-skip-tls-verify"] as const;
/** A container/pod's flags: a daemon takes none of them. */
const ENGINE_VALUE_FLAGS = ["engine", "namespace", "container", "context", "bin-dir"] as const;
const ENGINE_BOOL_FLAGS = ["insecure-docker-tcp"] as const;
/** `SESSION_MODEL`: a workload applies a model, a daemon serves its own. */
const MODEL_FLAGS = ["model", "profile"] as const;

/** What this laptop knows, handed in: the router reads no file and dials nothing. */
export interface AttachIndexes {
  readonly cwd: string;
  readonly home: string;
  /** The kept index: a workload this laptop created or adopted. */
  readonly workloads: readonly { readonly name: string; readonly engine: string }[];
  /** The paired computers' names (`connect-store`). */
  readonly computers: readonly string[];
  /** This Mac's daemon records (`readDaemonRecords`). */
  readonly daemons: readonly DaemonRecord[];
  /** Is that pid alive now (`ps`'s own predicate). */
  readonly alive: (pid: number) => boolean;
  /** `ps`'s live sessions — asked only for an id-shaped argument, else empty. */
  readonly sessions: readonly PsSession[];
  /** Their short ids as `ps` prints them. */
  readonly shorts: ReadonlyMap<string, string>;
}

/** What to open. `id`: the FULL session id to `--resume` (a prefix is expanded here). */
export type AttachTarget =
  | { readonly kind: "url"; readonly url: string; readonly id?: string }
  | { readonly kind: "computer"; readonly name: string; readonly id?: string }
  | {
      readonly kind: "workload";
      readonly name: string;
      readonly engine?: string;
      readonly id?: string;
    }
  /** `code` 2: the words were wrong (flags of the other kind); 1: the target is not there. */
  | { readonly kind: "error"; readonly message: string; readonly code: 1 | 2 };

const INDENT = "        ";
const error = (message: string, code: 1 | 2 = 1): AttachTarget => ({
  kind: "error",
  message,
  code,
});

/** Only a plain word may sit in a command a person copies. */
const plain = (word: string): boolean => untrustedText(word) === word;

/** The command that opens a workload, said as a person types it. */
const workloadCommand = (name: string, engine?: string): string =>
  `tentacle attach ${untrustedText(name)}${engine !== undefined ? ` --engine ${engine}` : ""}`;

/** The daemon running for `folder`, or the refusal that names what to start. */
function daemonAt(
  folder: string,
  shown: string,
  idx: AttachIndexes,
  missing = folderRefusal(folder, shown, idx),
): AttachTarget {
  const pick = pickDaemon({ records: idx.daemons, cwd: folder, alive: idx.alive });
  if (pick.kind === "found") {
    return { kind: "url", url: pick.url };
  }
  if (pick.kind === "refused") {
    // The pick's own line already names the way in (`attach` by URL, its flags).
    return error(`${shown}: ${pick.text}`);
  }
  return error(missing);
}

/** A folder with no daemon: say which folder, and the command that starts one. */
function folderRefusal(folder: string, shown: string, idx: AttachIndexes): string {
  const said = shellFolder(folder, idx.home) ?? shown;
  return `${shown} has no daemon running — start one: cd ${said} && tentacle daemon, then retry`;
}

/** A wrong-kind flag: one line, exit 2, nothing dialled. */
function wrongKind(
  flags: ReadonlyMap<string, string>,
  bools: ReadonlySet<string>,
  where: "daemon" | "computer" | "workload",
): AttachTarget | undefined {
  const given = [...flags.keys(), ...bools];
  const tokenFlag = (flag: string): boolean => (TOKEN_FLAGS as readonly string[]).includes(flag);
  const refused =
    where === "daemon"
      ? given.find(
          (flag) =>
            (ENGINE_VALUE_FLAGS as readonly string[]).includes(flag) ||
            (ENGINE_BOOL_FLAGS as readonly string[]).includes(flag) ||
            MODEL_FLAGS.includes(flag as "model" | "profile"),
        )
      : given.find(tokenFlag);
  if (refused === undefined) {
    return undefined;
  }
  if (where === "daemon") {
    return error(
      `--${refused} does not apply to a daemon session: it names a container or a model this daemon serves itself`,
      2,
    );
  }
  return error(
    where === "computer"
      ? `--${refused} does not apply to a paired computer: the pairing key replaces it`
      : `--${refused} does not apply to a container or pod: a pairing key replaces it (attach a ws(s):// URL for a daemon)`,
    2,
  );
}

/** A `ps` opener's place, as the route that opens it (rule 5). */
function targetOfOpener(
  session: PsSession,
  id: string,
  idx: AttachIndexes,
): AttachTarget | undefined {
  const opener = session.opener;
  switch (opener.kind) {
    case "window":
      return undefined;
    case "daemon": {
      if (opener.name !== undefined && idx.computers.includes(opener.name)) {
        return { kind: "computer", name: opener.name, id };
      }
      if (opener.refused === true) {
        return error(
          `${shortOf(id, idx)} is served by a daemon this laptop cannot dial unauthenticated\n${INDENT}pair it there: tentacle pair`,
        );
      }
      const at = daemonAt(opener.cwd, shownFolder(opener.cwd, idx), idx);
      return at.kind === "url" ? { ...at, id } : at;
    }
    case "pod":
      return {
        kind: "workload",
        name: opener.name,
        ...((opener.engine ?? session.engine) !== undefined
          ? { engine: opener.engine ?? session.engine }
          : {}),
        id,
      };
    case "none":
      return undefined;
  }
}

const shortOf = (id: string, idx: AttachIndexes): string => idx.shorts.get(id) ?? id;

function shownFolder(folder: string, idx: AttachIndexes): string {
  return plain(folder) ? formatMount(folder, idx.home) : "the daemon";
}

/** What a session open in another terminal answers (one writer class, AGENTS §7). */
function windowRefusal(session: PsSession, idx: AttachIndexes): AttachTarget {
  const { terminal } = session;
  const where =
    terminal === undefined
      ? ""
      : ` (${terminal.tty !== undefined ? `${terminal.tty}, ` : ""}pid ${terminal.pid})`;
  const id = session.id;
  return error(
    `${shortOf(id, idx)} is open in another terminal${where} — type /remote-control there (or open it from that window), then: tentacle attach ${id}`,
  );
}

/** Rule 5: an id-shaped argument, over the live sessions `ps` knows. */
function bySessionId(arg: string, idx: AttachIndexes): AttachTarget | undefined {
  const prefix = arg.toLowerCase();
  const matches = idx.sessions.filter((s) => s.id.toLowerCase().startsWith(prefix));
  if (matches.length > 1) {
    const ids = matches.map((s) => shortOf(s.id, idx)).join(", ");
    return error(
      `${untrustedText(arg)} matches ${matches.length} sessions (${ids}) — give more characters`,
    );
  }
  const match = matches[0];
  if (match === undefined) {
    return undefined;
  }
  if (match.opener.kind === "window") {
    return windowRefusal(match, idx);
  }
  return targetOfOpener(match, match.id, idx);
}

/**
 * The target `tentacle attach <arg>` opens, `flags`/`bools` deciding which kinds
 * accept them. Pure: same indexes in, same target out.
 */
export function routeAttach(
  arg: string,
  parsed: {
    readonly flags: ReadonlyMap<string, string>;
    readonly bools: ReadonlySet<string>;
  },
  idx: AttachIndexes,
): AttachTarget {
  const { flags, bools } = parsed;
  // 0. no argument: this folder's daemon (D4) — attach never starts one.
  if (arg === "") {
    return daemonAt(idx.cwd, "this folder", idx, noDaemonHere(idx));
  }
  // 1. a URL is that daemon (today's `connect <url>`).
  if (/^wss?:\/\//i.test(arg)) {
    return wrongKind(flags, bools, "daemon") ?? { kind: "url", url: arg };
  }
  // 2. a folder is the daemon running for it (local discovery).
  if (!plain(arg)) {
    // Text a copyable command must not carry: never a guessed target.
    return error(`${untrustedText(arg)} is not a name this laptop can open — see: tentacle ps`, 2);
  }
  if (isPathArg(arg)) {
    const folder = expandFolder(arg, idx);
    if (folder === undefined) {
      return error(`${untrustedText(arg)} is not a folder — see what is open: tentacle ps`, 2);
    }
    const at = daemonAt(folder, untrustedText(arg), idx);
    return at.kind === "url" ? (wrongKind(flags, bools, "daemon") ?? at) : at;
  }
  // 3. `<engine>:<name>` names the kind only (D5).
  const colon = arg.indexOf(":");
  if (colon > 0) {
    const engine = arg.slice(0, colon);
    const name = arg.slice(colon + 1);
    if (QUALIFIER_ENGINES.includes(engine) && name !== "") {
      return engine === "daemon"
        ? (wrongKind(flags, bools, "computer") ?? { kind: "computer", name })
        : (wrongKind(flags, bools, "workload") ?? { kind: "workload", name, engine });
    }
  }
  // 4. an exact NAME this laptop keeps — names before ids, so an id-shaped name
  //    (`cafe`) is never shadowed by a session id.
  const workload = idx.workloads.find((w) => w.name === arg);
  const computer = idx.computers.includes(arg);
  if (workload !== undefined && computer) {
    return error(
      [
        `${arg} is both a container/pod and a paired computer — say which:`,
        `${INDENT}tentacle attach ${workload.engine}:${arg}`,
        `${INDENT}tentacle attach daemon:${arg}`,
      ].join("\n"),
    );
  }
  if (computer) {
    return wrongKind(flags, bools, "computer") ?? { kind: "computer", name: arg };
  }
  if (workload !== undefined) {
    return wrongKind(flags, bools, "workload") ?? { kind: "workload", name: arg };
  }
  // 5. a session id `ps` knows, opened at its place.
  if (isIdArg(arg)) {
    const byId = bySessionId(arg, idx);
    if (byId !== undefined) {
      return byId;
    }
  }
  // 6. otherwise today's plain workload attach (a user's own pod keeps working);
  //    its not-found text points at `ps`.
  return wrongKind(flags, bools, "workload") ?? { kind: "workload", name: arg };
}

/** `arg` as an absolute folder (`~` and a relative path expanded on the laptop). */
function expandFolder(arg: string, idx: AttachIndexes): string | undefined {
  const home = idx.home.replace(/\/+$/, "");
  if (arg === "~") {
    return home;
  }
  if (arg.startsWith("~/")) {
    return `${home}/${arg.slice(2)}`;
  }
  if (arg.startsWith("/")) {
    return arg;
  }
  return arg.startsWith(".") ? resolveFrom(idx.cwd, arg) : undefined;
}

/** `<cwd>/<arg>` with `.`/`..` folded, no filesystem access. */
function resolveFrom(cwd: string, arg: string): string {
  const parts = [...cwd.split("/").filter(Boolean)];
  for (const part of arg.split("/")) {
    if (part === "" || part === ".") {
      continue;
    }
    if (part === "..") {
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return `/${parts.join("/")}`;
}

/** No-arg with no daemon: what to start, at this folder. */
function noDaemonHere(idx: AttachIndexes): string {
  const folder = shellFolder(idx.cwd, idx.home) ?? untrustedText(idx.cwd);
  return `no daemon runs for this folder — start one: tentacle daemon (or cd ${folder} && tentacle daemon), then retry`;
}

/**
 * `tentacle connect` became `tentacle attach` in v0.12 (docs/feat/session-verbs.md
 * Migration): it is a HIDDEN alias for ONE minor release — not in `--help`, one
 * deprecation line on stderr, then it RUNS as `attach` with the same arguments.
 * The line never repeats the arguments (a `--pair` line may carry a token).
 */
export function renamedConnect(
  args: readonly string[],
  say: Voice = createVoice({ colour: false }),
): string | undefined {
  if (args[0] !== "connect") {
    return undefined;
  }
  return say.warning("attach.deprecated", {
    what: "`tentacle connect` is now `tentacle attach`",
    why: "same arguments; `--pair` / `--forget` moved to `tentacle pair` · `connect` goes away in the next minor",
  });
}

/**
 * `connect`'s arguments (after the deprecation line), carried to the verb that
 * owns them now (docs/feat/session-verbs.md D1, D2): `attach`'s own arguments
 * untouched, except that `--pair <line>` becomes `pair <line>` — `connect` took
 * the line as a flag's VALUE (it had no positional for it), while `pair` takes
 * it as its positional, and `--pair` is not a `pair` flag at all. `--forget`
 * keeps its word: `pair` takes it too.
 */
export function connectAliasArgs(rest: readonly string[]): string[] {
  const at = rest.findIndex((word) => word === "--pair" || word.startsWith("--pair="));
  if (at >= 0) {
    const word = rest[at] ?? "";
    const separate = word === "--pair";
    const line = separate ? rest[at + 1] : word.slice("--pair=".length);
    const others = rest.filter((_, i) => i !== at && !(separate && i === at + 1));
    return ["pair", ...(line === undefined || line === "" ? [] : [line]), ...others];
  }
  const pairing = rest.some((word) => word === "--forget" || word.startsWith("--forget="));
  return [pairing ? "pair" : "attach", ...rest];
}

/**
 * Whether resolving `arg` needs `ps`'s live sessions at all: an id-shaped word
 * with no exact NAME in this laptop's indexes (names before ids, rule 4). Saves
 * a bounded gather for every ordinary `attach <name>` / `<folder>`.
 */
export function needsSessions(arg: string, idx: AttachIndexes): boolean {
  if (!isIdArg(arg)) {
    return false;
  }
  if (idx.workloads.some((w) => w.name === arg) || idx.computers.includes(arg)) {
    return false;
  }
  const colon = arg.indexOf(":");
  if (colon > 0 && QUALIFIER_ENGINES.includes(arg.slice(0, colon))) {
    return false;
  }
  return true;
}
