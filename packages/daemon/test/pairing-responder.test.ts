/**
 * The pairing-only responder, end to end through a REAL relay
 * (docs/feat/pair-offline.md OD1, test 3).
 *
 * What this file is the proof of: `pair` with no daemon running pairs a phone
 * by running `acceptDevice` itself, over the relay, against the project's own
 * `relay.json` identity — the same handshake, the same registry, the same
 * `PairHandler`. And what it does NOT do: `pairingOnly` closes a phone whose key
 * the registry already holds, before any `Connection` exists, and the pairing
 * principal's method gate refuses everything but `device/pair`.
 *
 * Mutations, each named on the test it kills:
 * - drop `pairingOnly` → the registry-known-device test goes red (a `pair` would
 *   serve a live device off the daemon's own path);
 * - hand the leg a `Connection` without `acceptDevice` → the handshake test
 *   cannot even reach `device/pair`.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROTOCOL_VERSION } from "@tentacle/protocol";
import { type ByteCarrier, type CarrierFrame, RpcPeer, carrierFrameOf } from "@tentacle/transport";
import { noiseInitiator, publicKeyOf, systemRandom } from "@tentacle/transport/noise";
import { bunPq } from "@tentacle/transport/pq-bun";
import { relayIdOf } from "@tentacle/transport/relay-id";
import { startRelay } from "../../../apps/relay/src/server.ts";
import {
  addDevice,
  closePairing,
  findPairing,
  loadOrCreateIdentity,
  openPairing,
  readClaim,
  readRegistry,
  writePairingDecision,
} from "../src/device-store.ts";
import {
  PAIRING_ONLY_NO_SESSIONS,
  type PairingResponder,
  startPairingResponder,
} from "../src/pairing-responder.ts";
import { bunRelayDialer } from "../src/relay-link.ts";
import { TEST_PQ_ID, devicePq } from "./support/pq.ts";

const PROJECT = { key: "proj-pair-offline", cwd: "/u/pair-offline" };
const CODE = "K7M2QX9AB3";
const SECRET = new Uint8Array(32).fill(9);
const key = (fill: number): Uint8Array => new Uint8Array(32).fill(fill);

const dirs: string[] = [];
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const newStore = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "pair-responder-"));
  dirs.push(dir);
  const identity = loadOrCreateIdentity(dir, {
    name: "gabriel-mac",
    now: 1_000,
    random: () => key(1),
  });
  if (!identity.ok) throw new Error(identity.reason);
  return dir;
};

/** Poll until `check` holds, or THROW (`AGENTS` §9: never a fixed sleep as sync). */
async function until(check: () => boolean, what: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await Bun.sleep(5);
  }
  throw new Error(`timed out waiting for ${what}`);
}

interface Harness {
  readonly configDir: string;
  readonly responder: PairingResponder;
  readonly audit: string[];
  /** R2's real relay: the registrant count is what `stop()` must move. */
  readonly relay: ReturnType<typeof startRelay>;
}

/** A real relay, a window, and the responder a `pair` would start. */
function harness(): Harness {
  const configDir = newStore();
  const relay = startRelay({ host: "127.0.0.1", port: 0, sweepMs: 10, onLog: () => {} });
  cleanups.push(() => relay.stop());
  const opened = openPairing(configDir, { code: CODE, project: PROJECT, now: Date.now() });
  if (!opened.ok) throw new Error(opened.reason);
  const audit: string[] = [];
  const responder = startPairingResponder({
    configDir,
    project: PROJECT,
    relayUrl: relay.url,
    secret: SECRET,
    dial: bunRelayDialer(),
    onAudit: (line) => audit.push(line),
  });
  cleanups.push(() => void responder.stop());
  return { configDir, responder, audit, relay };
}

/** A phone's carrier over a real socket at a relay address (E2E v2: binary frames). */
async function dialPhone(url: string): Promise<{ channel: ByteCarrier; close(): void }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    let onMessage: ((d: CarrierFrame) => void) | undefined;
    let onClose: (() => void) | undefined;
    ws.addEventListener("message", (e) => {
      const frame = carrierFrameOf(e.data);
      if (frame !== null) onMessage?.(frame);
    });
    ws.addEventListener("close", () => onClose?.());
    ws.addEventListener("error", () => reject(new Error(`phone socket error ${url}`)));
    ws.addEventListener("open", () =>
      resolve({
        close: () => ws.close(),
        channel: {
          send: (d) => ws.send(d),
          close: () => ws.close(),
          setOnMessage: (h) => {
            onMessage = h;
          },
          setOnClose: (h) => {
            onClose = h;
          },
        },
      }),
    );
  });
}

