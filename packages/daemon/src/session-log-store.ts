/**
 * The laptop's session store: one typed event log per session, `<uid>.jsonl`
 * (docs/feat/session-log-laptop-store.md; the format is `session-log-file.ts`).
 *
 * A save APPENDS the entries a `session/log` read returned (validated and
 * re-serialized by the client: F4) when they continue the file's last entry —
 * one `write` + `fsync`, the inode kept. Any other save (a cold, rebased or
 * forked read, a mismatch after a failed or skipped write, a compaction with
 * `keepSuperseded` off) REPLACES the file atomically (temp + fsync + rename)
 * with the writer's current segment. Before a replace drops the file's last
 * segment, that segment must be CONTAINED (its projection a prefix of the new
 * one, or superseded in the same daemon incarnation); otherwise its bytes are
 * set aside first (`<uid>.stale-<ms>-<hex>.aside`, a log file too) and
 * `onAside` says so — never spliced, never silently lost (F1 on disk).
 *
 * Several writers (two TUIs of a detached run, a relay): every write and
 * remove holds the session's lock file `.<uid>.lock` (`wx`, `pid token ms`;
 * a dead holder or a stamp older than `lockStaleMs` is taken over; a live one
 * is waited for up to `lockWaitMs`, then the save fails and is reported). A
 * writer on the same daemon segment appends only what the file lacks, or
 * skips when the file is already ahead: an older copy never regresses a newer
 * one.
 *
 * Only `<uid>.jsonl` is read: a legacy `<uid>.json` in the folder is ignored
 * (owner, 2026-11-07: no conversion, no backward compatibility).
 *
 * One folder, two owners (docs/feat/remote-access-u0b.md): the `serve` daemon
 * writes its sessions into the same per-project directory as the laptop. With
 * `laptop: true` this store is a LAPTOP view (`session-owner.ts` decides): every
 * write and remove re-reads `<uid>.state.json` under the session's lock and
 * refuses a daemon-owned or unreadable one (`OwnerRefusedError`, no byte
 * written), `load` answers `unreadable` with a pointer instead of a daemon
 * session, and `scan`/`list` leave a daemon-owned id out entirely. The default
 * is off: the daemon itself writes both files and is the owner it means.
 */
import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, readdir, rm, stat, truncate } from "node:fs/promises";
import { join } from "node:path";
import {
  type LoadResult,
  type RecordTitle,
  type SessionRecord,
  type TitleState,
  encodeTitle,
  isValidSessionId,
  recordTitleState,
} from "@tentacle/agent";
import { type ChatMessage, subagentLoadNotes, workflowLoadNotes } from "@tentacle/core";
import {
  type ArtifactMeta,
  type HandoverCarry,
  type KnownLogEntry,
  type LogCursor,
  type SessionTitle,
  canonicalMessage,
} from "@tentacle/protocol";
import {
  type OwnerMarker,
  type SessionOwner,
  encodeOwnerMarker,
  parseStateFile,
} from "./daemon-state-file.ts";
import { type RenameHold, renameHold, renameReplacing } from "./fs-atomic.ts";
import { processAlive } from "./process-alive.ts";
import { ARTIFACT_DIR_SUFFIX, SessionArtifacts } from "./session-artifacts.ts";
import { BLOB_DIR_SUFFIX, SessionBlobs } from "./session-blobs.ts";
import {
  type LogSegment,
  type ParsedLogFile,
  closeAtLoad,
  currentSegment,
  entryLines,
  headerLine,
  lastApps,
  lastCapabilities,
  parseLogFile,
  segmentFromMessages,
  tipEntry,
  titleOf,
} from "./session-log-file.ts";
import { type SidecarRead, laptopWriteRefusal, sidecarOwner } from "./session-owner.ts";

/** The facts the header holds (immutable for a session). */
export interface LogMeta {
  readonly cwd: string;
  readonly model: string;
  readonly createdAt: number;
}

/** One save from a `session/log` read (`RemoteClient.readBack`'s `ReadBack`, plus the session's facts). */
export interface LogWrite {
  readonly id: string;
  readonly meta: LogMeta;
  /** The read's validated, re-serialized known entries, in order. */
  readonly entries: readonly KnownLogEntry[];
  /** The client's projection after the read (= the fold of the writer's segment). */
  readonly messages: readonly ChatMessage[];
  readonly read: {
    readonly from?: LogCursor;
    readonly head: LogCursor;
    readonly outcome: string;
  };
  /**
   * The `serve` daemon's state file (docs/feat/session-log-serve-store.md):
   * written atomically to `<uid>.state.json` AFTER the log op succeeded, in
   * the same queued op and lock — the unit's commit marker. A failed log op
   * throws before it (the old state file stays). The laptop never passes it.
   */
  readonly sidecar?: string;
  /** Write header + `base` even for an empty history (`serve`: a created session survives a restart). */
  readonly keepEmpty?: boolean;
}

/** A daemon session's files as read back (`readRaw`): the log's text and its state file's (null: none). */
export type RawSessionFiles =
  | { readonly status: "ok"; readonly log: string; readonly state: string | null }
  | { readonly status: "absent" }
  | { readonly status: "unreadable"; readonly file: string; readonly reason: string };

/** A daemon session's header line and state file (`readState`): the log itself is not read. */
export type RawSessionState =
  | { readonly status: "ok"; readonly header: string; readonly state: string | null }
  | { readonly status: "absent" }
  | { readonly status: "unreadable"; readonly file: string; readonly reason: string };

/** What a session list shows, without loading every history (`summarize`). */
export interface SessionSummary {
  readonly id: string;
  readonly cwd: string;
  readonly model: string;
  readonly createdAt: number;
  /** The file's modification time (every save writes it). */
  readonly updatedAt: number;
  readonly title: string | RecordTitle;
  /** Non-system messages of the history a load gives. */
  readonly messageCount: number;
}

export interface SkippedLog {
  readonly id: string;
  readonly file: string;
  readonly reason: string;
}

/** A replace set the file's content aside instead of dropping it. */
export interface LogAsideInfo {
  readonly id: string;
  readonly file: string;
  readonly reason: string;
}

/** The writes the store makes; injectable so tests can count or fail one. */
export interface LogStoreIo {
  /**
   * Append `data` to `path` (created if absent) in one write, then fsync.
   * Optional (default: the real file) so a test may inject just ONE seam.
   */
  append?(path: string, data: string): Promise<void>;
  /** Write `data` to a NEW file at `path` and fsync it. Optional, as `append`. */
  writeDurable?(path: string, data: string): Promise<void>;
  /**
   * Read a file for a replace (default `readFile(path, "utf8")`). Optional so
   * the existing test `io` objects stay valid; injectable to fail a read.
   */
  read?(path: string): Promise<string>;
  /**
   * Replace `to` with `from` (default `renameReplacing`, the win32 retry), the
   * lock hold's shared budget passed through. Optional so the existing `io`
   * objects stay valid; injectable to count the attempts a replace cost.
   */
  rename?(from: string, to: string, hold?: RenameHold): Promise<void>;
}

