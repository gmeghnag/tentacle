/**
 * docs/fix/mobile-push-tap-lands-on-computers.md fix round 1: every project of a
 * computer shares ONE identity key, so the seal authenticates the computer, not
 * the record. The plaintext's `cwd` picks the record.
 */
import { describe, expect, test } from "bun:test";
import {
  PushMessageSchema,
  decodeBase64Url,
  encodeBase64Url,
  fitPushMessage,
} from "@tentacle/protocol";
import type { PushMessage } from "@tentacle/protocol";
import { publicKeyOf, pushKeyId, sealPush } from "@tentacle/transport/push";
import { computerKeyOf, createComputerStore, projectRecordId } from "../src/computer-store.ts";
import {
  decideAction,
  openNotificationResult,
  withRecordProjects,
} from "../src/notification-action.ts";
import {
  directoryStore,
  readAnswerMaterial,
  rewritePushDirectory,
} from "../src/push-directory-expo.ts";
import { ensurePushPsk } from "../src/push-psk.ts";
import { TEST_COMPUTER_PQ_ID, TEST_PQ_KEY } from "./support/phone-pq.ts";

const NOW = 1_800_000_000_000;
const computerSk = new Uint8Array(32).fill(7);
const phoneSk = new Uint8Array(32).fill(9);
const computerKey = encodeBase64Url(publicKeyOf(computerSk));
const pushKeys = [{ privateKey: encodeBase64Url(phoneSk) }];
const pskBytes = new Uint8Array(32).fill(13);
const psk = encodeBase64Url(pskBytes);

const record = (cwd: string) => ({ id: projectRecordId("c1", cwd), computerKey, psk, cwd });
const A = record("/home/me/a");
const B = record("/home/me/b");
const LEGACY = { id: "c1", computerKey, psk };

const message = (over: Partial<PushMessage> = {}): PushMessage => ({
  v: 1,
  id: "0123456789abcdef0123456789abcdef",
  at: NOW,
  kind: "ask",
  computer: "c1",
  cwd: "/home/me/b",
  sessionId: "s1",
  title: "t",
  ask: {
    requestId: "req-1",
    tool: "shell",
    title: "Run",
    options: [{ optionId: "reject_once", name: "Deny", role: "deny", quick: true }],
  },
  ...over,
});

const envelope = (msg: PushMessage, recipient = publicKeyOf(phoneSk)): object => {
  const sealed = sealPush(
    new TextEncoder().encode(JSON.stringify(msg)),
    computerSk,
    { publicKey: recipient, psk: pskBytes },
    (n) => new Uint8Array(n).fill(3),
  );
  return {
    tp: {
      v: 1,
      k: sealed.keyId,
      e: encodeBase64Url(sealed.enc),
      c: encodeBase64Url(sealed.ciphertext),
    },
  };
};

const opened = (msg: PushMessage, computers: Parameters<typeof openNotificationResult>[1]) => {
  const result = openNotificationResult(envelope(msg), computers, pushKeys);
  return result.ok ? result.computer.id : result.reason;
};

