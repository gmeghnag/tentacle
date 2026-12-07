/**
 * docs/fix/mobile-push-permission-never-asked.md, orchestrator addendum 1–2:
 * every push step is logged, and a native call that never settles becomes a
 * logged failure with a row phase — never a silent `unknown`. A fake timer
 * fires the bound, so nothing sleeps.
 */
import { describe, expect, test } from "bun:test";
import { encodeBase64Url } from "@tentacle/protocol";
import { createAppLog, entriesToText } from "../src/app-log.ts";
import { type PushClient, type PushPlatform, createPushManager } from "../src/push-manager.ts";
import type { PushFacts, PushPermission } from "../src/push-registration.ts";
import {
  PUSH_CALL_TIMEOUT_MS,
  PUSH_REQUEST_TIMEOUT_MS,
  type PushTimer,
} from "../src/push-trace.ts";

const TOKEN = "a".repeat(64);
const KEY = "k".repeat(43);
const PSK = encodeBase64Url(new Uint8Array(32).fill(21));
const FACTS: PushFacts = { token: TOKEN, env: "production", key: KEY, psk: PSK };
/** The paired computer's record: a registration needs its pinned key. */
const RECORD = {
  ...{ id: "c1", name: "c1", computerKey: "c".repeat(43), addresses: [] },
  ...{ deviceName: "iPhone", pairedAt: 1, deviceKey: "d".repeat(43) },
};

const never = <T>(): Promise<T> => new Promise<T>(() => {});

/** Timers that fire only when told to. */
function fakeTimer() {
  const pending = new Map<number, { run: () => void; ms: number }>();
  let next = 0;
  const timer: PushTimer = {
    set: (run, ms) => {
      next += 1;
      pending.set(next, { run, ms });
      return next;
    },
    clear: (handle) => {
      pending.delete(handle as number);
    },
  };
  return {
    timer,
    bounds: () => [...pending.values()].map((entry) => entry.ms),
    fire: () => {
      for (const [handle, entry] of [...pending]) {
        pending.delete(handle);
        entry.run();
      }
    },
  };
}

function setup(over: Partial<PushPlatform>) {
  const log = createAppLog({ now: () => 0, capacity: 500 });
  const clock = fakeTimer();
  const manager = createPushManager({
    store: { get: async () => RECORD, setPush: async () => {} },
    toggle: { read: async () => ({ enabled: true, writable: true }), write: async () => {} },
    log: (level, fields) => {
      log.log(level, "push", fields);
    },
    timer: clock.timer,
    platform: {
      permission: async () => "granted" as PushPermission,
      request: async () => "granted" as PushPermission,
      asked: async () => false,
      markAsked: async () => {},
      explain: async () => true,
      facts: async () => FACTS,
      ...over,
    },
  });
  return { manager, clock, text: () => entriesToText(log.entries()) };
}

const client: PushClient = {
  pushRegister: async () => ({ push: "on", graceSeconds: 30 }),
  pushUnregister: async () => {},
};

/** Fire every bound as it is armed until `work` settles; throws rather than hang. */
async function drain(work: Promise<unknown>, clock: ReturnType<typeof fakeTimer>): Promise<void> {
  let done = false;
  void work.then(() => {
    done = true;
  });
  for (let i = 0; i < 200 && !done; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    clock.fire();
  }
  if (!done) {
    throw new Error("the push step never settled");
  }
}

describe("a native push call that never settles", () => {
  for (const [name, over] of [
    ["permission", { permission: () => never<PushPermission>() }],
    ["facts (env / token)", { facts: () => never<PushFacts>() }],
  ] as const) {
    test(`${name}: the sync ends, the row says \`failed\`, the log says where`, async () => {
      const { manager, clock, text } = setup(over);
      await drain(
        manager.sync("c1", () => client),
        clock,
      );
      expect(manager.stateOf("c1")?.phase).toBe("failed");
      expect(text()).toContain(`step=${name.split(" ")[0]}`);
      expect(text()).toContain("error=PushTimeout");
      // And the row shows it, whatever permission the app last read.
      for (const permission of ["undetermined", "granted"] as const) {
        const row = manager.viewForAll([{ id: "c1", name: "Mac" }], permission);
        expect(row.detail).toContain("Could not turn on notifications");
      }
    });
  }

  test("request: bounded too (generously: a person is answering), and the sync still finishes", async () => {
    const { manager, clock, text } = setup({
      permission: async () => "undetermined",
      request: () => never<PushPermission>(),
    });
    const synced = manager.sync("c1", () => client);
    for (let i = 0; i < 200 && !clock.bounds().includes(PUSH_REQUEST_TIMEOUT_MS); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(clock.bounds()).toEqual([PUSH_REQUEST_TIMEOUT_MS]);
    expect(PUSH_REQUEST_TIMEOUT_MS).toBeGreaterThan(PUSH_CALL_TIMEOUT_MS);
    await drain(synced, clock);
    expect(text()).toContain("step=request");
    expect(text()).toContain("error=PushTimeout");
  });

  test("the next sync after a timeout is not stuck behind it", async () => {
    let calls = 0;
    const { manager, clock } = setup({
      facts: () => {
        calls += 1;
        return calls === 1 ? never<PushFacts>() : Promise.resolve(FACTS);
      },
    });
    await drain(
      manager.sync("c1", () => client),
      clock,
    );
    await drain(
      manager.sync("c1", () => client),
      clock,
    );
    expect(manager.stateOf("c1")?.phase).toBe("on");
  });
});

describe("every push step is in the exported log", () => {
  test("reason, permission, asked, explain, request, facts, register — and never the token", async () => {
    let permission: PushPermission = "undetermined";
    const { manager, text } = setup({
      permission: async () => permission,
      request: async () => {
        permission = "granted";
        return permission;
      },
    });
    await manager.sync("c1", () => client, "link-open");
    const lines = text();
    for (const expected of [
      "step=sync reason=link-open",
      "step=permission",
      "value=undetermined",
      "step=asked",
      "step=explain",
      "go=true",
      "step=request",
      "step=facts",
      "hasToken=true",
      "step=register-sent",
      "status=on",
      "ms=",
    ]) {
      expect(lines).toContain(expected);
    }
    expect(lines).not.toContain(TOKEN);
    expect(lines).not.toContain(KEY);
    expect(lines).not.toContain(PSK);
    // docs/fix/mobile-log-token-field.md: no line may read like a leaked query
    // (`token=…`) — flow 21's canary and a person reading the exported log both
    // take it as one, even when the value is only a yes/no.
    expect(lines).not.toMatch(/\btoken=/i);
  });
});

describe("log field names (docs/fix/mobile-log-token-field.md)", () => {
  // push-expo.ts runs only on a device; its `describe` is pinned by source text,
  // as the other expo-effectful modules are.
  test("no push step logs a field named `token` (it reads as a leaked `token=…`)", async () => {
    for (const file of ["../src/push-expo.ts", "../src/push-trace.ts"]) {
      const source = await Bun.file(new URL(file, import.meta.url)).text();
      expect(source).not.toMatch(/describe:[^\n]*\{\s*token\s*:/);
    }
  });
});
