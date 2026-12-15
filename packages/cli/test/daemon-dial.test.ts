import { describe, expect, test } from "bun:test";
import { ChannelError } from "@tentacle/client";
import { PermissionBroker as Broker, type PermissionBroker } from "@tentacle/core";
import { Connection, type DaemonRecord, SessionHost } from "@tentacle/daemon";
import { createChannelPair } from "@tentacle/transport";
import type { TentacleConfig } from "../src/config.ts";
import { type DaemonDialDeps, dialProjectDaemon } from "../src/daemon-dial.ts";
import { envRemoteToken } from "../src/flags.ts";
import { DAEMON_TOKEN_MISMATCH, DAEMON_TOKEN_REFUSAL } from "../src/serve-pick.ts";
import type { SessionSaver } from "../src/session-saver.ts";

/**
 * `daemon-dial.ts` is the ONE hop from "a frontend wants the project's daemon"
 * to a `LocalRuntime`: `/move daemon` and `tentacle acp` both take it
 * (acp-adapter-daemon step 4). The hop re-adds its own `not moved: ` word, so
 * ONLY these tests can see the reason a caller other than the hop receives —
 * which is the whole point of the extraction.
 *
 * The fixture carries just the fields the dial reads (`cwd`, `configDir`,
 * `model`); the daemon-side peers are seams, so nothing here spawns or dials.
 */
const config = {
  cwd: "/repo/project",
  configDir: "/cfg",
  model: "qwen3",
} as unknown as TentacleConfig;

function deps(over: Partial<DaemonDialDeps> = {}): {
  readonly deps: DaemonDialDeps;
  readonly statuses: string[];
  readonly notices: string[];
} {
  const statuses: string[] = [];
  const notices: string[] = [];
  return {
    statuses,
    notices,
    deps: {
      config,
      permissions: new Broker() as PermissionBroker,
      saver: {} as unknown as SessionSaver,
      relay: false,
      status: (line) => statuses.push(line),
      notify: (notice) => notices.push(notice.text),
      ...over,
    },
  };
}

describe("envRemoteToken (the ONE token rule connect, daemon and the hop share)", () => {
  test("the non-empty TENTACLE_REMOTE_TOKEN, else undefined", () => {
    expect(envRemoteToken({ TENTACLE_REMOTE_TOKEN: "t0ken" })).toBe("t0ken");
    expect(envRemoteToken({ TENTACLE_REMOTE_TOKEN: "" })).toBeUndefined();
    expect(envRemoteToken({})).toBeUndefined();
  });
});