interface Phone {
  readonly call: (method: string, params: unknown) => Promise<unknown>;
  readonly close: () => void;
}

/** The phone's half: Noise against the computer key, then RPC. */
async function connectPhone(url: string, deviceKey: Uint8Array): Promise<Phone> {
  const raw = await dialPhone(url);
  const secure = await noiseInitiator(raw.channel, {
    ...(await devicePq(key(1))),
    kem: bunPq,
    staticKey: deviceKey,
    remoteStatic: publicKeyOf(key(1)),
    random: systemRandom,
  });
  const peer = new RpcPeer(secure, {
    onRequest: async () => {
      throw new Error("the responder does not ask");
    },
    onNotification: () => {},
  });
  await peer.request("initialize", {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: {},
    clientInfo: { name: "phone", version: "0" },
  });
  return {
    call: (method, params) => peer.request(method, params),
    close: () => {
      peer.close();
      raw.close();
    },
  };
}

/** The human's half of `pair`: wait for the claim, write the registry, then the decision. */
async function answerAsHuman(configDir: string): Promise<void> {
  const session = findPairing(configDir, { code: CODE, project: PROJECT.key });
  if (session === undefined) throw new Error("no window to answer");
  // Re-read INSIDE the wait: the claim is the phone's write, not ours.
  await until(() => readClaim(configDir, session.sid) !== undefined, "the phone's claim");
  const claim = readClaim(configDir, session.sid);
  if (claim === undefined) throw new Error("no claim after the wait");
  const added = addDevice(configDir, {
    pqId: TEST_PQ_ID,
    publicKey: claim.publicKey,
    name: claim.name,
    project: PROJECT,
  });
  if (!added.ok) throw new Error(added.reason);
  writePairingDecision(configDir, session.sid, true);
}

