/**
 * The sensor outbox on disk (docs/feat/mobile-sensors.md, Implementation — S5,
 * Design 5): ONE file, `<root>/sensors/outbox.json` =
 * `{schemaVersion: 1, outbox: OutboxState}`, over the chat outbox's `OutboxFs`
 * port and with its rules (`outbox-store.ts`):
 * - **tmp + rename**: a kill before the rename leaves the previous file intact;
 *   the native rename is remove-then-move, so a kill INSIDE it leaves only the
 *   complete tmp, which `load` recovers when the state file is absent;
 * - **an unknown `schemaVersion` is refused** and the file is left
 *   byte-identical (`refused` ⇒ the uploader's `memory` mode: pushes without a
 *   write are safe because a reload starts with no target and re-sequences);
 * - **an unparsable file is set aside** as `.corrupt-<ts>` (then a fresh file,
 *   `durable`); one that cannot be moved is left alone (`memory`);
 * - **a read failure is NEVER an empty file** (`storage-locked`, the class-C
 *   file before the first unlock): the caller retries the load and writes
 *   nothing meanwhile, so the real file is never overwritten;
 * - **never half-trusted**: each entry is checked with `SensorBatchSchema` +
 *   `validateBatch`; a failing entry is dropped, COUNTED, and its key gets a
 *   pending gap.
 *
 * `afterWrite(path)` runs after every landed rename — the shell passes the
 * native `protect` there (Design 6, belt and braces for the final file).
 */
import {
  type OutboxEntry,
  type OutboxState,
  outboxKey,
  validateBatch,
  wireBytes,
} from "@tentacle/core";
import { SensorBatchSchema } from "@tentacle/protocol";
import type { OutboxFs } from "./outbox-store.ts";

export const SENSOR_OUTBOX_SCHEMA_VERSION = 1;

/** The directory and the file under the app's document root. */
export function sensorOutboxPaths(root: string): { readonly dir: string; readonly state: string } {
  const dir = `${root}/sensors`;
  return { dir, state: `${dir}/outbox.json` };
}

export type SensorLoad =
  | {
      readonly kind: "loaded";
      readonly outbox: OutboxState;
      /** Entries that failed validation and were dropped (each key got a gap). */
      readonly invalid: number;
      readonly persistence: "durable";
      /** Read from `<state>.tmp`: a replace was cut between its remove and its move. */
      readonly recovered?: true;
    }
  | { readonly kind: "absent"; readonly outbox: OutboxState; readonly persistence: "durable" }
  | {
      readonly kind: "refused";
      readonly version: unknown;
      readonly outbox: OutboxState;
      readonly persistence: "memory";
    }
  | {
      readonly kind: "corrupt";
      readonly asideTo: string | null;
      readonly outbox: OutboxState;
      readonly persistence: "durable" | "memory";
    }
  /** The read itself failed (locked before the first unlock): retry, write nothing. */
  | { readonly kind: "storage-locked" };

export interface SensorOutboxStore {
  load(): Promise<SensorLoad>;
  /** Write the whole state (tmp + rename). `false`: not saved (or the file is read-only). */
  save(outbox: OutboxState): Promise<boolean>;
}

const empty = (): OutboxState => ({ nextSeq: {}, entries: [], bytes: 0, pendingGap: {} });

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);

/** Parse a file's text. `corrupt` when the shape is wrong; `{version}` when unknown. */
export function parseSensorOutbox(
  text: string,
):
  | "corrupt"
  | { readonly version: unknown }
  | { readonly outbox: OutboxState; readonly invalid: number } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return "corrupt";
  }
  if (!isRecord(raw)) return "corrupt";
  if (raw.schemaVersion !== SENSOR_OUTBOX_SCHEMA_VERSION) {
    return raw.schemaVersion === undefined ? "corrupt" : { version: raw.schemaVersion };
  }
  const o = raw.outbox;
  if (
    !isRecord(o) ||
    !isRecord(o.nextSeq) ||
    !Array.isArray(o.entries) ||
    !isRecord(o.pendingGap)
  ) {
    return "corrupt";
  }
  const nextSeq: Record<string, number> = {};
  for (const [k, v] of Object.entries(o.nextSeq)) {
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) return "corrupt";
    nextSeq[k] = v;
  }
  const pendingGap: Record<string, true> = {};
  for (const [k, v] of Object.entries(o.pendingGap)) {
    if (v !== true) return "corrupt";
    pendingGap[k] = true;
  }
  if (o.target !== undefined && typeof o.target !== "string") return "corrupt";
  const entries: OutboxEntry[] = [];
  let invalid = 0;
  for (const e of o.entries) {
    const parsed = isRecord(e) ? SensorBatchSchema.safeParse(e.batch) : null;
    const ok =
      parsed?.success === true &&
      isRecord(e) &&
      typeof e.addedAt === "number" &&
      Number.isFinite(e.addedAt) &&
      validateBatch(parsed.data).ok;
    if (ok && parsed?.success === true && isRecord(e)) {
      entries.push({ batch: parsed.data, addedAt: e.addedAt as number });
      continue;
    }
    invalid++;
    // The key's next batch says data is missing — when the key is readable.
    const b = isRecord(e) && isRecord(e.batch) ? e.batch : null;
    if (b !== null && typeof b.sensor === "string" && typeof b.channel === "string") {
      pendingGap[outboxKey(b.sensor, b.channel)] = true;
    }
  }
  const outbox: OutboxState = {
    nextSeq,
    entries,
    bytes: entries.reduce((sum, e) => sum + wireBytes(e.batch), 0),
    pendingGap,
    ...(typeof o.target === "string" ? { target: o.target } : {}),
  };
  return { outbox, invalid };
}

