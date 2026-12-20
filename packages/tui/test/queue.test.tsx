import { afterAll, describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import type { ChatRequest, ExecutionEnvironment, ModelProvider } from "@tentacle/core";
import { ToolRegistry } from "@tentacle/tools";
import { render } from "ink-testing-library";
import { act } from "react";
import { until } from "../../client/test/support/fakes.ts";
import { App } from "../src/App.tsx";
import { queuedRow } from "./queued-row.ts";
import { inertSession } from "./session-stub.ts";

// The gate runs this file 16× at once: on a loaded machine a sub-second test can
// stretch past Bun's 5 s default, so let the polling waits below (10 s) throw first.
const TEST_TIMEOUT = 20_000;

const noopEnv: ExecutionEnvironment = {
  id: "noop",
  exec: () => Promise.resolve({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: () => Promise.resolve(""),
  writeFile: () => Promise.resolve(),
};
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** `until`, with a timeout that survives a loaded gate (16 parallel files). */
const wait = (pred: () => boolean): Promise<true> => until(pred, 10_000);

// Ink subscribes `useInput` handlers in passive effects, so a key written right
// after a frame can still reach the PREVIOUS render's handler (an Enter typed
// before the input's handler saw the text is lost). `act` flushes those effects
// before and after the write, so every key reaches the current handler.
const actEnv = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
const previousActEnv = actEnv.IS_REACT_ACT_ENVIRONMENT;
actEnv.IS_REACT_ACT_ENVIRONMENT = true;
afterAll(() => {
  actEnv.IS_REACT_ACT_ENVIRONMENT = previousActEnv;
});
const write = async (stdin: { write: (data: string) => void }, data: string): Promise<void> => {
  await act(async () => {
    stdin.write(data);
  });
};

/** A round the test holds open: the fake stops at `hold()` until `open()`. */
class RoundGate {
  waiting = false;
  private release: (() => void) | null = null;
  private readonly opened: Promise<void>;

  constructor() {
    this.opened = new Promise<void>((resolve) => {
      this.release = resolve;
    });
  }

  open(): void {
    this.release?.();
  }

  async hold(): Promise<void> {
    this.waiting = true;
    await this.opened;
    this.waiting = false;
  }
}

/** Round 1 streams, then pauses so a task can be queued into the running turn. */
class SlowProvider implements ModelProvider {
  readonly id = "slow";
  turn = 0;
  readonly firstRound = new RoundGate();
  async *stream(_req: ChatRequest) {
    this.turn++;
    if (this.turn === 1) {
      yield { type: "text", delta: "first" } as const;
      await this.firstRound.hold();
      yield { type: "done" } as const;
    } else {
      yield { type: "text", delta: `second(${this.turn})` } as const;
      yield { type: "done" } as const;
    }
  }
}

describe("mid-turn task queue (steering)", () => {
  test(
    "a task typed while running is shown queued, then injected and run",
    async () => {
      const model = new SlowProvider();
      const agent = new Agent({ model, tools: new ToolRegistry(), env: noopEnv });
      const { stdin, frames, lastFrame, unmount } = render(
        <App agent={agent} model="qwen3" cwd="/tmp/work" />,
      );
      await wait(() => stdin.listenerCount("readable") > 0);
      await write(stdin, "go");
      await wait(() => (lastFrame() ?? "").includes("❯ go"));
      await write(stdin, "\r");
      await wait(() => model.firstRound.waiting);

      await write(stdin, "also do X");
      await wait(() => (lastFrame() ?? "").includes("❯ also do X"));
      await write(stdin, "\r");
      await wait(() => queuedRow("also do X").test(lastFrame() ?? ""));

      // The queued task is visible with its pending marker while the turn runs.
      expect(lastFrame() ?? "").toMatch(queuedRow("also do X"));
      // …with the send-now keys on their own row under it.
      await wait(() => (lastFrame() ?? "").includes("❯ also do X\n  ctrl+x ctrl+s to send now\n"));
      expect(lastFrame() ?? "").toContain("❯ also do X\n  ctrl+x ctrl+s to send now\n");
      // The queue sits where a sent message would; the working line is UNDER it,
      // right above the input, one blank row below the hint (owner, 2026-10-25).
      await wait(() =>
        /❯ also do X\n {2}ctrl\+x ctrl\+s to send now\n\n[^\n]*Working…[^\n]*\n─/.test(
          lastFrame() ?? "",
        ),
      );
      expect(lastFrame() ?? "").toMatch(
        /❯ also do X\n {2}ctrl\+x ctrl\+s to send now\n\n[^\n]*Working…[^\n]*\n─/,
      );

      model.firstRound.open();
      await wait(() => model.turn >= 2 && (lastFrame() ?? "").includes("second(2)"));
      const all = frames.join("\n");
      // It entered the conversation as a user turn and the model ran again.
      expect(all).toContain("also do X");
      expect(model.turn).toBeGreaterThanOrEqual(2);
      unmount();
    },
    TEST_TIMEOUT,
  );
});

/** A long first round (fills the viewport), then a pause so tasks can be queued. */
class LongProvider implements ModelProvider {
  readonly id = "long";
  readonly firstRound = new RoundGate();
  async *stream(_req: ChatRequest) {
    const lines = Array.from({ length: 60 }, (_, i) => `line ${i}`).join("\n\n");
    yield { type: "text", delta: lines } as const;
    await this.firstRound.hold();
    yield { type: "done" } as const;
  }
}

describe("bottom-area height with queued messages", () => {
  test(
    "queued rows + the hint row do not change the frame's line count",
    async () => {
      const model = new LongProvider();
      const agent = new Agent({
        model,
        tools: new ToolRegistry(),
        env: noopEnv,
      });
      const { stdin, lastFrame, unmount } = render(
        <App agent={agent} model="qwen3" cwd="/tmp/work" />,
      );
      await wait(() => stdin.listenerCount("readable") > 0);
      await write(stdin, "go");
      await wait(() => (lastFrame() ?? "").includes("❯ go"));
      await write(stdin, "\r");
      await wait(() => model.firstRound.waiting && (lastFrame() ?? "").includes("line 59"));
      const before = (lastFrame() ?? "").split("\n").length;

      await write(stdin, "one");
      await wait(() => (lastFrame() ?? "").includes("❯ one"));
      await write(stdin, "\r");
      await wait(() => queuedRow("one").test(lastFrame() ?? ""));
      await write(stdin, "two");
      await wait(() => (lastFrame() ?? "").includes("❯ two"));
      await write(stdin, "\r");
      await wait(() => (lastFrame() ?? "").includes("ctrl+x ctrl+s to send now"));
      const frame = lastFrame() ?? "";
      expect(frame).toContain("ctrl+x ctrl+s to send now"); // the hint row is up
      expect(frame.split("\n").length).toBe(before);
      model.firstRound.open();
      unmount();
    },
    TEST_TIMEOUT,
  );
});

describe("mid-turn steering reconciliation (RPC delivery failure)", () => {
  /**
   * A remote-like session whose `send` keeps the turn running (a tool in
   * flight) and whose `enqueue` resolves/rejects like a daemon would, so the
   * App's mid-turn steering branch (optimistic queued + reconciliation) is driven
   * without a real daemon. `waiting` says the turn is open; `release()` ends it.
   */
  function makeController(enqueueImpl: (text: string) => void | Promise<void>) {
    const gate: { open: (() => void) | null } = { open: null };
    const held = new Promise<void>((resolve) => {
      gate.open = resolve;
    });
    let waiting = false;
    return {
      ...inertSession(),
      async *send() {
        yield { type: "tool_start", id: "c1", name: "shell", arguments: "" } as const;
        waiting = true;
        await held; // hold the turn open so state.running stays true
        yield { type: "turn_end", reason: "end_turn" } as const;
      },
      enqueue: enqueueImpl,
      get waiting() {
        return waiting;
      },
      /** End the held turn (named `release`: `SessionController.open` is a lifecycle hook). */
      release() {
        gate.open?.();
      },
    };
  }

  test(
    "an enqueue that REJECTS removes the optimistic queued row and warns",
    async () => {
      let enqueued = 0;
      const rejection: { reject: ((error: Error) => void) | null } = { reject: null };
      const enqueueAnswer = new Promise<void>((_resolve, reject) => {
        rejection.reject = reject;
      });
      const controller = makeController(() => {
        enqueued += 1;
        return enqueueAnswer;
      });
      const { stdin, lastFrame, unmount } = render(
        <App createSession={() => controller} model="qwen3" cwd="/tmp/work" />,
      );
      await wait(() => stdin.listenerCount("readable") > 0);
      await write(stdin, "go");
      await wait(() => (lastFrame() ?? "").includes("❯ go"));
      await write(stdin, "\r");
      await wait(() => controller.waiting && (lastFrame() ?? "").includes("Working…"));
      await write(stdin, "steer me");
      await wait(() => (lastFrame() ?? "").includes("❯ steer me"));
      await write(stdin, "\r");
      await wait(() => queuedRow("steer me").test(lastFrame() ?? ""));

      // Optimistic: the queued task shows while delivery is pending.
      expect(lastFrame() ?? "").toMatch(queuedRow("steer me"));
      await wait(() => enqueued === 1);
      expect(enqueued).toBe(1);

      // Delivery rejects → the optimistic row is reconciled away and a warning
      // surfaces (otherwise it would mask a send that never happened).
      rejection.reject?.(new Error("method not found"));
      await wait(() => {
        const frame = lastFrame() ?? "";
        return (
          !queuedRow("steer me").test(frame) &&
          frame.includes("not queued") &&
          frame.includes("method not found")
        );
      });
      const after = lastFrame() ?? "";
      expect(after).not.toMatch(queuedRow("steer me"));
      expect(after).toContain("not queued");
      // The notice carries the actual cause, not a guess ("old daemon").
      expect(after).toContain("method not found");
      controller.release();
      unmount();
    },
    TEST_TIMEOUT,
  );

  test(
    "an enqueue that RESOLVES keeps the queued row until a steer echo / turn_end",
    async () => {
      let enqueued = 0;
      const controller = makeController(() => {
        enqueued += 1;
        return Promise.resolve();
      });
      const { stdin, lastFrame, unmount } = render(
        <App createSession={() => controller} model="qwen3" cwd="/tmp/work" />,
      );
      await wait(() => stdin.listenerCount("readable") > 0);
      await write(stdin, "go");
      await wait(() => (lastFrame() ?? "").includes("❯ go"));
      await write(stdin, "\r");
      await wait(() => controller.waiting && (lastFrame() ?? "").includes("Working…"));
      await write(stdin, "steer me");
      await wait(() => (lastFrame() ?? "").includes("❯ steer me"));
      await write(stdin, "\r");
      await wait(() => queuedRow("steer me").test(lastFrame() ?? ""));
      await wait(() => enqueued === 1);

      // Resolving does NOT clear the row: it waits for the `steer` echo (or the
      // turn_end clear) — matching local semantics, so a resolved-but-not-injected
      // task is still visible, not silently dropped. This is the one fixed wait:
      // it proves the row does NOT go away.
      await delay(140);
      expect(lastFrame() ?? "").toMatch(queuedRow("steer me"));
      controller.release();
      unmount();
    },
    TEST_TIMEOUT,
  );
});
