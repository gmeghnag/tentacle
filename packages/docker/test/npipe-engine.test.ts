import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
/**
 * The engine over the host's NATIVE local endpoint — a Windows NAMED PIPE on
 * win32, a unix socket elsewhere (the W5 pattern: the same assertions run on
 * both OSes, nothing is skipped). What it proves (docs/feat/windows-containers,
 * T-A1 and the load-bearing assumption): the `npipe` endpoint kind exists, and
 * every flow the CLI runs — `_ping` negotiation, `/info`, container verbs and a
 * hijacked exec round-trip (written both ways, then `end()`) — completes over a
 * pipe through the ONE `ByteDuplex` seam. The fake engine is the ssh dialer's
 * `test/fake-engine.ts`.
 */
import type { Subprocess } from "bun";
import { DockerClient } from "../src/client.ts";
import { dialerFor } from "../src/engine-dialer.ts";
import { type EngineEndpoint, endpointLabel } from "../src/engine-endpoint.ts";

// A real child process + real IPC: keep the assertion event-driven, give the
// machine time (same reasoning as ssh-dialer.test.ts).
setDefaultTimeout(30_000);

const WIN = process.platform === "win32";
// macOS caps a unix socket path at 104 bytes: keep the dir short.
const dir = mkdtempSync(join(tmpdir(), "tdk-np-"));
const pipeName = `tentacle-w8-test-${Math.random().toString(36).slice(2, 8)}`;
const endpointPath = WIN ? `\\\\.\\pipe\\${pipeName}` : join(dir, "engine.sock");
const EP: EngineEndpoint = {
  kind: WIN ? "npipe" : "unix",
  path: endpointPath,
  local: true,
  source: "test",
} as EngineEndpoint;
const fakeEngine = join(import.meta.dir, "fake-engine.ts");

let engine: Subprocess | undefined;
beforeAll(async () => {
  engine = Bun.spawn([process.execPath, fakeEngine], {
    env: { ...process.env, FAKE_ENGINE_SOCKET: endpointPath },
    stdout: "ignore",
    stderr: "ignore",
  });
  for (let i = 0; i < 150; i++) {
    const socket = await Bun.connect({
      unix: endpointPath,
      socket: { data() {}, end() {}, close() {} },
    } as unknown as Parameters<typeof Bun.connect>[0]).catch(() => undefined);
    if (socket !== undefined) {
      socket.end?.();
      return;
    }
    await Bun.sleep(20);
  }
  throw new Error("fake engine did not start");
});
afterAll(() => {
  engine?.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true });
});

const client = (): DockerClient =>
  new DockerClient({ dial: dialerFor(EP), endpointLabel: endpointLabel(EP) });

describe("the native local endpoint: an engine flow through the one duplex", () => {
  test("the endpoint kind is the host's own (npipe on win32, unix elsewhere)", () => {
    expect(EP.kind).toBe(WIN ? "npipe" : "unix");
    expect(EP.local).toBe(true);
    // The label is the URL form a kept workload re-dials from.
    expect(endpointLabel(EP)).toMatch(WIN ? /^npipe:\/\/\/\/\.\/pipe\// : /^unix:\/\//);
  });

  test("ping + /info + container verbs + a hijacked exec round-trip", async () => {
    const docker = client();

    // A real request (the client learns nothing about the transport).
    const ping = await docker.ping();
    expect(ping.apiVersion).toBe("1.52");
    expect(await docker.apiPath()).toBe("/v1.52");

    // `/info` over the pipe: the fake engine answers `{}`, which is "no facts".
    expect(await docker.info()).toBeDefined();

    const { id } = await docker.createContainer("n", { Image: "busybox" });
    expect(id).toBe("c1");
    await docker.startContainer("n");

    // The exec hijack: full duplex over one piped connection — the client writes
    // two frames and the engine echoes them back as multiplexed stdout.
    const channel = docker.openExec({ container: "n", command: ["cat"] });
    const got: string[] = [];
    const both = new Promise<void>((resolve) =>
      channel.setOnMessage((m) => {
        got.push(m);
        if (got.length === 2) {
          resolve();
        }
      }),
    );
    const closed = new Promise<void>((resolve) => channel.setOnClose(() => resolve()));
    channel.send('{"id":1}');
    channel.send('{"id":2}');
    await both;
    expect(got).toEqual(['{"id":1}', '{"id":2}']);
    channel.close();
    await closed; // our end() flushes and lets the engine's EOF close the stream
  });
});
