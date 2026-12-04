/**
 * Kept workloads (docker-runtime slice E, docs/feat/engine-ps-rm.md): the
 * labels a kept `run` writes, the laptop-side index entry that says where it
 * lives, and every decision `tentacle ps` / `rm` / `attach <name>` make on them.
 * Pure — no IO, no React: `kept-index.ts` stores entries, `kept-cmd.ts` dials.
 *
 * Trust (AGENTS §7 "a pod is not trusted"): WHERE to dial comes from the index
 * (written by this laptop), never from a label; labels only VERIFY ownership
 * (managed marker + `tentacle.kept=true`) before `rm` deletes anything. Text
 * that came from a file or a workload is sanitised before it is printed.
 */
import { isValidSessionId } from "@tentacle/agent";
import { tildeForm } from "@tentacle/core";
import type { Kubeconfig } from "@tentacle/k8s";
import { padColumns } from "./cli-text.ts";
import type { EngineKind } from "./engine-host.ts";
import { untrustedText } from "./untrusted-text.ts";
import { WORKSPACE_LABELS } from "./workspace-mount.ts";

/** Set ONLY by a kept `run`: `ps` lists and `rm` removes nothing without it. */
export const KEPT_LABEL = "tentacle.kept";
/** Display metadata: docker/podman labels, k8s annotations (free text). */
export const KEPT_KEYS = {
  engine: "tentacle.engine",
  model: "tentacle.model",
  created: "tentacle.created",
} as const;
/** The owner markers: docker/podman (`@tentacle/docker` `OWNER_LABEL`) and k8s (`buildPodManifest`). */
export const DOCKER_OWNER_LABEL = "tentacle.managed";
export const K8S_OWNER_LABEL = "app.kubernetes.io/managed-by";

/** The on-disk index entry's version (AGENTS §7: an unknown one is refused, left untouched). */
export const KEPT_SCHEMA_VERSION = 1;

/** One kept workload, as `run` recorded it on the laptop. Locators only — no credentials. */
export interface KeptEntry {
  readonly schemaVersion: typeof KEPT_SCHEMA_VERSION;
  readonly name: string;
  readonly engine: EngineKind;
  /** docker/podman: the endpoint URL used (`unix:///…`, `ssh://u@h:p`, `tcp://h:p`). */
  readonly endpoint?: string;
  /** docker/podman: the explicit `--context`; k8s: the kube context used. */
  readonly context?: string;
  /** k8s: the `TENTACLE_K8S_SERVER` override used instead of a kubeconfig context. */
  readonly server?: string;
  /** k8s: the namespace. */
  readonly namespace?: string;
  /** docker/podman: `--insecure-docker-tcp` was needed to reach it. */
  readonly insecureTcp?: boolean;
  /** `--bin-dir` given at `run` (re-used by `attach <name>`). */
  readonly binDir?: string;
  /** The laptop folder mounted (slice D), absent without a mount. */
  readonly mount?: string;
  /**
   * The laptop folder `run` was launched from, every engine (docs/fix/attach-plain-resume.md
   * round 2): the run's folder when there is no `mount` (k8s, `--no-mount`). Laptop-written.
   */
  readonly cwd?: string;
  /** The model the session started with. */
  readonly model: string;
  /** The config profile `run` was launched with (`attach` talks to the same model). */
  readonly profile?: string;
  /** RFC 3339 UTC, laptop clock. */
  readonly created: string;
  /**
   * The laptop session the run last saved (docs/fix/attach-plain-resume.md): what a
   * plain `attach` reopens. Written by this laptop only (`setKeptSession`).
   */
  readonly sessionId?: string;
  /**
   * A HOP created this workload (`/move container`, docs/feat/session-hop.md D5):
   * the one mark that makes it deletable by a hop back with `keep: false`. A
   * `run` never writes it, so a user's own workload is never a hop's to delete.
   * Absent = not a hop's (an older build drops the field and refuses to delete —
   * the safe direction).
   */
  readonly hop?: true;
}