describe("two project records of one computer", () => {
  test.each([
    ["A first", [A, B]],
    ["B first", [B, A]],
  ])("a push from B opens B's record (%s)", (_name, computers) => {
    expect(opened(message(), computers)).toBe(B.id);
  });

  test.each(["default", "tentacle.deny"])("%s goes to the record of the push's cwd", (actionId) => {
    const decision = decideAction({
      userInfo: envelope(message()),
      actionId,
      computers: [A, B],
      pushKeys,
      answered: { has: () => false, add: () => {} },
      now: NOW,
    });
    expect(
      decision.do === "open" && decision.route !== "computers"
        ? decision.route.computerId
        : decision.do === "deny" && decision.computerId,
    ).toBe(B.id);
  });

  test("the answered set is asked about the cwd's record", () => {
    const asked: string[] = [];
    decideAction({
      userInfo: envelope(message()),
      actionId: "tentacle.deny",
      computers: [A, B],
      pushKeys,
      answered: {
        has: (id) => {
          asked.push(id);
          return false;
        },
        add: () => {},
      },
      now: NOW,
    });
    expect(asked).toEqual([B.id]);
  });

  test("a project this phone did not pair opens no other project's record", () => {
    expect(opened(message(), [A])).toBe("unknown-project");
  });

  test("a legacy record (project unknown) is the fallback, never over a cwd match", () => {
    expect(opened(message(), [LEGACY])).toBe("c1");
    expect(opened(message(), [LEGACY, B])).toBe(B.id);
    expect(opened(message(), [A, LEGACY])).toBe("c1");
  });

  test("two records of unknown project are ambiguous: neither is guessed", () => {
    const unnamed = [A, B].map(({ id }) => ({ id, computerKey, psk }));
    expect(opened(message(), unnamed)).toBe("unknown-project");
  });

  test("a cwd the daemon clipped to fit still finds its one record", () => {
    const long = record(`/home/me/${"x".repeat(3000)}`);
    const fitted = fitPushMessage(message({ cwd: long.cwd }));
    const sent = PushMessageSchema.parse(JSON.parse(new TextDecoder().decode(fitted)));
    expect(sent.cwd.length).toBeLessThan(long.cwd.length);
    expect(opened(sent, [A, long])).toBe(long.id);
    const twin = record(`${long.cwd}-twin`);
    expect(opened(sent, [long, twin])).toBe("unknown-project");
  });
});

/** The app's own path: pair into the store, write the directory, join the two. */
describe("the directory's peers joined with the stored records", () => {
  const stored = async () => {
    const items = new Map<string, string>();
    const keychain = {
      get: async (key: string) => items.get(key) ?? null,
      set: async (key: string, value: string) => void items.set(key, value),
      delete: async (key: string) => void items.delete(key),
    };
    const store = createComputerStore({ kv: keychain, keychainAccessible: 1 });
    const broken = record("/home/me/broken");
    for (const { id, cwd } of [broken, A, B]) {
      const project = { cwd, label: cwd };
      await store.add(
        {
          ...{
            id,
            computerId: "c1",
            project,
            name: "mac",
            computerKey,
            computerPqId: TEST_COMPUTER_PQ_ID,
          },
          ...{ addresses: [], deviceName: "phone", pairedAt: NOW },
        },
        "device-key",
        TEST_PQ_KEY,
      );
    }
    const directory = directoryStore(keychain, 1);
    await rewritePushDirectory({
      store,
      directory,
      keys: keychain,
      keychainAccessible: 1,
      random: (length) => new Uint8Array(length).fill(5),
      now: NOW,
    });
    // The secret, saved the way a registration saves it.
    await ensurePushPsk(pushKeyId(publicKeyOf(computerSk)), {
      store: keychain,
      random: () => pskBytes,
      keychainAccessible: 1,
    });
    // The item goes unreadable AFTER the directory named it: still a peer.
    items.set(computerKeyOf(broken.id), "{not json");
    const material = await readAnswerMaterial(directory);
    return { broken, material, records: await store.list() };
  };

  test("each peer gets its own record's folder; a broken record gets none", async () => {
    const { broken, material, records } = await stored();
    expect(records.map((entry) => entry.state)).toEqual(["broken", "paired", "paired"]);
    // Reversed: the join is by id, never by position.
    expect(withRecordProjects(material.peers, [...records].reverse())).toEqual([
      { id: broken.id, computerKey, psk },
      { id: A.id, computerKey, psk, cwd: A.cwd },
      { id: B.id, computerKey, psk, cwd: B.cwd },
    ]);
  });

  test("a push from B, sealed to the directory's key, opens B's record", async () => {
    const { material, records } = await stored();
    const key = decodeBase64Url(material.pushKeys[0]?.privateKey ?? "");
    if (!key) {
      throw new Error("the directory holds no push key");
    }
    const result = openNotificationResult(
      envelope(message(), publicKeyOf(key)),
      withRecordProjects(material.peers, records),
      material.pushKeys,
    );
    expect(result.ok ? result.computer.id : result.reason).toBe(B.id);
  });
});
