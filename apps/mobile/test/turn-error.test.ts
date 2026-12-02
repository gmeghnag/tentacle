/**
 * A failed turn shows the model's REAL error (docs/fix/mobile-turn-error.md).
 *
 * Every failed turn used to read «that turn's stream was lost — what reached the
 * phone is shown», although the daemon had stated the failure in the stream and
 * the Mac showed it. What the phone draws is now the Mac's own line: a headline
 * naming the fault plus the daemon's words cleaned ONCE, in one pure function.
 * The words are the DAEMON's (untrusted input, AGENTS §7), so the cleaning is
 * not cosmetic: one line, no control/bidi/zero-width, capped.
 *
 * The TUI import is TEST-ONLY and relative, like `transcript-parity.test.ts`
 * (the app bundle never carries `@tentacle/tui`): it pins the phone's cleaning to
 * the Mac's, so the two surfaces cannot drift silently.
 *
 * RED BEFORE GREEN: `TURN_FAILED_HEADLINE` and `turnErrorDetail` do not exist
 * before the fix, so they are reached through a cast — the first assertions are
 * their EXISTENCE, the rest are the properties.
 */
import { describe, expect, test } from "bun:test";
import { MODEL_ERROR_MAX, modelErrorNotice } from "../../../packages/tui/src/model-error.ts";
import { type State, apply, initialState } from "../src/transcript.ts";

const FAILED_HEADLINE = "Warning · The model returned an error";

/** The module's new surface, reached through a cast (see the header). */
async function turnError(): Promise<{
  readonly headline: string;
  readonly detail: (message: string | undefined) => string;
}> {
  const live = (await import("../src/transcript.ts")) as unknown as {
    readonly TURN_FAILED_HEADLINE?: string;
    readonly turnErrorDetail?: (message: string | undefined) => string;
  };
  expect(typeof live.TURN_FAILED_HEADLINE).toBe("string");
  expect(typeof live.turnErrorDetail).toBe("function");
  return {
    headline: live.TURN_FAILED_HEADLINE as string,
    detail: live.turnErrorDetail as (message: string | undefined) => string,
  };
}

/** Fold one failed turn, as the feed hands it to the fold. */
function failed(message?: string): State {
  return apply(apply(initialState, { type: "turn_started", turnId: "t", own: true }), {
    type: "turn_ended",
    turnId: "t",
    outcome: "failed",
    ...(message === undefined ? {} : { message }),
  });
}

const notice = (state: State) => {
  const row = state.rows.at(-1);
  expect(row?.kind).toBe("notice");
  return row as Extract<State["rows"][number], { kind: "notice" }>;
};

describe("a failed turn says WHICH failure it was", () => {
  test("the headline names the fault; the daemon's words are its detail", async () => {
    const { headline, detail } = await turnError();
    expect(headline).toBe(FAILED_HEADLINE);
    const row = notice(failed("model request failed with status 429: rate limited"));
    expect(row.text).toBe(FAILED_HEADLINE);
    expect(row.detail).toBe("model request failed with status 429: rate limited");
    // The `▲` is the level's shape: the words carry it too (colour-blind owner).
    expect(row.level).toBe("warn");
    // Review round 1's pin survives: no `⚠` of its own inside the text.
    expect(row.text).not.toContain("⚠");
    expect(detail("model request failed with status 429: rate limited")).toBe(
      "model request failed with status 429: rate limited",
    );
  });

  test("a failed turn is ONE notice, never the lost line on top of it", () => {
    const state = failed("boom");
    expect(state.rows).toHaveLength(1);
    expect(notice(state).text).not.toContain("stream was lost");
  });

  test("an older daemon that states no message still gets a real detail", async () => {
    const { detail } = await turnError();
    expect(notice(failed()).detail).toBe("turn failed");
    expect(detail(undefined)).toBe("turn failed");
  });
});

describe("the detail is one clean line (untrusted, daemon-supplied text)", () => {
  test("controls, bidi and zero-width are dropped, whitespace collapsed", async () => {
    const { detail } = await turnError();
    expect(detail("\n  line one\n\nline two  ")).toBe("line one line two");
    expect(detail("a\u0007b\u009bc")).toBe("a b c");
    expect(detail("safe\u202eevil\u200b")).toBe("safeevil");
    expect(detail("")).toBe("turn failed");
    expect(detail("   \n\t ")).toBe("turn failed");
  });

  test("a very long message is capped with an ellipsis, never unbounded", async () => {
    const { detail } = await turnError();
    const long = detail("y".repeat(MODEL_ERROR_MAX + 50));
    expect(long.length).toBe(MODEL_ERROR_MAX);
    expect(long.endsWith("…")).toBe(true);
  });
});

describe("the config hint names the right config (a phone is always remote)", () => {
  test("a key / URL / proxy / connect failure carries it", async () => {
    const { detail } = await turnError();
    for (const message of [
      "model request failed with status 401: Invalid API Key",
      "model request failed with status 403: forbidden",
      "getaddrinfo ENOTFOUND gpu-box",
      "could not connect to the model endpoint (ECONNREFUSED), gave up after 3 attempt(s)",
    ]) {
      expect(detail(message)).toContain("tentacle config");
    }
  });

  test("a server-side error or a cut gets its own words only", async () => {
    const { detail } = await turnError();
    for (const message of [
      "model request failed with status 429: rate limited",
      "model server error: Context size has been exceeded.",
      "the model's stream was cut before it produced a reply (no stop reason)",
      "a turn is already running",
    ]) {
      expect(detail(message)).toBe(message);
    }
  });
});

describe("parity with the Mac (packages/tui/src/model-error.ts)", () => {
  test("the same message reads the same on both screens", async () => {
    const { detail } = await turnError();
    for (const message of [
      "",
      "line one\nline two",
      "model request failed with status 401: Invalid API Key",
      "model request failed with status 429: rate limited",
      "model server error: Context size has been exceeded.",
      "the reply was cut at the model's output limit — this answer is incomplete",
      "y".repeat(MODEL_ERROR_MAX + 50),
      "safe\u202eevil\u200b",
    ]) {
      expect(detail(message)).toBe(modelErrorNotice(new Error(message), true));
    }
  });
});
