/**
 * The owner's two symptoms, on the REAL interface: frames of the real `App`
 * via ink-testing-library (docs/fix/truncated-reply-silent.md; the pattern of
 * `app.test.tsx`).
 *
 * 1. a reply cut at the model's output limit showed the partial text as if it
 *    were the complete answer — no notice at all;
 * 2. a turn that produced nothing showed `❯ hi` and then NOTHING: no error, no
 *    notice, no `stopped` line. The owner read it as hung.
 *
 * These drive a `createSession` whose events are the ones the agent loop
 * actually yields (the reducer's real input), so the notice is pinned where the
 * user sees it. RED before the fix: both frames are blank in exactly the place
 * the assertions look.
 */
import { describe, expect, test } from "bun:test";
import type { AgentEvent } from "@tentacle/agent";
import { render } from "ink-testing-library";
import { App } from "../src/App.tsx";
import { inertSession } from "./session-stub.ts";

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A session that yields `events` on send and then ends, exactly as the loop
 * does: text, the notice of this fix, then `turn_end`.
 */
const sessionOf = (events: readonly AgentEvent[]) => () => ({
  ...inertSession(),
  async *send(): AsyncGenerator<AgentEvent> {
    for (const event of events) {
      yield event;
    }
  },
});

/** Submit `prompt` and return every frame the App rendered. */
async function framesFor(events: readonly AgentEvent[], prompt = "hi"): Promise<string> {
  const app = render(<App createSession={sessionOf(events)} model="qwen3" cwd="/tmp/work" />);
  try {
    await delay(30);
    app.stdin.write(prompt);
    await delay(20);
    app.stdin.write("\r");
    await delay(200);
    return app.frames.join("\n");
  } finally {
    app.unmount();
  }
}