export const serializeSensorOutbox = (outbox: OutboxState): string =>
  JSON.stringify({ schemaVersion: SENSOR_OUTBOX_SCHEMA_VERSION, outbox });

export function createSensorOutboxStore(
  fs: OutboxFs,
  root: string,
  options: {
    readonly now?: () => number;
    readonly afterWrite?: (path: string) => Promise<void>;
  } = {},
): SensorOutboxStore {
  const paths = sensorOutboxPaths(root);
  const now = options.now ?? Date.now;
  /** A refused or unmovable file: never written by this build. */
  let readOnly = false;
  /** One write at a time, in order (one tmp name). */
  let tail: Promise<unknown> = Promise.resolve();

  const persist = async (outbox: OutboxState): Promise<boolean> => {
    if (readOnly) return false;
    const tmp = `${paths.state}.tmp`;
    try {
      await fs.write(tmp, serializeSensorOutbox(outbox));
      await fs.rename(tmp, paths.state);
    } catch {
      return false;
    }
    // Best effort: a failure to set the attribute is not a failed write.
    await options.afterWrite?.(paths.state).catch(() => {});
    return true;
  };

  /**
   * The state file is absent. The native replace is remove-then-move (not
   * atomic, `outbox-fs-expo.ts`), so a kill between the two leaves ONLY a
   * complete `.tmp`: recover it (Review — S5, second reviewer, finding 5). A
   * tmp from a newer build is refused like the state file; an unparsable one
   * is a first write cut short (nothing was ever renamed), so absent.
   */
  const recoverTmp = async (): Promise<SensorLoad> => {
    const tmp = `${paths.state}.tmp`;
    let text: string | null;
    try {
      text = await fs.read(tmp);
    } catch {
      return { kind: "storage-locked" };
    }
    const absent: SensorLoad = { kind: "absent", outbox: empty(), persistence: "durable" };
    if (text === null) return absent;
    const parsed = parseSensorOutbox(text);
    if (parsed === "corrupt") return absent;
    if ("version" in parsed) {
      readOnly = true;
      return { kind: "refused", version: parsed.version, outbox: empty(), persistence: "memory" };
    }
    // Finish the interrupted replace; if that fails, the next save rewrites
    // the tmp from this very outbox, so nothing is lost either way.
    await fs.rename(tmp, paths.state).catch(() => {});
    return {
      kind: "loaded",
      outbox: parsed.outbox,
      invalid: parsed.invalid,
      persistence: "durable",
      recovered: true,
    };
  };

  return {
    async load(): Promise<SensorLoad> {
      let text: string | null;
      try {
        text = await fs.read(paths.state);
      } catch {
        return { kind: "storage-locked" };
      }
      if (text === null) return recoverTmp();
      const parsed = parseSensorOutbox(text);
      if (parsed === "corrupt") {
        const asideTo = `${paths.state}.corrupt-${now()}`;
        try {
          await fs.rename(paths.state, asideTo);
        } catch {
          readOnly = true;
          return { kind: "corrupt", asideTo: null, outbox: empty(), persistence: "memory" };
        }
        return { kind: "corrupt", asideTo, outbox: empty(), persistence: "durable" };
      }
      if ("version" in parsed) {
        readOnly = true;
        return { kind: "refused", version: parsed.version, outbox: empty(), persistence: "memory" };
      }
      return {
        kind: "loaded",
        outbox: parsed.outbox,
        invalid: parsed.invalid,
        persistence: "durable",
      };
    },
    save(outbox: OutboxState): Promise<boolean> {
      const mine = tail.then(
        () => persist(outbox),
        () => persist(outbox),
      );
      tail = mine.catch(() => undefined);
      return mine;
    },
  };
}