const defaultIo = {
  async append(path: string, data: string): Promise<void> {
    const handle = await open(path, "a", 0o600);
    try {
      await handle.write(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
  },
  async writeDurable(path: string, data: string): Promise<void> {
    const handle = await open(path, "w", 0o600);
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
  },
} satisfies LogStoreIo;

export interface LogSessionStoreOptions {
  /** Keep superseded segments (compaction, `context_reset`) in the file. Default `false`. */
  readonly keepSuperseded?: boolean;
  readonly io?: LogStoreIo;
  /** Told of every aside a replace made (a notice; never a raw terminal write). */
  readonly onAside?: (info: LogAsideInfo) => void;
  /** The session image bytes beside the logs (docs/feat/attachments-durable.md D1); injectable for tests. */
  readonly blobs?: SessionBlobs;
  /** The session artifacts beside the logs (docs/feat/model-artifacts.md D5); injectable for tests. */
  readonly artifacts?: SessionArtifacts;
  /** How long a live holder of a session's lock is waited for. Default 2 s. */
  readonly lockWaitMs?: number;
  /** A lock whose stamp is older than this is stale (taken over). Default 30 s. */
  readonly lockStaleMs?: number;
  /**
   * This store is a LAPTOP writer/reader of a folder the daemon also writes
   * (docs/feat/remote-access-u0b.md): a daemon-owned or unreadable sidecar
   * refuses the write, hides the session from `scan`/`list` and makes `load`
   * answer `unreadable`. Default `false` (the daemon, and every pod-side reader).
   */
  readonly laptop?: boolean;
}

/** What one writer (this store, this uid) remembers between saves. */
interface WriterState {
  /** Its current segment as of its latest read (from that segment's `base`). */
  segment: KnownLogEntry[];
  /** The segment before it, when this writer saw the transition (a compaction/reset). */
  previous?: KnownLogEntry[] | undefined;
  /** The last entry id it wrote (or found) at the file's end. */
  lastDiskHead?: string | undefined;
  /** The client head of the last read it wrote from. */
  lastFromHead?: LogCursor;
  /** The copy `saveAside` last set aside (a fork's held copy): a replace need not set it aside again. */
  asided?: readonly ChatMessage[] | undefined;
  /** Forks of this session not durable yet: retried before its next write (`fork`). */
  forks?: LogWrite[] | undefined;
}

type Op =
  | { readonly kind: "write"; readonly update: LogWrite }
  | { readonly kind: "fork"; readonly update: LogWrite }
  | { readonly kind: "state"; readonly data: string }
  | { readonly kind: "aside"; readonly reason: string }
  | { readonly kind: "dropState" }
  | { readonly kind: "forget" }
  /** Hand the session to the daemon: write the `host: "daemon"` marker, drop the writer state. */
  | { readonly kind: "handToDaemon"; readonly carry?: HandoverCarry }
  /** Take it back from a hand-over: the `host: "laptop"` marker, only while the daemon has not claimed. */
  | { readonly kind: "takeBack"; readonly head: LogCursor }
  /** The daemon's side of the hand-over: the marker becomes a unit, only if it is still the expected one. */
  | { readonly kind: "claim"; readonly expect: LogCursor; readonly sidecar: string }
  | {
      readonly kind: "blob";
      readonly blobId: string;
      readonly bytes: Uint8Array;
      readonly tool?: boolean;
    }
  | { readonly kind: "dropBlobs" }
  | { readonly kind: "artifact"; readonly meta: ArtifactMeta; readonly bytes: Uint8Array }
  | { readonly kind: "sweepArtifacts" }
  | { readonly kind: "remove" };

interface Slot {
  /** Pending operations, in order (writes are never coalesced: each read's entries matter). */
  queue: Array<{ op: Op; resolve: (value: unknown) => void; reject: (error: unknown) => void }>;
  running: Promise<void> | null;
}

const FS_ERRORS: Record<string, string> = {
  EACCES: "permission denied",
  EPERM: "operation not permitted",
  ENOSPC: "no space left on device",
  EDQUOT: "disk quota exceeded",
  EROFS: "read-only file system",
  EIO: "I/O error",
};

function describeFsError(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string") {
    return `${FS_ERRORS[code] ?? "error"} (${code})`;
  }
  return error instanceof Error ? error.message : String(error);
}

/** `.<uid>.jsonl.tmp-<pid>-<hex>`: a replace's temp; `.<uid>.state.json.tmp-…`: a state file's. */
const TEMP_NAME = /^\..+\.(?:jsonl|state\.json)\.tmp-(\d+)-[0-9a-f]+$/;
/** `.<uid>.lock`. */
const LOCK_NAME = /^\..+\.lock$/;
/** What follows `<id>.stale-` in an aside's name. */
const ASIDE_TAIL = /^\d+-[0-9a-f]{8}\.aside$/;
const STALE_TEMP_MS = 60 * 60 * 1000;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Whether `path` exists: any failure counts as absent, so a fork is retried (and errors loudly) rather than skipped. */
async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** `held` is a prefix of `next` (each message by its canonical form). */
function isPrefix(held: readonly ChatMessage[], next: readonly ChatMessage[]): boolean {
  if (held.length > next.length) return false;
  for (let i = 0; i < held.length; i++) {
    const a = held[i];
    const b = next[i];
    if (a === undefined || b === undefined || canonicalMessage(a) !== canonicalMessage(b)) {
      return false;
    }
  }
  return true;
}

/** The image ids the entries' messages carry (`media_message` / `media_replace`). */
export function blobIdsOf(entries: readonly KnownLogEntry[]): Set<string> {
  const ids = new Set<string>();
  for (const entry of entries) {
    if (entry.type === "media_message" || entry.type === "media_replace") {
      for (const ref of entry.message.attachments) ids.add(ref.id);
    }
  }
  return ids;
}

/** Every tool-call id of a chat (`/clear` forks the artifacts presented in those calls). */
function callIdsOf(messages: readonly ChatMessage[]): Set<string> {
  const ids = new Set<string>();
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) ids.add(call.id);
  }
  return ids;
}

/** The id at which `entries` holds `id`, searching from the end (the usual case is near it). */ function indexOfId(
  entries: readonly KnownLogEntry[],
  id: string,
): number {
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i]?.id === id) return i;
  }
  return -1;
}

/** A directory of `<uid>.jsonl` session logs (the laptop's store). */
export class LogSessionStore {
  private readonly slots = new Map<string, Slot>();
  private readonly writers = new Map<string, WriterState>();
  private readonly io: LogStoreIo;
  private readonly keepSuperseded: boolean;
  private readonly lockWaitMs: number;
  private readonly lockStaleMs: number;
  /** Tells two store instances of ONE process apart in a lock body. */
  private readonly token = randomUUID().slice(0, 8);
  private swept = false;
  private readonly blobs: SessionBlobs;
  private readonly artifactStore: SessionArtifacts;
  private readonly laptop: boolean;

  constructor(
    private readonly dir: string,
    private readonly options: LogSessionStoreOptions = {},
  ) {
    this.io = options.io ?? defaultIo;
    this.blobs = options.blobs ?? new SessionBlobs(dir);
    this.artifactStore = options.artifacts ?? new SessionArtifacts(dir);
    this.keepSuperseded = options.keepSuperseded === true;
    this.lockWaitMs = options.lockWaitMs ?? 2000;
    this.lockStaleMs = options.lockStaleMs ?? 30_000;
    this.laptop = options.laptop === true;
  }

  /** The directory every session file of this store lives in (`<configDir>/sessions/<projectKey>`). */
  get directory(): string {
    return this.dir;
  }

  /** The session file's path. */
  file(id: string): string {
    return join(this.dir, `${id}.jsonl`);
  }

  /** The `serve` daemon's state file of the session (`LogWrite.sidecar`). */
  stateFile(id: string): string {
    return join(this.dir, `${id}.state.json`);
  }

  private lockFile(id: string): string {
    return join(this.dir, `.${id}.lock`);
  }

  /**
   * Save one `session/log` read (APPEND or REPLACE, see the module comment).
   * Resolves once it is durable (or skipped: the file already holds it);
   * REJECTS when the write failed — the caller reports it, and the next save
   * heals the file (its check then fails, and it replaces from the segment).
   */
  write(update: LogWrite): Promise<void> {
    return this.enqueue(update.id, { kind: "write", update });
  }

  /**
   * Replace the session's state file only (`serve`: an archived rename or
   * reclaim — the log is not touched), under its lock, in its queue.
   */
  writeState(id: string, data: string): Promise<void> {
    return this.enqueue(id, { kind: "state", data });
  }

  /**
   * Move the session's log aside (`<uid>.stale-<ms>-<hex>.aside`, `onAside`
   * says where), under its lock, in its queue: `serve`'s log with no state
   * file (a new session cut before its first save landed, FM 5).
   */
  setAside(id: string, reason: string): Promise<void> {
    return this.enqueue(id, { kind: "aside", reason });
  }

  /**
   * Drop the session's writer state (its segment in memory) once nothing will
   * write from it again — `serve`: an archive unit landed and the host let go
   * of its resident record (docs/feat/session-log-serve-store.md, review M1).
   * In the session's queue, so it follows every unit already handed over; a
   * later write of the id (a reopen: a cold read) starts a fresh writer state.
   */
  forget(id: string): Promise<void> {
    return this.enqueue(id, { kind: "forget" });
  }

  /** How many sessions' writer state (their current segment's entries) this store holds in memory. */
  residentWriters(): number {
    return this.writers.size;
  }

  /** Delete only the session's state file (`serve`: one left with no log, a remove cut short). */
  removeState(id: string): Promise<void> {
    return this.enqueue(id, { kind: "dropState" });
  }

  /** Delete the session's state file, its log and its asides (in that order), under its lock, in its queue. */
  remove(id: string): Promise<void> {
    if (!isValidSessionId(id)) {
      return Promise.reject(new Error(`invalid session id ${JSON.stringify(id)}`));
    }
    return this.enqueue(id, { kind: "remove" });
  }

  /**
   * HAND OVER this LAPTOP session to the daemon (docs/feat/remote-access-u0c.md
   * design 3): under the session's lock, write the `host: "daemon"` ownership
   * marker pinned at the log's tip, and drop the writer state. Resolves with
   * that head, which the caller sends with `session/open{adopt}` (and which the
   * daemon's `claim` compares against, so a rollback can never resurrect a
   * session it already holds).
   *
   * Refused, with nothing written (an `OwnerRefusedError`), when the session is
   * not this laptop's to hand over: a daemon unit or marker already, an
   * unreadable sidecar, a `/clear` fork still pending, a log that does not
   * parse, holds no entry, or has a turn open (a hand-over happens at an idle
   * boundary). The laptop keeps writing its own session until the daemon claims.
   */
  handToDaemon(id: string, carry?: HandoverCarry): Promise<LogCursor> {
    if (!this.laptop) {
      return Promise.reject(new Error("only a laptop view hands a session to the daemon"));
    }
    return this.enqueue(id, { kind: "handToDaemon", ...(carry !== undefined ? { carry } : {}) });
  }

