/**
 * acp-adapter-daemon fix round 2 — F8/F10: with no daemon running for the
 * folder, `tentacle acp`'s PRODUCTION dial starts one (detached, `--no-relay`),
 * as the hop does. Every other acp test injects `dial`, so none reached the
 * "no daemon" arm of `dialProjectDaemon`; this one runs the real dial with an
 * empty daemon-records list and a spy `ensureDaemon`.
 */
import { expect, test } from "bun:test";
import type { TentacleConfig } from "@tentacle/config";
import { acpMain } from "../src/acp.ts";
import { type DaemonDialDeps, dialProjectDaemon } from "../src/daemon-dial.ts";
import { ensureDaemon } from "../src/serve-start.ts";

const enc = new TextEncoder();
const frame = (obj: object): Uint8Array => enc.encode(`${JSON.stringify(obj)}\n`);

/** Drive initialize + session/new, then close stdin; return the session/new response text. */
async function newSessionVia(
  acp: Parameters<typeof acpMain>[0] extends infer T ? Partial<T> : never,
): Promise<string> {
  const pipe = new TransformStream<Uint8Array, Uint8Array>();
  const writer = pipe.writable.getWriter();
  let out = "";
  const sink = new WritableStream<Uint8Array>({
    write: (chunk) => {
      out += new TextDecoder().decode(chunk);
    },
  });
  const running = acpMain({
    stdin: pipe.readable,
    stdout: sink,
    err: () => {},
    version: "1.2.3",
    loadConfig: async () =>
      ({
        cwd: "/work/x",
        configDir: "/work/cfg",
        contextWindow: 1000,
      }) as unknown as TentacleConfig,
    ...acp,
  });
  await writer.write(
    frame({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: 1, clientCapabilities: {} },
    }),
  );
  await writer.write(
    frame({
      jsonrpc: "2.0",
      id: 2,
      method: "session/new",
      params: { cwd: "/work/x", mcpServers: [] },
    }),
  );
  const deadline = Date.now() + 5000;
  while (!out.includes('"id":2') && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await writer.close();
  await running;
  return out;
}

test("the production default starts a missing daemon: the dial gets serve-start's ensureDaemon, relay off", async () => {
  const seen: DaemonDialDeps[] = [];
  await newSessionVia({
    dial: async (deps) => {
      seen.push(deps);
      return { kind: "failed", reason: "stop here" };
    },
  });
  expect(seen).toHaveLength(1);
  expect(seen[0]?.ensureDaemon).toBe(ensureDaemon);
  expect(seen[0]?.relay).toBe(false);
});

test("real dialProjectDaemon, no daemon record: ensureDaemon is asked once with relay false (not 'start one')", async () => {
  const asked: Array<{ relay?: boolean }> = [];
  const out = await newSessionVia({
    ensureDaemon: async (input) => {
      asked.push({ relay: input.relay });
      return { kind: "failed", notice: "spy: would start here" };
    },
    dial: (deps) => dialProjectDaemon({ ...deps, daemonRecords: async () => [] }),
  });
  expect(asked).toEqual([{ relay: false }]);
  expect(out).toContain("spy: would start here");
  expect(out).not.toContain("start one: tentacle daemon");
});
