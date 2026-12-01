/**
 * Terminal presence (docs/feat/tentacle-ps.md Design 2, OD2): the ONE laptop
 * record that says "a TUI is on this session now". The session lock
 * (`.<uid>.lock`) cannot: it is taken per WRITE and released, so an open idle
 * session and a closed one look the same. Written by the TUI's own process,
 * read by `tentacle ps`, display only — a presence record gates nothing.
 *
 * `<configDir>/terminals/<pid>-<start>.json`, 0600 in a 0700 dir, atomic (temp
 * + rename), like a detached run's presence files (`run-state.ts`): the name
 * carries the process identity (pid + start time), so a dead holder — or a pid
 * a stranger now holds — is swept at the next read and never becomes a ghost
 * row. Strict parse, versioned: an unknown `v` is refused, REPORTED and left
 * untouched (AGENTS §7).
 */
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ProcOf, holderAlive } from "./pod-resident.ts";
import { laptopProc } from "./run-state.ts";

export const PRESENCE_VERSION = 1;
/** `<configDir>/terminals`. */
const PRESENCE_DIR = "terminals";
/** A title is one line of the table: cut, never wrapped. */
const TITLE_MAX = 80;
const NAME = /^(\d+)(?:-([0-9a-z]+))?\.json$/;

/** Where the TUI's session runs — the same three places a hop knows. */
export type PresencePlace =
  | { readonly kind: "local" }
  | { readonly kind: "daemon" }
  | { readonly kind: "pod"; readonly name: string; readonly engine: string };

export type PresenceTurn = "running" | "idle";

/** One live terminal's record. */
export interface Presence {
  readonly pid: number;
  /** `null` before the session is opened. */
  readonly sessionId: string | null;
  readonly cwd: string;
  readonly place: PresencePlace;
  readonly turn: PresenceTurn;
  /** When `turn` last changed (ms since epoch): `idle 12m` reads this. */
  readonly since: number;
  readonly title?: string;
}

/** A record file this build did not use, and why (never rewritten). */
export interface PresenceProblem {
  readonly path: string;
  readonly reason: string;
}

export interface PresenceRead {
  readonly live: readonly Presence[];
  readonly problems: readonly PresenceProblem[];
}

export function presenceDir(configDir: string): string {
  return join(configDir, PRESENCE_DIR);
}

export function presencePath(configDir: string, pid: number, start: string | undefined): string {
  return join(presenceDir(configDir), `${pid}${start !== undefined ? `-${start}` : ""}.json`);
}

/** One line, at most `TITLE_MAX` characters. */
function oneLine(title: string): string {
  return (
    title
      // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
      .replace(/[\u0000-\u001f\u007f]+/g, " ")
      .trim()
      .slice(0, TITLE_MAX)
  );
}

function parse(path: string): Presence | { readonly reason: string } {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    return { reason: `unreadable: ${(error as Error).message}` };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { reason: "not valid JSON" };
  }
  if (typeof value !== "object" || value === null) {
    return { reason: "not an object" };
  }
  const v = value as Record<string, unknown>;
  if (v.v !== PRESENCE_VERSION) {
    return { reason: `unknown version ${String(v.v)}` };
  }
  const place = v.place as Record<string, unknown> | undefined;
  const kind = place?.kind;
  const placeOk =
    kind === "local" ||
    kind === "daemon" ||
    (kind === "pod" && typeof place?.name === "string" && typeof place?.engine === "string");
  if (
    !placeOk ||
    typeof v.pid !== "number" ||
    !Number.isSafeInteger(v.pid) ||
    (v.sessionId !== null && typeof v.sessionId !== "string") ||
    typeof v.cwd !== "string" ||
    (v.turn !== "running" && v.turn !== "idle") ||
    typeof v.since !== "number" ||
    !Number.isFinite(v.since) ||
    (v.title !== undefined && typeof v.title !== "string")
  ) {
    return { reason: "not a presence record" };
  }
  return {
    pid: v.pid,
    sessionId: v.sessionId,
    cwd: v.cwd,
    place: place as unknown as PresencePlace,
    turn: v.turn,
    since: v.since,
    ...(v.title !== undefined ? { title: oneLine(v.title) } : {}),
  };
}

/**
 * Every live terminal's record, dead holders swept. An unreadable or
 * unknown-version record of a LIVE process is reported (path + reason) and left
 * untouched: `ps` shows the problem rather than hiding a terminal (OD6).
 */