  /**
   * TAKE BACK a session this laptop handed to the daemon, when the adopt did not
   * (provably) happen: write the `host: "laptop"` marker again, so this terminal
   * may save the session.
   *
   * A COMPARE-AND-SWAP under the lock (D2): the sidecar must still be the
   * `host: "daemon"` marker pinned at `head`, or it is refused with an
   * `OwnerRefusedError` and nothing is written — because a unit means the
   * daemon has already claimed it and is live, and two writers on one session
   * silently lose history. Exactly one of `takeBack` and `claim` can win.
   */
  takeBack(id: string, head: LogCursor): Promise<void> {
    if (!this.laptop) {
      return Promise.reject(new Error("only a laptop view takes a session back"));
    }
    return this.enqueue(id, { kind: "takeBack", head });
  }

  /**
   * CLAIM a session the laptop handed over (the DAEMON's view, `laptop: false`):
   * its `host: "daemon"` marker, still pinned at `expect`, becomes `sidecar`
   * (the unit the daemon's loader derived). The log is NOT touched: it already
   * holds everything the marker vouched for.
   *
   * A COMPARE-AND-SWAP under the lock (D2): a marker that moved on — the laptop
   * took the session back — is refused with an `OwnerRefusedError`, nothing
   * written. Claiming BEFORE the session goes live is what makes a `takeBack`
   * unable to flip a session the daemon already holds (D3).
   */
  claim(id: string, expect: LogCursor, sidecar: string): Promise<void> {
    if (this.laptop) {
      return Promise.reject(new Error("a laptop view never claims a session for the daemon"));
    }
    return this.enqueue(id, { kind: "claim", expect, sidecar });
  }

  /**
   * Who owns `id` on disk right now (docs/feat/remote-access-ra3.md design 4):
   * the sidecar through the ONE classifier both views share (`sidecarOwner`),
   * so this READ can never disagree with a write's refusal. Needs no lock and
   * writes nothing — it is the "re-read the sidecar" a client asks for after a
   * lost answer (`session/release`), and either view may ask it.
   */
  async ownerOf(id: string): Promise<SessionOwner | "unknown"> {
    if (!isValidSessionId(id)) {
      return "unknown";
    }
    return sidecarOwner(await this.readSidecar(id), id);
  }

  /**
   * `ownerOf`, plus the hand-over `carry` a `host: "laptop"` marker holds
   * (docs/feat/hop-carry-schedules.md D5.3): ONE re-read, for a hop whose
   * release answer was lost and for the carry itself after a release landed.
   * The carry is present only on a laptop marker that moved one (v9).
   */
  async hopOwner(
    id: string,
  ): Promise<{ readonly owner: SessionOwner | "unknown"; readonly carry?: HandoverCarry }> {
    if (!isValidSessionId(id)) {
      return { owner: "unknown" };
    }
    const read = await this.readSidecar(id);
    const owner = sidecarOwner(read, id);
    if (owner !== "laptop" || read.status !== "text") {
      return { owner };
    }
    const parsed = parseStateFile(read.text, id);
    const carry =
      parsed.ok && parsed.value.kind === "marker" ? parsed.value.marker.carry : undefined;
    return { owner, ...(carry !== undefined ? { carry } : {}) };
  }

  /**
   * Keep one verified image blob of the session on disk, `<uid>.attachments/<blobId>`
   * (docs/feat/attachments-durable.md D1), under its lock, in its queue — so a
   * `remove` queued after it leaves no orphan dir. The caller verified the
   * bytes hash to `blobId`; resolves once the file is durable. `tool` marks
   * it a tool picture (`SessionBlobs.toolIds`, docs/feat/image-view.md).
   */
  putBlob(
    id: string,
    blobId: string,
    bytes: Uint8Array,
    opts?: { readonly tool?: boolean },
  ): Promise<void> {
    if (!isValidSessionId(id)) {
      return Promise.reject(new Error(`invalid session id ${JSON.stringify(id)}`));
    }
    return this.enqueue(id, {
      kind: "blob",
      blobId,
      bytes,
      ...(opts?.tool === true ? { tool: true } : {}),
    });
  }

  /** One blob of the session, or `null` (absent, unreadable, a bad id). Files are immutable once in: no lock. */
  readBlob(id: string, blobId: string): Promise<Uint8Array | null> {
    return this.blobs.read(id, blobId);
  }

  /** The session's blob ids on disk, with their sizes (synchronous: a store is built synchronously). */
  blobIndex(id: string): Map<string, number> {
    return this.blobs.index(id);
  }

  /** The session's blob ids marked as tool pictures (synchronous, like `blobIndex`). */
  toolBlobIds(id: string): Set<string> {
    return this.blobs.toolIds(id);
  }

  /** The session ids that have a blob dir but no `<uid>.jsonl` (`serve`'s start-up sweep, D3). */
  async blobOrphans(): Promise<string[]> {
    const withLog = new Set(await this.ids());
    return (await this.blobs.owners()).filter((id) => !withLog.has(id));
  }

  /** Delete only the session's blob dir, under its lock, in its queue (D3: a logless dir). */
  removeBlobs(id: string): Promise<void> {
    if (!isValidSessionId(id)) {
      return Promise.reject(new Error(`invalid session id ${JSON.stringify(id)}`));
    }
    return this.enqueue(id, { kind: "dropBlobs" });
  }

  /**
   * Keep one artifact version on disk, `<uid>.artifacts/<sha256>` + its
   * manifest line (docs/feat/model-artifacts.md D5), under its lock, in its
   * queue — so a `remove` queued after it leaves no orphan dir. Blob FIRST,
   * then the manifest line; rejects when either write failed (the caller's
   * `present` is then an error, never a card pointing at missing bytes).
   */
  putArtifact(id: string, meta: ArtifactMeta, bytes: Uint8Array): Promise<void> {
    if (!isValidSessionId(id)) {
      return Promise.reject(new Error(`invalid session id ${JSON.stringify(id)}`));
    }
    return this.enqueue(id, { kind: "artifact", meta, bytes });
  }

  /** At most `length` bytes of one artifact blob from `offset`, or `null` (absent, unreadable, a bad sha). No lock. */
  readArtifactBlob(
    id: string,
    sha256: string,
    offset: number,
    length: number,
  ): Promise<Uint8Array | null> {
    return this.artifactStore.readRange(id, sha256, offset, length).catch(() => null);
  }

  /**
   * The session's artifact versions, oldest first (synchronous: a store is
   * built synchronously), or `"refused"` when the manifest's `schemaVersion` is
   * not this build's — then the caller's store stays memory-only and the dir is
   * never written.
   */
  artifactManifest(id: string): ArtifactMeta[] | "refused" {
    if (!isValidSessionId(id)) return "refused";
    return this.artifactStore.manifest(id);
  }

  /** The session ids that have an artifacts dir (`serve`'s start-up sweep, D5c). */
  artifactOwners(): Promise<string[]> {
    return this.artifactStore.owners();
  }

  /** Sweep one session's artifacts dir at start-up (D5c), under its lock, in its queue. */
  sweepArtifacts(id: string): Promise<void> {
    if (!isValidSessionId(id)) {
      return Promise.reject(new Error(`invalid session id ${JSON.stringify(id)}`));
    }
    return this.enqueue(id, { kind: "sweepArtifacts" });
  }

  /**
   * Keep a copy the daemon's history FORKED from (docs/feat/session-log.md F1)
   * in a new aside file — a log file too (header + a laptop-minted segment) —
   * and resolve with its path. Never touches `<uid>.jsonl`. Rejects when the
   * write fails (the caller keeps the copy and retries).
   */
  async saveAside(
    id: string,
    meta: LogMeta,
    messages: readonly ChatMessage[],
    title: TitleState,
  ): Promise<string> {
    if (!isValidSessionId(id)) {
      throw new Error(`invalid session id ${JSON.stringify(id)}`);
    }
    const chosen: SessionTitle | undefined =
      title.source === "auto" ? undefined : { text: title.text, source: title.source };
    const text =
      headerLine({ id, ...meta }) +
      entryLines(segmentFromMessages(messages, chosen, `laptop-${randomUUID()}`, Date.now()));
    await mkdir(this.dir, { recursive: true });
    const file = await this.writeAside(id, text);
    const state = this.writers.get(id) ?? { segment: [] };
    state.asided = messages;
    this.writers.set(id, state);
    return file;
  }

