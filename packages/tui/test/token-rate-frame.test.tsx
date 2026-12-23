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
    // A stall: no delta ⇒ no paint, yet the label must go (Thinking's own tick).
    await until(() => !r.frame().includes("tok/s"), 4_000);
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

  test("both: live while it runs, the line when it ends", async () => {
    const r = rig({ mode: "both" });
    await r.start();
    await r.stream(2_600);
    await until(() => /· ~\d+ tok\/s · esc/.test(r.frame()), 4_000);
    r.finish(120);
    await until(() => /120 tok in/.test(r.frame()));
    r.app.unmount();
  });

  test("off: no label and no line, and the slot row is the one a build without the key paints", async () => {
    const off = rig({ mode: "off" });
    const bare = rig();
    for (const r of [off, bare]) {
      await r.start();
      await r.stream(1_800);
    }
    expect(off.frame()).not.toContain("tok/s");
    const offRow = slotRow(off.frame()) ?? "";
    expect(offRow).toContain("esc/ctrl+c to stop");
    expect(offRow).toBe(slotRow(bare.frame()) ?? "");
    expect(off.frame().split("\n").length).toBe(bare.frame().split("\n").length);
    for (const r of [off, bare]) {
      r.finish();
      await until(() => !r.frame().includes("esc/ctrl+c to stop"));
      expect(r.frame()).not.toContain("tok/s");
      r.app.unmount();
    }
  });

  test("narrow terminal: the slot stays ONE row — the label is dropped, never wrapped", async () => {
    // Checked WHILE the stream runs (a stalled stream has no label at any width).
    const rows = async (r: ReturnType<typeof rig>) => {
      await r.start();
      const streaming = r.stream(3_000);
      await delay(2_300); // past 1 s of generation and a couple of ticks
      const frame = r.frame();
      await streaming;
      return frame;
    };
    const narrow = rig({ mode: "live", columns: 40 });
    const off = rig({ mode: "off", columns: 40 });
    const wide = rig({ mode: "live", columns: 80 });
    const [n, o, w] = [await rows(narrow), await rows(off), await rows(wide)];
    expect(n).not.toContain("tok/s");
    expect(n.split("\n").length).toBe(o.split("\n").length);
    // …and wide enough the same rig shows it: the drop is the width's doing.
    expect(w).toContain("tok/s");
    for (const r of [narrow, off, wide]) {
      r.finish();
      r.app.unmount();
    }
  }, 20_000);
});