export function readPresence(configDir: string, procOf: ProcOf): PresenceRead {
  let names: string[];
  try {
    names = readdirSync(presenceDir(configDir));
  } catch {
    return { live: [], problems: [] };
  }
  const live: Presence[] = [];
  const problems: PresenceProblem[] = [];
  for (const name of names) {
    const match = NAME.exec(name);
    const path = join(presenceDir(configDir), name);
    if (match === null) {
      continue;
    }
    const pid = Number(match[1]);
    const start = match[2];
    // A dead holder, or a pid a stranger now holds (another start time).
    if (!Number.isSafeInteger(pid) || pid <= 0 || !holderAlive({ pid, start }, procOf)) {
      rmSync(path, { force: true });
      continue;
    }
    const parsed = parse(path);
    if ("reason" in parsed) {
      problems.push({ path, reason: parsed.reason });
    } else {
      live.push(parsed);
    }
  }
  live.sort((a, b) => (a.pid < b.pid ? -1 : a.pid > b.pid ? 1 : 0));
  return { live, problems };
}

/** What a TUI says about itself, rewritten in place as the session moves. */
export interface PresenceTracker {
  /** Best-effort: a write failure is swallowed (presence is display only). */
  update(patch: Partial<Pick<Presence, "sessionId" | "place" | "turn" | "title" | "since">>): void;
  remove(): void;
}

/**
 * Keep this process's presence record current. `procOf` names the process (pid
 * + start time) in the file name; `now` pins the clock (tests). Never throws:
 * a TUI must not die because a file could not be written.
 */
export function trackPresence(input: {
  readonly configDir: string;
  readonly cwd: string;
  readonly place: PresencePlace;
  /** Default `laptopProc` (the real process table). */
  readonly procOf?: ProcOf;
  readonly pid?: number;
  readonly start?: string;
  readonly now?: () => number;
  readonly sessionId?: string | null;
  readonly title?: string;
}): PresenceTracker {
  const now = input.now ?? Date.now;
  const pid = input.pid ?? process.pid;
  const start = input.start ?? (input.procOf ?? laptopProc)(pid)?.start;
  const path = presencePath(input.configDir, pid, start);
  let record: Presence = {
    pid,
    sessionId: input.sessionId ?? null,
    cwd: input.cwd,
    place: input.place,
    turn: "idle",
    since: now(),
    ...(input.title !== undefined ? { title: oneLine(input.title) } : {}),
  };
  const write = (): void => {
    try {
      mkdirSync(presenceDir(input.configDir), { recursive: true, mode: 0o700 });
      const temp = `${path}.tmp`;
      writeFileSync(
        temp,
        JSON.stringify({
          v: PRESENCE_VERSION,
          pid: record.pid,
          sessionId: record.sessionId,
          cwd: record.cwd,
          place: record.place,
          turn: record.turn,
          since: record.since,
          ...(record.title !== undefined ? { title: record.title } : {}),
        }),
        { mode: 0o600 },
      );
      renameSync(temp, path);
    } catch {
      // Display only (OD2): an unwritable dir costs this terminal its row.
    }
  };
  write();
  return {
    update: (patch) => {
      const since =
        patch.turn !== undefined && patch.turn !== record.turn ? (patch.since ?? now()) : undefined;
      record = {
        ...record,
        ...patch,
        ...(since !== undefined ? { since } : {}),
        ...(patch.title !== undefined ? { title: oneLine(patch.title) } : {}),
      };
      write();
    },
    remove: () => {
      try {
        rmSync(path, { force: true });
      } catch {
        // Same: display only.
      }
    },
  };
}

/** A TUI session's `send`, as presence needs it (structural: the real one is richer). */
interface PresenceSession {
  readonly sessionId?: string | null;
  // biome-ignore lint/suspicious/noExplicitAny: mirrors the real controller's generic signature
  send: (...args: any[]) => AsyncIterable<unknown>;
}

/**
 * Wrap a controller so its `send` says `turn running` while the iterable is
 * consumed and `idle` when it ends OR throws (`/stop`, a transport error). The
 * controller is otherwise untouched — a Proxy, because `sessionId` is a getter
 * on the real session (a spread would freeze it at `null`).
 */
export function withPresence<C extends PresenceSession>(
  controller: C,
  tracker: PresenceTracker,
): C {
  const mark = (turn: PresenceTurn): void => {
    tracker.update({ turn });
  };
  return new Proxy(controller, {
    get(target, property, receiver) {
      if (property !== "send") {
        return Reflect.get(target, property, receiver);
      }
      return (...args: unknown[]) => {
        mark("running");
        const inner = target.send(...args);
        return (async function* present(): AsyncIterable<unknown> {
          try {
            yield* inner;
          } finally {
            mark("idle");
          }
        })();
      };
    },
  });
}
