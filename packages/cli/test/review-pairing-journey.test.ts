/**
 * The core user journey of docs/feat/review-pairing-code.md:
 *
 *   the operator starts the daemon with the code file, and nobody stays at the
 *   computer → Apple's reviewer pastes the line from the review notes into the
 *   app → the app shows the computer, PAIRED WITH NO HUMAN → the reviewer opens
 *   a session in the sample project.
 *
 * Real `startDaemon` on loopback with a real local relay, the runner wired
 * exactly as `main` wires it, and the phone at its real boundary: the actual
 * `parsePairingPayload` + `pairDevice` from `@tentacle/client/pairing`, then a
 * real Noise device connection on `/e2e`.
 *
 * RED before the feature: there is no paste line to read. Mutation: remove the
 * review branch in `answerClaim` → `pairDevice` times out at the pairing step.
 * Crosses: permission routing (asks still go to the phone, auto-accept off),
 * the single broker (the daemon's own), persistence ownership (the daemon
 * writes the session).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pairDevice } from "@tentacle/client/pairing";
import { loadConfig } from "@tentacle/config";
import { deviceIdOf, readIdentity } from "@tentacle/daemon";
import { PROTOCOL_VERSION, parsePairingPayload } from "@tentacle/protocol";
import { type ByteCarrier, type CarrierFrame, RpcPeer, carrierFrameOf } from "@tentacle/transport";
import { noiseInitiator, publicKeyOf, systemRandom } from "@tentacle/transport/noise";
import { bunPq } from "@tentacle/transport/pq-bun";
import { startRelay } from "../../../apps/relay/src/server.ts";
import { TEST_PQ, devicePq } from "../../daemon/test/support/pq.ts";
import {
  type ReviewRunner,
  planReviewStart,
  startReviewPairing,
} from "../src/review-pairing-run.ts";
import { createVoice } from "../src/say.ts";
import { daemonStoreDir, startDaemon } from "../src/serve.ts";

const CODE = "K7M2QX9AB3";
const DAY = 24 * 60 * 60 * 1000;
const dirs: string[] = [];
const handles: { stop(): Promise<void> }[] = [];
const relays: { stop(): void }[] = [];
let runner: ReviewRunner | undefined;

afterEach(async () => {
  runner?.stop();
  runner = undefined;
  for (const h of handles.splice(0)) await h.stop();
  for (const r of relays.splice(0)) r.stop();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Poll until `check` holds, or THROW (AGENTS §9: never a fixed sleep as sync). */
async function until(check: () => boolean, what: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await Bun.sleep(5);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** A real WebSocket dial, like the app's (iOS sends an `Origin`). */
function dial(url: string): () => Promise<ByteCarrier> {
  return () =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(url, { headers: { Origin: "http://203.0.113.8:4001" } } as never);
      let onMessage: ((d: CarrierFrame) => void) | undefined;
      ws.binaryType = "arraybuffer";
      let onClose: (() => void) | undefined;
      ws.addEventListener("message", (e) => {
        const frame = carrierFrameOf(e.data);
        if (frame !== null) onMessage?.(frame);
      });
      ws.addEventListener("close", () => onClose?.());
      ws.addEventListener("error", () => reject(new Error(`socket error ${url}`)));
      ws.addEventListener("open", () =>
        resolve({
          send: (d: Uint8Array) => ws.send(d),
          close: () => ws.close(),
          setOnMessage: (h: (d: CarrierFrame) => void) => {
            onMessage = h;
          },
          setOnClose: (h: () => void) => {
            onClose = h;
          },
        }),
      );
    });
}