  /**
   * Write a NEW session (`update.id`) holding a chat `sourceId` is about to
   * drop (`/clear`), in `sourceId`'s queue: it precedes every later write of
   * the source. On failure it stays pending, and the source's next write
   * retries it first and fails if it still fails (the old chat is never
   * dropped before this is durable).
   */
  fork(sourceId: string, update: LogWrite): Promise<void> {
    return this.enqueue(sourceId, { kind: "fork", update });
  }

  /** Resolve once every in-flight and queued operation has settled. */
  async drain(): Promise<void> {
    for (;;) {
      const running = [...this.slots.values()].flatMap((s) => (s.running ? [s.running] : []));
      if (running.length === 0) return;
      await Promise.all(running);
    }
  }

  private enqueue<T>(id: string, op: Op): Promise<T> {
    let slot = this.slots.get(id);
    if (!slot) {
      slot = { queue: [], running: null };
      this.slots.set(id, slot);
    }
    const { promise, resolve, reject } = Promise.withResolvers<T>();
    slot.queue.push({ op, resolve: resolve as (value: unknown) => void, reject });
    if (!slot.running) {
      slot.running = this.pump(id, slot);
    }
    return promise;
  }

  private async pump(id: string, slot: Slot): Promise<void> {
    for (;;) {
      const next = slot.queue.shift();
      if (!next) break;
      try {
        await this.run(id, next.op).then(next.resolve);
      } catch (error) {
        next.reject(error);
      }
    }
    slot.running = null;
    this.slots.delete(id);
  }

  private async run(id: string, op: Op): Promise<unknown> {
    if (!isValidSessionId(id)) {
      throw new Error(`invalid session id ${JSON.stringify(id)}`);
    }
    // The writer's segment follows EVERY read, written or not (a failed write
    // must not leave it behind: the next save replaces from it).
    if (op.kind === "write") {
      this.advance(id, op.update);
    }
    if (op.kind === "fork") {
      const state = this.writers.get(id) ?? { segment: [] };
      state.forks = [...(state.forks ?? []), op.update];
      this.writers.set(id, state);
      await mkdir(this.dir, { recursive: true });
      await this.writeForks(id, state);
      return;
    }
    const target = this.file(id);
    try {
      await mkdir(this.dir, { recursive: true });
      if (!this.swept) {
        this.swept = true;
        await this.sweep();
      }
      const release = await this.lock(id);
      // ONE budget for every rename of this hold (docs/feat/windows-persistence-fs.md
      // F8): a second writer of this uid waits `lockWaitMs`, so the hold's
      // replaces must not add up past it.
      const hold = renameHold();
      try {
        // A LAPTOP view re-reads the sidecar UNDER the lock (docs/feat/
        // remote-access-u0b.md): the owner a flip made is the one this write
        // sees, and a daemon session's bytes are never written from here.
        if (this.laptop && op.kind !== "forget" && op.kind !== "takeBack") {
          await this.refuseUnwritable(id);
        }
        if (op.kind === "write") {
          // A fork still pending (it failed before) goes first: it fails this save too.
          const pending = this.writers.get(id);
          if (pending?.forks) await this.writeForks(id, pending);
          await this.writeLocked(id, op.update, hold);
          if (op.update.sidecar !== undefined) {
            await this.writeStateLocked(id, op.update.sidecar, hold);
          }
        } else if (op.kind === "state") await this.writeStateLocked(id, op.data, hold);
        else if (op.kind === "aside") await this.asideLocked(id, op.reason, hold);
        else if (op.kind === "dropState") await rm(this.stateFile(id), { force: true });
        else if (op.kind === "forget") this.writers.delete(id);
        else if (op.kind === "handToDaemon") {
          return await this.handOverLocked(id, hold, op.carry);
        } else if (op.kind === "takeBack") await this.takeBackLocked(id, op.head, hold);
        else if (op.kind === "claim") await this.claimLocked(id, op.expect, op.sidecar, hold);
        else if (op.kind === "blob") {
          await this.blobs.write(id, op.blobId, op.bytes, op.tool === true ? { tool: true } : {});
        } else if (op.kind === "dropBlobs") await this.blobs.removeAll(id);
        else if (op.kind === "artifact") {
          await this.artifactStore.append(id, op.meta, op.bytes);
        } else if (op.kind === "sweepArtifacts") {
          await this.artifactStore.sweep(id, await exists(this.file(id)));
        } else await this.removeLocked(id);
        return undefined;
      } finally {
        await release();
      }
    } catch (error) {
      if (
        error instanceof LockBusyError ||
        error instanceof OwnerRefusedError ||
        error instanceof StateWriteError ||
        error instanceof ForkWriteError
      ) {
        throw error;
      }
      const verb = op.kind === "remove" || op.kind === "dropBlobs" ? "remove" : "write";
      const what =
        op.kind === "blob" || op.kind === "dropBlobs"
          ? join(this.dir, `${id}${BLOB_DIR_SUFFIX}`)
          : op.kind === "artifact" || op.kind === "sweepArtifacts"
            ? join(this.dir, `${id}${ARTIFACT_DIR_SUFFIX}`)
            : target;
      throw new Error(`couldn't ${verb} ${what}: ${describeFsError(error)}`, { cause: error });
    }
  }

  /** Every pending fork of a source, oldest first; one that fails stays (and so do the ones after it). */
  private async writeForks(sourceId: string, state: WriterState): Promise<void> {
    while (state.forks !== undefined) {
      const next = state.forks[0];
      if (next === undefined) {
        state.forks = undefined;
        return;
      }
      await this.writeFork(sourceId, next);
      state.forks.shift();
    }
  }

  /**
   * Under the NEW session's own lock (AGENTS §7). Its writer state goes when
   * it lands, except `serve`'s (`sidecar`): `SessionPersister.forget` releases
   * that one, and a sweep's `writeRecord` needs it until then.
   *
   * A fork that already LANDED is skipped (H1): it stays pending on its source
   * after a failed write even when the disk recovers and a sweep heals it, and
   * re-applying this cold update then would replace the fork's log — which may
   * have been reopened and moved on — and rewind its sidecar. A log with no
   * sidecar where one is expected (the sidecar write failed) still goes through.
   *
   * The images its entries name are linked from the source's blob dir AFTER
   * its log (and sidecar) landed (docs/feat/attachments-durable.md D1) — also
   * for a fork that already landed, whose link may be what failed: a link
   * only adds files, so a retry is harmless.
   */
  private async writeFork(sourceId: string, update: LogWrite): Promise<void> {
    const id = update.id;
    if (!isValidSessionId(id)) {
      throw new ForkWriteError(`invalid session id ${JSON.stringify(id)}`);
    }
    try {
      const release = await this.lock(id);
      const hold = renameHold(); // one budget for this hold's renames (F8)
      try {
        // Its NEW id's sidecar, under its lock: a laptop view never forks a
        // chat into a session the daemon owns (docs/feat/remote-access-u0b.md).
        if (this.laptop) await this.refuseUnwritable(id);
        if (await this.landed(update)) {
          await this.linkForkBlobs(sourceId, update);
          if (update.sidecar === undefined) this.writers.delete(id);
          return;
        }
        this.advance(id, update);
        await this.writeLocked(id, update, hold);
        if (update.sidecar !== undefined) await this.writeStateLocked(id, update.sidecar, hold);
        await this.linkForkBlobs(sourceId, update);
        await this.linkForkArtifacts(sourceId, update);
      } finally {
        await release();
      }
      if (update.sidecar === undefined) this.writers.delete(id);
    } catch (error) {
      if (error instanceof OwnerRefusedError) throw error;
      throw new ForkWriteError(
        `the chat before /clear could not be kept in ${this.file(id)}: ${describeFsError(error)}`,
        { cause: error },
      );
    }
  }

  /** Link the blobs the fork's image entries name (none: nothing touched). */
  private async linkForkBlobs(sourceId: string, update: LogWrite): Promise<void> {
    const ids = blobIdsOf(update.entries);
    if (ids.size > 0) await this.blobs.link(sourceId, update.id, ids);
  }

  /**
   * Give the fork the artifacts its own messages name (`/clear` keeps the
   * gallery, docs/feat/model-artifacts.md D5c): the versions whose `callId` is
   * a call of the forked chat. The source keeps all of its own.
   */
  private async linkForkArtifacts(sourceId: string, update: LogWrite): Promise<void> {
    const callIds = callIdsOf(update.messages);
    if (callIds.size > 0) await this.artifactStore.fork(sourceId, update.id, callIds);
  }

  /** The fork's files are the ones this update would write: log, and the sidecar when one is expected. */
  private async landed(update: LogWrite): Promise<boolean> {
    if (!(await exists(this.file(update.id)))) {
      return false;
    }
    return update.sidecar === undefined || (await exists(this.stateFile(update.id)));
  }

  /** The state file, atomically (temp + fsync + rename): the old one or the new one. */
  private async writeStateLocked(id: string, data: string, hold: RenameHold): Promise<void> {
    const path = this.stateFile(id);
    try {
      await this.writeWhole(path, data, hold);
    } catch (error) {
      throw new StateWriteError(`couldn't write ${path}: ${describeFsError(error)}`, {
        cause: error,
      });
    }
  }

