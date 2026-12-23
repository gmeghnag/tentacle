/**
 * docs/feat/decision-guard.md R4.1: the `serve` sidecar (P1) writes state
 * version 10 ONLY when the switch is `guarded`. An `off` or `on` session stays
 * byte-identical to what `main` writes (an older binary still loads it), and a
 * `"guarded"` value in a file of version ≤ 9 is refused, never downgraded.
 *
 * The golden strings are `main`'s own encoder output (b5a531750), produced by
 * `.tentacle/tmp/decision-guard/golden/gen.ts` beside this build's encoder: no diff.
 */
import { describe, expect, test } from "bun:test";
import {
  DAEMON_STATE_VERSION_GUARDED,
  DAEMON_STATE_VERSION_QUEUED_MEDIA,
  encodeSidecar,
  parseSidecar,
  parseStateFile,
  sidecarOf,
} from "../src/daemon-state-file.ts";
import type { DaemonSessionRecord } from "../src/persisted-session.ts";
import { DOMAIN, appId } from "./support/apps.ts";

const GOLDEN = {
  "sidecar plain off":
    '{"format":"tentacle-daemon-state","schemaVersion":1,"id":"s","logHead":{"seq":2,"id":"i/2"},"k":0,"tail":[{"role":"user","content":"hi"}],"lastActiveAt":1,"updatedAt":1,"title":"t","turns":[],"enqueueIds":[],"returned":[]}\n',
  "sidecar plain on":
    '{"format":"tentacle-daemon-state","schemaVersion":1,"id":"s","logHead":{"seq":2,"id":"i/2"},"k":0,"tail":[{"role":"user","content":"hi"}],"lastActiveAt":1,"updatedAt":1,"title":"t","turns":[],"enqueueIds":[],"returned":[],"autoAccept":true}\n',
  "sidecar schedules on":
    '{"format":"tentacle-daemon-state","schemaVersion":3,"id":"s","logHead":{"seq":2,"id":"i/2"},"k":0,"tail":[{"role":"user","content":"hi"}],"lastActiveAt":1,"updatedAt":1,"title":"t","turns":[],"enqueueIds":[],"returned":[],"autoAccept":true,"schedules":[{"id":"sc-1","kind":"every","spec":"every 10m","prompt":"p","nextAt":5,"createdAt":1}]}\n',
  "sidecar untrusted on":
    '{"format":"tentacle-daemon-state","schemaVersion":7,"id":"s","logHead":{"seq":2,"id":"i/2"},"k":0,"tail":[{"role":"user","content":"hi"}],"lastActiveAt":1,"updatedAt":1,"title":"t","turns":[],"enqueueIds":[],"returned":[],"autoAccept":true,"untrusted":{"turns":["T1"],"chain":false}}\n',
} as const;

const job = {
  id: "sc-1",
  kind: "every",
  spec: "every 10m",
  prompt: "p",
  nextAt: 5,
  createdAt: 1,
};

function record(extra: Record<string, unknown>): DaemonSessionRecord {
  return {
    id: "s",
    cwd: "/w",
    model: "m",
    logged: [],
    messages: [{ role: "user", content: "hi" }],
    logHead: { seq: 2, id: "i/2" },
    lastActiveAt: 1,
    updatedAt: 1,
    title: "t",
    turns: [],
    enqueueIds: [],
    returned: [],
    ...extra,
  } as unknown as DaemonSessionRecord;
}

const encode = (extra: Record<string, unknown>): string => encodeSidecar(sidecarOf(record(extra)));

describe("P1: the sidecar's switch", () => {
  test("off and on encode byte-identical to main (golden)", () => {
    expect(encode({})).toBe(GOLDEN["sidecar plain off"]);
    expect(encode({ autoAccept: "on" })).toBe(GOLDEN["sidecar plain on"]);
    expect(encode({ autoAccept: "on", schedules: [job] })).toBe(GOLDEN["sidecar schedules on"]);
    expect(encode({ autoAccept: "on", untrusted: { turns: ["T1"], chain: false } })).toBe(
      GOLDEN["sidecar untrusted on"],
    );
  });

  test("guarded is v10, above every other rung, and reads back guarded", () => {
    // Mutation: drop the `guarded` branch of `sidecarOf`'s version choice → v1/3/5/7
    // (red), a file an older build would load.
    const cases: Record<string, unknown>[] = [
      {},
      {
        schedules: [
          {
            ...job,
            intervalMs: 600_000,
            prompt: "check CI",
            expiresAt: 9,
            fires: 0,
            failures: 0,
            createdBy: "",
          },
        ],
      },
      {
        apps: [
          {
            app: appId(0),
            url: `https://${appId(0)}.${DOMAIN}/`,
            artifactId: "page",
            version: 1,
            sha256: "ab".repeat(32),
            title: "Demo",
            publishedAt: 1,
          },
        ],
      },
      { untrusted: { turns: ["T1"], chain: true } },
    ];
    for (const extra of cases) {
      const text = encode({ ...extra, autoAccept: "guarded" });
      const raw = JSON.parse(text) as { schemaVersion: number; autoAccept: unknown };
      expect(raw.schemaVersion).toBe(DAEMON_STATE_VERSION_GUARDED);
      expect(raw.autoAccept).toBe("guarded");
      const back = parseSidecar(text, "s");
      if (!back.ok) throw new Error(back.reason);
      expect(back.value.autoAccept).toBe("guarded");
    }
    expect(DAEMON_STATE_VERSION_GUARDED).toBeGreaterThan(DAEMON_STATE_VERSION_QUEUED_MEDIA);
  });

  test("a `guarded` value in a v9-or-lower file is refused; a v10 file without it is too", () => {
    const text = encode({ autoAccept: "guarded" });
    const raw = JSON.parse(text) as Record<string, unknown>;
    for (const v of [1, 2, 3, 7, 8, 9]) {
      const older = JSON.stringify({ ...raw, schemaVersion: v });
      expect(parseSidecar(older, "s").ok).toBe(false);
      expect(parseStateFile(older, "s").ok).toBe(false);
    }
    const onAt10 = JSON.stringify({ ...raw, autoAccept: true });
    expect(parseSidecar(onAt10, "s").ok).toBe(false);
    const noneAt10 = JSON.stringify({ ...raw, autoAccept: undefined });
    expect(parseSidecar(noneAt10, "s").ok).toBe(false);
    // Any other value is malformed, never read as a mode.
    expect(parseSidecar(JSON.stringify({ ...raw, autoAccept: "on" }), "s").ok).toBe(false);
  });
});