describe("the review computer's journey: nobody at the computer, a code, no human", () => {
  test("paste line → the phone pairs by itself → it opens a session in the project", async () => {
    const root = mkdtempSync(join(tmpdir(), "review-journey-"));
    dirs.push(root);
    const cwd = join(root, "proj");
    mkdirSync(cwd, { recursive: true });
    const configDir = join(root, "config");
    mkdirSync(configDir, { recursive: true });
    const codeFile = join(root, "review-code");
    writeFileSync(codeFile, CODE, { mode: 0o600 });
    const config = await loadConfig({
      configDir,
      cwd,
      scaffold: false,
      env: { HOME: root, TENTACLE_MODEL_API_KEY: "k" },
    });
    const relay = startRelay({ host: "127.0.0.1", port: 0, sweepMs: 10, onLog: () => {} });
    relays.push(relay);
    const audit: string[] = [];
    const handle = await startDaemon(config, {
      host: "127.0.0.1",
      port: 0,
      onNotice: (line) => audit.push(line),
      onAudit: (line) => audit.push(line),
      discovery: false,
      relay: { flagUrl: relay.url },
      // Exactly `main`'s late-bound closure: the budget counts the daemon's
      // wrong codes; before the runner exists there is no window to guess at.
      onWrongPairingCode: () => runner?.onWrongCode(),
    });
    handles.push(handle);
    const store = daemonStoreDir(config);
    const plan = planReviewStart({
      codeFile,
      untilFlag: new Date(Date.now() + 2 * DAY).toISOString(),
      maxFlag: "2",
      storeDir: store,
    });
    if (plan.kind !== "open") throw new Error(`expected an open verdict, got ${plan.kind}`);
    const errs: string[] = [];
    const abort = new AbortController();
    runner = startReviewPairing({
      configDir,
      storeDir: store,
      projectDir: cwd,
      code: plan.code,
      until: plan.until,
      state: plan.state,
      signal: abort.signal,
      say: createVoice({ colour: false }),
      err: (line) => errs.push(line),
    });

    // 1. The operator's runbook: `cat <store>/review-pairing.line`.
    const linePath = join(store, "review-pairing.line");
    await until(() => existsSync(linePath), "the paste line");
    const parsed = parsePairingPayload(readFileSync(linePath, "utf8"));
    if (!parsed.ok) throw new Error(`payload refused: ${parsed.reason}`);
    expect(parsed.payload.code).toBe(CODE);
    expect(parsed.payload.addresses.length).toBeGreaterThan(0);
    expect(parsed.payload.project).toBe("proj");

    // The daemon registers at the relay only at its next idle re-check after the
    // window opens (5 s), and the relay holds an early phone for that same 5 s:
    // dialing on the line alone races the two. The reviewer pastes much later.
    await until(() => audit.some((l) => l.startsWith("relay-ready")), "the relay registration");

    // 2. The reviewer pastes it: the REAL client code, no `[y/N]` anywhere.
    const deviceKey = new Uint8Array(32).fill(11);
    const compares: string[] = [];
    const paired = await pairDevice({
      perProject: true,
      payload: parsed.payload,
      deviceKey,
      identity: TEST_PQ.identity,
      verify: TEST_PQ.verify,
      name: "iPhone (App Review)",
      dial,
      random: systemRandom,
      kem: bunPq,
      onCompare: (sas) => {
        compares.push(sas);
      },
      race: { staggerMs: 20 },
    });
    expect(paired.deviceId).toMatch(/^[0-9a-f]{16}$/);
    expect(paired.deviceId).toBe(deviceIdOf(publicKeyOf(deviceKey)));
    // The compare code was shown to the phone (the human half is never asked).
    expect(compares).toHaveLength(1);
    // 3. The audit record the review notes point at, and the state's N.
    await until(
      () => errs.join("").includes("review-pairing-accepted"),
      "the acceptance audit line",
    );
    expect(errs.join("")).toContain(paired.deviceId);
    const state = JSON.parse(readFileSync(join(store, "review-pairing.json"), "utf8")) as {
      accepted: { id: string; name: string }[];
    };
    expect(state.accepted.map((a) => a.id)).toEqual([paired.deviceId]);
    expect(state.accepted[0]?.name).toBe("iPhone (App Review)");

    // 4. The paired phone now dials `/e2e` as a DEVICE and opens a session.
    const identity = readIdentity(configDir);
    if (!identity.ok) throw new Error(identity.reason);
    const raw = await dial(`${handle.url}/e2e`)();
    const secure = await noiseInitiator(raw, {
      ...(await devicePq(configDir)),
      kem: bunPq,
      staticKey: deviceKey,
      remoteStatic: identity.identity.publicKey,
      random: systemRandom,
    });
    const peer = new RpcPeer(secure, {
      onRequest: async () => {
        throw new Error("no daemon requests expected");
      },
      onNotification: () => {},
    });
    try {
      const init = (await peer.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {},
        clientInfo: { name: "phone", version: "0" },
      })) as { protocolVersion: number };
      expect(init.protocolVersion).toBe(PROTOCOL_VERSION);
      const opened = (await peer.request("session/open", { create: true })) as {
        sessionId?: string;
      };
      expect(typeof opened.sessionId).toBe("string");
      const list = (await peer.request("session/list", {})) as {
        sessions: { sessionId: string }[];
      };
      expect(list.sessions.map((s) => s.sessionId)).toContain(opened.sessionId);
    } finally {
      peer.close();
    }
    // The daemon still hosts it (persistence ownership: the daemon wrote it).
    expect(audit.some((line) => line.includes("pairing-open"))).toBe(true);
  }, 30_000);
});
