/**
 * The live-video quality choice, on disk (docs/feat/live-video-hd.md decision
 * 5): ONE global phone setting «Qualità: Automatica / Alta definizione» as a
 * versioned record `{v:1, liveQuality}` behind the `SecureKV` port — the
 * `photo-settings-store.ts` pattern, so this module has no native import and
 * every rule is testable without a simulator.
 *
 * Fail-safe rules (each pinned by a test):
 * - **absent, unreadable, unknown-version or unknown-value reads `auto`**;
 * - **an unknown `v` is never overwritten** (a newer build's record is read as
 *   the default and left untouched);
 * - **a write REJECTS on a store error**, but the choice is adopted in memory
 *   first, so this run honours it.
 */
import type { SecureKV } from "./computer-store.ts";

export const LIVE_QUALITY_KEY = "tentacle.live-quality";
export const LIVE_QUALITY_VERSION = 1;

export type LiveQuality = "auto" | "hd";

export const DEFAULT_LIVE_QUALITY: LiveQuality = "auto";

export interface LiveQualityRead {
  readonly quality: LiveQuality;
  /** `false` for a record this build cannot read: the caller must NOT write over it. */
  readonly writable: boolean;
}

function parse(raw: string | null): LiveQualityRead {
  if (raw === null) return { quality: DEFAULT_LIVE_QUALITY, writable: true };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { quality: DEFAULT_LIVE_QUALITY, writable: false };
  }
  if (typeof parsed !== "object" || parsed === null) {
    return { quality: DEFAULT_LIVE_QUALITY, writable: false };
  }
  const record = parsed as { v?: unknown; liveQuality?: unknown };
  if (record.v !== LIVE_QUALITY_VERSION) {
    return { quality: DEFAULT_LIVE_QUALITY, writable: false };
  }
  if (record.liveQuality === "hd") return { quality: "hd", writable: true };
  if (record.liveQuality === "auto") return { quality: "auto", writable: true };
  return { quality: DEFAULT_LIVE_QUALITY, writable: false };
}

export interface LiveQualityDeps {
  readonly kv: SecureKV;
  readonly keychainAccessible: number;
}

export interface LiveQualityStore {
  /** Never rejects. */
  read(): Promise<LiveQualityRead>;
  /** Rejects on a write error, or when a newer build's record is on the phone. */
  write(quality: LiveQuality): Promise<void>;
}

export class LiveQualityPreserved extends Error {
  constructor() {
    super("a newer build's live-quality setting is on this phone — left untouched");
    this.name = "LiveQualityPreserved";
  }
}

export function createLiveQualityStore(deps: LiveQualityDeps): LiveQualityStore {
  let preserved = false;
  return {
    async read() {
      let raw: string | null;
      try {
        raw = await deps.kv.get(LIVE_QUALITY_KEY);
      } catch {
        preserved = true;
        return { quality: DEFAULT_LIVE_QUALITY, writable: false };
      }
      const read = parse(raw);
      preserved = !read.writable;
      return read;
    },
    async write(quality) {
      if (preserved) throw new LiveQualityPreserved();
      await deps.kv.set(
        LIVE_QUALITY_KEY,
        JSON.stringify({ v: LIVE_QUALITY_VERSION, liveQuality: quality }),
        { keychainAccessible: deps.keychainAccessible },
      );
    },
  };
}

/** The app's ONE in-memory copy: read synchronously when a live attempt starts. */
export interface LiveQualityHolder {
  current(): LiveQuality;
  load(): Promise<void>;
  /** Adopts the choice for this run, then persists it; rejects if it did not stick. */
  set(quality: LiveQuality): Promise<void>;
}

export function createLiveQualityHolder(store: LiveQualityStore): LiveQualityHolder {
  let current: LiveQuality = DEFAULT_LIVE_QUALITY;
  // A choice made in this run wins over the disk: a failed write must not be
  // undone by the next session screen's `load()` (decision 5, "for this run").
  let chosen = false;
  return {
    current: () => current,
    async load() {
      const read = (await store.read()).quality;
      if (!chosen) current = read;
    },
    async set(quality) {
      chosen = true;
      current = quality;
      await store.write(quality);
    },
  };
}
