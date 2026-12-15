/**
 * A queued steer's chips are never dropped when its row comes back
 * (docs/feat/attachments-mid-turn.md, review round 1 finding 1): hand-back,
 * ↑ unqueue, a send-now fallback, a compaction settle, a cancelled send-now.
 */
import { describe, expect, test } from "bun:test";
import type { AttachmentRef } from "@tentacle/core";
import type { AttachedDocument, AttachedImage } from "../src/attach-files.ts";
import {
  type QueuedRows,
  addRow,
  afterUnqueue,
  chipsOf,
  forgetChips,
  forgetUnacked,
  handBackRows,
  rememberChips,
  takeAll,
} from "../src/queued.ts";
import {
  afterCompactionUnsupported,
  afterOldTurn,
  onCompactionSettled,
  onSuccessorError,
} from "../src/send-now.ts";

const ref = { id: "a1", mimeType: "image/png", name: "shot.png" } as unknown as AttachmentRef;
const image: AttachedImage = { path: "/x/shot.png", ref, bytes: new Uint8Array([1]) };
const doc: AttachedDocument = {
  path: "/x/a.pdf",
  name: "a.pdf",
  bytes: new Uint8Array([2]),
  size: 1,
};

const rows = (): QueuedRows =>
  addRow([], "look", "r1", {
    images: [image],
    documentChips: [doc],
    labels: ["[image: shot.png]"],
  });

describe("queued row chips", () => {
  test("chipsOf collects images and documents in order", () => {
    expect(chipsOf(rows())).toEqual({ images: [image], documents: [doc] });
  });
  test("handBackRows gives the chips of the rows it hands back, not the restored ones", () => {
    const back = [{ id: "r1", text: "look", cause: "cancelled" as const }];
    expect(handBackRows(rows(), back, true).chips).toEqual({ images: [image], documents: [doc] });
    expect(handBackRows(rows(), back, true, new Set(["r1"])).chips).toEqual({
      images: [],
      documents: [],
    });
  });
  test("↑ unqueue: a removed row's chips come back with its text; a delivered one's do not", () => {
    const target = { id: "r1", text: "look" };
    const removed = afterUnqueue(rows(), target, { removed: ["r1"], delivered: [] });
    expect(removed.text).toBe("look");
    expect(removed.chips).toEqual({ images: [image], documents: [doc] });
    const delivered = afterUnqueue(rows(), target, { removed: [], delivered: ["r1"] });
    expect(delivered.chips).toEqual({ images: [], documents: [] });
  });
  test("takeAll carries the chips (the send-now fallback, a session switch)", () => {
    expect(takeAll(rows()).chips).toEqual({ images: [image], documents: [doc] });
  });
  test("a cancelled send-now restores the chips with the text", () => {
    const out = onSuccessorError({ code: -32001 }, rows());
    if (out.kind === "restore") {
      expect(out.chips).toEqual({ images: [image], documents: [doc] });
    }
  });
  test("a compaction that settles with chips restores them instead of sending text only", () => {
    const out = onCompactionSettled({
      result: { ok: true } as never,
      rows: rows(),
      sendNowOwns: false,
      turnRunning: false,
    });
    expect(out.send).toBeNull();
    expect(out.restore).toBe("look");
    expect(out.chips).toEqual({ images: [image], documents: [doc] });
  });
  test("an old daemon's compaction send-now with chips restores, never a text-only send", () => {
    const out = afterCompactionUnsupported(rows(), false);
    expect(out.send).toBeNull();
    expect(out.restore).toBe("look");
    expect(out.chips.images).toEqual([image]);
  });
  test("the fallback after the old turn restores when chips are held", () => {
    expect(afterOldTurn({ text: "look", resetSeen: false, hasChips: true })).toBe("restore");
    expect(afterOldTurn({ text: "look", resetSeen: false })).toBe("send");
  });
});

describe("chips survive the turn end (review round 2 finding 1)", () => {
  test("handBackRows reads the chip memory when the turn end already emptied the rows", () => {
    const memory = new Map([["r1", { images: [image], documents: [doc] }]]);
    const back = [{ id: "r1", text: "look", cause: "cancelled" as const }];
    // the real order: onTurnEnd empties the rows, then `queued.returned` arrives
    expect(handBackRows([], back, false, new Set(), memory).chips).toEqual({
      images: [image],
      documents: [doc],
    });
  });
  test("a restored id is not given from the memory either", () => {
    const memory = new Map([["r1", { images: [image], documents: [] }]]);
    const back = [{ id: "r1", text: "look", cause: "cancelled" as const }];
    expect(handBackRows([], back, false, new Set(["r1"]), memory).chips).toEqual({
      images: [],
      documents: [],
    });
  });
});

describe("the chip memory forgets a row that can never come back (review round 3 finding 2)", () => {
  const memory = rememberChips(new Map(), rows());
  test("a delivered id leaves the memory; another row's chips stay", () => {
    const two = rememberChips(memory, addRow([], "later", "r2", { images: [image] }));
    expect(two.size).toBe(2);
    const after = forgetChips(two, ["r1"]);
    expect(after.has("r1")).toBe(false);
    expect(after.has("r2")).toBe(true);
    // and a returned row for the delivered id can no longer be given chips
    const back = [{ id: "r1", text: "look", cause: "cancelled" as const }];
    expect(handBackRows([], back, false, new Set(), after).chips).toEqual({
      images: [],
      documents: [],
    });
  });
  test("nothing to forget answers the same map (and all ids drop the whole memory)", () => {
    expect(forgetChips(memory, [])).toBe(memory);
    expect(forgetChips(memory, ["r1"]).size).toBe(0);
  });
  test("the turn end keeps only a row the daemon accepted or is still deciding on", () => {
    const two = rememberChips(memory, addRow([], "later", "r2", { images: [image] }));
    const [first] = rows();
    const rowsNow = first === undefined ? [] : [{ ...first, acked: true as const }];
    // r1 acked (it can be `returned`), r2 in flight (it may be accepted after the turn)
    const kept = forgetUnacked(two, rowsNow, new Set(["r2"]));
    expect([...kept.keys()].sort()).toEqual(["r1", "r2"]);
    // nothing pending and nothing acked: the memory is empty (nothing can come back)
    expect(forgetUnacked(two, [], new Set()).size).toBe(0);
  });
});
