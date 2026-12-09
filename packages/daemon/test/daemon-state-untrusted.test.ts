/**
 * The sidecar's v7 `untrusted` field (docs/feat/web-grant-core.md §5): written
 * only with a mark, round-trips through the real parser, and an older version
 * that carries it is refused (never half-loaded).
 */
import { describe, expect, test } from "bun:test";
import {
  DAEMON_STATE_VERSION_APPS,
  DAEMON_STATE_VERSION_NO_MEDIA,
  DAEMON_STATE_VERSION_UNTRUSTED,
  encodeSidecar,
  parseSidecar,
  sidecarOf,
} from "../src/daemon-state-file.ts";
import type { DaemonSessionRecord, UntrustedMark } from "../src/persisted-session.ts";

function record(over: { untrusted?: UntrustedMark; apps?: unknown[] } = {}): DaemonSessionRecord {
  return {
    id: "s1",
    cwd: "/p",
    model: "m",
    createdAt: 1,
    updatedAt: 2,
    title: "t",
    messages: [],
    lastActiveAt: 3,
    turns: [],
    enqueueIds: [],
    returned: [],
    logged: [],
    logHead: { seq: 1, id: "inc/1" },
    paired: true,
    loadNotes: [],
    units: [],
    ...over,
  } as unknown as DaemonSessionRecord;
}

const APP = {
  id: "a1",
  slug: "demo",
  port: 3000,
  url: "https://example.invalid/demo",
  publishedAt: 1,
  renewAt: 2,
};

describe("sidecar v7: untrusted", () => {
  test("no mark → no field, version unchanged (v1)", () => {
    const side = sidecarOf(record());
    expect(side.untrusted).toBeUndefined();
    expect(side.schemaVersion).toBe(DAEMON_STATE_VERSION_NO_MEDIA);
    // An empty mark is no mark.
    const empty = sidecarOf(record({ untrusted: { turns: [], chain: false } }));
    expect(empty.untrusted).toBeUndefined();
    expect(empty.schemaVersion).toBe(DAEMON_STATE_VERSION_NO_MEDIA);
  });

  test("a mark → v7, and it round-trips through the real parser", () => {
    const side = sidecarOf(record({ untrusted: { turns: ["T1"], chain: true } }));
    expect(side.schemaVersion).toBe(DAEMON_STATE_VERSION_UNTRUSTED);
    expect(DAEMON_STATE_VERSION_UNTRUSTED).toBe(7);
    const parsed = parseSidecar(encodeSidecar(side), "s1");
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.value.untrusted).toEqual({ turns: ["T1"], chain: true });
    // The chain alone is a mark too.
    expect(sidecarOf(record({ untrusted: { turns: [], chain: true } })).schemaVersion).toBe(7);
  });

  test("an older version carrying `untrusted` is refused; a malformed one too", () => {
    const side = { ...sidecarOf(record({ untrusted: { turns: ["T1"], chain: true } })) };
    const v5 = parseSidecar(
      encodeSidecar({ ...side, schemaVersion: DAEMON_STATE_VERSION_APPS }),
      "s1",
    );
    expect(v5.ok).toBe(false);
    if (!v5.ok) expect(v5.reason).toContain('"untrusted"');
    const bad = parseSidecar(
      encodeSidecar({
        ...side,
        untrusted: { turns: [1], chain: true } as unknown as UntrustedMark,
      }),
      "s1",
    );
    expect(bad.ok).toBe(false);
    const extra = parseSidecar(
      encodeSidecar({
        ...side,
        untrusted: { turns: [], chain: true, x: 1 } as unknown as UntrustedMark,
      }),
      "s1",
    );
    expect(extra.ok).toBe(false);
  });

  test("v7 may carry v5 content (apps): the version gate admits it, the content is then validated", () => {
    const side = sidecarOf(record({ untrusted: { turns: ["T1"], chain: false }, apps: [APP] }));
    expect(side.schemaVersion).toBe(DAEMON_STATE_VERSION_UNTRUSTED);
    // `APP` is not a valid record: v7 reaches the CONTENT check ("malformed"),
    // where v1 is refused at the version gate ("it must be 5").
    const v7 = parseSidecar(encodeSidecar(side), "s1");
    expect(v7.ok ? "ok" : v7.reason).toBe('"apps" is malformed');
    const { untrusted: _u, ...rest } = side;
    const v1 = parseSidecar(
      encodeSidecar({ ...rest, schemaVersion: DAEMON_STATE_VERSION_NO_MEDIA }),
      "s1",
    );
    expect(v1.ok ? "ok" : v1.reason).toContain("it must be 5");
  });
});
