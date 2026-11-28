/**
 * The artifacts gallery's view-model (docs/feat/model-artifacts.md D9, T7.1):
 * ONE row per presented artifact — newest presented first, its versions folded
 * into a count — under day headings, with the "unseen" mark the Session info row
 * and the hub badge show.
 *
 * Why it is pure: the row's identity, its order and its "new" state are the
 * decisions a person actually perceives; `ArtifactGallery.tsx` maps a section to
 * a `FlatList` section and owns only colours and spacing (AGENTS §7).
 *
 * Everything shown is the daemon's, and a daemon can be a pod (untrusted): the
 * card is `@tentacle/core`'s `artifactCard`, the SAME view-model the Mac renders,
 * so a kind is narrowed once (`artifactKindOf`) and an unknown kind reads as
 * `other` — saved, never opened.
 *
 * Two clocks meet here: the daemon's `createdAt` (display only, never compared
 * across machines) and this device's `lastGalleryAt`. Both are formatted in the
 * PHONE's timezone, which arrives as an input (`UtcOffset`, default `UTC`): the
 * screen passes `deviceOffset`, a test passes a fixed zone, so a test never
 * depends on the machine's timezone (docs/fix/gallery-english-local-time.md).
 */
import { type ArtifactCardView, artifactCard } from "@tentacle/core";
import { type ArtifactKind, type ArtifactMeta, artifactKindOf } from "@tentacle/protocol";
import type { ArtifactSeen } from "./artifact-seen-store.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** One gallery row: the artifact, its newest version, and what is new about it. */
export interface GalleryItem {
  /** The artifact id: stable across versions, so it is the list key. */
  readonly key: string;
  /** The card of the NEWEST version (title, type line, action). */
  readonly card: ArtifactCardView;
  /** The newest version's meta — what opening this row opens. */
  readonly newest: ArtifactMeta;
  /** Every version this session holds, newest first (`newest` is `[0]`). */
  readonly all: readonly ArtifactMeta[];
  /** How many versions are folded into this row (1 for a never-updated artifact). */
  readonly versions: number;
  /** A version was presented after this device last looked (`unseen`). */
  readonly unseen: boolean;
  /** The newest version's `createdAt` as a local wall clock (`14:02`). */
  readonly time: string;
}

export interface GallerySection {
  /** `Today`, `Yesterday`, else the day's date (`2026-11-12`). */
  readonly day: string;
  readonly items: readonly GalleryItem[];
}

export interface GalleryView {
  readonly sections: readonly GallerySection[];
  /** Artifacts with something new — the number the hub badges (not versions). */
  readonly unseen: number;
  /** Nothing to show: no artifact at all, or none matching the filter. */
  readonly empty: boolean;
}

const pad = (n: number): string => (n < 10 ? `0${n}` : `${n}`);

/** A timezone as the offset east of UTC, in ms, AT an instant (so DST is honoured). */
export type UtcOffset = (at: number) => number;

/** UTC: the default, so a caller that names no zone stays deterministic. */
export const UTC: UtcOffset = () => 0;

/** This device's timezone, at that instant. */
export const deviceOffset: UtcOffset = (at) => -new Date(at).getTimezoneOffset() * 60_000;

/** The local day index of a timestamp, so two instants on one local day share a section. */
const dayIndex = (at: number, offset: UtcOffset): number => Math.floor((at + offset(at)) / DAY);

