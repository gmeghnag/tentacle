/**
 * The status bar's target badge (docs/feat/tui-target-badge.md). Pure.
 *
 * In a container/pod the bar names where the agent runs, as `<engine>:<name>`
 * with no space: `docker:tentacle-ba89d072`, `podman:…`, and Kubernetes ALWAYS
 * with its container, `kubernetes:<pod>/<container>` (also for a one-container
 * pod). The prefix (`kubernetes:` / `k8s:` / `docker:` / `podman:`, colon
 * included) is painted grey, the name in the accent colour — `TargetParts`
 * keeps them apart. Every field is a LAPTOP fact (the engine host and the name
 * this laptop created or the user typed) — never text the pod supplied.
 *
 * A session on the project's daemon (`/remote-control`, RA5) has its own badge,
 * `⇄ daemon`, in the same left slot: grey glyph, accent name, and never cut — the
 * bar keeps it whole or drops it, because a shortened `⇄ re…` names nothing.
 */
import { cellWidth, middleCells } from "./cells.ts";
import { glyphs } from "./glyphs.ts";

/** The badge a WORKLOAD place paints: `<engine>:<name>[/<container>]`, today's shape. */
export interface WorkloadBadge {
  readonly engine: "kubernetes" | "docker" | "podman";
  readonly name: string;
  /** k8s only: the container in use (always set there when it could be resolved). */
  readonly container?: string;
}

/**
 * The project's daemon (docs/feat/remote-access-ra5.md OD5): `⇄ daemon`, the
 * status bar's left slot. The PLACE is the whole fact, so the badge carries no
 * field for it — one flag, and no `name` to get wrong.
 */
export interface DaemonBadge {
  readonly daemon: true;
}

export type TargetBadge = WorkloadBadge | DaemonBadge;

/** The daemon badge's name; its prefix is the glyph (`⇄ `). */
const DAEMON_NAME = "daemon";

/** Which half of `TargetBadge` this is. */
function isDaemon(target: TargetBadge): target is DaemonBadge {
  return "daemon" in target;
}

/** The badge in two paints: `prefix` (grey, colon included) and `name` (accent). */
export interface TargetParts {
  readonly prefix: string;
  readonly name: string;
}

/** The name keeps at least this many cells while the `/container` is kept whole. */
const MIN_NAME_CELLS = 5;

/** The prefix when the badge fits whole: `⇄ ` / `kubernetes:` / `docker:` / `podman:`. */
export function badgePrefix(target: TargetBadge): string {
  return isDaemon(target) ? `${glyphs().daemon} ` : `${target.engine}:`;
}

/**
 * The prefix when the whole badge would be cut: `k8s:` for Kubernetes; the others
 * are short already (a daemon badge is never cut: it is `⇄ daemon` whole or gone).
 */
export function shortBadgePrefix(target: TargetBadge): string {
  return isDaemon(target)
    ? badgePrefix(target)
    : target.engine === "kubernetes"
      ? "k8s:"
      : badgePrefix(target);
}

/** `<name>` or `<name>/<container>`; `daemon` for the daemon's own badge. */
function wholeName(target: TargetBadge): string {
  if (isDaemon(target)) {
    return DAEMON_NAME;
  }
  return target.container ? `${target.name}/${target.container}` : target.name;
}

/**
 * The smallest badge: the (short) prefix and a `…` (`k8s:…`). Cells it takes. The
 * daemon's badge has no smaller form — `⇄ daemon` whole, or the bar drops it — so
 * its minimum is its whole width (never `⇄ re…`).
 */
export function minBadgeCells(target: TargetBadge): number {
  return isDaemon(target)
    ? cellWidth(`${badgePrefix(target)}${DAEMON_NAME}`)
    : cellWidth(`${shortBadgePrefix(target)}…`);
}

/**
 * The badge's two parts — the owner's rule (docs/feat/tui-target-badge.md,
 * rounds 3–5): the bar is ONE row, so the result never exceeds `limit` CELLS
 * (not code points). Whole, with `kubernetes:`, when it fits; else `k8s:` (the
 * prefix is always whole); then, if still too long, cut only the NAME in the
 * middle with `…`, the `/container` whole while the name keeps ≥ 5 cells
 * (`k8s:etcd…er-0/guard`); if that is not enough, `name/container` is cut
 * TOGETHER in the middle; with no room for any name, `k8s:…`. A `limit` under
 * `minBadgeCells` cannot hold the prefix: the caller drops the badge then
 * (`statusLayout`).
 */
export function targetParts(target: TargetBadge, limit = Number.POSITIVE_INFINITY): TargetParts {
  if (isDaemon(target)) {
    // Whole or dropped (`statusLayout` compares `minBadgeCells`, which here IS
    // the whole width): a cut `⇄ re…` would name nothing.
    return { prefix: badgePrefix(target), name: DAEMON_NAME };
  }
  const whole = wholeName(target);
  const long = badgePrefix(target);
  if (cellWidth(long) + cellWidth(whole) <= limit) {
    return { prefix: long, name: whole };
  }
  const prefix = shortBadgePrefix(target);
  const room = limit - cellWidth(prefix);
  if (room >= cellWidth(whole)) {
    return { prefix, name: whole };
  }
  if (room < 2) {
    return { prefix, name: "…" };
  }
  const suffix = target.container ? `/${target.container}` : "";
  const nameRoom = room - cellWidth(suffix);
  if (suffix === "" || nameRoom >= MIN_NAME_CELLS) {
    return { prefix, name: `${middleCells(target.name, nameRoom)}${suffix}` };
  }
  return { prefix, name: middleCells(whole, room) };
}

/** The badge as one plain string (`kubernetes:pod/c`), the two parts joined. */
export function targetText(target: TargetBadge, limit = Number.POSITIVE_INFINITY): string {
  const { prefix, name } = targetParts(target, limit);
  return `${prefix}${name}`;
}