/** Labels + annotations a kept `run` writes (k8s label values cannot hold a model id with `/`). */
export function keptMetadata(input: {
  readonly engine: EngineKind;
  readonly model: string;
  readonly created: string;
}): {
  readonly labels: Readonly<Record<string, string>>;
  readonly annotations: Readonly<Record<string, string>>;
} {
  return {
    labels: { [KEPT_LABEL]: "true" },
    annotations: {
      [KEPT_KEYS.engine]: input.engine,
      [KEPT_KEYS.model]: input.model,
      [KEPT_KEYS.created]: input.created,
    },
  };
}

/** Does the engine say this workload is tentacle's AND kept? Anything else is never removed. */
export function isKeptWorkload(
  engine: EngineKind,
  labels: Readonly<Record<string, string>> | null | undefined,
): boolean {
  const owned =
    engine === "kubernetes"
      ? labels?.[K8S_OWNER_LABEL] === "tentacle"
      : labels?.[DOCKER_OWNER_LABEL] === "true";
  return owned && labels?.[KEPT_LABEL] === "true";
}

/** The workload's own `created` (k8s: an annotation; docker/podman: a label), if it declares one. */
export function workloadCreated(facts: {
  readonly labels: Readonly<Record<string, string>>;
  readonly annotations?: Readonly<Record<string, string>> | undefined;
}): string | undefined {
  const created = facts.annotations?.[KEPT_KEYS.created] ?? facts.labels[KEPT_KEYS.created];
  return str(created) ? created : undefined;
}

/**
 * Is the workload at that name the one THIS entry was made for? The laptop
 * index says where, the workload says which: a kept workload re-created at the
 * same place OUTSIDE this index (`run --name box` on another laptop or
 * config dir) carries the kept labels too, and its `created` differs. `unknown`:
 * it declares none (an older build) — the labels alone decide, as before, so a
 * workload this build cannot date stays removable.
 */
export function createdVerdict(
  entry: Pick<KeptEntry, "created">,
  facts: {
    readonly labels: Readonly<Record<string, string>>;
    readonly annotations?: Readonly<Record<string, string>> | undefined;
  },
): "match" | "other" | "unknown" {
  const created = workloadCreated(facts);
  if (created === undefined) {
    return "unknown";
  }
  return created === entry.created ? "match" : "other";
}

/** A parsed index file, or why it was refused (never half-loaded). */
export type ParsedEntry =
  | { readonly ok: true; readonly entry: KeptEntry }
  | { readonly ok: false; readonly problem: string };

const ENGINES: readonly string[] = ["kubernetes", "docker", "podman"];
const str = (v: unknown): v is string => typeof v === "string" && v !== "";

/** Strict parse of one index file's text. */
export function parseKeptEntry(text: string): ParsedEntry {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, problem: "not valid JSON" };
  }
  if (typeof raw !== "object" || raw === null) {
    return { ok: false, problem: "not an object" };
  }
  const r = raw as Record<string, unknown>;
  if (r.schemaVersion !== KEPT_SCHEMA_VERSION) {
    return {
      ok: false,
      problem: `schemaVersion ${JSON.stringify(r.schemaVersion)} is not ${KEPT_SCHEMA_VERSION} (written by another tentacle version — upgrade tentacle)`,
    };
  }
  if (!str(r.name) || !str(r.engine) || !ENGINES.includes(r.engine) || !str(r.model)) {
    return { ok: false, problem: "missing name, engine or model" };
  }
  if (!str(r.created) || Number.isNaN(Date.parse(r.created))) {
    return { ok: false, problem: "missing or invalid created" };
  }
  const engine = r.engine as EngineKind;
  if (engine === "kubernetes" ? !str(r.namespace) : !str(r.endpoint) && !str(r.context)) {
    return { ok: false, problem: "missing its location" };
  }
  const opt = (key: string): Record<string, string> =>
    str(r[key]) ? { [key]: r[key] as string } : {};
  return {
    ok: true,
    entry: {
      schemaVersion: KEPT_SCHEMA_VERSION,
      name: r.name,
      engine,
      ...opt("endpoint"),
      ...opt("context"),
      ...opt("server"),
      ...opt("namespace"),
      ...(r.insecureTcp === true ? { insecureTcp: true } : {}),
      ...opt("binDir"),
      ...opt("mount"),
      ...opt("cwd"),
      model: r.model,
      ...opt("profile"),
      created: r.created,
      // A bad id is dropped, never a reason to refuse the entry (it only names a session file).
      ...(str(r.sessionId) && isValidSessionId(r.sessionId) ? { sessionId: r.sessionId } : {}),
      ...(r.hop === true ? { hop: true as const } : {}),
    },
  };
}

