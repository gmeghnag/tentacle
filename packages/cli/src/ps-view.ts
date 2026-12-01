/**
 * `tentacle ps`'s rows (docs/feat/tentacle-ps.md Design 4, ps-how-to-reach.md
 * D1/D7/D8), pure: no IO, no clock, no network. `ps-cmd.ts` gathers the facts
 * (daemon listings, the presence records, the kept runs), this module decides
 * every row of LIVE things — open TUIs, running daemons with the sessions they
 * serve, live runs — and the scripting views; `ps-table.ts` lays out plain
 * `ps`, `ps-how.ts` words the command that opens a row (AGENTS §7).
 *
 * Trust (AGENTS §7, a pod is not trusted): a title, a cwd, a state word coming
 * from a daemon, a pod or a presence file is `untrustedText`-cleaned before it
 * is a row's cell. `untrustedText` never changes what a row MEANS; a command is
 * built from the raw value and refused (`—`) when cleaning would alter it.
 */
import { shortSessionIds } from "@tentacle/core";
import type { DaemonRecord } from "@tentacle/daemon";
import { MAX_PAIRING_ADDRESSES, type SessionListEntry } from "@tentacle/protocol";
import { formatMount, padColumns } from "./kept.ts";
import { type Opener, type PairedComputer, howOf, pairedNameOf } from "./ps-how.ts";
import type { Presence } from "./tui-presence.ts";
import { untrustedText } from "./untrusted-text.ts";

/** Why a live daemon's sessions could not be listed (one words it, the row shows it). */
export type DaemonFault =
  | { readonly kind: "not_responding" }
  | { readonly kind: "needs_token" }
  | { readonly kind: "tls" }
  /** `theirs` absent: the daemon did not say which version it is. */
  | { readonly kind: "other_version"; readonly theirs?: number }
  | { readonly kind: "too_old" }
  | { readonly kind: "failed"; readonly reason: string };

/** One live daemon: what it listed, or why it did not. */
export type DaemonFact =
  | {
      readonly kind: "listed";
      readonly record: DaemonRecord;
      readonly entries: readonly SessionListEntry[];
      /** The listing stopped at the bound (`PS_DAEMON_TIMEOUT_MS`): rows so far shown. */
      readonly cut?: boolean;
    }
  | { readonly kind: "fault"; readonly record: DaemonRecord; readonly fault: DaemonFault };

/** A kept detached run's laptop-side state (`relayRow`): never an engine call. */
export interface RunFact {
  readonly name: string;
  readonly engine: string;
  /** `run-state.ts`'s `statusOf` text: `attached`, `idle · not saved`… */
  readonly state: string;
  readonly attached: readonly number[];
  readonly sessionId?: string;
  /** Its relay is alive (`KeptRelay.pid`): the session on it is live, not a record. */
  readonly live: boolean;
}

/** Everything the list is built from: IO's answer, gathered in parallel. */
export interface PsFacts {
  readonly daemons: readonly DaemonFact[];
  /** Live terminals (`readPresence`). */
  readonly presence: readonly Presence[];
  /** Kept runs (laptop files only: `ps` never dials an engine, OD4). */
  readonly runs: readonly RunFact[];
  /** Every kept index entry (what `attach <name>` can resolve); absent: the runs. */
  readonly kept?: readonly { readonly name: string; readonly engine: string }[];
  /** Unreadable / unknown-version files, one line each (OD6). */
  readonly problems: readonly string[];
  /** pid → tty name (`ttys000`) of a live terminal; absent: unknown. */
  readonly ttys?: ReadonlyMap<number, string>;
  /** The laptop's paired computers (name + addresses): a daemon's NAME. */
  readonly computers?: readonly PairedComputer[];
}

/** One live session: a daemon's sub-line, a run's sub-line, a `--sessions` row. */
export interface PsSession {
  /** The full uid. */
  readonly id: string;
  readonly title: string;
  /** Plain words: `on daemon blog`, `only in this terminal`, `in docker ssa`. */
  readonly what: string;
  readonly state: string;
  readonly clients: string;
  /** What opens it (`howOf`, with the row's short id). */
  readonly opener: Opener;
  /** The terminal holding it (a TUI's session). */
  readonly terminal?: { readonly pid: number; readonly tty?: string };
  /** Of a pod session. */
  readonly engine?: string;
}

