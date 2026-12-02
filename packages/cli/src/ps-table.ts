/**
 * Plain `tentacle ps` (docs/feat/ps-how-to-reach.md, owner amendment 2), pure: ONE
 * table, every live thing a row, `tui` and `daemon` engines next to docker,
 * podman and kubernetes, rows grouped by engine; under it one dim `open:` line
 * with the real commands. `-o wide` adds PID, PORT, AGE and HOST.
 */
import { basename } from "node:path";
import type { Kubeconfig } from "@tentacle/k8s";
import { type KeptRow, formatMount, padColumns, workloadCells } from "./kept.ts";
import { NO_HOW, howOf, howWorkload } from "./ps-how.ts";
import { type PsDaemonRow, type PsTui, type PsView, ageOf, shortIds } from "./ps-view.ts";
import { untrustedText } from "./untrusted-text.ts";

/** The workloads `ps` shows, as the kept index and the engines have them. */
export interface PsWorkloads {
  readonly rows: readonly KeptRow[];
  readonly kube?: Kubeconfig | undefined;
}

const HEADER = ["NAME", "ENGINE", "WHERE", "STATE", "SESSIONS"] as const;
const WIDE_HEADER = ["PID", "PORT", "AGE", "HOST"] as const;
const ENGINE_ORDER = ["docker", "podman", "kubernetes"];

interface Row {
  readonly cells: readonly string[];
  readonly wide: readonly string[];
  /** The command that opens it, when there is one to type. */
  readonly open?: string;
}

/** `2 · ttys000, phone`: how many it serves, then who is attached. */
const sessionsCell = (count: string, who: readonly string[]): string =>
  who.length === 0 ? count : `${count} · ${who.join(", ")}`;

const terminalOf = (tui: PsTui): string => tui.tty ?? `pid ${tui.pid}`;

function tuiRow(tui: PsTui, shorts: ReadonlyMap<string, string>, home: string): Row {
  const short = tui.id !== null ? (shorts.get(tui.id) ?? tui.id) : undefined;
  return {
    cells: [
      short ?? "—",
      "tui",
      tui.folder,
      tui.state,
      sessionsCell(tui.id === null ? "0" : "1", [terminalOf(tui)]),
    ],
    wide: [String(tui.pid), "—", "—", "—"],
    // A local TUI is opened from its window: there is no command to type.
    ...(tui.opener.kind !== "window" ? { open: howOf(tui.opener, undefined, home) } : {}),
  };
}

/** Who is on a daemon: its terminals' ttys, `connect` (other terminals), `phone`… */
function daemonWho(daemon: PsDaemonRow, view: PsView): string[] {
  const served = new Set(daemon.served.map((s) => s.id));
  const here = view.tuis.filter(
    (tui) => tui.place === "daemon" && tui.id !== null && served.has(tui.id),
  );
  const { app, terminal, other, unknown } = daemon.clients;
  return [
    ...new Set(here.map(terminalOf)),
    ...(terminal > here.length ? ["connect"] : []),
    ...(app > 0 ? ["phone"] : []),
    ...(other > 0 ? ["other"] : []),
    // An older daemon says only that someone is attached.
    ...(unknown > 0 ? ["attached"] : []),
  ];
}

function daemonRow(daemon: PsDaemonRow, view: PsView, now: number, home: string): Row {
  const name = daemon.name !== "—" ? daemon.name : untrustedText(basename(daemon.cwd));
  const sessions =
    daemon.refused !== undefined
      ? `hidden (${daemon.refused === "tls" ? "TLS" : "token"})`
      : daemon.state !== "ok"
        ? daemon.state
        : sessionsCell(daemon.sessions, daemonWho(daemon, view));
  return {
    cells: [name || daemon.folder, "daemon", daemon.folder, `relay ${daemon.relay}`, sessions],
    wide: [String(daemon.pid), String(daemon.port), ageOf(now, daemon.startedAt), "—"],
    open: howOf(daemon.opener, undefined, home),
  };
}

