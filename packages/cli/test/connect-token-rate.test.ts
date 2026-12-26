import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "@tentacle/agent";
import { PermissionBroker } from "@tentacle/core";
import { Connection, SessionHost } from "@tentacle/daemon";
import { ToolRegistry } from "@tentacle/tools";
import { createChannelPair } from "@tentacle/transport";
import type { RateMode } from "@tentacle/tui";
import { connectTokenRate, connectTui } from "../src/connect.ts";

/**
 * `tui.tokenRate` (docs/feat/tui-tokens-per-second.md) reaches the TUI on EVERY
 * path the CLI starts one: `connect` (behavioural, below), the local TUI and
 * `run`/`attach` (the two `startTui` call sites in `main.ts`, pinned as TEXT —
 * there is no seam that sees the options before Ink, as for `voice.*` in
 * `wiring.test.ts`), and `run.tsx` handing it to the `App`.
 */
async function withConfig<T>(text: string | null, run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "tentacle-connect-token-rate-"));
  try {
    if (text !== null) {
      await writeFile(join(dir, "config.jsonc"), text, "utf8");
    }
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const read = (configDir: string, extra: { tokenRate?: RateMode } = {}) =>
  connectTokenRate({ url: "ws://127.0.0.1:9", configDir, ...extra });

describe("connectTokenRate", () => {
  test("the file's value is read; absent or broken → the default (both); an explicit option wins", async () => {
    await withConfig('{ "tui": { "tokenRate": "both" } }', async (dir) => {
      expect(await read(dir)).toBe("both");
      expect(await read(dir, { tokenRate: "live" })).toBe("live");
    });
    await withConfig('{ "tui": { "theme": "light" } }', async (dir) => {
      expect(await read(dir)).toBe("both");
    });
    await withConfig("{ nope", async (dir) => {
      expect(await read(dir)).toBe("both");
    });
    await withConfig('{ "tui": { "tokenRate": "off" } }', async (dir) => {
      expect(await read(dir)).toBe("off");
    });
  });
});

describe("tokenRate reaches startTui", () => {
  test("`connect`: the TUI is started with the file's mode", async () => {
    // Mutation: drop `tokenRate,` from `connect.ts`'s startTui options → "off"/undefined.
    const host = new SessionHost({
      defaultCwd: "/srv",
      createAgent: () => ({
        agent: new Agent({
          model: {
            id: "m",
            async *stream() {
              yield { type: "done" as const };
            },
          },
          tools: new ToolRegistry(),
          env: { id: "noop" } as never,
        }),
        permissions: new PermissionBroker(),
      }),
    });
    const [daemonCh, clientCh] = createChannelPair();
    new Connection(daemonCh, host);
    let seen: RateMode | undefined;
    await withConfig('{ "tui": { "tokenRate": "summary" } }', async (configDir) => {
      await connectTui({ url: "ws://fake", configDir }, () => {}, {
        dial: () => async () => clientCh,
        startTui: async (_agent, options) => {
          seen = options.tokenRate;
        },
      });
    });
    expect(seen).toBe("summary");
  });

  test("`main.ts`: BOTH startTui call sites pass the config's mode", async () => {
    const main = await Bun.file(`${import.meta.dir}/../src/main.ts`).text();
    expect(
      main.match(/tokenRate: config\.tui\?\.tokenRate \?\? DEFAULT_TOKEN_RATE,/g) ?? [],
    ).toHaveLength(2);
  });

  test("`run.tsx` hands it to the App", async () => {
    const run = await Bun.file(`${import.meta.dir}/../../tui/src/run.tsx`).text();
    expect(run).toMatch(/tokenRate=\{options\.tokenRate \?\? DEFAULT_TOKEN_RATE\}/);
  });
});