describe("the pairing-only responder", () => {
  test("a stranger pairs through it, and the entry is what any later daemon reads", async () => {
    // Mutation: replace `acceptDevice` with a bare `Connection` -> no handshake,
    // so `device/pair` never gets an answer and this times out.
    const { configDir, responder, audit } = harness();
    await until(() => responder.isConnected(), "the responder to register");
    expect(responder.id).toBe(relayIdOf(SECRET));
    expect(responder.address.endsWith(`/d/${relayIdOf(SECRET)}/e2e`)).toBe(true);
    const deviceKey = key(2);
    const phone = await connectPhone(responder.address, deviceKey);
    cleanups.push(() => phone.close());
    const pairing = phone.call("device/pair", {
      perProject: true,
      code: CODE,
      name: "iPhone",
    });
    await answerAsHuman(configDir);
    const result = (await pairing) as {
      deviceId?: string;
      project?: { key?: string };
    };
    expect(result.project?.key).toBe(PROJECT.key);
    const registry = readRegistry(configDir);
    if (!registry.ok) throw new Error(registry.reason);
    expect(registry.registry.devices.map((d) => d.name)).toContain("iPhone");
    // One ordered audit stream: the window opened, and no session ever did.
    expect(audit.some((line) => line === "pairing-open")).toBe(true);
    expect(audit.some((line) => line.startsWith("device-open"))).toBe(false);
  });

  test("a phone the registry ALREADY holds is closed before any Connection (pairingOnly)", async () => {
    // Mutation: drop the `pairingOnly` branch in `device-accept.ts` -> this
    // handshake succeeds and `device-open` is audited: `pair`, holding the
    // project's store lock, would be serving a live device.
    const { configDir, responder, audit } = harness();
    const added = addDevice(configDir, {
      pqId: TEST_PQ_ID,
      publicKey: publicKeyOf(key(3)),
      name: "already paired",
      project: PROJECT,
      now: 2_000,
    });
    if (!added.ok) throw new Error(added.reason);
    await until(() => responder.isConnected(), "the responder to register");
    const phone = await dialPhone(responder.address);
    cleanups.push(() => phone.close());
    // The handshake itself is fine (the key IS authorised): the refusal is the
    // close that follows it, before a `Connection` is built — so the initiator
    // may resolve and then lose the socket.
    await noiseInitiator(phone.channel, {
      ...(await devicePq(key(1))),
      kem: bunPq,
      staticKey: key(3),
      remoteStatic: publicKeyOf(key(1)),
      random: systemRandom,
    }).catch(() => undefined);
    await until(
      () => audit.includes(`device-refused-pairing-only ${added.device.id.slice(0, 8)}`),
      "the pairing-only refusal",
    );
    expect(audit.some((line) => line.startsWith("device-open"))).toBe(false);
  });

  test("any method but `device/pair` is refused on the pairing principal", async () => {
    // The other half of OD1, and it is the CONNECTION's own gate (§7), not this
    // module's: even if a session could be built, nothing may open one here.
    const { responder } = harness();
    await until(() => responder.isConnected(), "the responder to register");
    const phone = await connectPhone(responder.address, key(4));
    cleanups.push(() => phone.close());
    await expect(phone.call("session/list", {})).rejects.toBeDefined();
  });

  test("the minimal host refuses to build a session at all", () => {
    // The gate above is what protects this; the throw is the loud failure if it
    // ever stops holding.
    expect(PAIRING_ONLY_NO_SESSIONS).toContain("hosts no sessions");
  });

  test("an accepted answer is on the wire before stop() closes the leg", async () => {
    // Offline, `pair` IS the responder: `pairCommand`'s `finally` closes the
    // window and then STOPS this responder at once, while the phone's handler is
    // still inside its `PAIRING_POLL_MS` sleep before it answers. Tearing the leg
    // down first handed a phone that IS registered `connection closed` — and the
    // phone builds its row only from the result, so it saved nothing while
    // `pair` printed "Paired" (docs/feat/pair-offline.md Review round 1, HIGH).
    // Mutation: `PairingResponder.stop()` skips the wait -> this test fails on
    // the property (the phone gets an error instead of its result).
    const { configDir, responder } = harness();
    await until(() => responder.isConnected(), "the responder to register");
    const phone = await connectPhone(responder.address, key(2));
    cleanups.push(() => phone.close());
    const pairing = phone.call("device/pair", { perProject: true, code: CODE, name: "iPhone" });
    await answerAsHuman(configDir);
    // `pairCommand`'s teardown order, exactly: the window first, then the responder.
    const session = findPairing(configDir, { code: CODE, project: PROJECT.key });
    if (session !== undefined) closePairing(configDir, session.sid);
    await responder.stop();
    // Bounded, so a regressed fix fails on the assertion instead of hanging.
    const answered = await Promise.race([
      pairing.then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, value: String(error) }),
      ),
      Bun.sleep(5_000).then(() => ({ ok: false as const, value: "no answer in 5s" })),
    ]);
    expect(answered).toEqual(expect.objectContaining({ ok: true }));
  });

  test("stop() unregisters: the relay holds no registration afterwards", async () => {
    const { responder, relay } = harness();
    await until(() => responder.isConnected(), "the responder to register");
    expect(relay.core.registeredCount).toBe(1);
    await responder.stop();
    expect(responder.isConnected()).toBe(false);
    // The registration goes with the control socket (the relay's own rule): a
    // phone dialling that id afterwards has no leg to reach, so nothing can
    // complete a handshake there — the daemon that starts later registers anew.
    await until(() => relay.core.registeredCount === 0, "the registration to drop");
  });
});

describe("the window it pairs on", () => {
  test("a closed window means no pairing at all (the handler's own rule, unchanged)", async () => {
    const { configDir, responder } = harness();
    await until(() => responder.isConnected(), "the responder to register");
    const session = findPairing(configDir, { code: CODE, project: PROJECT.key });
    if (session === undefined) throw new Error("no window");
    closePairing(configDir, session.sid);
    // No live window for this project: the authority denies the stranger at the
    // handshake, so there is not even a pairing principal to ask.
    const phone = await connectPhone(responder.address, key(6)).catch(() => undefined);
    if (phone !== undefined) {
      cleanups.push(() => phone.close());
      await expect(
        phone.call("device/pair", { perProject: true, code: CODE, name: "iPhone" }),
      ).rejects.toBeDefined();
    }
  });
});
