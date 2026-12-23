/**
 * The kubeconfig exec credential plugin is a console program. A `serve` daemon
 * (console-less on Windows) reaches it through `workload_shell`, so both spawns
 * must carry `windowsHide` (docs/fix/windows-hidden-children.md).
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type SpawnCall, recordBunSpawn } from "../../../scripts/test/support/fake-bun-spawn.ts";
import { loadKubeClientOptions, loadKubeClientOptionsAsync } from "../src/kube-auth.ts";

function kubeconfig(): string {
  const path = join(mkdtempSync(join(tmpdir(), "kube-hidden-")), "config");
  writeFileSync(
    path,
    JSON.stringify({
      apiVersion: "v1",
      kind: "Config",
      "current-context": "c",
      contexts: [{ name: "c", context: { cluster: "x", user: "u", namespace: "agents" } }],
      clusters: [{ name: "x", cluster: { server: "https://127.0.0.1:1" } }],
      users: [{ name: "u", user: { exec: { command: "plug", args: [] } } }],
    }),
  );
  return path;
}

const STATUS = '{"status":{"token":"t"}}';

describe("exec credential plugin spawns carry windowsHide", () => {
  test("async (Bun.spawn)", async () => {
    const calls: SpawnCall[] = [];
    const restore = recordBunSpawn(calls, STATUS);
    try {
      await loadKubeClientOptionsAsync({ path: kubeconfig(), execTimeoutMs: 5_000 });
    } finally {
      restore();
    }
    expect(calls.length).toBe(1);
    expect(calls[0]?.options).toMatchObject({ windowsHide: true });
  });

  test("sync (Bun.spawnSync)", () => {
    const seen: Record<string, unknown>[] = [];
    const real = Bun.spawnSync;
    Bun.spawnSync = ((_cmd: readonly string[], options: Record<string, unknown>) => {
      seen.push(options);
      return { success: true, stdout: Buffer.from(STATUS), stderr: Buffer.from("") };
    }) as never;
    try {
      loadKubeClientOptions({ path: kubeconfig() });
    } finally {
      Bun.spawnSync = real;
    }
    expect(seen.length).toBe(1);
    expect(seen[0]).toMatchObject({ windowsHide: true });
  });
});
