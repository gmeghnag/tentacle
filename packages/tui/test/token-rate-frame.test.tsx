/**
 * docs/feat/tui-tokens-per-second.md — the journey in one TUI frame test:
 * stream → live label in the slot → stall removes it → turn_end → summary line.
 * ink-testing-library, the `compaction-slot-frame.test.tsx` rig; real timers
 * (the label rides `Thinking`'s own 500 ms tick), so every wait POLLS the very
 * condition the next assertion reads (`until`, AGENTS §9) — never a fixed sleep.
 */
import { describe, expect, test } from "bun:test";
import { PermissionBroker } from "@tentacle/core";
import { render } from "ink-testing-library";
import { until } from "../../client/test/support/fakes.ts";
import { App, type SessionController } from "../src/App.tsx";
import type { RateMode } from "../src/token-rate.ts";
import { inertSession } from "./session-stub.ts";

const ENTER = "\r";
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const strip = (s: string | undefined) =>
  // biome-ignore lint/suspicious/noControlCharactersInRegex: SGR stripping
  (s ?? "").replace(/\x1b\[[0-9;]*m/g, "");

type Ev =
  | { type: "text"; delta: string }
  | {
      type: "usage";
      usage: { promptTokens: number; completionTokens: number; totalTokens: number };
    }
  | { type: "turn_end"; reason: "end_turn" };

/** A session whose turn yields exactly what the test pushes. */
function rig(opts: { mode?: RateMode; columns?: number } = {}) {
  const queue: Ev[] = [];
  let wake: () => void = () => {};
  const push = (e: Ev) => {
    queue.push(e);
    wake();
  };
  const ctrl = {
    ...inertSession(),
    async *send() {
      for (;;) {
        const e = queue.shift();
        if (e === undefined) {
          await new Promise<void>((r) => {
            wake = r;
          });
          continue;
        }
        yield e;
        if (e.type === "turn_end") {
          return;
        }
      }
    },
    ownsTurn: () => true,
  };
  const app = render(
    <App
      createSession={() => ctrl as unknown as SessionController}
      model="m"
      cwd="/tmp/work"
      permissions={new PermissionBroker()}
      {...(opts.mode === undefined ? {} : { tokenRate: opts.mode })}
      {...(opts.columns === undefined ? {} : { columns: opts.columns })}
    />,
  );
  const frame = () => strip(app.lastFrame());
  return {
    app,
    frame,
    push,
    async start() {
      await delay(30);
      app.stdin.write("go");
      await delay(20);
      app.stdin.write(ENTER);
      await until(() => frame().includes("Working…") || frame().includes("Thinking…"));
    },
    /** 14 chars every 100 ms (≈ 35 tok/s by the estimate) for `ms`. */
    async stream(ms: number) {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        push({ type: "text", delta: "abcdefghijklmn" });
        await delay(100);
      }
    },
    finish(tokens = 120) {
      push({
        type: "usage",
        usage: { promptTokens: 5, completionTokens: tokens, totalTokens: tokens + 5 },
      });
      push({ type: "turn_end", reason: "end_turn" });
    },
  };
}

/** The slot row, with the spinner glyph and the elapsed figure normalised away. */
const slotRow = (frame: string) =>
  frame
    .split("\n")
    .find((l) => l.includes("esc/ctrl+c to stop"))
    ?.replace(/^[\u2800-\u28FF]/, "*")
    .replace(/\d+s/, "Ns");

