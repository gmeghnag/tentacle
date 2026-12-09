/** `withProjectDaemon` (docs/feat/devices-web-grants.md T5). */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChannelError } from "@tentacle/client";
import {
  type DaemonRecord,
  DeviceAuthority,
  SessionHost,
  WebGrantStore,
  startWsServer,
} from "@tentacle/daemon";
import { createChannelPair } from "@tentacle/transport";
import { DAEMON_TOKEN_REFUSAL } from "../src/serve-pick.ts";
import { listProjectWebGrants, withProjectDaemon } from "../src/web-grants-admin.ts";
import { CONFIG, GRANT_C, NOW, RECORD, fakeDaemon } from "./support/web-grant-daemon.ts";

describe("the default dial", () => {
  test("a real WebSocket daemon with the device route answers the list", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "web-grants-admin-"));
    const authority = new DeviceAuthority({
      project: { key: "proj-0123456789ab", cwd: CONFIG.cwd },
      configDir,
      webGrants: new WebGrantStore(),
    });
    const server = startWsServer({
      host: "127.0.0.1",
      port: 0,
      sessionHost: new SessionHost({
        defaultCwd: CONFIG.cwd,
        createAgent: () => {
          throw new Error("unused");
        },
      }),
      devices: { authority },
    });
    try {
      const answer = await listProjectWebGrants(CONFIG, () => NOW, {
        records: () => [{ ...RECORD, port: server.port } as DaemonRecord],
        alive: () => true,
      });
      expect(answer).toEqual({ kind: "ok", rows: [] });
    } finally {
      server.stop();
      authority.stop();
      rmSync(configDir, { recursive: true, force: true });
    }
  });
});

describe("a daemon that never answers", () => {
  /** The call's outcome, or "pending" if it has not settled within 1 s. */
  const settled = async <T>(work: Promise<T>): Promise<T | "pending"> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pending = new Promise<"pending">((resolve) => {
      timer = setTimeout(() => resolve("pending"), 1_000);
    });
    return Promise.race([work, pending]).finally(() => clearTimeout(timer));
  };
  const REFUSED = {
    kind: "refused",
    text: "the daemon could not be read: no answer within 0.05s",
  } as const;
  /** A dialled channel nobody serves; `closed` counts the client's hang-ups. */
  const silentChannel = () => {
    const state = { closed: 0 };
    const [, channel] = createChannelPair();
    const close = channel.close.bind(channel);
    channel.close = () => {
      state.closed += 1;
      return close();
    };
    return { state, channel };
  };

  test("no answer to initialize → one line, and the client is closed", async () => {
    const silent = silentChannel();
    const out = await settled(
      withProjectDaemon(CONFIG, async () => 1, {
        ...fakeDaemon().deps,
        dial: () => async () => silent.channel,
        timeoutMs: 50,
      }),
    );
    expect(out).toEqual(REFUSED);
    expect(silent.state.closed).toBeGreaterThan(0);
  });

  test("the bound covers fn too, and the client is closed", async () => {
    const d = fakeDaemon();
    const out = await settled(
      withProjectDaemon(CONFIG, () => new Promise<never>(() => {}), {
        ...d.deps,
        timeoutMs: 50,
      }),
    );
    expect(out).toEqual(REFUSED);
    expect(d.state.closed).toBeGreaterThan(0);
  });

  test("a dial that opens too late is hung up, and fn never runs", async () => {
    const silent = silentChannel();
    const dialled = Promise.withResolvers<typeof silent.channel>();
    const ran: string[] = [];
    const out = await settled(
      withProjectDaemon(
        CONFIG,
        async () => {
          ran.push("fn");
        },
        { ...fakeDaemon().deps, dial: () => () => dialled.promise, timeoutMs: 50 },
      ),
    );
    expect(out).toEqual(REFUSED);
    dialled.resolve(silent.channel);
    await new Promise((resolve) => setImmediate(resolve));
    expect(silent.state.closed).toBeGreaterThan(0);
    expect(ran).toEqual([]);
  });
});

describe("withProjectDaemon", () => {
  test("no record, or a dead one → none, and nothing is dialled", async () => {
    const d = fakeDaemon();
    const ran: string[] = [];
    const run = async () => {
      ran.push("fn");
    };
    expect(await withProjectDaemon(CONFIG, run, { ...d.deps, records: () => [] })).toEqual({
      kind: "none",
    });
    expect(await withProjectDaemon(CONFIG, run, { ...d.deps, alive: () => false })).toEqual({
      kind: "none",
    });
    expect(d.state.dials).toBe(0);
    expect(ran).toEqual([]);
  });

  test("a daemon it must not dial → the pick's own line", async () => {
    const d = fakeDaemon();
    const out = await withProjectDaemon(CONFIG, async () => 1, {
      ...d.deps,
      records: () => [{ ...RECORD, host: "192.0.2.1" } as DaemonRecord],
    });
    expect(out).toEqual({ kind: "refused", text: DAEMON_TOKEN_REFUSAL });
    expect(d.state.dials).toBe(0);
  });

  test("ok: initialized, fn's value comes back, the client is closed", async () => {
    const d = fakeDaemon();
    const out = await withProjectDaemon(
      CONFIG,
      async (client) => (await client.webGrants()).grants.map((g) => g.grantId),
      d.deps,
    );
    expect(out).toEqual({ kind: "ok", value: [GRANT_C] });
    expect(d.state.closed).toBeGreaterThan(0);
  });

  test("a throw inside fn → one line, and the client is still closed", async () => {
    const d = fakeDaemon();
    const out = await withProjectDaemon(
      CONFIG,
      async () => {
        throw new Error("link dropped");
      },
      d.deps,
    );
    expect(out).toEqual({
      kind: "refused",
      text: "the daemon could not be read: link dropped",
    });
    expect(d.state.closed).toBeGreaterThan(0);
    expect(d.state.dials).toBe(1);
  });

  test("a failed dial is one line, tried once; a 401 is the token refusal", async () => {
    let dials = 0;
    const failing = (error: Error) => ({
      ...fakeDaemon().deps,
      dial: () => async () => {
        dials += 1;
        throw error;
      },
    });
    expect(await withProjectDaemon(CONFIG, async () => 1, failing(new Error("refused")))).toEqual({
      kind: "refused",
      text: "the daemon could not be read: refused",
    });
    expect(dials).toBe(1);
    expect(
      await withProjectDaemon(
        CONFIG,
        async () => 1,
        failing(new ChannelError("unauthorized", "401")),
      ),
    ).toEqual({ kind: "refused", text: DAEMON_TOKEN_REFUSAL });
  });
});
