/**
 * T6 (docs/fix/mobile-offline-scope.md): three REAL daemons behind one REAL
 * relay, three phone links. The app goes to the background and back with
 * daemon A stopped in between: B and C must never read as failed, and A alone
 * does. Conditions are polled with a timeout that throws; no fixed sleep.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeBase64Url } from "@tentacle/protocol";
import { nobleKem } from "@tentacle/transport/kem";
import { publicKeyOf, systemRandom } from "@tentacle/transport/noise";
import { type RunningRelay, startRelay } from "../../relay/src/server.ts";
import type { StoredComputer } from "../src/computer-store.ts";
import { type ComputerLink, openComputer } from "../src/connection.ts";
import { createLinkDiagnoser } from "../src/link-diagnosis.ts";
import { observeOne } from "../src/observe-record.ts";
import { trackLink } from "../src/probe-link.ts";
import type { RNWebSocketCtor } from "../src/rn-websocket.ts";
import {
  TEST_PHONE_PQ_ID,
  TEST_PQ_KEY,
  TEST_SIGNERS,
  computerPqIdFor,
} from "./support/phone-pq.ts";

// Loaded by a computed path: the mobile project's tsc must not follow the CLI.
const PACKAGES = "../../../packages/";
interface DaemonHandle {
  stop(): Promise<void>;
  readonly relay?: { readonly address: string };
}
const { projectKey } = (await import(`${PACKAGES}agent/src/index.ts`)) as {
  projectKey(cwd: string): string;
};
const { startDaemon } = (await import(`${PACKAGES}cli/src/serve.ts`)) as {
  startDaemon(config: unknown, options: Record<string, unknown>): Promise<DaemonHandle>;
};
const { loadConfig } = (await import(`${PACKAGES}config/src/index.ts`)) as {
  loadConfig(options: Record<string, unknown>): Promise<unknown>;
};
const { addDevice, readIdentity } = (await import(`${PACKAGES}daemon/src/index.ts`)) as {
  addDevice(
    dir: string,
    device: Record<string, unknown>,
  ): { ok: true } | { ok: false; reason: string };
  readIdentity(dir: string): unknown;
};

/** RN's WebSocket shape over Bun's (the pairing-e2e adapter, without the Origin). */
const PhoneWebSocket = class {
  readonly #ws: WebSocket;
  constructor(url: string, protocols?: string | string[]) {
    this.#ws = new WebSocket(url, { protocols } as never);
  }
  addEventListener(type: string, listener: (event: unknown) => void): void {
    this.#ws.addEventListener(type, listener as never);
  }
  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.#ws.removeEventListener(type, listener as never);
  }
  send(data: string): void {
    this.#ws.send(data);
  }
  close(code?: number, reason?: string): void {
    this.#ws.close(code, reason);
  }
} as unknown as RNWebSocketCtor;

async function until(check: () => boolean, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error("timed out");
    }
    await Bun.sleep(5);
  }
}

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

describe("one stopped project among three, app back from the background", () => {
  test("B and C never read as failed; A alone does (mutation: drop the wait in observe-record.ts → red)", async () => {
    const root = mkdtempSync(join(tmpdir(), "offline-scope-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const configDir = join(root, "config");
    mkdirSync(configDir, { recursive: true });
    const relay: RunningRelay = startRelay({ host: "127.0.0.1", port: 0 });
    cleanups.push(() => relay.stop());
    const relayUrl = `ws://127.0.0.1:${relay.port}`;

    const names = ["A", "B", "C"] as const;
    const daemons = new Map<string, DaemonHandle>();
    const stored = new Map<string, StoredComputer>();
    const keyOf = (n: string): Uint8Array => new Uint8Array(32).fill(n.charCodeAt(0));
    for (const n of names) {
      const cwd = join(root, n);
      mkdirSync(cwd);
      const config = await loadConfig({
        configDir,
        cwd,
        scaffold: false,
        env: { HOME: root, TENTACLE_MODEL_API_KEY: "k" },
      });
      const handle = await startDaemon(config, {
        host: "127.0.0.1",
        port: 0,
        relay: { flagUrl: relayUrl },
        onNotice: () => {},
        onAudit: () => {},
        onError: () => {},
      });
      daemons.set(n, handle);
      cleanups.push(() => handle.stop().catch(() => {}));
      const added = addDevice(configDir, {
        publicKey: publicKeyOf(keyOf(n)),
        pqId: TEST_PHONE_PQ_ID,
        name: "iPhone",
        now: 2000,
        project: { key: projectKey(cwd), cwd },
      });
      if (!added.ok) {
        throw new Error(added.reason);
      }
    }
    const identity = readIdentity(configDir) as unknown as {
      identity?: { publicKey: string | Uint8Array; pqSeed: Uint8Array };
      publicKey?: string | Uint8Array;
    };
    const pub = identity.identity?.publicKey ?? identity.publicKey ?? "";
    const computerKey = typeof pub === "string" ? pub : encodeBase64Url(pub);
    const computerPqId = await computerPqIdFor(identity.identity?.pqSeed ?? new Uint8Array(32));
    await until(() => relay.core.registeredCount >= 3);
    for (const n of names) {
      const address = daemons.get(n)?.relay?.address;
      if (address === undefined) {
        throw new Error(`no relay address for ${n}`);
      }
      stored.set(`mac.${n}`, {
        id: `mac.${n}`,
        name: "Mac",
        computerId: "mac",
        project: { label: n, cwd: join(root, n) },
        computerKey,
        deviceKey: encodeBase64Url(keyOf(n)),
        computerPqId,
        pqKey: TEST_PQ_KEY,
        deviceName: "Mac",
        pairedAt: 1,
        addresses: [address],
      } as StoredComputer);
    }

    const diagnosers = new Map(names.map((n) => [`mac.${n}`, createLinkDiagnoser()]));
    const links = new Map<string, ComputerLink>();
    for (const [id, record] of stored) {
      const link = await openComputer(record, {
        WebSocket: PhoneWebSocket,
        random: systemRandom,
        kem: nobleKem(systemRandom),
        signers: TEST_SIGNERS,
        diagnosis: diagnosers.get(id) ?? createLinkDiagnoser(),
      });
      trackLink(link);
      links.set(id, link);
      cleanups.push(() => link.close());
    }
    const deps = {
      links: {
        get: async (id: string) => {
          const link = links.get(id);
          if (link === undefined) {
            throw new Error("unknown");
          }
          return link;
        },
      },
      diagnoser: (id: string) => diagnosers.get(id) ?? createLinkDiagnoser(),
    };

    // The app goes to the background; A is stopped; the app comes back.
    for (const link of links.values()) {
      link.suspend();
    }
    // Held links read as reconnecting once the socket has dropped.
    await until(() => [...links.values()].every((l) => trackLink(l).current().state !== "up"));
    await daemons.get("A")?.stop();
    for (const link of links.values()) {
      link.resume();
    }
    const entries = [...stored].map(([id, computer]) => ({
      id,
      state: "paired" as const,
      computer: computer as never,
    }));
    const landed = new Map<string, boolean>();
    await Promise.all(
      entries.map(async (entry) => {
        const observation = await observeOne(entry, deps);
        landed.set(entry.id, observation.probe.ok);
      }),
    );
    await until(() => landed.size === 3);
    expect(landed.get("mac.B")).toBe(true);
    expect(landed.get("mac.C")).toBe(true);
    expect(landed.get("mac.A")).toBe(false);
  }, 60_000);
});
