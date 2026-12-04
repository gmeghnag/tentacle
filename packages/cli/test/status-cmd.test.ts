import { describe, expect, test } from "bun:test";
import { type Check, statusCommand } from "../src/status-cmd.ts";

const ready = (name: string): Check => ({
  name,
  run: async () => ({ name, health: "ready", state: "ready" }),
});

function run(checks: Check[], bound = 5000) {
  const out: string[] = [];
  return statusCommand(checks, { out: (t) => out.push(t) }, bound).then((code) => ({
    code,
    text: out.join(""),
  }));
}

describe("tentacle status", () => {
  test("all ready: table, exit 0, no details hint", async () => {
    const r = await run([ready("desktop"), ready("voice")]);
    expect(r.code).toBe(0);
    expect(r.text).toContain("NAME");
    expect(r.text).toContain("desktop");
    expect(r.text).not.toContain("for details");
  });

  test("a check that hangs → broken: check timed out, within the bound, others still print", async () => {
    const hang: Check = { name: "voice", run: () => new Promise(() => {}) };
    const t0 = Date.now();
    const r = await run([ready("desktop"), hang], 30);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(r.code).toBe(1);
    expect(r.text).toContain("broken: check timed out");
    expect(r.text).toContain("desktop");
    expect(r.text).toContain("tentacle <name> status");
  });

  test("a check that throws → its row broken, others printed", async () => {
    const boom: Check = {
      name: "browser",
      run: async () => {
        throw new Error("EACCES: manifest");
      },
    };
    const r = await run([boom, ready("desktop")]);
    expect(r.code).toBe(1);
    expect(r.text).toContain("broken: EACCES: manifest");
    expect(r.text).toContain("desktop");
  });

  test("absent and missing rows are no failure (exit 0)", async () => {
    const absent: Check = {
      name: "voice",
      run: async () => ({ name: "voice", health: "absent", state: "off", next: "do it" }),
    };
    const r = await run([ready("desktop"), absent]);
    expect(r.code).toBe(0);
    expect(r.text).toContain("do it");
    expect(r.text).toContain("for details");
  });
});