describe("a reply cut at the output limit (case 1)", () => {
  test("the partial text is shown, AND the user is told it is incomplete", async () => {
    const frames = await framesFor([
      { type: "text", delta: "la vera soluzione" },
      { type: "turn_notice", cause: "output_limit", action: "continue", outcome: "retrying" },
      { type: "turn_end", reason: "cancelled" },
    ]);
    // The text the model managed is still there (never dropped: it is work).
    expect(frames).toContain("la vera soluzione");
    // ...and it is no longer presented as a complete answer.
    expect(frames).toContain("Reply cut at the output limit");
    expect(frames).toContain("incomplete");
  });

  test("a notice survives to the LAST frame, not only a transient one", async () => {
    // The reported failure was a screen that stayed silent; a notice scrolled
    // out of the running region would be the same bug with extra steps.
    const app = render(
      <App
        createSession={sessionOf([
          { type: "text", delta: "cut here" },
          { type: "turn_notice", cause: "output_limit", action: "continue", outcome: "retrying" },
          { type: "turn_end", reason: "cancelled" },
        ])}
        model="qwen3"
        cwd="/tmp/work"
      />,
    );
    try {
      await delay(30);
      app.stdin.write("hi");
      await delay(20);
      app.stdin.write("\r");
      await delay(200);
      const last = app.lastFrame() ?? "";
      expect(last).toContain("incomplete");
      expect(last).toContain("cut here");
    } finally {
      app.unmount();
    }
  });

  test("an empty reply cut by 'length' is described as such, not as a short answer", async () => {
    const frames = await framesFor([
      { type: "turn_notice", cause: "output_limit", action: "continue", outcome: "retrying" },
      { type: "turn_end", reason: "cancelled" },
    ]);
    // Nothing was shown for this round, so the notice must not claim an answer
    // was cut: "the model returned nothing" is the honest sentence.
    expect(frames).toContain("Empty reply");
    expect(frames).toContain("output limit reached");
    expect(frames).not.toContain("this answer is incomplete");
  });

  test("ONE notice for the SAME fact, however many rounds repeat it", async () => {
    // Two rounds that both say "the stream was cut" are the same fact; the
    // dedupe is keyed on the TEXT, so the user sees it once. (Two `length`
    // rounds are a DIFFERENT case: the second one has no re-ask left, so it is
    // a new fact and gets its own line — the test below.)
    const app = render(
      <App
        createSession={sessionOf([
          { type: "text", delta: "la vera" },
          { type: "turn_notice", cause: "stream_cut", action: "none", outcome: "failed" },
          { type: "turn_notice", cause: "stream_cut", action: "none", outcome: "failed" },
          { type: "turn_end", reason: "end_turn" },
        ])}
        model="qwen3"
        cwd="/tmp/work"
      />,
    );
    try {
      await delay(30);
      app.stdin.write("hi");
      await delay(20);
      app.stdin.write("\r");
      await delay(200);
      const last = app.lastFrame() ?? "";
      const occurrences = last.split("Connection to the model dropped").length - 1;
      expect(occurrences).toBe(1);
    } finally {
      app.unmount();
    }
  });

  test("a re-ask that is ALSO cut says so, and does not promise another one (Review MEDIUM-2)", async () => {
    // The owner's own case: the first reply is cut and the loop re-asks; the
    // continuation is cut too and the budget is spent.
    //
    // docs/feat/harness-notices.md S2.6 CHANGED this contract: the two facts are
    // ONE notice, merged in place, instead of two near-identical lines (the
    // wording had to differ to beat the text dedupe, which is why the pair
    // existed). The property that must survive is that the screen never keeps
    // promising a continuation that was already spent: exactly one line, and it
    // says the re-ask was cut again.
    const app = render(
      <App
        createSession={sessionOf([
          { type: "text", delta: "la vera" },
          { type: "turn_notice", cause: "output_limit", action: "continue", outcome: "retrying" },
          { type: "text", delta: " soluzione" },
          { type: "turn_notice", cause: "output_limit", action: "none", outcome: "failed" },
          { type: "turn_end", reason: "end_turn" },
        ])}
        model="qwen3"
        cwd="/tmp/work"
      />,
    );
    try {
      await delay(30);
      app.stdin.write("hi");
      await delay(20);
      app.stdin.write("\r");
      await delay(200);
      const last = app.lastFrame() ?? "";
      // ONE notice; no stale "asking it to continue".
      expect(last.split("Reply cut twice at the output limit").length - 1).toBe(1);
      expect(last.split("asking it to continue").length - 1).toBe(0);
      expect(last).toContain("Warning · Reply cut twice");
      expect(last).toContain("incomplete");
    } finally {
      app.unmount();
    }
  });

  test("a new turn may say it again (the dedupe is per turn, not per session)", async () => {
    const app = render(
      <App
        createSession={sessionOf([
          { type: "turn_notice", cause: "output_limit", action: "none", outcome: "failed" },
          { type: "turn_end", reason: "end_turn" },
        ])}
        model="qwen3"
        cwd="/tmp/work"
      />,
    );
    try {
      await delay(30);
      for (const _ of [1, 2]) {
        app.stdin.write("hi");
        await delay(20);
        app.stdin.write("\r");
        await delay(200);
      }
      // The LAST frame carries both turns (this session says nothing, so the
      // wording is the empty one): one notice per turn.
      const last = app.lastFrame() ?? "";
      expect(last.split("Empty reply").length - 1).toBe(2);
    } finally {
      app.unmount();
    }
  });
});

describe("a turn that produced nothing (case 4)", () => {
  test("says so, instead of leaving the screen as it was", async () => {
    const frames = await framesFor([
      { type: "context_note", text: "Continue with the task.", reason: "continue" },
      { type: "empty_turn" },
      { type: "turn_end", reason: "end_turn" },
    ]);
    // The loop's own nudge stays hidden (unchanged); the new notice is shown.
    expect(frames).not.toContain("Continue with the task.");
    expect(frames).toContain("Empty reply");
    expect(frames).toContain("retry failed");
  });

  test("the notice is on the last frame, right after the prompt that produced it", async () => {
    const app = render(
      <App
        createSession={sessionOf([
          { type: "empty_turn" },
          { type: "turn_end", reason: "end_turn" },
        ])}
        model="qwen3"
        cwd="/tmp/work"
      />,
    );
    try {
      await delay(30);
      app.stdin.write("hi");
      await delay(20);
      app.stdin.write("\r");
      await delay(200);
      const last = app.lastFrame() ?? "";
      expect(last).toContain("hi");
      expect(last).toContain("Empty reply");
    } finally {
      app.unmount();
    }
  });
});