describe("dialProjectDaemon", () => {
  test("unreadable daemon records: one reason, WITHOUT the hop's prefix", async () => {
    // The hop's own wording is `not moved: ` + this (session-hop-targets pins
    // that); a second frontend must not inherit it. Mutation: return the
    // prefixed notice here → red.
    const rig = deps({
      daemonRecords: async () => {
        throw new Error("permission denied");
      },
    });
    const result = await dialProjectDaemon(rig.deps);
    expect(result.kind === "failed" ? result.reason : "").toBe(
      "the daemon records could not be read (permission denied)",
    );
    expect(rig.statuses).toEqual(["moving to the daemon — finding it"]);
    expect(rig.notices).toEqual([]);
  });

  test("no daemon and no start seam: the refusal names the command, unprefixed", async () => {
    const rig = deps({ daemonRecords: async () => [] });
    const result = await dialProjectDaemon(rig.deps);
    expect(result.kind === "failed" ? result.reason : "").toBe(
      "no tentacle daemon runs for this folder — start one: tentacle daemon",
    );
    // No dial is attempted, so no phase line past the pick.
    expect(rig.statuses).toEqual(["moving to the daemon — finding it"]);
  });

  test("a failed start: ensureDaemon's own hop prefix is stripped once", async () => {
    // `serve-start.ts` bakes `not moved: ` into ITS failures (it serves the hop
    // first). The caller owns the prefix, so this must arrive stripped — the
    // hop then re-adds it byte-identically. Mutation: drop `reasonOf` → the
    // reason arrives prefixed and the hop prints `not moved: not moved: …`.
    const rig = deps({
      daemonRecords: async () => [],
      ensureDaemon: async () => ({
        kind: "failed",
        notice: "not moved: the daemon did not start (log: /cfg/daemon/project/daemon.log)",
      }),
      // The start's relay choice is the caller's (D2: acp starts `--no-relay`).
      dialDaemon: () => async () => {
        throw new Error("never dialled");
      },
    });
    const result = await dialProjectDaemon(rig.deps);
    expect(result.kind === "failed" ? result.reason : "").toBe(
      "the daemon did not start (log: /cfg/daemon/project/daemon.log)",
    );
    expect(rig.statuses).toEqual([
      "moving to the daemon — finding it",
      "moving to the daemon — starting it",
    ]);
  });

  test("the start is handed the caller's relay choice", async () => {
    const starts: Array<{
      readonly relay?: boolean;
      readonly status?: (line: string) => void;
    }> = [];
    const rig = deps({
      relay: false,
      daemonRecords: async () => [],
      ensureDaemon: async (input) => {
        starts.push(input);
        return {
          kind: "failed",
          notice: "not moved: refused for the test",
        };
      },
    });
    await dialProjectDaemon(rig.deps);
    expect(starts.map((s) => s.relay)).toEqual([false]);
    // OD4 reversed: the start's progress goes to the hop's ONE status row.
    // Mutation: `ensure({ config, relay })` (drop `status`) → red.
    expect(typeof starts[0]?.status).toBe("function");
  });

  test("a 401 with a token presented: the mismatch wording, never the token text", async () => {
    // OD2 reversed (docs/fix/remote-control-start.md D2): a daemon that wants a
    // DIFFERENT token is refused — never stripped, restarted or aligned — and the
    // refusal names the variable, never the secret. Mutation: interpolate the
    // token (or answer with the no-token wording) → red.
    const live: DaemonRecord = {
      pid: process.pid,
      host: "127.0.0.1",
      port: 4100,
      tls: false,
      cwd: config.cwd,
      startedAt: 1_000,
    };
    const rig = deps({
      token: "t0ken",
      daemonRecords: async () => [live],
      dialDaemon: () => async () => {
        throw new ChannelError("unauthorized", "the daemon answered 401 to the token t0ken");
      },
    });
    const result = await dialProjectDaemon(rig.deps);
    const reason = result.kind === "failed" ? result.reason : "";
    expect(reason).toBe(DAEMON_TOKEN_MISMATCH);
    expect(reason).not.toContain("t0ken");
    for (const line of [...rig.statuses, ...rig.notices]) {
      expect(line).not.toContain("t0ken");
    }
  });

  test("the hop presents the env token on the dial: the daemon now answers initialize", async () => {
    // OD2 reversed: `connect` presents this token through the same factory, so
    // the hop does too. A real in-memory daemon answers `initialize`; the dial
    // only hands its channel over when it was given the token. Mutation: dial
    // with no options (`daemon-dial.ts`'s old line) → a 401, `failed`.
    const live: DaemonRecord = {
      pid: process.pid,
      host: "127.0.0.1",
      port: 4100,
      tls: false,
      cwd: config.cwd,
      startedAt: 1_000,
    };
    const [daemonCh, clientCh] = createChannelPair();
    const connection = new Connection(
      daemonCh,
      new SessionHost({
        defaultCwd: config.cwd,
        createAgent: () => {
          throw new Error("no session is opened in this test");
        },
      }),
    );
    const presented: Array<string | undefined> = [];
    try {
      const rig = deps({
        token: "t0ken",
        daemonRecords: async () => [live],
        dialDaemon: (_url, options) => async () => {
          presented.push(options.token);
          if (options.token !== "t0ken") {
            throw new ChannelError("unauthorized", "the daemon answered 401");
          }
          return clientCh;
        },
      });
      const result = await dialProjectDaemon(rig.deps);
      expect(result.kind).toBe("built");
      expect(presented).toEqual(["t0ken"]);
    } finally {
      connection.close();
    }
  });

  test("no token dep: the environment's TENTACLE_REMOTE_TOKEN is presented", async () => {
    // The daemon child inherits this same variable (serve-start), so the two
    // cannot disagree. Mutation: `deps.token` alone (no env fallback) → red.
    const key = "TENTACLE_REMOTE_TOKEN";
    const previous = process.env[key];
    process.env[key] = "env-t0ken";
    const live: DaemonRecord = {
      pid: process.pid,
      host: "127.0.0.1",
      port: 4100,
      tls: false,
      cwd: config.cwd,
      startedAt: 1_000,
    };
    const presented: Array<string | undefined> = [];
    try {
      const rig = deps({
        daemonRecords: async () => [live],
        dialDaemon: (_url, options) => async () => {
          presented.push(options.token);
          throw new ChannelError("unauthorized", "the token reached the dial");
        },
      });
      await dialProjectDaemon(rig.deps);
      expect(presented).toEqual(["env-t0ken"]);
    } finally {
      if (previous === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = previous;
      }
    }
  });

  test("a 401 on the dial: the ONE token wording, unprefixed", async () => {
    // A live record (`process.pid` really is alive) at the project's folder, so
    // the pick is `found` and the dial is attempted.
    const live: DaemonRecord = {
      pid: process.pid,
      host: "127.0.0.1",
      port: 4100,
      tls: false,
      cwd: config.cwd,
      startedAt: 1_000,
    };
    const dialled: string[] = [];
    const rig = deps({
      daemonRecords: async () => [live],
      dialDaemon: (url) => {
        dialled.push(url);
        return async () => {
          throw new ChannelError("unauthorized", "the daemon answered 401 to the token");
        };
      },
    });
    const result = await dialProjectDaemon(rig.deps);
    expect(dialled).toEqual(["ws://127.0.0.1:4100"]);
    expect(result.kind === "failed" ? result.reason : "").toBe(DAEMON_TOKEN_REFUSAL);
    expect(rig.statuses).toEqual([
      "moving to the daemon — finding it",
      "moving to the daemon — dialling it",
    ]);
  });
});