/** One open TUI (a presence record): one physical window. */
export interface PsTui {
  /** `null` before the session is opened. */
  readonly id: string | null;
  readonly title?: string;
  readonly what: string;
  readonly place: Presence["place"]["kind"];
  /** `—` for a TUI on a pod (its cwd is not a folder of this Mac). */
  readonly folder: string;
  readonly pid: number;
  readonly tty?: string;
  readonly state: string;
  readonly opener: Opener;
  readonly engine?: string;
}

/** One running daemon, with the sessions it serves now. */
export interface PsDaemonRow {
  readonly folder: string;
  /** The raw folder: what a command and a folder argument are matched on. */
  readonly cwd: string;
  /** The paired name of this daemon, `—` when it is not paired here. */
  readonly name: string;
  readonly pid: number;
  readonly port: number;
  readonly startedAt: number;
  /** The clients on its listed sessions, summed; `unknown`: attached, kind unsaid. */
  readonly clients: {
    readonly app: number;
    readonly terminal: number;
    readonly other: number;
    readonly unknown: number;
  };
  /** The non-archived sessions listed; `N+` when the listing was cut; `?` unlisted. */
  readonly sessions: string;
  /** Whether it runs with the relay enabled (`relayWord`), not "connected now". */
  readonly relay: "on" | "off" | "?";
  readonly state: string;
  /** Why `ps` cannot dial it: its sessions are `hidden`, with a footnote. */
  readonly refused?: "needs_token" | "tls";
  readonly opener: Opener;
  /** A session two records list (a hand-over) is under the first only. */
  readonly served: readonly PsSession[];
}

/** A live run: its relay is alive, or a terminal says it is on that workload. */
export interface PsRun {
  /** The raw workload name: what a kept row is matched on. */
  readonly workload: string;
  readonly name: string;
  readonly engine: string;
  readonly state: string;
  readonly pids: readonly number[];
  readonly session?: PsSession;
}

export interface PsView {
  /** One per presence record, newest first. */
  readonly tuis: readonly PsTui[];
  /** One per daemon record, in record order. */
  readonly daemons: readonly PsDaemonRow[];
  /** The live runs, by name. */
  readonly workloadSessions: readonly PsRun[];
  /** Dim lines on STDERR: unreadable files, a cut listing. */
  readonly notes: readonly string[];
}

/** `now`, `Nm`, `Nh`, `Nd`: a future stamp is `?`. */
export function ageOf(now: number, since: number): string {
  const ms = now - since;
  if (!Number.isFinite(ms) || ms < 0) {
    return "?";
  }
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) {
    return "now";
  }
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/** A count of terminals: `1 term`, `2 terms`. */
function termCount(n: number): string {
  return `${n} ${n === 1 ? "term" : "terms"}`;
}

/** The CLIENTS cell of a listed daemon session: its own breakdown, else what it says. */
function clientsCell(entry: SessionListEntry): string {
  const clients = entry.clients;
  if (clients !== undefined) {
    const parts: string[] = [];
    if (clients.app > 0) {
      parts.push(clients.app === 1 ? "phone" : `${clients.app} phones`);
    }
    if (clients.terminal > 0) {
      parts.push(termCount(clients.terminal));
    }
    if (clients.other > 0) {
      parts.push(`${clients.other} other`);
    }
    return parts.length === 0 ? "—" : parts.join(", ");
  }
  // An older daemon: `attached` alone cannot say who — never a guessed breakdown (OD3).
  return entry.attached === 0 ? "—" : `${entry.attached} clients`;
}

/** STATE of a daemon session: running, waiting on the user, else idle for how long. */
function stateCell(entry: SessionListEntry, now: number): string {
  if (entry.running) {
    return "turn running";
  }
  const asks = entry.asks ?? 0;
  if (asks > 0) {
    return `waiting for you (${asks})`;
  }
  return `idle ${ageOf(now, entry.updatedAt)}`;
}

export function faultState(fault: DaemonFault): string {
  switch (fault.kind) {
    case "not_responding":
      return "not responding";
    case "needs_token":
      return "needs a token";
    case "tls":
      return "TLS — not asked";
    case "other_version":
      return `other version${fault.theirs !== undefined ? ` (v${fault.theirs})` : ""}`;
    case "too_old":
      return "too old to list";
    case "failed":
      return `failed: ${untrustedText(fault.reason)}`;
  }
}

