/**
 * The async exec-plugin loader (docs/feat/tentacle-ps-sections.md Design 1):
 * plain `tentacle ps` bounds an engine under one timer, so a kubeconfig exec
 * plugin must not block the event loop and must be killed past its own bound.
 *
 * Mutation: run the plugin with `Bun.spawnSync` → the timer armed before the
 * call never fires meanwhile, and the slow plugin is waited for.
 */
import { describe, expect } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { posixOnly } from "../../../scripts/test/support/posix-only.ts";
import { loadKubeClientOptions, loadKubeClientOptionsAsync } from "../src/kube-auth.ts";

const onSh = posixOnly("bin");

/** A temp kubeconfig whose user is the exec plugin `sh -c <script>`. */
function kubeconfig(script: string): string {
  const path = join(mkdtempSync(join(tmpdir(), "kube-auth-")), "config");
  writeFileSync(
    path,
    JSON.stringify({
      apiVersion: "v1",
      kind: "Config",
      "current-context": "c",
      contexts: [{ name: "c", context: { cluster: "x", user: "u", namespace: "agents" } }],
      clusters: [{ name: "x", cluster: { server: "https://127.0.0.1:1" } }],
      users: [{ name: "u", user: { exec: { command: "sh", args: ["-c", script] } } }],
    }),
  );
  return path;
}

describe("loadKubeClientOptionsAsync", () => {
  onSh(
    "a slow plugin is killed at the bound; the event loop runs meanwhile",
    async () => {
      const path = kubeconfig("sleep 5; echo '{}'");
      let fired = false;
      const timer = setTimeout(() => {
        fired = true;
      }, 20);
      const started = Date.now();
      const outcome = await loadKubeClientOptionsAsync({ path, execTimeoutMs: 200 }).then(
        () => "resolved",
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );
      const elapsed = Date.now() - started;
      clearTimeout(timer);
      expect(fired).toBe(true);
      expect(outcome).toBe('exec credential plugin "sh" failed: no answer within 0.2s');
      // Well before the plugin's own 5 s: a grandchild holding the pipe is not awaited.
      expect(elapsed).toBeLessThan(3_000);
    },
    20_000,
  );

  onSh("a fast plugin yields what the sync loader yields", async () => {
    const path = kubeconfig(`echo '{"status":{"token":"from-plugin"}}'`);
    const sync = loadKubeClientOptions({ path });
    const asynchronous = await loadKubeClientOptionsAsync({ path, execTimeoutMs: 5_000 });
    expect(sync.token).toBe("from-plugin");
    expect(asynchronous.token).toBe("from-plugin");
    expect(asynchronous.server).toBe(sync.server);
    expect(asynchronous.namespace).toBe("agents");
    const named = await loadKubeClientOptionsAsync({
      path,
      namespace: "other",
      context: "c",
      execTimeoutMs: 5_000,
    });
    expect(named.namespace).toBe("other");
  });

  onSh("a non-zero exit rejects with the plugin's name and stderr", async () => {
    const path = kubeconfig("echo 'login required' >&2; exit 3");
    await expect(loadKubeClientOptionsAsync({ path, execTimeoutMs: 5_000 })).rejects.toThrow(
      'exec credential plugin "sh" failed: login required',
    );
  });
});
