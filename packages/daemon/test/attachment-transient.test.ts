/**
 * `putTool({transient})` (docs/feat/desktop-act-observe.md D5, owner Q6): a desktop
 * frame is held in memory even on a store with a disk; a later durable put of the
 * same bytes lands it.
 */
import { describe, expect, test } from "bun:test";
import type { ToolImageEntry } from "@tentacle/core";
import { AttachmentStore, UploadBudget } from "../src/attachment-store.ts";

const bytesOf = (size: number, seed: number): Uint8Array =>
  new Uint8Array(size).map((_, i) => (i * 31 + seed) % 251);
const put = (bytes: Uint8Array, transient?: true) => ({
  variants: { high: { bytes, width: 800, height: 600 } },
  mimeType: "image/png" as const,
  label: "desktop window TextEdit",
  ...(transient === true ? { transient } : {}),
});
const entryOf = (r: ToolImageEntry | { refused: string }): ToolImageEntry => {
  if ("refused" in r) throw new Error(`refused: ${r.refused}`);
  return r;
};

function disk() {
  const writes: string[] = [];
  const files = new Map<string, Uint8Array>();
  return {
    writes,
    index: new Map<string, number>(),
    async write(id: string, bytes: Uint8Array): Promise<void> {
      writes.push(id);
      files.set(id, bytes);
    },
    async read(id: string): Promise<Uint8Array | null> {
      return files.get(id) ?? null;
    },
  };
}

describe("putTool transient", () => {
  test("with a disk: no write, readable from memory, still counted", async () => {
    const d = disk();
    const s = new AttachmentStore(new UploadBudget(), { disk: d });
    const bytes = bytesOf(900, 1);
    const e = entryOf(await s.putTool(put(bytes, true)));
    expect(d.writes).toEqual([]);
    expect(s.holds(e.high.ref)).toBe(true);
    expect(Buffer.compare((await s.read(e.high.ref)) ?? new Uint8Array(), bytes)).toBe(0);
    expect(s.held).toBe(900);
  });

  test("a durable put of the same bytes lands it on disk (no dedup short-circuit)", async () => {
    const d = disk();
    const s = new AttachmentStore(new UploadBudget(), { disk: d });
    const bytes = bytesOf(900, 2);
    const first = entryOf(await s.putTool(put(bytes, true)));
    expect(d.writes).toEqual([]);
    const again = entryOf(await s.putTool(put(bytes)));
    expect(d.writes).toEqual([first.high.ref.id]);
    expect(again.high.ref.id).toBe(first.high.ref.id);
    expect(s.holds(again.high.ref)).toBe(true);
    // Durable now: a third (durable) put dedupes without another write.
    await s.putTool(put(bytes));
    expect(d.writes.length).toBe(1);
  });

  test("a durable put stays durable: a later transient put does not undo it", async () => {
    const d = disk();
    const s = new AttachmentStore(new UploadBudget(), { disk: d });
    const bytes = bytesOf(700, 3);
    await s.putTool(put(bytes));
    expect(d.writes.length).toBe(1);
    await s.putTool(put(bytes, true));
    expect(d.writes.length).toBe(1);
  });

  test("the tool sub-cap still bounds transient frames", async () => {
    const s = new AttachmentStore(new UploadBudget(), { disk: disk(), toolMaxBytes: 1000 });
    entryOf(await s.putTool(put(bytesOf(800, 4), true)));
    expect(await s.putTool(put(bytesOf(800, 5), true))).toEqual({ refused: "image store full" });
  });
});