/**
 * The record carries no relay flag: `serve` appends `<relay>/d/<serveId>/e2e` to
 * `addresses` exactly when the relay is on. That one is LAST and the list is cut
 * at its cap, so a full list without it says nothing.
 */
function relayWord(record: DaemonRecord): PsDaemonRow["relay"] {
  const { serveId, addresses = [] } = record;
  if (serveId === undefined) {
    return "?";
  }
  if (addresses.some((address) => address.endsWith(`/d/${serveId}/e2e`))) {
    return "on";
  }
  return addresses.length >= MAX_PAIRING_ADDRESSES ? "?" : "off";
}

const folderOf = (cwd: string, home: string): string => untrustedText(formatMount(cwd, home));

function clientTotals(entries: readonly SessionListEntry[]): PsDaemonRow["clients"] {
  const total = { app: 0, terminal: 0, other: 0, unknown: 0 };
  for (const { clients, attached } of entries) {
    if (clients === undefined) {
      total.unknown += attached;
    } else {
      total.app += clients.app;
      total.terminal += clients.terminal;
      total.other += clients.other;
    }
  }
  return total;
}

function daemonRowOf(
  fact: DaemonFact,
  now: number,
  home: string,
  computers: readonly PairedComputer[],
  /** The uids already under an earlier daemon; this one adds its own. */
  shown: Set<string>,
): PsDaemonRow {
  const { record } = fact;
  const refused =
    fact.kind === "fault" && (fact.fault.kind === "needs_token" || fact.fault.kind === "tls")
      ? fact.fault.kind
      : undefined;
  const paired = pairedNameOf(record.serveId, computers);
  const opener: Opener = {
    kind: "daemon",
    cwd: record.cwd,
    ...(paired !== undefined ? { name: paired } : {}),
    ...(refused !== undefined ? { refused: true } : {}),
  };
  const folder = folderOf(record.cwd, home);
  const what = `on daemon ${paired !== undefined ? untrustedText(paired) : folder}`;
  const entries = fact.kind === "listed" ? fact.entries.filter((entry) => !entry.archived) : [];
  const served: PsSession[] = [];
  for (const entry of [...entries].sort(
    (a, b) => b.updatedAt - a.updatedAt || (a.sessionId < b.sessionId ? -1 : 1),
  )) {
    if (shown.has(entry.sessionId)) {
      continue;
    }
    shown.add(entry.sessionId);
    served.push({
      id: entry.sessionId,
      title: untrustedText(entry.title),
      what,
      state: stateCell(entry, now),
      clients: clientsCell(entry),
      opener,
    });
  }
  return {
    folder,
    cwd: record.cwd,
    name: paired !== undefined ? untrustedText(paired) : "—",
    pid: record.pid,
    port: record.port,
    startedAt: record.startedAt,
    clients: clientTotals(entries),
    // Never guessed for one that did not list.
    sessions: fact.kind === "fault" ? "?" : `${entries.length}${fact.cut === true ? "+" : ""}`,
    relay: relayWord(record),
    state: fact.kind === "fault" ? faultState(fact.fault) : "ok",
    ...(refused !== undefined ? { refused } : {}),
    opener,
    served,
  };
}

/**
 * The daemon a TUI on `daemon` is on: the one that lists its session, else the
 * one of its folder. Neither: the folder alone (the daemon of that folder).
 */
function daemonOfTui(live: Presence, daemons: readonly PsDaemonRow[]): PsDaemonRow | undefined {
  return (
    daemons.find((d) => d.served.some((s) => s.id === live.sessionId)) ??
    daemons.find((d) => d.cwd === live.cwd)
  );
}