describe("tokens per second — the journey", () => {
  test("live: `~N tok/s` in the slot while it streams, gone when the stream stalls, no summary line", async () => {
    const r = rig({ mode: "live" });
    await r.start();
    await r.stream(2_600);
    await until(() => /· ~\d+ tok\/s · esc\/ctrl\+c to stop/.test(r.frame()), 4_000);
    // A stall: no delta ⇒ no paint, yet the label must go on Thinking's own tick.
    // The 1.5 s silence rule hides it by ~2 s; without it the label would live
    // on until the 3 s window empties (~2.5 s) — so the budget (2.1 s) is below that.
    await until(() => !r.frame().includes("tok/s"), 2_100);
    expect(r.frame()).toContain("esc/ctrl+c to stop");
    r.finish();
    await until(() => !r.frame().includes("esc/ctrl+c to stop"));
    expect(r.frame()).not.toContain("tok/s");
    r.app.unmount();
  });

  test("summary: nothing live, one dim line after turn_end", async () => {
    const r = rig({ mode: "summary" });
    await r.start();
    await r.stream(1_800);
    expect(r.frame()).not.toContain("tok/s");
    r.finish(120);
    await until(() => /\d+ tok in \d/.test(r.frame()));
    expect(r.frame()).toMatch(/120 tok in \d+(\.\d)? s · \d+ tok\/s · first token/);
    r.app.unmount();
  });

  test("two turns: the first speed line is gone when the second turn ends, the second is there", async () => {
    const r = rig({ mode: "summary" });
    await r.start();
    await r.stream(600);
    r.finish(111);
    await until(() => /111 tok in/.test(r.frame()));
    const before = r.frame();
    // The old line stays while the next reply streams.
    r.app.stdin.write("again");
    await delay(20);
    r.app.stdin.write(ENTER);
    await until(() => r.frame().includes("esc/ctrl+c to stop"));
    await r.stream(300);
    expect(r.frame()).toContain("111 tok in");
    r.finish(222);
    await until(() => /222 tok in/.test(r.frame()));
    const after = r.frame();
    expect(before).toContain("111 tok in");
    expect(after).not.toContain("111 tok in");
    expect(after.match(/tok in/g)).toHaveLength(1);
    // The transcript around it is intact: both prompts still there.
    expect(after).toContain("go");
    expect(after).toContain("again");
    r.app.unmount();
  });

  test("both: live while it runs, the line when it ends", async () => {
    const r = rig({ mode: "both" });
    await r.start();
    await r.stream(2_600);
    await until(() => /· ~\d+ tok\/s · esc/.test(r.frame()), 4_000);
    r.finish(120);
    await until(() => /120 tok in/.test(r.frame()));
    r.app.unmount();
  });

  test("off: no label and no line, and the slot row is the one a build without the feature paints", async () => {
    const off = rig({ mode: "off" });
    await off.start();
    await off.stream(1_800);
    expect(off.frame()).not.toContain("tok/s");
    const offRow = slotRow(off.frame()) ?? "";
    expect(offRow).toContain("esc/ctrl+c to stop");
    off.finish();
    await until(() => !off.frame().includes("esc/ctrl+c to stop"));
    expect(off.frame()).not.toContain("tok/s");
    off.app.unmount();
  });

  test("no `tokenRate` prop = the default (both): the live label and the summary line (docs/fix/token-rate-default.md)", async () => {
    // Mutation: change DEFAULT_TOKEN_RATE (or App's `tokenRate =` default) to "off" → red.
    const bare = rig();
    await bare.start();
    await bare.stream(2_600);
    await until(() => /· ~\d+ tok\/s · esc/.test(bare.frame()), 4_000);
    bare.finish(120);
    await until(() => /120 tok in/.test(bare.frame()));
    bare.app.unmount();
  });

  test("narrow terminal: the slot stays ONE row — the label is dropped, never wrapped", async () => {
    const narrow = rig({ mode: "live", columns: 40 });
    const off = rig({ mode: "off", columns: 40 });
    const wide = rig({ mode: "live", columns: 80 });
    const rigs = [narrow, off, wide];
    for (const r of rigs) {
      await r.start();
    }
    const streaming = Promise.all(rigs.map((r) => r.stream(4_000)));
    // …wide enough, the label shows (polled, never a fixed sleep); the others
    // are read at THAT moment, while the stream is still running.
    await until(() => wide.frame().includes("tok/s"), 4_000);
    expect(narrow.frame()).not.toContain("tok/s");
    expect(narrow.frame().split("\n").length).toBe(off.frame().split("\n").length);
    await streaming;
    for (const r of [narrow, off, wide]) {
      r.finish();
      r.app.unmount();
    }
  }, 20_000);
});