  /** The log moved aside whole (its bytes kept), the id free again. */
  private async asideLocked(id: string, reason: string, hold: RenameHold): Promise<void> {
    const path = this.file(id);
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch (error) {
      if ((error as { code?: unknown }).code === "ENOENT") return;
      throw error;
    }
    await this.asideRaw(id, text, reason, hold);
    await rm(path, { force: true });
    this.writers.delete(id);
  }

  /** Fold a read into the writer's segment (a batch with a `base` restarts it there). */
  private advance(id: string, update: LogWrite): void {
    const state = this.writers.get(id) ?? { segment: [] };
    const entries = update.entries;
    const lastBase = lastBaseIndex(entries);
    if (lastBase < 0) {
      if (update.read.outcome === "linear") {
        state.segment = [...state.segment, ...entries];
      }
      // A non-linear read always starts at a base (the reader's rule); one
      // without entries changes nothing.
    } else {
      const before = entries.slice(0, lastBase);
      const after = entries.slice(lastBase);
      if (update.read.outcome === "linear") {
        // The segment the last base superseded, whole: the held one + its tail
        // in this batch, or (two bases in one batch) the one between them.
        const inBatch = lastBaseIndex(before);
        state.previous = inBatch < 0 ? [...state.segment, ...before] : before.slice(inBatch);
      } else {
        state.previous = undefined;
      }
      state.segment = after;
    }
    this.writers.set(id, state);
  }

  private async writeLocked(id: string, update: LogWrite, hold: RenameHold): Promise<void> {
    const state = this.writers.get(id);
    if (!state || state.segment.length === 0 || state.segment[0]?.type !== "base") {
      // No complete segment to write from (a linear read with nothing held).
      throw new Error("no complete log segment to save yet");
    }
    const segment = state.segment;
    const path = this.file(id);
    const tail = await readTail(path);
    if (tail.kind === "absent" && update.messages.length === 0 && update.keepEmpty !== true) {
      return; // nothing to keep yet (no prompt committed): no empty session file
    }
    const hasBase = update.entries.some((e) => e.type === "base");
    const linear = update.read.outcome === "linear";
    if (tail.kind === "line" && linear) {
      const from = update.read.from;
      const continues =
        from !== undefined &&
        (tail.lastId === from.id ||
          (tail.lastId === state.lastDiskHead &&
            state.lastFromHead !== undefined &&
            state.lastFromHead.id === from.id &&
            state.lastFromHead.seq === from.seq));
      if (continues) {
        if (update.entries.length === 0) {
          this.remember(state, tail.lastId, update.read.head);
          return;
        }
        if (hasBase && !this.keepSuperseded) {
          // A compaction / reset with keepSuperseded off: the new segment replaces
          // the superseded one (today's behaviour). Through `replace`, which reads
          // the file: segments kept earlier are carried over, and unknown lines of
          // the superseded segment are set aside, never dropped.
          await this.replace(
            id,
            update.meta,
            update.messages,
            segment,
            state,
            update.read.head,
            tail,
            hold,
          );
          return;
        }
        await this.appendLines(path, tail, update.entries);
        this.remember(state, update.entries.at(-1)?.id, update.read.head);
        return;
      }
    }
    if (tail.kind === "line" && tail.lastId !== undefined) {
      // Another writer of the same segment: append what the file lacks.
      const at = indexOfId(segment, tail.lastId);
      if (at >= 0) {
        const missing = segment.slice(at + 1);
        if (missing.length > 0) {
          await this.appendLines(path, tail, missing);
        }
        this.remember(state, segment.at(-1)?.id, update.read.head);
        return;
      }
    }
    await this.replace(
      id,
      update.meta,
      update.messages,
      segment,
      state,
      update.read.head,
      tail,
      hold,
    );
  }

  private remember(state: WriterState, lastDiskHead: string | undefined, from: LogCursor): void {
    if (lastDiskHead !== undefined) state.lastDiskHead = lastDiskHead;
    state.lastFromHead = from;
  }

  /** Truncate a torn tail (a crash mid-append), then append `entries` in one write + fsync. */
  private async appendLines(
    path: string,
    tail: Extract<Tail, { kind: "line" }>,
    entries: readonly KnownLogEntry[],
  ): Promise<void> {
    if (tail.contentEnd < tail.size) {
      await truncate(path, tail.contentEnd);
    }
    // `?.(...)` keeps `this` on an injected class instance's method; the
    // default runs only when no seam is injected.
    await (this.io.append?.(path, entryLines(entries)) ??
      defaultIo.append(path, entryLines(entries)));
  }

  /**
   * REPLACE the file with this writer's segment (after the containment rule),
   * or skip when the file already holds more of the same segment.
   */
  private async replace(
    id: string,
    meta: LogMeta,
    messages: readonly ChatMessage[],
    segment: readonly KnownLogEntry[],
    state: WriterState,
    head: LogCursor,
    tail: Tail,
    hold: RenameHold,
  ): Promise<void> {
    const path = this.file(id);
    let text: string | null = null;
    if (tail.kind !== "absent") {
      text = await this.readForReplace(path);
    }
    const mine = segment[0] as Extract<KnownLogEntry, { type: "base" }>;
    let kept = "";
    let headerMeta = meta;
    if (text !== null && text !== "") {
      const parsed = parseLogFile(text, id);
      if (!parsed.ok) {
        // Unreadable (corrupt, a newer version, an unknown critical entry):
        // its bytes go aside first, never overwritten silently (FM 14).
        await this.asideRaw(id, text, parsed.reason, hold);
      } else {
        headerMeta = {
          cwd: parsed.header.cwd,
          model: parsed.header.model,
          createdAt: parsed.header.createdAt,
        };
        const last = currentSegment(parsed);
        // Same daemon, the file's last segment NEWER than this writer's (a
        // compaction/reset another writer already saved): the file is ahead.
        const ahead =
          last.base.inc === mine.inc && last.base.id !== mine.id && last.base.seq > mine.seq;
        // Same segment, file AHEAD (another writer appended more): skip.
        if (ahead || (last.base.id === mine.id && fileHolds(last, segment))) {
          // The file's end is NOT this writer's head: forget the pair, so a
          // later read is matched by id (or by its segment), never re-appended.
          state.lastDiskHead = undefined;
          state.lastFromHead = head;
          return;
        }
        // Unknown lines after the last known one but the known part continues
        // this writer's segment: append (the newer build's lines are kept).
        const known = last.entries.at(-1)?.id;
        if (last.base.id === mine.id && known !== undefined) {
          const at = indexOfId(segment, known);
          if (at >= 0) {
            const missing = segment.slice(at + 1);
            if (missing.length > 0) {
              // BYTE offsets (the file is truncated by bytes; `text` is decoded).
              await this.appendLines(
                path,
                {
                  kind: "line",
                  size: Buffer.byteLength(text),
                  contentEnd: Buffer.byteLength(text.slice(0, parsed.contentEnd)),
                },
                missing,
              );
            }
            this.remember(state, segment.at(-1)?.id, head);
            return;
          }
        }
        // Segments kept earlier survive whatever the option says now: switching
        // it off stops keeping NEW superseded history, it never erases the old.
        const carried = parsed.segments.slice(0, -1).map((s) => text.slice(s.start, s.end));
        kept =
          carried.join("") +
          (await this.settleLast(id, text, parsed, last, mine, messages, state, hold));
      }
    }
    await this.writeWhole(
      path,
      headerLine({ id, ...headerMeta }) + kept + entryLines(segment),
      hold,
    );
    this.remember(state, segment.at(-1)?.id, head);
  }

  /**
   * What happens to the file's last segment `last` before the new segment
   * replaces it: its text when it is kept, `""` when it is dropped (contained,
   * or superseded and not kept), after setting it aside when it is neither.
   */
  private async settleLast(
    id: string,
    text: string,
    parsed: ParsedLogFile,
    last: LogSegment,
    mine: Extract<KnownLogEntry, { type: "base" }>,
    messages: readonly ChatMessage[],
    state: WriterState,
    hold: RenameHold,
  ): Promise<string> {
    const sameInc = last.base.inc === mine.inc && last.base.id !== mine.id;
    const superseding = mine.reason === "compact" || mine.reason === "context_reset";
    if (sameInc && superseding) {
      // Superseded in the same incarnation (one writer): kept or dropped by config.
      if (this.keepSuperseded) {
        const previous = state.previous;
        if (
          previous !== undefined &&
          previous[0]?.id === last.base.id &&
          fileHolds(last, previous)
        ) {
          return text.slice(last.start, last.end) + entryLines(previous.slice(last.entries.length));
        }
        return text.slice(last.start, last.end);
      }
      if (last.unknown === 0) return "";
      // Dropped by config, but it holds lines this build does not know (a newer
      // build's): set aside, never dropped silently (falls through).
    } else if (
      last.unknown === 0 &&
      (sameInc ||
        // A base that explicitly continues the file's last entry restates that
        // segment (`serve`'s reload, docs/feat/session-log-serve-store.md Q11).
        (mine.prev !== undefined && last.entries.at(-1)?.id === mine.prev) ||
        isPrefix(last.messages, messages))
    ) {
      return ""; // contained: a restatement (seed/reload/create) or the same lineage
    }
    if (last.unknown === 0 && state.asided && isPrefix(last.messages, state.asided)) {
      state.asided = undefined;
      return ""; // contained in the copy a fork just set aside (durable before this write)
    }
    await this.asideRaw(
      id,
      headerLine(parsed.header) + text.slice(last.start, last.end),
      last.unknown > 0
        ? "the file held entries this build does not know"
        : "the file held a history this copy does not contain",
      hold,
    );
    return "";
  }

