/**
 * Plain `tentacle ps` (docs/feat/ps-how-to-reach.md D1/D5), pure: TUIS · DAEMONS ·
 * WORKLOADS — only LIVE things (`psRows`) and the kept workloads — each row ending
 * with the exact command that opens it. Three layouts (wide / compact / blocks),
 * one for the whole output. A conversation that is only a file is not here.
 */
import type { Kubeconfig } from "@tentacle/k8s";
import { type KeptRow, WORKLOAD_HEADER, padColumns, workloadCells } from "./kept.ts";
import { howOf, howWorkload } from "./ps-how.ts";
import { type PsDaemonRow, type PsSession, type PsView, shortIds } from "./ps-view.ts";

export type Layout = "wide" | "compact" | "blocks";

/** One session sub-line (a daemon's served session, a live run's session). */
interface Sub {
  readonly wide: readonly string[];
  readonly compact: readonly string[];
  readonly block: readonly string[];
}

interface Item {
  readonly wide: readonly string[];
  readonly compact: readonly string[];
  readonly block: readonly string[];
  readonly subs: readonly Sub[];
}

export interface PsSection {
  readonly title: "TUIS" | "DAEMONS" | "WORKLOADS";
  readonly wide: readonly string[];
  readonly compact: readonly string[];
  readonly items: readonly Item[];
  /** Under the table, on STDOUT: they explain a cell. */
  readonly footnotes: readonly string[];
}

/** The workloads `ps` shows, as the kept table has them. */
export interface PsWorkloads {
  readonly rows: readonly KeptRow[];
  readonly kube?: Kubeconfig | undefined;
}

const HOW = "HOW TO OPEN IT";
const MARKS = ["¹", "²"] as const;
/** The narrow-terminal words of two long cells (mockup «A 80»). */
const WINDOW_HOW_SHORT = "from that window, or /remote-control";
const shortState = (state: string): string => state.replace(/^waiting for you/, "waiting");

const item = (
  wide: readonly string[],
  compact: readonly string[],
  head: string,
  detail: string,
  how: string,
  subs: readonly Sub[] = [],
): Item => ({ wide, compact, block: [head, `  ${detail}`, `  → ${how}`], subs });

function sub(session: PsSession, short: string, home: string): Sub {
  const how = howOf(session.opener, short, home);
  return {
    wide: [short, session.title, session.state, session.clients, how],
    compact: [short, session.title, shortState(session.state), how],
    block: [`  ${short}  ${session.title} — ${session.state}`, `    → ${how}`],
  };
}

function tuiSection(view: PsView, shorts: Map<string, string>, home: string): PsSection {
  return {
    title: "TUIS",
    wide: ["ID", "WHAT", "FOLDER", "TERMINAL", "STATE", HOW],
    compact: ["ID", "WHAT", "STATE", HOW],
    items: view.tuis.map((tui) => {
      const short = tui.id !== null ? (shorts.get(tui.id) ?? tui.id) : undefined;
      const id = short ?? "—";
      const terminal = tui.tty !== undefined ? `${tui.tty} · pid ${tui.pid}` : `pid ${tui.pid}`;
      const how = howOf(tui.opener, short, home);
      const what =
        tui.place === "local" && tui.tty !== undefined ? `in terminal ${tui.tty}` : tui.what;
      return item(
        [id, tui.what, tui.folder, terminal, tui.state, how],
        [id, what, tui.state, tui.opener.kind === "window" ? WINDOW_HOW_SHORT : how],
        `${id}  ${tui.what}`,
        `${tui.folder} · ${terminal} · ${tui.state}`,
        how,
      );
    }),
    footnotes: [],
  };
}

/** One footnote per distinct reason, numbered in first-appearance order. */
function footnotesOf(daemons: readonly PsDaemonRow[]): {
  readonly mark: (reason: "needs_token" | "tls") => string;
  readonly lines: readonly string[];
} {
  const reasons = [...new Set(daemons.flatMap((d) => d.refused ?? []))];
  return {
    mark: (reason) => MARKS[reasons.indexOf(reason)] ?? "",
    lines: reasons.map((reason, i) => {
      const folders = daemons.filter((d) => d.refused === reason).map((d) => d.folder);
      const many = folders.length > 1;
      const subject = many ? `${folders.length} daemons` : (folders[0] ?? "");
      const them = many ? "them" : "it";
      const cause =
        reason === "needs_token"
          ? `${many ? "listen" : "listens"} on the network: ps has no token for ${them}`
          : `${many ? "serve" : "serves"} TLS: ps does not dial ${them}`;
      return `${MARKS[i]} ${subject} ${cause} — open ${them} to see ${many ? "their" : "its"} sessions`;
    }),
  };
}

function daemonSection(view: PsView, shorts: Map<string, string>, home: string): PsSection {
  const notes = footnotesOf(view.daemons);
  return {
    title: "DAEMONS",
    wide: ["FOLDER", "NAME", "PID", "PORT", "PHONES", "SESSIONS", HOW],
    compact: ["FOLDER", "PHONES", "SESSIONS", HOW],
    items: view.daemons.map((d) => {
      const phones = d.relay === "on" ? "yes" : d.relay === "off" ? "no" : "?";
      // A daemon that did not list says why in this cell; one ps cannot dial, below.
      const sessions =
        d.refused !== undefined
          ? `hidden ${notes.mark(d.refused)}`
          : d.state === "ok"
            ? d.sessions
            : d.state;
      const how = howOf(d.opener, undefined, home);
      return item(
        [d.folder, d.name, String(d.pid), String(d.port), phones, sessions, how],
        [d.folder, phones, sessions, how],
        `${d.folder}  ${d.name}`,
        `pid ${d.pid} · port ${d.port} · phones ${phones} · sessions ${sessions}`,
        how,
        d.served.map((s) => sub(s, shorts.get(s.id) ?? s.id, home)),
      );
    }),
    footnotes: notes.lines,
  };
}