function workloadRow(
  row: KeptRow,
  view: PsView,
  workloads: PsWorkloads,
  now: number,
  home: string,
): Row {
  const cells = workloadCells(row, now, home, workloads.kube);
  const [name = "", engine = "", host = "", , age = "", status = ""] = cells;
  const { entry } = row;
  // docker/podman: the MOUNT; kubernetes: the mount if known, else the namespace.
  const where =
    entry.mount === undefined && entry.engine === "kubernetes"
      ? untrustedText(entry.namespace ?? "—")
      : untrustedText(formatMount(entry.mount, home));
  const run = view.workloadSessions.find((r) => r.workload === entry.name && r.engine === engine);
  const tuis = view.tuis.filter(
    (tui) => tui.opener.kind === "pod" && tui.opener.name === entry.name && tui.engine === engine,
  );
  const ids = new Set([run?.session?.id, ...tuis.map((tui) => tui.id)].filter(Boolean));
  const pids = new Set([...(run?.pids ?? []), ...tuis.map((tui) => tui.pid)]);
  const who = [...pids].map((pid) => {
    const tui = view.tuis.find((t) => t.pid === pid);
    return tui !== undefined ? terminalOf(tui) : `pid ${pid}`;
  });
  const how = howWorkload({
    name: entry.name,
    engine: entry.engine,
    status: row.status,
    live: row.relay?.pid !== undefined,
    // Two kept workloads of one name: `attach` needs the engine to tell them apart.
    scoped: workloads.rows.filter((other) => other.entry.name === entry.name).length > 1,
  });
  return {
    cells: [name, engine, where, status, ids.size === 0 ? "—" : sessionsCell(`${ids.size}`, who)],
    wide: [String(row.relay?.pid ?? "—"), "—", age, host],
    // An engine's fix is not a way in: its notice under the table says it.
    ...(how.startsWith("tentacle ") ? { open: how } : {}),
  };
}

const engineRank = (row: KeptRow): number => ENGINE_ORDER.indexOf(row.entry.engine);

function table(rows: readonly Row[], wide: boolean): string[] {
  return padColumns([
    wide ? [...HEADER, ...WIDE_HEADER] : HEADER,
    ...rows.map((row) => (wide ? [...row.cells, ...row.wide] : row.cells)),
  ]);
}

/** `ps --daemons`: the daemon rows alone; no daemon keeps the header (`docker ps`). */
export function renderDaemonsOnly(
  view: PsView,
  now: number,
  home: string,
  wide: boolean,
): string[] {
  const rows = view.daemons.map((daemon) => daemonRow(daemon, view, now, home));
  return table(rows, wide);
}

/** Plain `ps`: the table and its `open:` line, or what to do when nothing is live. */
export function renderPsOverview(
  view: PsView,
  now: number,
  home: string,
  workloads: PsWorkloads,
  options: { readonly wide?: boolean; readonly dim?: (text: string) => string } = {},
): string[] {
  const dim = options.dim ?? ((text: string) => text);
  const shorts = shortIds(view);
  const rows = [
    ...view.tuis.map((tui) => tuiRow(tui, shorts, home)),
    ...view.daemons.map((daemon) => daemonRow(daemon, view, now, home)),
    ...[...workloads.rows]
      .sort((a, b) => engineRank(a) - engineRank(b))
      .map((row) => workloadRow(row, view, workloads, now, home)),
  ];
  if (rows.length === 0) {
    return [
      "No TUIs, daemons or workloads.",
      dim("start one: tentacle  ·  keep one running for your phone: tentacle daemon --pair"),
    ];
  }
  const open = [...new Set(rows.flatMap((row) => row.open ?? []))].filter((how) => how !== NO_HOW);
  return [
    ...table(rows, options.wide === true),
    ...(open.length > 0 ? [dim(`open: ${open.join(" · ")}`)] : []),
  ];
}
