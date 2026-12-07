/**
 * Plain `ps` = ONE table (docs/feat/ps-how-to-reach.md, owner amendment 2),
 * asked at the command's boundary: real laptop files, a fake engine and a fake
 * daemon. Every test names the mutation that must turn it red.
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROTOCOL_VERSION } from "@tentacle/protocol";
import { type DuplexChannel, RpcPeer, createChannelPair } from "@tentacle/transport";
import { createRecord } from "../src/connect-store.ts";
import type { EngineHost } from "../src/engine-host.ts";
import { keptDir, recordKept } from "../src/kept-index.ts";
import type { ProcOf } from "../src/pod-resident.ts";
import { type PsDeps, type PsDial, psSessionsCommand } from "../src/ps-cmd.ts";
import { trackPresence } from "../src/tui-presence.ts";
import { cells, entry } from "./support/ps-facts.ts";

const HOME = "/Users/me";
const T = Date.parse("2026-12-01T18:00:00Z");
const HOUR = 3_600_000;
// Two live processes: the presence reader probes each pid for real.
const A = process.pid;
const B = process.ppid;

const dirs: string[] = [];
process.on("exit", () => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function daemon(configDir: string, pid: number, over: object): void {
  writeFileSync(
    join(configDir, "daemons", `${pid}.json`),
    JSON.stringify({
      v: 1,
      pid,
      host: "127.0.0.1",
      port: 4000 + pid,
      tls: false,
      startedAt: T - 50 * HOUR,
      ...over,
    }),
  );
}

/** One daemon that lists one session with a phone on it, whatever is dialled. */
const dial: PsDial = () => async () => {
  const [daemonCh, clientCh] = createChannelPair();
  new RpcPeer(daemonCh, {
    onNotification: () => {},
    onRequest: async (method) =>
      method === "initialize"
        ? { protocolVersion: PROTOCOL_VERSION, agentCapabilities: {} }
        : {
            sessions: [entry({ attached: 1, clients: { app: 1, terminal: 0, other: 0 } })],
          },
  });
  return clientCh as DuplexChannel;
};

/** The owner's case: a local TUI, two daemons, two workloads, a pod TUI. */
function fixture(): string {
  const configDir = mkdtempSync(join(tmpdir(), "cli-ps-table-"));
  dirs.push(configDir);
  mkdirSync(join(configDir, "daemons"), { recursive: true });
  daemon(configDir, 1, {
    host: "0.0.0.0",
    cwd: "/Users/me/assistant",
    serveId: "ASSIST",
    addresses: ["wss://relay.example/d/ASSIST/e2e"],
  });
  daemon(configDir, 2, { cwd: "/Users/me/trash", serveId: "TRASH", addresses: [] });
  createRecord(
    configDir,
    {
      id: "ab".repeat(16),
      computer: "workstation",
      computerKey: Buffer.alloc(32, 7).toString("base64url"),
      computerPqId: Buffer.alloc(32, 8).toString("base64url"),
      deviceId: "0123456789abcdef",
      addresses: ["wss://relay.example/d/ASSIST/e2e"],
      keyStore: "file",
    },
    "assistant",
  );
  const dir = keptDir(configDir);
  const base = { schemaVersion: 1, model: "m" } as const;
  recordKept(dir, {
    ...base,
    name: "ssa",
    engine: "docker",
    endpoint: "unix:///x.sock",
    mount: "/Users/me/api",
    created: new Date(T - 48 * HOUR).toISOString(),
  });
  recordKept(dir, {
    ...base,
    name: "k1",
    engine: "kubernetes",
    context: "c",
    namespace: "agents",
    created: new Date(T - 72 * HOUR).toISOString(),
  });
  trackPresence({
    configDir,
    cwd: "/Users/me/trash",
    place: { kind: "local" },
    pid: A,
    start: "1",
    procOf,
    now: () => T - 7 * HOUR,
    sessionId: "6d821d00-0000-4000-8000-000000000003",
  });
  trackPresence({
    configDir,
    cwd: "/w",
    place: { kind: "pod", name: "tnt-9", engine: "podman" },
    pid: B,
    start: "1",
    procOf,
    now: () => T - 8 * HOUR,
    sessionId: "cc000000-0000-4000-8000-000000000009",
  });
  return configDir;
}

const procOf: ProcOf = (pid) => (pid === A || pid === B ? { state: "S", start: "1" } : undefined);

const workloads: PsDeps["workloads"] = {
  hostFor: (kept) =>
    ({
      describe: async () => {
        if (kept.engine === "kubernetes") {
          throw new Error("connection refused");
        }
        const labels = { "tentacle.managed": "true", "tentacle.kept": "true" };
        return { status: "running", labels };
      },
    }) as unknown as EngineHost,
  kubeconfig: () => undefined,
};

async function ps(
  options: Parameters<typeof psSessionsCommand>[0] = {},
  configDir = fixture(),
): Promise<string[]> {
  const out: string[] = [];
  const deps: PsDeps = {
    configDir,
    workloads,
    out: (text) => out.push(text),
    err: () => {},
    now: () => T,
    home: HOME,
    dim: (text) => `<dim>${text}</dim>`,
    procOf,
    alive: () => true,
    dial,
    ttysOf: () => new Map([[A, "ttys000"]]),
  };
  expect(await psSessionsCommand(options, deps)).toBe(0);
  return out.join("").trimEnd().split("\n");
}

describe("plain `ps` is one table", () => {
  test("every live thing is a row, grouped by engine: tui, daemon, then the engines", async () => {
    // Mutation: sections again, or the kept order across engines → red.
    const lines = await ps();
    expect(lines.slice(0, -1).map(cells)).toEqual([
      ["NAME", "ENGINE", "WHERE", "STATE", "SESSIONS"],
      ["6d821d", "tui", "~/trash", "idle 7h", "1 · ttys000"],
      ["cc0000", "tui", "—", "idle 8h", `1 · pid ${B}`],
      ["assistant", "daemon", "~/assistant", "relay on", "hidden (token)"],
      ["trash", "daemon", "~/trash", "relay off", "1 · phone"],
      ["ssa", "docker", "~/api", "running", "—"],
      ["k1", "kubernetes", "agents", "unreachable", "—"],
    ]);
  });

  test("one dim `open:` line with the real commands; an unindexed pod names its engine", async () => {
    // Mutation: drop `--engine` for a pod in no kept index → `attach` cannot resolve it.
    expect((await ps()).at(-1)).toBe(
      "<dim>open: tentacle attach tnt-9 --engine podman · tentacle attach assistant · " +
        "tentacle attach ~/trash · tentacle attach ssa</dim>",
    );
  });

  test("`-o wide` adds PID, PORT, AGE and HOST; the plain table has none of them", async () => {
    // Mutation: ignore `wide` → five columns.
    const lines = await ps({ wide: true } as Parameters<typeof psSessionsCommand>[0]);
    const rows = lines.slice(0, -1).map(cells);
    expect(rows[0]?.slice(5)).toEqual(["PID", "PORT", "AGE", "HOST"]);
    expect(rows.slice(1).map((row) => [row[0], ...row.slice(5)])).toEqual([
      ["6d821d", `${A}`, "—", "—", "—"],
      ["cc0000", `${B}`, "—", "—", "—"],
      ["assistant", "1", "4001", "2d", "—"],
      ["trash", "2", "4002", "2d", "—"],
      ["ssa", "—", "—", "2d", "local"],
      ["k1", "—", "—", "3d", "c/agents"],
    ]);
  });
});
