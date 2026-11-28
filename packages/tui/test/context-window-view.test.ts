import { describe, expect, test } from "bun:test";
import type { SessionController } from "../src/App.tsx";
import { command } from "../src/commands/context-window.ts";
import {
  describeContextWindow,
  meterWindow,
  serverWindowNotice,
} from "../src/context-window-view.ts";

// docs/feat/context-exhaustion-s2.md D6.
const SMALLER = { configured: 115_000, server: 32_000, effective: 32_000 };
const LARGER = { configured: 115_000, server: 130_048, effective: 115_000 };
const UNKNOWN = { configured: 115_000, effective: 115_000 };

describe("describeContextWindow", () => {
  test.each([
    [LARGER, 13_800, "configured 115k · server 130k · in use 115k · 12% full (13.8k)"],
    [SMALLER, 16_000, "configured 115k · server 32k · in use 32k · 50% full (16k)"],
    [UNKNOWN, null, "configured 115k · server unknown · in use 115k"],
  ] as const)("%o used %p", (info, used, line) => {
    expect(describeContextWindow(info, used, 115_000)).toBe(line);
  });

  test("an older daemon (no window): the view's window, server unknown", () => {
    expect(describeContextWindow(undefined, 500, 128_000)).toBe(
      "in use 128k (server window unknown) · 0% full (500)",
    );
  });
});

describe("serverWindowNotice", () => {
  test("only when the server is SMALLER than configured", () => {
    expect(serverWindowNotice(SMALLER)).toBe(
      "Server context is 32k (config says 115k) · using 32k",
    );
    expect(serverWindowNotice(LARGER)).toBeNull();
    expect(serverWindowNotice(UNKNOWN)).toBeNull();
    expect(serverWindowNotice({ configured: 8192, server: 8192, effective: 8192 })).toBeNull();
    expect(serverWindowNotice(undefined)).toBeNull();
  });
});

describe("meterWindow", () => {
  test("the effective window for the same model, the view's after a /model switch", () => {
    expect(meterWindow(115_000, SMALLER)).toBe(32_000);
    expect(meterWindow(200_000, SMALLER)).toBe(200_000);
    expect(meterWindow(115_000, undefined)).toBe(115_000);
  });
});

describe("/context", () => {
  const ctxWith = (session: Partial<SessionController> | null, tokens: number | null) => {
    const notices: string[] = [];
    return {
      notices,
      ctx: {
        pushNotice: (text: string) => notices.push(text),
        sessionRef: { current: session as SessionController | null },
        contextTokens: () => tokens,
        contextWindow: () => 115_000,
      },
    };
  };

  test("reads the session fresh and prints the line", async () => {
    const { ctx, notices } = ctxWith(
      { context: async () => ({ used: 16_000, exact: true, window: SMALLER }) },
      null,
    );
    command.run(ctx);
    await Bun.sleep(0);
    expect(notices).toEqual([
      "Context — configured 115k · server 32k · in use 32k · 50% full (16k)",
    ]);
  });

  test("an older daemon (no window) → server unknown", async () => {
    const { ctx, notices } = ctxWith({ context: async () => ({ used: 10, exact: false }) }, 1_150);
    command.run(ctx);
    await Bun.sleep(0);
    expect(notices).toEqual(["Context — in use 115k (server window unknown) · 1% full (1.2k)"]);
  });

  test("no session → the fallback line at once", () => {
    const { ctx, notices } = ctxWith(null, null);
    command.run(ctx);
    expect(notices).toEqual(["Context — in use 115k (server window unknown)"]);
  });
});
