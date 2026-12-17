/**
 * docs/fix/push-computer-claim.md: the ONE contract both ends share. The daemon
 * BUILDS a push (`createPushNotifier` with a real key and the `computer()` shape
 * `cli/serve.ts` passes), the app OPENS it with the record `recordFor` files from
 * the pairing result `pairing-handler.ts` returns.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeBase64Url } from "@tentacle/protocol";
import { publicKeyOf } from "@tentacle/transport/push";
import { deviceIdOf } from "../../../packages/daemon/src/device-store.ts";
import { createPushNotifier } from "../../../packages/daemon/src/push-notifier.ts";
import {
  readPushRegistrations,
  writePushRegistration,
} from "../../../packages/daemon/src/push-store.ts";
import { openNotificationResult } from "../src/notification-action.ts";
import { recordFor } from "../src/pairing-flow.ts";

const PHONE = "aaaaaaaaaaaaaaaa";
const DEVICE_PUSH = new Uint8Array(32).fill(3);

/** One computer's daemon identity. */
function identityOf(seed: number, name: string) {
  const privateKey = new Uint8Array(32).fill(seed);
  return { privateKey, publicKey: publicKeyOf(privateKey), name };
}
type Identity = ReturnType<typeof identityOf>;

/** The record the app files at pairing (`pairing-handler.ts`'s result shape). */
function pairWith(identity: Identity, project: boolean) {
  const record = recordFor(
    {
      deviceId: PHONE,
      computer: { id: deviceIdOf(identity.publicKey), name: identity.name },
      ...(project ? { project: { key: "proj-one", cwd: "/proj/one", label: "one" } } : {}),
    },
    {
      v: 1,
      key: identity.publicKey,
      pqId: new Uint8Array(32).fill(9),
      computer: identity.name,
      code: "CODE",
      addresses: ["127.0.0.1:1"],
    },
    "phone",
    1,
  );
  return {
    id: record.id,
    computerKey: record.computerKey,
    psk: PSK,
    ...(record.project ? { cwd: record.project.cwd } : {}),
  };
}

/** The secret the phone registered (docs/feat/push-psk.md). */
const PSK = encodeBase64Url(new Uint8Array(32).fill(13));

/** The sealed payload the daemon sends for one ask, as `identity` would. */
async function daemonPush(identity: Identity, name: string = identity.name): Promise<unknown> {
  const configDir = mkdtempSync(join(tmpdir(), "push-contract-"));
  try {
    writePushRegistration(configDir, {
      deviceId: PHONE,
      token: "a".repeat(64),
      env: "sandbox",
      key: encodeBase64Url(publicKeyOf(DEVICE_PUSH)),
      psk: PSK,
      registeredAt: 1,
    });
    const deliveries: { payload: unknown }[] = [];
    const notifier = createPushNotifier({
      now: () => 1_000,
      registrations: {
        registered: () => [PHONE],
        read: (id) => readPushRegistrations(configDir).registrations.get(id),
        forget: () => {},
      },
      describe: () => ({ title: "t", cwd: "/proj/one" }),
      computer: () => ({ privateKey: identity.privateKey, name }),
      sink: (delivery) => {
        deliveries.push(delivery);
        return Promise.resolve("sent");
      },
      graceMs: 0,
    });
    notifier.onPushEvent(
      "S",
      {
        type: "update",
        update: {
          type: "permission_request",
          requestId: "r1",
          toolCallId: "c1",
          tool: "shell",
          title: "run",
          options: [
            { optionId: "allow_once", name: "Allow", role: "allow", quick: true },
            { optionId: "reject_once", name: "Deny", role: "deny", quick: true },
          ],
        },
      },
      { clients: 0, devices: [] },
    );
    for (let i = 0; i < 100 && deliveries.length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    expect(deliveries).toHaveLength(1);
    return deliveries[0]?.payload;
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
}

const KEYS = [{ privateKey: encodeBase64Url(DEVICE_PUSH) }];

/** What the app makes of a payload: the record it opens on, else why not. */
function openedOn(payload: unknown, pinned: ReturnType<typeof pairWith>[]) {
  const opened = openNotificationResult(payload, pinned, KEYS);
  if (!opened.ok) {
    return opened.reason;
  }
  return {
    record: opened.computer.id,
    sessionId: opened.message.sessionId,
    requestId: opened.message.ask?.requestId,
  };
}

const landed = (record: string) => ({ record, sessionId: "S", requestId: "r1" });

describe("a daemon-built push opens on the app that paired with it", () => {
  test("a project record", async () => {
    const mac = identityOf(9, "Gabriel's Mac");
    const record = pairWith(mac, true);
    expect(openedOn(await daemonPush(mac), [record])).toEqual(landed(record.id));
  });

  test("a legacy record (the bare computer id, no project)", async () => {
    const mac = identityOf(9, "Gabriel's Mac");
    const record = pairWith(mac, false);
    expect(record.id).toBe(deviceIdOf(mac.publicKey));
    expect(openedOn(await daemonPush(mac), [record])).toEqual(landed(record.id));
  });

  test("two computers with the same name: each push opens on its own", async () => {
    const first = identityOf(9, "mac");
    const second = identityOf(11, "mac");
    const records = [pairWith(first, true), pairWith(second, true)];
    expect(openedOn(await daemonPush(first), records)).toEqual(landed(records[0]?.id ?? ""));
    expect(openedOn(await daemonPush(second), records)).toEqual(landed(records[1]?.id ?? ""));
  });

  test("a computer renamed after pairing still opens", async () => {
    const mac = identityOf(9, "old name");
    const record = pairWith(mac, true);
    expect(openedOn(await daemonPush(mac, "new name"), [record])).toEqual(landed(record.id));
  });
});
