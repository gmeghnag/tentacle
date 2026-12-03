/**
 * The server's smaller window, in the App (docs/feat/context-exhaustion-s2.md D6):
 * ONE notice per session however often the context is asked, and the meter on
 * the effective window.
 */
import { describe, expect, test } from "bun:test";
import { render } from "ink-testing-library";
import { App, type SessionController } from "../src/App.tsx";
import { inertSession } from "./session-stub.ts";

// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping ANSI SGR codes
const stripAnsi = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, "");

async function until(cond: () => boolean, what: string, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

const NOTICE = "Server context is 32k (config says 128k) · using 32k";

describe("server window smaller than configured", () => {
  test("one notice per session, the meter on the effective window", async () => {
    let asked = 0;
    const session: SessionController = {
      ...inertSession(),
      async *send() {},
      async compact() {
        return { before: 10, after: 2 };
      },
      context: async () => {
        asked += 1;
        return {
          used: 16_000,
          exact: true,
          window: { configured: 128_000, server: 32_000, effective: 32_000 },
        };
      },
    };
    const app = render(
      <App createSession={() => session} model="m" cwd="/w" contextWindow={128000} />,
    );
    const screen = (): string => stripAnsi(app.lastFrame() ?? "");
    try {
      await until(() => screen().includes(NOTICE), "the notice");
      expect(screen()).toContain("(16k/32k)");
      // tentacle speaking, never the model (docs/fix/notice-typed.md).
      expect(screen()).toContain(`○ ${NOTICE}`);
      expect(screen()).not.toContain(`● ${NOTICE}`);
      // Ask again (/compact re-reads the context): no second notice.
      app.stdin.write("/compact");
      await until(() => screen().includes("/compact"), "the typed command");
      // The input settles its popup on its own tick (the target-badge pattern).
      await new Promise((r) => setTimeout(r, 30));
      app.stdin.write("\r");
      await until(() => asked >= 2, "the second context read");
      await until(() => screen().includes("(16k/32k)"), "the meter after the re-read");
      expect(screen().split(NOTICE).length - 1).toBe(1);
    } finally {
      app.unmount();
    }
  });
});
