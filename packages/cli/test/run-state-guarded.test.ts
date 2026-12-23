/**
 * docs/feat/decision-guard.md R4.1 P4–P6: a detached run's copies of the
 * switch. A `guarded` run is written OFF-SHAPED (`autoAccept: false` +
 * `guarded: true`) in `owner.json` and `spec.json`, and as the word `guarded`
 * in the live file — so an OLDER build reads all three as OFF, never as plain
 * auto-accept, and `ps` shows no «· auto».
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type OwnerRecord,
  RUN_STATE_VERSION,
  type RelaySpec,
  autoAcceptPath,
  ownerPath,
  parseAutoAccept,
  readOwner,
  readSpec,
  runAutoFields,
  runAutoMode,
  statusOf,
  writeAutoAccept,
  writeOwner,
  writeSpec,
} from "../src/run-state.ts";

const fresh = (): string => mkdtempSync(join(tmpdir(), "run-guarded-"));
const NOW = 10_000_000;
const owner: OwnerRecord = {
  schemaVersion: RUN_STATE_VERSION,
  kind: "relay",
  pid: 42,
  appVersion: "1.2.3",
  sessionId: "11111111-1111-4111-8111-111111111111",
  state: "running",
  lastActivityAt: NOW,
  ...runAutoFields("guarded"),
};
const spec: RelaySpec = {
  schemaVersion: RUN_STATE_VERSION,
  mode: "start",
  stem: "0123456789abcdef",
  sessionId: "11111111-1111-4111-8111-111111111111",
  prompt: "hello",
  ...runAutoFields("guarded"),
  rm: false,
  cwd: "/work",
};

/**
 * The checks `main`'s (b5a531750) readers run on a record, frozen here: what an
 * older build answers. `readOwner` (run-state.ts:180-200 there) wants a boolean
 * `autoAccept` and reads it as-is; `parseAutoAccept` (:226-235) knows two words.
 */
const olderOwnerAuto = (r: Record<string, unknown>): boolean | "unknown" =>
  typeof r.autoAccept === "boolean" ? r.autoAccept : "unknown";
const olderWord = (text: string): boolean | null => {
  const word = text.trim();
  return word === "on" ? true : word === "off" ? false : null;
};

describe("P5 owner.json", () => {
  test("a guarded run is off-shaped: an older build reads it OFF, this one guarded", () => {
    // Mutation: `runAutoFields("guarded")` writing `autoAccept: true` → the older
    // read is `true` (red): an old relay/TUI would auto-accept with no guard.
    const dir = fresh();
    writeOwner(dir, owner);
    const raw = JSON.parse(readFileSync(ownerPath(dir), "utf8")) as Record<string, unknown>;
    expect(raw.autoAccept).toBe(false);
    expect(raw.guarded).toBe(true);
    expect(olderOwnerAuto(raw)).toBe(false);
    const read = readOwner(dir);
    if (read.kind !== "owner") throw new Error(`read ${read.kind}`);
    expect(runAutoMode(read.owner)).toBe("guarded");
  });

  test("`guarded` beside `autoAccept: true` is malformed (refused), not on", () => {
    const dir = fresh();
    writeFileSync(ownerPath(dir), JSON.stringify({ ...owner, autoAccept: true, guarded: true }));
    expect(readOwner(dir)).toEqual({ kind: "unknown" });
    writeFileSync(ownerPath(dir), JSON.stringify({ ...owner, guarded: "yes" }));
    expect(readOwner(dir)).toEqual({ kind: "unknown" });
  });

  test("on and off keep today's shape (no `guarded` key)", () => {
    expect(runAutoFields("on")).toEqual({ autoAccept: true });
    expect(runAutoFields("off")).toEqual({ autoAccept: false });
    expect(runAutoMode({ autoAccept: true })).toBe("on");
    expect(runAutoMode({ autoAccept: false })).toBe("off");
  });

  test("`ps` shows no «· auto» for a guarded run", () => {
    const text = statusOf({ kind: "owner", owner }, true, NOW);
    expect(text).not.toContain("auto");
    expect(
      statusOf({ kind: "owner", owner: { ...owner, ...runAutoFields("on") } }, true, NOW),
    ).toContain("· auto");
  });
});

describe("P6 spec.json", () => {
  test("the same off-shaped encoding; `guarded` beside `true` is refused", () => {
    const dir = fresh();
    const path = writeSpec(dir, spec);
    const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    expect(raw.autoAccept).toBe(false);
    expect(raw.guarded).toBe(true);
    expect(runAutoMode(readSpec(path))).toBe("guarded");
    writeFileSync(path, JSON.stringify({ ...raw, autoAccept: true }));
    expect(() => readSpec(path)).toThrow();
  });
});

describe("P4 the detached live word", () => {
  test("`guarded` is written as its own word; an older build reads it as OFF (null)", () => {
    const dir = fresh();
    const path = autoAcceptPath(dir, "S");
    writeAutoAccept(path, "guarded");
    const text = readFileSync(path, "utf8");
    expect(text).toBe("guarded");
    expect(parseAutoAccept(text)).toBe("guarded");
    expect(olderWord(text)).toBeNull();
    for (const word of ["on", "off"] as const) {
      writeAutoAccept(path, word);
      expect(readFileSync(path, "utf8")).toBe(word);
      expect(parseAutoAccept(word)).toBe(word);
    }
    expect(parseAutoAccept("Guarded")).toBeNull();
    expect(parseAutoAccept("true")).toBeNull();
  });
});
