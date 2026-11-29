/**
 * docs/fix/mobile-push-tap-lands-on-computers.md fix round 1: every project of a
 * computer shares ONE identity key, so the seal authenticates the computer, not
 * the record. The plaintext's `cwd` picks the record.
 */
import { describe, expect, test } from "bun:test";
import { PushMessageSchema, encodeBase64Url, fitPushMessage } from "@tentacle/protocol";
import type { PushMessage } from "@tentacle/protocol";
import { publicKeyOf, sealPush } from "@tentacle/transport/push";
import { projectRecordId } from "../src/computer-store.ts";
import {
  decideAction,
  openNotificationResult,
  withRecordProjects,
} from "../src/notification-action.ts";

const NOW = 1_800_000_000_000;
const computerSk = new Uint8Array(32).fill(7);
const phoneSk = new Uint8Array(32).fill(9);
const computerKey = encodeBase64Url(publicKeyOf(computerSk));
const pushKeys = [{ privateKey: encodeBase64Url(phoneSk) }];

const record = (cwd: string) => ({ id: projectRecordId("c1", cwd), computerKey, cwd });
const A = record("/home/me/a");
const B = record("/home/me/b");
const LEGACY = { id: "c1", computerKey };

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
    options: [{ optionId: "reject_once", name: "Deny", kind: "reject_once" }],
  },
  ...over,
});

const envelope = (msg: PushMessage): object => {
  const sealed = sealPush(
    new TextEncoder().encode(JSON.stringify(msg)),
    computerSk,
    publicKeyOf(phoneSk),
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
    const unnamed = [A, B].map(({ id }) => ({ id, computerKey }));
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