describe("a stream cut with no stop reason (case 2) fails the turn loudly", () => {
  test("the failure is visible, and the partial text is not an answer", async () => {
    // The agent loop throws `ModelStreamCutError`; the App's own error path
    // renders it (as it does for any failed turn — `app.test.tsx` pins that).
    const createSession = () => ({
      ...inertSession(),
      async *send(): AsyncGenerator<AgentEvent> {
        yield { type: "text", delta: "la vera" };
        yield { type: "turn_notice", cause: "stream_cut", action: "none", outcome: "failed" };
        throw new Error(
          "the model's stream was cut before the reply finished (no stop reason) — the answer is incomplete",
        );
      },
    });
    const app = render(<App createSession={createSession} model="qwen3" cwd="/tmp/work" />);
    try {
      await delay(30);
      app.stdin.write("hi");
      await delay(20);
      app.stdin.write("\r");
      await delay(200);
      const last = app.lastFrame() ?? "";
      // Why it is incomplete, said once.
      expect(last).toContain("Connection to the model dropped");
      expect(last).not.toContain("The model returned an error"); // one event, one line
      expect(last).toContain("answer incomplete");
    } finally {
      app.unmount();
    }
  });
});

describe("the recovery ladder's own steps (D3)", () => {
  test("a prune that made room says so, with the before → after size", async () => {
    const frames = await framesFor([
      {
        type: "turn_notice",
        cause: "context_full",
        action: "pruned",
        outcome: "retrying",
        before: 118_000,
        after: 92_000,
      },
      { type: "turn_end", reason: "end_turn" },
    ]);
    // On main this step emitted NOTHING: the context was trimmed silently.
    expect(frames).toContain("Context trimmed · 118k → 92k tokens");
  });

  test("an auto-compaction adds no second row: its barrier separator already says it", async () => {
    const app = render(
      <App
        createSession={sessionOf([
          {
            type: "turn_notice",
            cause: "context_full",
            action: "compacted",
            outcome: "retrying",
            before: 126_000,
            after: 14_000,
          },
          { type: "turn_end", reason: "end_turn" },
        ])}
        model="qwen3"
        cwd="/tmp/work"
      />,
    );
    try {
      await delay(30);
      app.stdin.write("hi");
      await delay(20);
      app.stdin.write("\r");
      await delay(200);
      const last = app.lastFrame() ?? "";
      expect(last).not.toContain("Context compacted");
      expect(last).not.toContain("Context trimmed");
    } finally {
      app.unmount();
    }
  });
});

describe("a server-side error in a REMOTE session (docs/fix/model-stream-error.md)", () => {
  test("shows the server's own words, no config hint, no cut line", async () => {
    const createSession = () => ({
      ...inertSession(),
      // biome-ignore lint/correctness/useYield: the turn fails before any event.
      async *send(): AsyncGenerator<AgentEvent> {
        throw new Error("model server error: Context size has been exceeded.");
      },
    });
    const app = render(<App createSession={createSession} model="remote" cwd="/tmp/work" />);
    try {
      await delay(30);
      app.stdin.write("hi");
      await delay(20);
      app.stdin.write("\r");
      await delay(200);
      const last = app.lastFrame() ?? "";
      expect(last).toContain("model server error: Context size has been exceeded.");
      expect(last).not.toContain("tentacle config");
      expect(last).not.toContain("cut before it produced");
    } finally {
      app.unmount();
    }
  });
});