function tuiOf(
  live: Presence,
  now: number,
  home: string,
  daemons: readonly PsDaemonRow[],
  ttys: ReadonlyMap<number, string>,
  kept: NonNullable<PsFacts["kept"]>,
): PsTui {
  const tty = ttys.get(live.pid);
  const base = {
    id: live.sessionId,
    ...(live.title !== undefined ? { title: untrustedText(live.title) } : {}),
    place: live.place.kind,
    folder: folderOf(live.cwd, home),
    pid: live.pid,
    ...(tty !== undefined ? { tty: untrustedText(tty) } : {}),
    state: live.turn === "running" ? "turn running" : `idle ${ageOf(now, live.since)}`,
  };
  switch (live.place.kind) {
    case "local":
      return { ...base, what: "only in this terminal", opener: { kind: "window" } };
    case "daemon": {
      const daemon = daemonOfTui(live, daemons);
      const label = daemon !== undefined && daemon.name !== "—" ? daemon.name : base.folder;
      return {
        ...base,
        what: `on daemon ${label}`,
        opener: daemon?.opener ?? { kind: "daemon", cwd: live.cwd },
      };
    }
    case "pod": {
      const { name } = live.place;
      const engine = untrustedText(live.place.engine);
      const named = kept.filter((entry) => entry.name === name);
      // `attach <name>` alone resolves only a name the index holds once, on this engine.
      const indexed = named.length === 1 && named[0]?.engine === live.place.engine;
      return {
        ...base,
        folder: "—",
        what: `in ${engine} ${untrustedText(name)}`,
        opener: { kind: "pod", name, ...(indexed ? {} : { engine: live.place.engine }) },
        engine,
      };
    }
  }
}

/** The session a TUI holds, as a session row. */
function sessionOfTui(tui: PsTui): PsSession | undefined {
  if (tui.id === null) {
    return undefined;
  }
  return {
    id: tui.id,
    title: tui.title ?? "—",
    what: tui.what,
    state: tui.state,
    clients: termCount(1),
    opener: tui.opener,
    terminal: { pid: tui.pid, ...(tui.tty !== undefined ? { tty: tui.tty } : {}) },
    ...(tui.engine !== undefined ? { engine: tui.engine } : {}),
  };
}

function runOf(run: RunFact, presence: readonly Presence[]): PsRun | undefined {
  const here = presence.filter((p) => p.place.kind === "pod" && p.place.name === run.name);
  // A run is a row only while something live backs it: its relay or a terminal.
  if (!run.live && here.length === 0) {
    return undefined;
  }
  const pids = [...new Set([...run.attached, ...here.map((p) => p.pid)])].sort((a, b) => a - b);
  const name = untrustedText(run.name);
  const engine = untrustedText(run.engine);
  const state = untrustedText(run.state);
  const title = here.find((p) => p.title !== undefined)?.title;
  return {
    workload: run.name,
    name,
    engine,
    state,
    pids,
    ...(run.sessionId !== undefined
      ? {
          session: {
            id: run.sessionId,
            title: title !== undefined ? untrustedText(title) : "—",
            what: `in ${engine} ${name}`,
            state,
            clients: pids.length === 0 ? "—" : termCount(pids.length),
            opener: { kind: "pod", name: run.name },
            engine,
          },
        }
      : {}),
  };
}

/** The rows of the LIVE things, each list in its documented order. */
export function psRows(facts: PsFacts, now: number, home: string): PsView {
  const notes: string[] = [...facts.problems];
  const computers = facts.computers ?? [];
  const ttys = facts.ttys ?? new Map<number, string>();
  const shown = new Set<string>();
  const daemons = facts.daemons.map((fact) => {
    if (fact.kind === "listed" && fact.cut === true) {
      notes.push(`listing of daemon pid ${fact.record.pid} cut at the timeout`);
    }
    return daemonRowOf(fact, now, home, computers, shown);
  });
  const tuis = [...facts.presence]
    .sort((a, b) => b.since - a.since || a.pid - b.pid)
    .map((live) => tuiOf(live, now, home, daemons, ttys, facts.kept ?? facts.runs));
  const workloadSessions = [...facts.runs]
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((run) => runOf(run, facts.presence) ?? []);
  return { tuis, daemons, workloadSessions, notes };
}

/**
 * Every live session, ONE row per uid: the daemons' (their truth wins a
 * hand-over in flight), then the terminals' own (newest first), then the runs'
 * (by name), then a pod session only a terminal knows.
 */