  private async removeLocked(id: string): Promise<void> {
    // The state file first: a remove cut short leaves a log with no state
    // (set aside at the next start) or nothing, never a state with no log.
    await rm(this.stateFile(id), { force: true });
    await rm(this.file(id), { force: true });
    this.writers.delete(id);
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch {
      names = [];
    }
    const prefix = `${id}.stale-`;
    for (const name of names) {
      if (name.startsWith(prefix) && ASIDE_TAIL.test(name.slice(prefix.length))) {
        await rm(join(this.dir, name), { force: true }).catch(() => {});
      }
    }
    // The images LAST (docs/feat/attachments-durable.md D1): a remove cut short
    // leaves blobs with no log (swept by `serve` at start), never a log whose
    // images are gone. The artifacts likewise (docs/feat/model-artifacts.md D5c).
    await this.blobs.removeAll(id);
    await this.artifactStore.removeAll(id);
  }

  /**
   * The file's text before a replace. Only `ENOENT` reads as `null` (it went
   * away after `readTail` saw it, the same as absent): any other error is
   * rethrown, so the save fails loudly with the file untouched instead of
   * rewriting it from this writer's segment alone and DROPPING what it did not
   * read, with no aside — a §7 breach POSIX rarely reaches and win32 can
   * (docs/feat/windows-persistence-fs.md F6).
   */
  private async readForReplace(path: string): Promise<string | null> {
    try {
      return await (this.io.read?.(path) ?? readFile(path, "utf8"));
    } catch (error) {
      if ((error as { code?: unknown }).code === "ENOENT") {
        return null;
      }
      throw error;
    }
  }

  /**
   * The replace itself: through an injected `io.rename` when one is, else the
   * win32 retry — always under the hold's shared budget (F8).
   */
  private replaceFile(from: string, to: string, hold?: RenameHold): Promise<void> {
    return (
      this.io.rename?.(from, to, hold) ??
      renameReplacing(from, to, hold === undefined ? {} : { hold })
    );
  }

  /** `data` in a NEW durable file at `path` (the real one unless a seam is injected). */
  private writeDurable(path: string, data: string): Promise<void> {
    return this.io.writeDurable?.(path, data) ?? defaultIo.writeDurable(path, data);
  }