/** Display width of a k8s WHERE that could not be resolved (rule 3). */
const WHERE_MAX = 30;

/** `text` cut to `max` characters, the last one `…` (counted by code point). */
function truncate(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
}

/**
 * A short name for the cluster a kubeconfig context points at, or `undefined`
 * (the context is gone / no kubeconfig). Pure.
 *  1. server host `api.<name>.<domain>` → `<name>` (OpenShift; an IP never matches);
 *  2. else the cluster's name; an EKS ARN `arn:…:cluster/<name>` → `<name>`.
 */
export function clusterName(kube: Kubeconfig | undefined, context: string): string | undefined {
  const clusterRef = kube?.contexts?.find((c) => c.name === context)?.context?.cluster;
  if (clusterRef === undefined) {
    return undefined;
  }
  const cluster = kube?.clusters?.find((c) => c.name === clusterRef);
  const server = cluster?.cluster?.server;
  const api = server !== undefined ? /^api\.([a-z][a-z0-9-]*)\./i.exec(hostOf(server)) : null;
  if (api?.[1] !== undefined) {
    return api[1];
  }
  const arn = /^arn:[^:]*:eks:[^:]*:[^:]*:cluster\/(.+)$/.exec(clusterRef);
  return arn?.[1] ?? clusterRef;
}

/** WHERE: `local` | `ssh://host` | `tcp://host:port` | `cluster/namespace`. */
export function whereOf(
  entry: Pick<KeptEntry, "engine" | "endpoint" | "context" | "server" | "namespace">,
  kube?: Kubeconfig,
): string {
  if (entry.engine === "kubernetes") {
    const namespace = entry.namespace ?? "?";
    const named = entry.context !== undefined ? clusterName(kube, entry.context) : undefined;
    if (named !== undefined) {
      return `${truncate(named, WHERE_MAX)}/${namespace}`;
    }
    const cluster = entry.context ?? (entry.server ? hostOf(entry.server) : "?");
    return `${truncate(cluster, WHERE_MAX)}/${namespace}`;
  }
  const endpoint = entry.endpoint ?? "";
  if (endpoint.startsWith("unix://")) {
    return entry.context !== undefined ? `local (context ${entry.context})` : "local";
  }
  if (endpoint.startsWith("ssh://")) {
    return `ssh://${hostOf(endpoint)}`;
  }
  return endpoint !== "" ? endpoint : `context ${entry.context ?? "?"}`;
}

/**
 * A place, named for a refusal that must TELL TWO PLACES APART: `whereOf` plus
 * the docker/podman endpoint, because two local sockets both read `local`.
 */
export function placeText(
  at: Pick<KeptEntry, "engine" | "endpoint" | "context" | "server" | "namespace">,
  kube?: Kubeconfig,
): string {
  const where = whereOf(at, kube);
  return at.engine === "kubernetes" || at.endpoint === undefined
    ? where
    : `${where} (${at.endpoint})`;
}