function workloadSection(
  view: PsView,
  shorts: Map<string, string>,
  workloads: PsWorkloads,
  now: number,
  home: string,
): PsSection {
  const runs = new Map(view.workloadSessions.map((run) => [run.workload, run]));
  return {
    title: "WORKLOADS",
    wide: [...WORKLOAD_HEADER, HOW],
    compact: ["NAME", "ENGINE", "AGE", "STATUS", HOW],
    items: workloads.rows.map((row) => {
      const cells = workloadCells(row, now, home, workloads.kube);
      const [name = "", engine = "", where = "", mount = "", age = "", status = ""] = cells;
      const how = howWorkload({
        name: row.entry.name,
        engine: row.entry.engine,
        status: row.status,
        live: row.relay?.pid !== undefined,
      });
      const session = runs.get(row.entry.name)?.session;
      return item(
        [...cells, how],
        [name, engine, age, status, how],
        `${name}  ${engine}`,
        `${where} · ${mount} · ${age} · ${status}`,
        how,
        session !== undefined ? [sub(session, shorts.get(session.id) ?? session.id, home)] : [],
      );
    }),
    footnotes: [],
  };
}

/** The three sections, each only when it has rows. */
export function psSections(
  view: PsView,
  now: number,
  home: string,
  workloads?: PsWorkloads,
): PsSection[] {
  const shorts = shortIds(view);
  return [
    ...(view.tuis.length > 0 ? [tuiSection(view, shorts, home)] : []),
    ...(view.daemons.length > 0 ? [daemonSection(view, shorts, home)] : []),
    ...(workloads !== undefined && workloads.rows.length > 0
      ? [workloadSection(view, shorts, workloads, now, home)]
      : []),
  ];
}

/** The lines of one section (title included), without its footnotes. */
function sectionLines(sec: PsSection, layout: Layout): string[] {
  if (layout === "blocks") {
    return [
      sec.title,
      ...sec.items.flatMap((it) => [...it.block, ...it.subs.flatMap((s) => s.block)]),
    ];
  }
  // The items are padded among themselves, the sub-lines among all sub-lines.
  const main = padColumns([sec[layout], ...sec.items.map((it) => it[layout])]);
  const subs = padColumns(sec.items.flatMap((it) => it.subs.map((s) => s[layout])));
  let next = 0;
  return [
    sec.title,
    main[0] ?? "",
    ...sec.items.flatMap((it, i) => [
      main[i + 1] ?? "",
      ...it.subs.map(() => `  ${subs[next++] ?? ""}`),
    ]),
  ];
}

const widest = (lines: readonly string[]): number =>
  Math.max(0, ...lines.map((line) => [...line].length));

/**
 * The first of wide → compact → blocks whose longest line fits `columns`;
 * `undefined` (piped) is wide: a script gets every column.
 */
export function pickLayout(
  columns: number | undefined,
  candidates: Readonly<Record<Layout, readonly string[]>>,
): Layout {
  if (columns === undefined || widest(candidates.wide) <= columns) {
    return "wide";
  }
  return widest(candidates.compact) <= columns ? "compact" : "blocks";
}

/** A footnote is prose: broken between words so it fits `columns`. */
function wrapped(line: string, columns: number | undefined): string[] {
  if (columns === undefined) {
    return [line];
  }
  const out: string[] = [];
  let current = "";
  for (const word of line.split(" ")) {
    if (current !== "" && [...current].length + 1 + [...word].length > columns) {
      out.push(current);
      current = `  ${word}`;
    } else {
      current = current === "" ? word : `${current} ${word}`;
    }
  }
  return [...out, current];
}

/** Sections joined by one blank line, in the one layout that fits them all. */
export function renderPsSections(
  sections: readonly PsSection[],
  columns: number | undefined,
): string[] {
  const all = (layout: Layout): string[] => sections.flatMap((s) => sectionLines(s, layout));
  const layout = pickLayout(columns, {
    wide: all("wide"),
    compact: all("compact"),
    blocks: all("blocks"),
  });
  return sections.flatMap((sec, i) => [
    ...(i > 0 ? [""] : []),
    ...sectionLines(sec, layout),
    ...sec.footnotes.flatMap((note) => wrapped(note, columns)),
  ]);
}

/** `ps --daemons`: the DAEMONS table alone; no daemon keeps the header (`docker ps`). */
export function renderDaemonsOnly(
  view: PsView,
  home: string,
  columns: number | undefined,
): string[] {
  return renderPsSections([daemonSection(view, shortIds(view), home)], columns).slice(1);
}

/** Plain `ps`: the sections, or what to do when nothing is live. */
export function renderPsOverview(
  sections: readonly PsSection[],
  columns: number | undefined,
  dim: (text: string) => string = (text) => text,
): string[] {
  return sections.length > 0
    ? renderPsSections(sections, columns)
    : [
        "No TUIs, daemons or workloads.",
        dim("start one: tentacle  ·  keep one running for your phone: tentacle daemon --pair"),
      ];
}