  /** temp + fsync + rename: the old file or the new one, never half of one. */
  private async writeWhole(path: string, data: string, hold?: RenameHold): Promise<void> {
    const temp = join(
      this.dir,
      `.${path.slice(this.dir.length + 1)}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`,
    );
    try {
      await this.writeDurable(temp, data);
      await this.replaceFile(temp, path, hold);
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {});
      throw error;
    }
  }

  private async writeAside(id: string, data: string, hold?: RenameHold): Promise<string> {
    const suffix = randomUUID().slice(0, 8);
    const destination = join(this.dir, `${id}.stale-${Date.now()}-${suffix}.aside`);
    const temp = join(this.dir, `.${id}.jsonl.tmp-${process.pid}-${suffix}`);
    try {
      await this.writeDurable(temp, data);
      await this.replaceFile(temp, destination, hold);
      return destination;
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {});
      throw new Error(`couldn't write ${destination}: ${describeFsError(error)}`, { cause: error });
    }
  }

  /** Set `data` aside (durable BEFORE the main file changes) and say so. */
  private async asideRaw(
    id: string,
    data: string,
    reason: string,
    hold?: RenameHold,
  ): Promise<void> {
    const file = await this.writeAside(id, data, hold);
    try {
      this.options.onAside?.({ id, file, reason });
    } catch {
      // A broken listener must not undo a write that landed.
    }
  }

  /**
   * Take `.<uid>.lock`. A live holder is waited for (backoff) up to
   * `lockWaitMs`; a dead one, or a stamp older than `lockStaleMs`, is taken
   * over. Resolves with the release (which removes the file only if it is
   * still ours).
   */
  private async lock(id: string): Promise<() => Promise<void>> {
    const path = this.lockFile(id);
    const body = `${process.pid} ${this.token} ${Date.now()}`;
    const deadline = Date.now() + this.lockWaitMs;
    let delay = 5;
    for (;;) {
      try {
        const handle = await open(path, "wx", 0o600);
        try {
          await handle.writeFile(body);
        } finally {
          await handle.close();
        }
        return async () => {
          try {
            if ((await readFile(path, "utf8")) === body) {
              await rm(path, { force: true });
            }
          } catch {
            // Already gone (taken over as stale): nothing to release.
          }
        };
      } catch (error) {
        if ((error as { code?: unknown }).code !== "EEXIST") throw error;
      }
      let holder: { pid: number; stamp: number } | null = null;
      let mtime = 0;
      try {
        const [pid, , stamp] = (await readFile(path, "utf8")).trim().split(" ");
        holder = { pid: Number(pid), stamp: Number(stamp) };
        mtime = (await stat(path)).mtimeMs;
      } catch {
        continue; // vanished between the two calls: try again at once
      }
      // A body that is empty or unparsable is a holder between `open(wx)` and its
      // write (or a foreign file): LIVE until the lock's mtime is older than the
      // stale age, never taken at once.
      const readable =
        Number.isSafeInteger(holder.pid) && holder.pid > 0 && Number.isFinite(holder.stamp);
      const stale = readable
        ? !processAlive(holder.pid) || Date.now() - holder.stamp > this.lockStaleMs
        : Date.now() - mtime > this.lockStaleMs;
      if (stale) {
        await rm(path, { force: true }).catch(() => {});
        continue;
      }
      if (Date.now() >= deadline) {
        throw new LockBusyError(
          `the session file is being written by another tentacle${readable ? ` (pid ${holder.pid})` : ""}; not saved this time`,
        );
      }
      await sleep(delay);
      delay = Math.min(delay * 2, 100);
    }
  }

  /** Remove crash leftovers: temps and locks of dead writers (or very old temps). Best-effort. */
  private async sweep(): Promise<void> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch {
      return;
    }
    for (const name of names) {
      const path = join(this.dir, name);
      try {
        const temp = TEMP_NAME.exec(name);
        if (temp) {
          const pid = Number(temp[1]);
          if (
            pid !== process.pid &&
            (!processAlive(pid) || Date.now() - (await stat(path)).mtimeMs > STALE_TEMP_MS)
          ) {
            await rm(path, { force: true });
          }
          continue;
        }
        if (LOCK_NAME.test(name)) {
          const pid = Number((await readFile(path, "utf8")).trim().split(" ")[0]);
          if (Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid && !processAlive(pid)) {
            await rm(path, { force: true });
          }
        }
      } catch {
        // Vanished or unreadable: not worth failing over.
      }
    }
    await this.blobs.sweep().catch(() => {});
  }

  /** One session's history, as a LOAD gives it (an open turn closed). */
  async load(id: string): Promise<LoadResult> {
    const file = this.file(id);
    if (!isValidSessionId(id)) {
      return { status: "unreadable", file, reason: `invalid session id ${JSON.stringify(id)}` };
    }
    let text: string;
    let mtime: number;
    try {
      const st = await stat(file);
      mtime = st.mtimeMs;
      text = await readFile(file, "utf8");
    } catch (error) {
      if ((error as { code?: unknown }).code === "ENOENT") return { status: "absent" };
      return { status: "unreadable", file, reason: describeFsError(error) };
    }
    const parsed = parseLogFile(text, id);
    if (!parsed.ok) {
      return { status: "unreadable", file, reason: parsed.reason };
    }
    if (this.laptop) {
      const refusal = laptopWriteRefusal(await this.readSidecar(id), id);
      if (refusal !== null) {
        return refusal.cause === "daemon-owned"
          ? {
              status: "unreadable",
              file,
              reason: "it is hosted by tentacle daemon — open it with `tentacle attach <id>`",
            }
          : { status: "unreadable", file: this.stateFile(id), reason: refusal.reason };
      }
    }
    const segment = currentSegment(parsed);
    const closed = closeAtLoad(segment);
    // The sub-agent notes: the current segment's markers minus the ids its
    // history already notes (docs/feat/subagent-ledger-log.md). The LOAD writes
    // nothing — the note rides the next save's segment. (The listing,
    // `summarize`, stays without them: its count is short until the resume.)
    // Likewise a workflow run a crash left open (docs/feat/agent-workflows.md D4):
    // closed `stopped: interrupted` by a note, never resumed by a load (Q4).
    const messages = [
      ...closed,
      ...subagentLoadNotes(segment.entries, closed),
      ...workflowLoadNotes(segment.entries, closed),
    ];
    // The switches (docs/feat/session-capabilities.md S3b): the current
    // segment's last `capabilities` entry — a superseded segment's never apply.
    const capabilities = lastCapabilities(segment.entries);
    // The published apps' records, likewise (docs/fix/apps-down-on-exit.md).
    const apps = lastApps(segment.entries);
    return {
      status: "ok",
      record: {
        id,
        cwd: parsed.header.cwd,
        model: parsed.header.model,
        createdAt: parsed.header.createdAt,
        updatedAt: Math.round(mtime),
        title: titleOf(segment.title, messages),
        messages,
        ...(capabilities !== undefined ? { capabilities } : {}),
        ...(apps !== undefined && apps.length > 0 ? { apps } : {}),
      },
    };
  }

  /**
   * `serve`: the session's log text and state file text, as they are (the
   * daemon's loader parses them, `daemon-state-file.ts`; no turn is closed
   * here). A log with no state file → `state: null`; no log → `absent`.
   */
  async readRaw(id: string): Promise<RawSessionFiles> {
    const file = this.file(id);
    if (!isValidSessionId(id)) {
      return { status: "unreadable", file, reason: `invalid session id ${JSON.stringify(id)}` };
    }
    let log: string;
    try {
      log = await readFile(file, "utf8");
    } catch (error) {
      if ((error as { code?: unknown }).code === "ENOENT") return { status: "absent" };
      return { status: "unreadable", file, reason: describeFsError(error) };
    }
    const state = await this.readStateText(id);
    return state.ok ? { status: "ok", log, state: state.text } : state.unreadable;
  }

  /**
   * `serve`: the session's header line and state file text — the log beyond
   * its first line is NOT read (an archived session is indexed from these).
   */
  async readState(id: string): Promise<RawSessionState> {
    const file = this.file(id);
    if (!isValidSessionId(id)) {
      return { status: "unreadable", file, reason: `invalid session id ${JSON.stringify(id)}` };
    }
    let header: string;
    try {
      header = await readFirstLine(file);
    } catch (error) {
      if ((error as { code?: unknown }).code === "ENOENT") return { status: "absent" };
      return { status: "unreadable", file, reason: describeFsError(error) };
    }
    const state = await this.readStateText(id);
    return state.ok ? { status: "ok", header, state: state.text } : state.unreadable;
  }

  private async readStateText(id: string): Promise<
    | { readonly ok: true; readonly text: string | null }
    | {
        readonly ok: false;
        readonly unreadable: { status: "unreadable"; file: string; reason: string };
      }
  > {
    const file = this.stateFile(id);
    try {
      return { ok: true, text: await readFile(file, "utf8") };
    } catch (error) {
      if ((error as { code?: unknown }).code === "ENOENT") return { ok: true, text: null };
      return {
        ok: false,
        unreadable: { status: "unreadable", file, reason: describeFsError(error) },
      };
    }
  }

  /**
   * `<uid>.state.json` as the ownership classifier wants it (`session-owner.ts`):
   * a failed read is never "absent".
   */
  private async readSidecar(id: string): Promise<SidecarRead> {
    const read = await this.readStateText(id);
    if (!read.ok) {
      return { status: "unreadable", reason: read.unreadable.reason };
    }
    return read.text === null ? { status: "absent" } : { status: "text", text: read.text };
  }

  /**
   * LAPTOP view only, under the session's lock: throw `OwnerRefusedError` when
   * `id` is not this terminal's to write (the daemon hosts it, or its sidecar
   * is unreadable). No byte is written, and nothing is healed or set aside.
   */
  private async refuseUnwritable(id: string): Promise<void> {
    const refusal = laptopWriteRefusal(await this.readSidecar(id), id);
    if (refusal === null) return;
    throw new OwnerRefusedError(
      refusal.cause === "daemon-owned"
        ? `session ${id.slice(0, 8)} is hosted by tentacle daemon — this terminal no longer saves it`
        : `${this.stateFile(id)}: ${refusal.reason} — not written`,
    );
  }

  /**
   * The sidecar's ownership marker, or null (absent, unreadable, a unit): what
   * the two hand-over flips compare and swap on, read UNDER the lock.
   */
  private async markerLocked(id: string): Promise<OwnerMarker | null> {
    let text: string;
    try {
      text = await readFile(this.stateFile(id), "utf8");
    } catch {
      return null;
    }
    const parsed = parseStateFile(text, id);
    return parsed.ok && parsed.value.kind === "marker" ? parsed.value.marker : null;
  }

  /**
   * `handToDaemon`, under the lock (`refuseUnwritable` already ran): pin the
   * ownership marker at the log's tip and drop the writer state. The refusals
   * are `OwnerRefusedError`s — one category for "nothing was written, and here
   * is why", so a caller never mistakes a refusal for a failed I/O write.
   */
  private async handOverLocked(
    id: string,
    hold: RenameHold,
    carry?: HandoverCarry,
  ): Promise<LogCursor> {
    const file = this.file(id);
    const short = id.slice(0, 8);
    const pending = this.writers.get(id)?.forks;
    if (pending !== undefined && pending.length > 0) {
      throw new OwnerRefusedError(
        `session ${short} has a /clear fork that has not landed yet — not handed over`,
      );
    }
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch (error) {
      throw new OwnerRefusedError(`${file}: ${describeFsError(error)} — not handed over`);
    }
    const parsed = parseLogFile(text, id);
    if (!parsed.ok) {
      throw new OwnerRefusedError(`session ${short}: ${parsed.reason} — not handed over`);
    }
    const tip = tipEntry(parsed);
    if (tip === undefined) {
      throw new OwnerRefusedError(`session ${short} holds no entry to hand over`);
    }
    const open = currentSegment(parsed).openTurns;
    if (open.length > 0) {
      throw new OwnerRefusedError(
        `session ${short} has a turn still open (${open.join(", ")}) — not handed over`,
      );
    }
    const head: LogCursor = { seq: tip.seq, id: tip.id };
    await this.writeStateLocked(
      id,
      encodeOwnerMarker({
        id,
        host: "daemon",
        logHead: head,
        ...(carry !== undefined ? { carry } : {}),
      }),
      hold,
    );
    this.writers.delete(id);
    return head;
  }

  /** `takeBack`, under the lock: the laptop marker again, only while the daemon's is still the one we pinned. */
  private async takeBackLocked(id: string, head: LogCursor, hold: RenameHold): Promise<void> {
    const marker = await this.markerLocked(id);
    if (
      marker === null ||
      marker.host !== "daemon" ||
      marker.logHead.seq !== head.seq ||
      marker.logHead.id !== head.id
    ) {
      throw new OwnerRefusedError(
        `session ${id.slice(0, 8)} is no longer handed to the daemon — not taken back`,
      );
    }
    await this.writeStateLocked(
      id,
      encodeOwnerMarker({ id, host: "laptop", logHead: { seq: head.seq, id: head.id } }),
      hold,
    );
    // `handOverLocked` dropped this view's writer state. The session is the
    // laptop's again and its client never restarted, so the next save is a
    // LINEAR read with no base in its batch: without a segment to continue,
    // `writeLocked` has nothing to append to ("no complete log segment to save
    // yet") and this take-back's promise — "this terminal may save the
    // session" — would be false (fix round 1, T4(c)).
    await this.reseatWriter(id);
  }

  /**
   * Re-seat this view's writer state from the file's current segment: the
   * inverse of `handOverLocked`'s drop, for a writer whose next read is the
   * continuation of what is already on disk.
   */
  private async reseatWriter(id: string): Promise<void> {
    let text: string;
    try {
      text = await readFile(this.file(id), "utf8");
    } catch {
      this.writers.delete(id);
      return;
    }
    const parsed = parseLogFile(text, id);
    if (!parsed.ok) {
      this.writers.delete(id);
      return;
    }
    const segment = currentSegment(parsed);
    this.writers.set(id, { segment: [segment.base, ...segment.entries] });
  }

  /** `claim`, under the lock: the marker the loader read becomes the daemon's unit, only if it is still that marker. */
  private async claimLocked(
    id: string,
    expect: LogCursor,
    sidecar: string,
    hold: RenameHold,
  ): Promise<void> {
    const marker = await this.markerLocked(id);
    if (
      marker === null ||
      marker.host !== "daemon" ||
      marker.logHead.seq !== expect.seq ||
      marker.logHead.id !== expect.id
    ) {
      // The laptop took it back (or something else moved it): whoever wins this
      // CAS owns the session, and it is not us. Nothing is written.
      throw new OwnerRefusedError(`taken back by the laptop (session ${id.slice(0, 8)})`);
    }
    await this.writeStateLocked(id, sidecar, hold);
  }

  /**
   * `serve`'s start-up listing: the ids with a log (`<uid>.jsonl`), and the
   * ids with a state file but no log (a remove cut short). A legacy
   * `<uid>.json` is not listed.
   */
  async daemonFiles(): Promise<{ readonly logs: string[]; readonly orphanStates: string[] }> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch {
      return { logs: [], orphanStates: [] };
    }
    const logs = await this.ids();
    const withLog = new Set(logs);
    const orphanStates = names
      .filter((name) => name.endsWith(".state.json") && !name.startsWith("."))
      .map((name) => name.slice(0, -".state.json".length))
      .filter((id) => isValidSessionId(id) && !withLog.has(id));
    return { logs, orphanStates };
  }

  /** One session's list entry: the same walk as `load`, without the per-entry schema parse. */
  async summarize(
    id: string,
  ): Promise<
    | { readonly status: "ok"; readonly summary: SessionSummary }
    | { readonly status: "absent" }
    | { readonly status: "unreadable"; readonly file: string; readonly reason: string }
  > {
    const file = this.file(id);
    let text: string;
    let mtime: number;
    try {
      const st = await stat(file);
      mtime = st.mtimeMs;
      text = await readFile(file, "utf8");
    } catch (error) {
      if ((error as { code?: unknown }).code === "ENOENT") return { status: "absent" };
      return { status: "unreadable", file, reason: describeFsError(error) };
    }
    const parsed = parseLogFile(text, id, { lax: true });
    if (!parsed.ok) {
      return { status: "unreadable", file, reason: parsed.reason };
    }
    const segment = currentSegment(parsed);
    const messages = closeAtLoad(segment);
    return {
      status: "ok",
      summary: {
        id,
        cwd: parsed.header.cwd,
        model: parsed.header.model,
        createdAt: parsed.header.createdAt,
        updatedAt: Math.round(mtime),
        title: titleOf(segment.title, messages),
        messageCount: messages.filter((m) => m.role !== "system").length,
      },
    };
  }

  /** Every `<uid>.jsonl` of the folder, summarized one at a time (a legacy `.json` is ignored). */
  async *scan(): AsyncIterable<{
    readonly id: string;
    readonly result: Awaited<ReturnType<LogSessionStore["summarize"]>>;
  }> {
    for (const id of await this.ids()) {
      if (this.laptop) {
        const refusal = laptopWriteRefusal(await this.readSidecar(id), id);
        if (refusal?.cause === "daemon-owned") continue;
        if (refusal) {
          yield {
            id,
            result: { status: "unreadable", file: this.stateFile(id), reason: refusal.reason },
          };
          continue;
        }
      }
      yield { id, result: await this.summarize(id) };
    }
  }

  /**
   * The ids of the folder's `<uid>.jsonl` files (a missing folder: none) —
   * answered from the file NAMES, so an unreadable file's id is here too
   * (docs/feat/session-short-id.md: a prefix is matched over ids, then loaded).
   */
  async ids(): Promise<string[]> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch {
      return [];
    }
    return names
      .filter((name) => name.endsWith(".jsonl") && !name.startsWith("."))
      .map((name) => name.slice(0, -".jsonl".length))
      .filter((id) => isValidSessionId(id));
  }

  /**
   * Every session FULLY loaded (strict, as `load`), newest-updated first, plus
   * the files that could not be used. O(all files): for tests and audits; a
   * picker uses `list`.
   */
  async loadAll(): Promise<{ readonly records: SessionRecord[]; readonly skipped: SkippedLog[] }> {
    const records: SessionRecord[] = [];
    const skipped: SkippedLog[] = [];
    for (const id of await this.ids()) {
      const result = await this.load(id);
      if (result.status === "ok") records.push(result.record);
      else if (result.status === "unreadable") {
        skipped.push({ id, file: result.file, reason: result.reason });
      }
    }
    records.sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return { records, skipped };
  }

  /** Every session's summary, newest-updated first, plus the files that could not be used. */
  async list(): Promise<{ readonly records: SessionSummary[]; readonly skipped: SkippedLog[] }> {
    const records: SessionSummary[] = [];
    const skipped: SkippedLog[] = [];
    for await (const { id, result } of this.scan()) {
      if (result.status === "ok") records.push(result.summary);
      else if (result.status === "unreadable") {
        skipped.push({ id, file: result.file, reason: result.reason });
      }
    }
    records.sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return { records, skipped };
  }
}