/** `14:02`, on the local wall clock. */
function clockTime(at: number, offset: UtcOffset): string {
  const d = new Date(at + offset(at));
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** `Today` / `Yesterday` / `2026-11-12`, relative to `now` (both local days). */
export function artifactDay(at: number, now: number, offset: UtcOffset = UTC): string {
  const today = dayIndex(now, offset);
  const day = dayIndex(at, offset);
  if (day >= today) {
    // A daemon clock ahead of this phone is clamped: `Tomorrow` would read as a bug.
    return "Today";
  }
  if (day === today - 1) {
    return "Yesterday";
  }
  const d = new Date(day * DAY);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** One version is new when it was presented after the last look and was never opened. */
function isUnseen(meta: ArtifactMeta, seen: ArtifactSeen): boolean {
  // `>=`, not `>`: a version presented in the SAME millisecond the gallery opened
  // may have missed the list that open fetched, so it counts as new. A false
  // "new" is a badge; a false "seen" hides an artifact for good.
  return meta.createdAt >= seen.lastGalleryAt && !seen.opened.includes(meta.sha256);
}

/**
 * The artifacts with something new: the count the hub badges and the Session
 * info row says (`Artifacts · 3 · 1 new`). ARTIFACTS, not versions — three new
 * versions of one artifact is one new thing to look at.
 */
export function unseenArtifacts(list: readonly ArtifactMeta[], seen: ArtifactSeen): number {
  const ids = new Set<string>();
  for (const meta of list) {
    if (isUnseen(meta, seen)) {
      ids.add(meta.artifactId);
    }
  }
  return ids.size;
}

/** One row per artifact, newest presented first, versions newest first. */
function groupArtifacts(list: readonly ArtifactMeta[]): readonly (readonly ArtifactMeta[])[] {
  const byId = new Map<string, ArtifactMeta[]>();
  for (const meta of list) {
    const versions = byId.get(meta.artifactId);
    if (versions === undefined) {
      byId.set(meta.artifactId, [meta]);
    } else {
      versions.push(meta);
    }
  }
  const groups = [...byId.values()].map((versions) =>
    [...versions].sort((a, b) => b.version - a.version),
  );
  // Newest PRESENTED first (its newest version's `createdAt`), an id tie-break so
  // two artifacts presented in one millisecond still order stably.
  return groups.sort((a, b) => {
    const newestA = a[0]?.createdAt ?? 0;
    const newestB = b[0]?.createdAt ?? 0;
    return newestB - newestA || (a[0]?.artifactId ?? "").localeCompare(b[0]?.artifactId ?? "");
  });
}

/**
 * The gallery: `filter` is the screen's search field (case- and
 * space-insensitive on the TITLE alone — never on a path, which is the daemon's).
 * Order is preserved through the filter, so a search never reshuffles the days.
 *
 * `only` is the chip (docs/feat/model-charts.md C8): the `kind` the gallery is
 * narrowed to (`artifactKindOf`'s answer, so an unknown wire kind is `other`),
 * absent for every kind. It COMPOSES with `filter` — a row must match both — and
 * the caller stops offering it once its own count is 0 (`galleryKindCount`).
 */
export function galleryView(
  list: readonly ArtifactMeta[],
  seen: ArtifactSeen,
  now: number,
  filter: string,
  only?: ArtifactKind,
  offset: UtcOffset = UTC,
): GalleryView {
  const needle = filter.trim().toLowerCase();
  const keep = (meta: ArtifactMeta): boolean =>
    (only === undefined || artifactKindOf(meta) === only) &&
    (needle === "" || meta.title.toLowerCase().includes(needle));
  const items: GalleryItem[] = [];
  for (const versions of groupArtifacts(list)) {
    const newest = versions[0];
    if (newest === undefined || !keep(newest)) {
      continue;
    }
    items.push({
      key: newest.artifactId,
      card: artifactCard(newest),
      newest,
      all: versions,
      versions: versions.length,
      unseen: versions.some((meta) => isUnseen(meta, seen)),
      time: clockTime(newest.createdAt, offset),
    });
  }
  const sections: GallerySection[] = [];
  for (const item of items) {
    const day = artifactDay(item.newest.createdAt, now, offset);
    const open = sections.at(-1);
    if (open !== undefined && open.day === day) {
      sections[sections.length - 1] = { ...open, items: [...open.items, item] };
    } else {
      sections.push({ day, items: [item] });
    }
  }
  return {
    sections,
    // UNCHANGED by a filter, text or kind: this is the session's count (what the
    // hub badges and the Session info row says), and narrowing it with a search
    // would make the number change as someone types. The artifact TOTAL above
    // counts what is listed; this one counts what is new (docs D9).
    unseen: unseenArtifacts(list, seen),
    empty: items.length === 0,
  };
}

/**
 * The row a transcript card asked to open (`ArtifactGalleryRoute.open`, the
 * card's artifact id): the gallery opens its viewer at the NEWEST version. No
 * id (the hub, Session info) or an id not listed (yet) → null: the gallery shows
 * its list.
 */
export function galleryItemFor(
  view: GalleryView,
  artifactId: string | undefined,
): GalleryItem | null {
  if (artifactId === undefined) {
    return null;
  }
  for (const section of view.sections) {
    const item = section.items.find((it) => it.key === artifactId);
    if (item !== undefined) {
      return item;
    }
  }
  return null;
}

/**
 * Where closing the viewer lands: a viewer a transcript CARD opened was, to the
 * person, opened over the conversation, so it goes `back` there (the list was
 * never asked for); one opened from the list returns to the `list`.
 */
export function viewerCloseTarget(opened: { readonly fromCard: boolean }): "back" | "list" {
  return opened.fromCard ? "back" : "list";
}

/**
 * The chip's number: how many ARTIFACTS are of `kind` (versions folded, like
 * every other count in this file — three versions of one chart is one chart).
 * A chip whose count is 0 is not offered: it would only ever produce `empty`.
 */
export function galleryKindCount(list: readonly ArtifactMeta[], kind: ArtifactKind): number {
  const ids = new Set<string>();
  for (const meta of list) {
    if (artifactKindOf(meta) === kind) {
      ids.add(meta.artifactId);
    }
  }
  return ids.size;
}

/** The `Charts` chip's label (English, like the gallery's other words). */
export const CHART_FILTER_LABEL = "Charts";

/** The line under the gallery's header: `Q3 metrics review · 6 artifacts · 1 new`. */
export function gallerySummary(view: GalleryView): string {
  const total = view.sections.reduce((n, section) => n + section.items.length, 0);
  if (total === 0) {
    return "No artifacts";
  }
  const artifacts = `${total} ${total === 1 ? "artifact" : "artifacts"}`;
  return view.unseen === 0 ? artifacts : `${artifacts} · ${view.unseen} new`;
}
