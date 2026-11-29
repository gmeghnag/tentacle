import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { webSocketChannelFactory } from "@tentacle/client";
import { PROTOCOL_VERSION } from "@tentacle/protocol";
import type { SessionChoice } from "@tentacle/tui";
import { type TentacleConfig, loadConfig } from "../src/config.ts";
import { connectTui } from "../src/connect.ts";
import { main } from "../src/index.ts";
import { startDaemon } from "../src/serve.ts";

/**
 * `tentacle connect <url> --resume` on a terminal (docs/feat/tui-light-theme.md
 * HIGH 2, the Review's regression).
 *
 * The pre-mount picker must paint the palette `tui.theme` names. `connect` loads
 * no model config, so the setting comes from `connectTheme` — which runs INSIDE
 * `connectTui`. A picker closure in `main` that read `config` was therefore
 * outside its temporal scope: `let config` is declared BELOW the `connect`
 * branch, so the picker threw `ReferenceError` the moment the daemon had two
 * sessions to offer, and `main` printed `[connect error] …` instead of a picker.
 *
 * This runs the REAL command through `main` against a real `serve` daemon; the
 * injected picker cancels (`null`), so nothing mounts and the run exits 0.
 */

let dir: string;
let config: TentacleConfig;
let daemon: Awaited<ReturnType<typeof startDaemon>>;
/** The two seeded sessions, in creation order (`--resume` needs 2+ for a picker). */
let seeded: string[] = [];
const saved: Record<string, string | undefined> = {};

/** Seed sessions on the daemon and return their ids — `--resume` needs 2+ before it shows a picker. */
async function seedTwoSessions(url: string): Promise<string[]> {
  const ws = new WebSocket(url);
  const replies = new Map<number, { result?: unknown; error?: { message?: string } }>();
  ws.onmessage = (event) => {
    const msg = JSON.parse(String(event.data)) as { id?: number };
    if (typeof msg.id === "number") replies.set(msg.id, msg as never);
  };
  await new Promise<void>((resolve) => {
    ws.onopen = () => resolve();
  });
  let id = 0;
  const request = async (method: string, params: unknown): Promise<unknown> => {
    const n = ++id;
    ws.send(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }));
    for (let i = 0; i < 300 && !replies.has(n); i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    const reply = replies.get(n);
    if (reply?.error !== undefined) {
      throw new Error(`seed ${method}: ${reply.error.message ?? "failed"}`);
    }
    return reply?.result;
  };
  await request("initialize", {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: { streaming: true },
  });
  const first = (await request("session/open", { create: true })) as { sessionId: string };
  const second = (await request("session/open", { create: true })) as { sessionId: string };
  ws.close();
  return [first.sessionId, second.sessionId];
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "connect-resume-main-"));
  saved.TENTACLE_CONFIG_DIR = process.env.TENTACLE_CONFIG_DIR;
  const configDir = join(dir, "config");
  process.env.TENTACLE_CONFIG_DIR = configDir; // never the user's config
  await mkdir(configDir, { recursive: true });
  await writeFile(join(configDir, "config.jsonc"), '{ "tui": { "theme": "light" } }\n', "utf8");
  config = await loadConfig({ cwd: dir });
  daemon = await startDaemon(config, { host: "127.0.0.1", port: 0 });
  await seedTwoSessions(daemon.url).then((ids) => {
    seeded = ids;
  });
});

afterAll(async () => {
  await daemon.stop();
  const previous = saved.TENTACLE_CONFIG_DIR;
  if (previous === undefined) {
    // NOT `process.env.X = undefined`: that stores the STRING "undefined", which
    // then becomes a real config directory (it created one at the repo root
    // during this round). A computed key is the biome-clean way to unset it.
    const key = "TENTACLE_CONFIG_DIR";
    delete (process.env as Record<string, string | undefined>)[key];
  } else {
    process.env.TENTACLE_CONFIG_DIR = previous;
  }
  await rm(dir, { recursive: true, force: true });
});

describe("connect --resume <prefix> over the wire (docs/feat/session-short-id.md)", () => {
  test("a 7-char prefix attaches that daemon session; the TUI gets the FULL id", async () => {
    // RED before the change: the prefix went to `session/open` verbatim and the
    // daemon answered "no session <prefix> on this daemon".
    // Mutation: skip `listAllSessions` (one page) → a match past page 1 is lost;
    // open the ref itself → the daemon never hears a full id.
    const full = seeded[0] ?? "";
    const other = seeded[1] ?? "";
    expect(full).not.toBe("");
    // Make the prefix unique on purpose: extend it only as far as it must go.
    let ref = full.slice(0, 6);
    for (let n = 7; n <= full.length && other.startsWith(ref); n++) ref = full.slice(0, n);
    expect(other.startsWith(ref)).toBe(false);
    const lines: string[] = [];
    // A holder, not a `let`: TS narrows `let x: string | null = null` to `null`
    // (the only assignment is in a closure), so `expect(x)` would accept only `null`.
    const seen: { id: string | null } = { id: null };
    await connectTui(
      { url: daemon.url, resume: { id: ref, resume: false, latest: false } },
      (line) => lines.push(line),
      {
        dial: () => webSocketChannelFactory(daemon.url, {}),
        startTui: async (_agent, options) => {
          seen.id = options.createSession?.().sessionId ?? null;
        },
      },
    );
    expect(seen.id).toBe(full);
    expect(lines[0]).toContain(`[resume] ${full.slice(0, 6)} — `);
  });
});

describe("connect --resume reaches the picker (the setting, not a ReferenceError)", () => {
  test("a terminal with two sessions: the picker is asked, with the file's `light`", async () => {
    // Mutation: the picker closure reads `config` (declared below this branch) →
    // ReferenceError, `[connect error] …`, exit 1, and no pick at all.
    const out: string[] = [];
    const picks: { choices: readonly SessionChoice[]; theme: string | undefined }[] = [];
    const code = await main(["bun", "cli", "connect", daemon.url, "--resume"], {
      err: (t) => out.push(t),
      out: () => {},
      terminal: { stdin: true, stdout: true },
      // Cancelling keeps this a unit test: `connectTui` returns before mounting.
      pickSession: (async (
        choices: readonly SessionChoice[],
        options?: { readonly theme?: "auto" | "dark" | "light" },
      ) => {
        picks.push({ choices, theme: options?.theme });
        return null;
      }) as unknown as typeof import("@tentacle/tui").pickSession,
    });
    const text = out.join("");
    expect(text).not.toContain("[connect error]");
    expect(code).toBe(0);
    expect(picks).toHaveLength(1);
    expect(picks[0]?.choices.length).toBeGreaterThanOrEqual(2);
    expect(picks[0]?.theme).toBe("light");
  });
});