/** `ssh://user@box:22` → `box`; `https://api.c:6443` → `api.c`. */
function hostOf(url: string): string {
  const rest = url.replace(/^[a-z]+:\/\//i, "");
  const noUser = rest.slice(rest.lastIndexOf("@") + 1);
  return noUser.replace(/[:/].*$/, "");
}

/** AGE: `now`, `Nm`, `Nh`, `Nd`; a future or unparsable time → `?`. */
export function formatAge(nowMs: number, created: string): string {
  const ms = nowMs - Date.parse(created);
  if (Number.isNaN(ms) || ms < 0) {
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

/** MOUNT: `~/…` under home, the path otherwise, `—` without one. */
export function formatMount(
  path: string | undefined,
  home: string,
  platform: string = process.platform,
): string {
  if (path === undefined || path === "") {
    return "—";
  }
  return tildeForm(path, home, platform);
}

/** What the engine said about one entry. */
export type KeptStatus =
  /** The engine's own state (`running`, `exited`, `pending`…). */
  | {
      readonly kind: "state";
      readonly state: string;
      readonly labels: Readonly<Record<string, string>>;
      /** k8s only (docker/podman carry them as labels): needed for the `created` tie. */
      readonly annotations?: Readonly<Record<string, string>>;
    }
  /** 404: removed outside tentacle. `rm <name>` drops the entry. */
  | { readonly kind: "gone" }
  /** The name now belongs to a workload without tentacle's managed + kept labels. */
  | { readonly kind: "foreign" }
  | { readonly kind: "unreachable"; readonly reason: string };

/** A detached run's state on the laptop (`statusOf`); absent: no run dir, no relay ever. */
export interface KeptRelay {
  readonly text: string;
  /** Present while the relay lives. */
  readonly pid?: number;
  /** The pids of the TUIs on the run (docs/feat/detached-handover.md). */
  readonly attached?: readonly number[];
  readonly sessionId?: string;
  readonly log: string;
  /** True (`run --rm`): this relay removes the workload when the run ends. */
  readonly rm: boolean;
  /** The run is over (`runFinished`): the engine's `running` is only the workload. */
  readonly finished?: boolean;
}

export interface KeptRow {
  readonly entry: KeptEntry;
  readonly status: KeptStatus;
  readonly relay?: KeptRelay;
}

export function statusText(status: KeptStatus): string {
  switch (status.kind) {
    case "state":
      return untrustedText(status.state) || "unknown";
    case "gone":
      return "gone";
    case "foreign":
      return "not-tentacle";
    case "unreachable":
      return "unreachable";
  }
}

/**
 * Plain `ps` hides a workload the engine says is GONE (owner OQ8,
 * docs/fix/detach-live-followups.md F4): no footer; `ps -a` lists it, `rm`
 * drops its entry. Never hidden while a relay or a TUI still acts on it, and
 * never pruned here (a 404 from a renamed context may name a pod elsewhere).
 */
export function shownInPs(row: KeptRow, all: boolean): boolean {
  if (all || row.status.kind !== "gone") {
    return true;
  }
  return row.relay?.pid !== undefined || (row.relay?.attached?.length ?? 0) > 0;
}

/** Newest first (oldest at the bottom); ties by name. */
export function sortKept<T extends { readonly entry: KeptEntry }>(rows: readonly T[]): T[] {
  return [...rows].sort(
    (a, b) =>
      (Date.parse(b.entry.created) || 0) - (Date.parse(a.entry.created) || 0) ||
      (a.entry.name < b.entry.name ? -1 : a.entry.name > b.entry.name ? 1 : 0),
  );
}

/**
 * STATUS: the engine's word wins for `gone`, `foreign` and `unreachable`; on a
 * workload that is there, a live relay's state, or a dead one's over the engine's.
 */
export function statusCell(row: KeptRow): string {
  const engine = statusText(row.status);
  if (!row.relay || row.status.kind !== "state") {
    return engine;
  }
  if (row.relay.pid !== undefined) {
    return row.relay.text;
  }
  // `running · idle` reads as a run still running: it is the container that is up.
  const word = row.relay.finished && row.status.state === "running" ? "up" : engine;
  return `${word} · ${row.relay.text}`;
}

// `ps`'s columns, the one padding rule of the three tables.
export { padColumns };

export const WORKLOAD_HEADER = ["NAME", "ENGINE", "WHERE", "MOUNT", "AGE", "STATUS"] as const;

/** One row's cells, under `WORKLOAD_HEADER` (`ps --workloads` and plain `ps`). */
export function workloadCells(
  row: KeptRow,
  nowMs: number,
  home: string,
  kube?: Kubeconfig,
): string[] {
  return [
    untrustedText(row.entry.name),
    row.entry.engine,
    untrustedText(whereOf(row.entry, kube)),
    untrustedText(formatMount(row.entry.mount, home)),
    formatAge(nowMs, row.entry.created),
    statusCell(row),
  ];
}

/** The table (header + one line per row, already sorted by the caller). */
export function renderTable(
  rows: readonly KeptRow[],
  nowMs: number,
  home: string,
  kube?: Kubeconfig,
): string[] {
  const cells = rows.map((row) => workloadCells(row, nowMs, home, kube));
  return padColumns([WORKLOAD_HEADER, ...cells]);
}

/** `ps -v`: one block per workload. */
export function renderVerbose(rows: readonly KeptRow[], nowMs: number, home: string): string[] {
  const out: string[] = [];
  for (const row of rows) {
    const { entry, status, relay } = row;
    const labels = status.kind === "state" ? status.labels : undefined;
    let hidden = "—";
    const masked = labels?.[WORKSPACE_LABELS.masked];
    if (masked) {
      try {
        const list = JSON.parse(masked) as unknown;
        if (Array.isArray(list) && list.length > 0) {
          hidden = list.map((p) => untrustedText(formatMount(String(p), home))).join(", ");
        }
      } catch {
        hidden = "? (unreadable label)";
      }
    }
    const location =
      entry.engine === "kubernetes"
        ? `${entry.context !== undefined ? `context ${entry.context}` : `server ${entry.server ?? "?"}`}, namespace ${entry.namespace ?? "?"}`
        : `${entry.endpoint ?? "?"}${entry.context !== undefined ? ` (context ${entry.context})` : ""}`;
    out.push(
      untrustedText(entry.name),
      `  engine    ${entry.engine}`,
      `  where     ${untrustedText(location)}`,
      `  mount     ${untrustedText(formatMount(entry.mount, home))}`,
      `  hidden    ${hidden}`,
      `  model     ${untrustedText(entry.model)} (the session's model at start)`,
      `  created   ${untrustedText(entry.created)} (${formatAge(nowMs, entry.created)} ago)`,
      `  status    ${statusCell(row)}${status.kind === "unreachable" ? ` — ${untrustedText(status.reason)}` : ""}`,
      ...(relay?.pid !== undefined ? [`  relay     pid ${relay.pid}`] : []),
      ...(relay?.attached !== undefined
        ? [`  attached  ${relay.attached.map((pid) => `pid ${pid}`).join(", ")}`]
        : []),
      ...(relay?.sessionId !== undefined ? [`  session   ${untrustedText(relay.sessionId)}`] : []),
      ...(relay ? [`  log       ${untrustedText(relay.log)}`] : []),
      // A dead relay removes nothing: the workload stays until `rm`.
      ...(relay?.pid !== undefined && relay.rm ? ["  removal   when the run ends"] : []),
      "",
    );
  }
  return out;
}

export type Resolved<T> =
  | { readonly kind: "one"; readonly match: T }
  | { readonly kind: "none" }
  | { readonly kind: "ambiguous"; readonly candidates: readonly T[] };

/** `rm <name>` / `attach <name>`: exactly one entry, or say why not. */
export function resolveByName<T extends { readonly entry: KeptEntry }>(
  name: string,
  items: readonly T[],
  engine?: EngineKind,
): Resolved<T> {
  const hits = items.filter(
    (item) => item.entry.name === name && (engine === undefined || item.entry.engine === engine),
  );
  if (hits.length === 0) {
    return { kind: "none" };
  }
  const [first] = hits;
  return hits.length === 1 && first !== undefined
    ? { kind: "one", match: first }
    : { kind: "ambiguous", candidates: hits };
}

/** The ambiguity error: every candidate, and how to narrow. */
export function ambiguousMessage(
  name: string,
  entries: readonly KeptEntry[],
  kube?: Kubeconfig,
): string {
  return [
    `"${untrustedText(name)}" names ${entries.length} kept workloads:`,
    ...entries.map((e) => `  ${e.engine} · ${untrustedText(whereOf(e, kube))}`),
    "Narrow it with --engine <kubernetes|docker|podman>.",
  ].join("\n");
}

/** Why `rm` asks about a running workload. Finished: what the laptop knows of its detached run; else a guess. */
export function runningReason(finished: boolean): string {
  return finished
    ? "is still up — its detached run has ended and no terminal of it is attached"
    : "is running — a session may be attached";
}

/** `rm`'s confirmation for a running workload. */
export function removeConfirmation(entry: KeptEntry, kube?: Kubeconfig, finished = false): string {
  return `${untrustedText(entry.name)} (${entry.engine}, ${untrustedText(whereOf(entry, kube))}) ${runningReason(finished)}. Remove it? [y/N] `;
}

/** `rm`'s confirmation with a live relay: `state` is `statusOf`'s, already sanitised. */
export function relayRemoveConfirmation(
  entry: KeptEntry,
  pid: number,
  state: string,
  kube?: Kubeconfig,
): string {
  return `${untrustedText(entry.name)} (${entry.engine}, ${untrustedText(whereOf(entry, kube))}) is owned by a detached run (pid ${pid}, ${state}): stop it and remove it? [y/N] `;
}

/** `Removed tentacle-1b2c3d (docker, ~/code/tentacle).` — the mount, else WHERE. */
export function removedLine(entry: KeptEntry, home: string, kube?: Kubeconfig): string {
  const detail = entry.mount !== undefined ? formatMount(entry.mount, home) : whereOf(entry, kube);
  return `Removed ${untrustedText(entry.name)} (${entry.engine}, ${untrustedText(detail)}).`;
}

/**
 * `ps`'s one-line note for a location whose engine did not answer. `where` is
 * already sanitised; `reason` is the engine's own text.
 */
export function unreachableNote(engine: EngineKind, where: string, reason: string): string {
  const head = `${engine} ${where}: not reachable — `;
  const fix = unreachableFix(engine, reason);
  if (fix !== undefined) {
    return `${head}${fix.note}`;
  }
  return `${head}${truncate(reason.split("\n")[0] ?? "", REASON_MAX)}`;
}

/**
 * The known fix for an engine that did not answer: `note` is the words of `ps`'s
 * stderr line, `how` the imperative of the workload's HOW TO OPEN IT cell (one
 * source of the two). `undefined`: no fix is known — the reason is all there is.
 */
export function unreachableFix(
  engine: EngineKind,
  reason: string,
): { readonly note: string; readonly how: string } | undefined {
  // `dialError`'s ENOENT text (docker's byte-duplex): a missing socket path is noise here.
  if (reason.startsWith("Docker engine socket not found at")) {
    if (engine === "podman") {
      return { note: "run podman machine start", how: "podman machine start" };
    }
    if (engine === "docker") {
      return { note: "is Docker Desktop running?", how: "start Docker Desktop" };
    }
  }
  return undefined;
}

/** Longest cause shown in the `ps` note, in characters. */
const REASON_MAX = 120;