export function liveSessions(view: PsView): PsSession[] {
  const held = (pod: boolean): PsSession[] =>
    view.tuis
      .filter((tui) => (tui.place === "pod") === pod)
      .flatMap((tui) => sessionOfTui(tui) ?? []);
  const byUid = new Map<string, PsSession>();
  for (const session of [
    ...view.daemons.flatMap((d) => d.served),
    ...held(false),
    ...view.workloadSessions.flatMap((run) => run.session ?? []),
    ...held(true),
  ]) {
    if (!byUid.has(session.id)) {
      byUid.set(session.id, session);
    }
  }
  return [...byUid.values()];
}

/** The short id of every live uid, lengthened when two share a prefix. */
export function shortIds(view: PsView): Map<string, string> {
  return shortSessionIds(liveSessions(view).map((session) => session.id));
}

const SESSION_HEADER = ["ID", "WHAT", "STATE", "HOW TO OPEN IT"] as const;

/** `ps --sessions`: the flat table of live sessions; none ⇒ the header only. */
export function renderPsTable(view: PsView, home: string): string[] {
  const shorts = shortIds(view);
  return padColumns([
    SESSION_HEADER,
    ...liveSessions(view).map((s) => {
      const short = shorts.get(s.id) ?? s.id;
      return [short, s.what, s.state, howOf(s.opener, short, home)];
    }),
  ]);
}

/** One block per daemon (`--daemons -v`); `withSessions` (`ps -v`) adds theirs. */
export function renderDaemonVerbose(view: PsView, home: string, withSessions = false): string[] {
  const shorts = shortIds(view);
  return view.daemons.flatMap((d) => [
    `pid ${d.pid} · ${d.folder}`,
    `  name      ${d.name}`,
    `  port      ${d.port}`,
    `  sessions  ${d.sessions}`,
    `  relay     ${d.relay}`,
    `  state     ${d.state}`,
    `  how       ${howOf(d.opener, undefined, home)}`,
    ...(withSessions
      ? d.served.flatMap((s) => [
          `  session   ${s.id} · ${s.title}`,
          `    state   ${s.state}`,
          `    clients ${s.clients}`,
          `    how     ${howOf(s.opener, shorts.get(s.id) ?? s.id, home)}`,
        ])
      : []),
  ]);
}

/** `ps -v`: one block per TUI, daemon (with its sessions) and live run. */
export function renderPsVerbose(view: PsView, home: string): string[] {
  const shorts = shortIds(view);
  const shortOf = (id: string | null): string | undefined =>
    id !== null ? (shorts.get(id) ?? id) : undefined;
  return [
    ...view.tuis.flatMap((tui) => [
      `tui pid ${tui.pid} · ${tui.what}`,
      `  session   ${tui.id ?? "—"}${tui.title !== undefined ? ` · ${tui.title}` : ""}`,
      `  folder    ${tui.folder}`,
      `  tty       ${tui.tty ?? "—"}`,
      `  state     ${tui.state}`,
      `  how       ${howOf(tui.opener, shortOf(tui.id), home)}`,
    ]),
    ...renderDaemonVerbose(view, home, true),
    ...view.workloadSessions.flatMap((run) => [
      `workload ${run.name} · ${run.engine}`,
      `  session   ${run.session?.id ?? "—"}`,
      `  state     ${run.state}`,
      `  terminals ${run.pids.length === 0 ? "—" : run.pids.map((p) => `pid ${p}`).join(", ")}`,
      `  how       ${howOf({ kind: "pod", name: run.workload }, undefined, home)}`,
    ]),
  ];
}

/**
 * One note per daemon that did not list, for the views that show neither DAEMONS
 * nor the daemon blocks (`--sessions`, `-q`): its sessions are never silently gone.
 */
export function unlistedNotes(daemons: readonly PsDaemonRow[]): string[] {
  return daemons
    .filter((d) => d.state !== "ok")
    .map((d) => `sessions of daemon ${d.folder} (pid ${d.pid}) not listed: ${d.state}`);
}

/** `ps --daemons -q`: the pids, one per line. */
export function renderDaemonQuiet(daemons: readonly PsDaemonRow[]): string[] {
  return daemons.map((d) => String(d.pid));
}

/** `ps -q`: the short id of each live session, one per line. */
export function renderPsQuiet(view: PsView): string[] {
  const shorts = shortIds(view);
  return liveSessions(view).map((s) => shorts.get(s.id) ?? s.id);
}
