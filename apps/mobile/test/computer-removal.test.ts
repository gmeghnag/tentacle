/**
 * Remove, optimistically (docs/fix/mobile-remove-project-slow.md): the row leaves
 * the list at the tap, whatever the Keychain and the computer are doing.
 */
import { describe, expect, test } from "bun:test";
import { type RemovalInputs, createRemovals } from "../src/computer-removal.ts";
import type { ProjectObservation } from "../src/project-rows.ts";

const seen = (error: string): ProjectObservation => ({
  probe: { ok: false, error: new Error(error) },
  diagnosis: "ok",
  absent: false,
});

const INPUTS: RemovalInputs = {
  records: [
    { id: "a", name: "pc" },
    { id: "b", name: "pc" },
    { id: "c", name: "pc" },
  ],
  observations: [seen("a"), seen("b"), seen("c")],
};

const ids = (inputs: RemovalInputs): string[] => inputs.records.map((r) => r.id);

/** A screen: what each repaint showed, and a remove the test settles. */
function screen() {
  const removals = createRemovals();
  const painted: string[][] = [];
  const failed: unknown[] = [];
  let rereads = 0;
  let resolve: () => void = () => {};
  let reject: (error: Error) => void = () => {};
  const remove = new Promise<void>((ok, no) => {
    resolve = ok;
    reject = no;
  });
  const run = (id: string): Promise<void> =>
    removals.run(id, {
      repaint: () => {
        painted.push(ids(removals.visible(INPUTS)));
      },
      remove: () => remove,
      reread: () => {
        rereads += 1;
      },
      failed: (error) => {
        failed.push(error);
      },
    });
  return {
    removals,
    painted,
    failed,
    run,
    resolve: () => resolve(),
    reject: (e: Error) => reject(e),
    rereads: () => rereads,
  };
}

describe("createRemovals", () => {
  test("the row is gone at the first repaint, before the delete answers", () => {
    const s = screen();
    void s.run("b"); // never settled
    expect(s.painted).toEqual([["a", "c"]]);
  });

  test("records and observations stay parallel", () => {
    const s = screen();
    void s.run("b");
    const shown = s.removals.visible(INPUTS);
    expect(shown.observations).toEqual([INPUTS.observations[0], INPUTS.observations[2]]);
  });

  test("a failed delete brings the row back, says so and re-reads", async () => {
    const s = screen();
    const running = s.run("b");
    const error = new Error("keychain write failed");
    s.reject(error);
    await running;
    expect(s.painted).toEqual([
      ["a", "c"],
      ["a", "b", "c"],
    ]);
    expect(s.failed).toEqual([error]);
    expect(s.rereads()).toBe(1);
  });

  test("after success an older round stays filtered until the next read starts", async () => {
    const s = screen();
    const running = s.run("b");
    s.resolve();
    await running;
    expect(s.rereads()).toBe(1);
    expect(s.failed).toEqual([]);
    // A probe round that began before the delete still lists the record.
    expect(ids(s.removals.visible(INPUTS))).toEqual(["a", "c"]);
    // The new read starts: its predecessor's list is pruned, then the id is forgotten.
    expect(ids(s.removals.startRead(INPUTS))).toEqual(["a", "c"]);
    // So a later re-pair of that id shows.
    expect(ids(s.removals.visible(INPUTS))).toEqual(["a", "b", "c"]);
  });

  test("a read that starts while the delete still runs keeps the row hidden", () => {
    const s = screen();
    void s.run("b");
    s.removals.startRead(INPUTS);
    expect(ids(s.removals.visible(INPUTS))).toEqual(["a", "c"]);
  });

  test("two removals at once are independent", async () => {
    const s = screen();
    const first = s.run("a");
    void s.removals.run("c", {
      repaint: () => {},
      remove: () => new Promise<void>(() => {}),
      reread: () => {},
      failed: () => {},
    });
    expect(ids(s.removals.visible(INPUTS))).toEqual(["b"]);
    s.reject(new Error("no"));
    await first;
    expect(ids(s.removals.visible(INPUTS))).toEqual(["a", "b"]);
  });
});