/** A live holder kept the session's lock past the wait: this save failed (retried at the next). */
export class LockBusyError extends Error {}

/** A fork (the chat `/clear` drops, kept as its own session) could not be written: the old chat stays where it is. */
export class ForkWriteError extends Error {}

/**
 * A LAPTOP view refused to write or remove `id`: the daemon hosts it, or its
 * sidecar is unreadable (docs/feat/remote-access-u0b.md). No byte was written.
 */
export class OwnerRefusedError extends Error {}

/** The log op landed but the state file did not (`serve`: the unit failed; the next one heals). */
export class StateWriteError extends Error {}

/** A file's first line (without its `\n`), read in chunks: the header of a log file. */
async function readFirstLine(path: string): Promise<string> {
  const handle = await open(path, "r");
  try {
    const CHUNK = 16 * 1024;
    const parts: Uint8Array[] = [];
    let position = 0;
    for (;;) {
      const chunk = new Uint8Array(CHUNK);
      const { bytesRead } = await handle.read(chunk, 0, CHUNK, position);
      if (bytesRead === 0) break;
      const nl = chunk.subarray(0, bytesRead).indexOf(0x0a);
      if (nl >= 0) {
        parts.push(chunk.subarray(0, nl));
        break;
      }
      parts.push(chunk.subarray(0, bytesRead));
      position += bytesRead;
    }
    return Buffer.concat(parts).toString("utf8");
  } finally {
    await handle.close();
  }
}

/** Index of the last `base` in `entries` (-1 when none). */
function lastBaseIndex(entries: readonly KnownLogEntry[]): number {
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i]?.type === "base") return i;
  }
  return -1;
}

/** `last` (a file segment) holds every entry of `segment` (same ids, in order, as a prefix of it). */
function fileHolds(last: LogSegment, segment: readonly KnownLogEntry[]): boolean {
  if (last.entries.length < segment.length) return false;
  for (let i = 0; i < segment.length; i++) {
    if (last.entries[i]?.id !== segment[i]?.id) return false;
  }
  return true;
}

type Tail =
  | { readonly kind: "absent" }
  /** Unreadable tail (no line, or not JSON): the caller replaces. */
  | { readonly kind: "unknown" }
  | {
      readonly kind: "line";
      readonly size: number;
      /** After the last `\n`: a torn tail beyond it is truncated before an append. */
      readonly contentEnd: number;
      readonly lastId?: string;
    };

/**
 * The file's last complete line, read backwards in chunks until a `\n` before
 * it is found (one 8 MB line still works). A last line that is a header (a
 * file with no entry) or of an unknown type reports no `lastId`.
 */
async function readTail(path: string): Promise<Tail> {
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(path, "r");
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return { kind: "absent" };
    throw error;
  }
  try {
    const size = (await handle.stat()).size;
    const CHUNK = 64 * 1024;
    let start = size;
    let buf = new Uint8Array(0);
    /** Offset (in `buf`) of the `\n` ending the last complete line; -1 until found. */
    let nl = -1;
    while (start > 0) {
      const from = Math.max(0, start - CHUNK);
      const chunk = new Uint8Array(start - from);
      await handle.read(chunk, 0, chunk.length, from);
      nl = nl < 0 ? -1 : nl + chunk.length; // the old offset moves with the prepend
      const joined = new Uint8Array(chunk.length + buf.length);
      joined.set(chunk, 0);
      joined.set(buf, chunk.length);
      buf = joined;
      start = from;
      if (nl < 0) {
        nl = buf.lastIndexOf(0x0a);
        if (nl < 0) continue;
      }
      // That line starts after the previous `\n`, or at the file's start.
      const prev = nl === 0 ? -1 : buf.lastIndexOf(0x0a, nl - 1);
      if (prev < 0 && start > 0) continue; // its start is in an earlier chunk
      const line = new TextDecoder().decode(buf.subarray(prev + 1, nl));
      const contentEnd = start + nl + 1;
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        return { kind: "unknown" };
      }
      const v = (typeof value === "object" && value !== null ? value : {}) as Record<
        string,
        unknown
      >;
      return typeof v.type === "string" && typeof v.id === "string"
        ? { kind: "line", size, contentEnd, lastId: v.id }
        : { kind: "unknown" };
    }
    return { kind: "unknown" };
  } finally {
    await handle.close();
  }
}
