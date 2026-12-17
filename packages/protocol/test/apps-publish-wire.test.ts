/**
 * The session-apps wire (docs/feat/session-apps-publish.md D7): the display
 * update `apps`, the snapshot field, `session/app_unpublish`.
 */
import { describe, expect, test } from "bun:test";
import * as P from "../src/index.ts";

const ROW = {
  app: "abcdefghijklmnop",
  url: "https://abcdefghijklmnop.apps.tntcl.dev/",
  artifactId: "demo",
  version: 1,
  title: "Demo",
  state: "up",
  since: 1,
  publishedAt: 1,
};

describe("apps wire", () => {
  test("the `apps` update parses, an unknown state string included", () => {
    const parsed = P.SessionUpdateSchema.parse({
      type: "apps",
      apps: [ROW, { ...ROW, state: "hibernating", reason: "a newer daemon's word" }],
    });
    expect(parsed.type).toBe("apps");
    if (parsed.type === "apps") {
      expect(parsed.apps.map((r) => r.state)).toEqual(["up", "hibernating"]);
      expect(parsed.apps[1]?.reason).toBe("a newer daemon's word");
    }
    expect(P.SessionUpdateSchema.safeParse({ type: "apps", apps: [] }).success).toBe(true);
    expect(P.SessionUpdateSchema.safeParse({ type: "apps", apps: [{ app: "x" }] }).success).toBe(
      false,
    );
  });

  test("`apps` is a display update, known and never blocking", () => {
    expect(P.UPDATE_CLASS.apps).toBe("display");
    expect(P.KNOWN_UPDATE_TYPES).toContain("apps");
    expect(P.BLOCKING_UPDATE_TYPES.has("apps")).toBe(false);
  });

  test("the snapshot carries `apps` (absent = not reported)", () => {
    const base = { messages: [] };
    expect(P.SnapshotResultSchema.parse(base).apps).toBeUndefined();
    expect(P.SnapshotResultSchema.parse({ ...base, apps: [ROW] }).apps).toEqual([ROW]);
  });

  test("session/app_unpublish is registered with its params and result", () => {
    expect(P.Method.AppUnpublish).toBe("session/app_unpublish");
    const entry = P.RequestSchemas[P.Method.AppUnpublish];
    expect(entry.params.safeParse({ sessionId: "s", app: ROW.app }).success).toBe(true);
    expect(entry.params.safeParse({ sessionId: "s" }).success).toBe(false);
    expect(entry.params.safeParse({ sessionId: "s", app: "x".repeat(65) }).success).toBe(false);
    expect(entry.result.parse({ ok: false, reason: "no such app" })).toEqual({
      ok: false,
      reason: "no such app",
    });
  });

  test("one size cap for both ends: 10 MiB", () => {
    expect(P.APPS_MAX_APP_BYTES_DEFAULT).toBe(10 * 1024 * 1024);
  });

  test("session/apps_offline is registered with its params and result", () => {
    expect(String(P.Method.AppsOffline)).toBe("session/apps_offline");
    const entry = P.RequestSchemas[P.Method.AppsOffline];
    expect(entry.params.safeParse({ sessionId: "s" }).success).toBe(true);
    expect(entry.params.safeParse({}).success).toBe(false);
    expect(entry.result.parse({})).toEqual({});
  });

  test("an app record: the shared rules, `sync` optional, unknown fields dropped", () => {
    const record = {
      app: ROW.app,
      url: `https://${ROW.app}.apps.example.so/`,
      artifactId: "page",
      version: 1,
      sha256: "ab".repeat(32),
      title: "Demo",
      publishedAt: 5,
    };
    expect(P.AppRecordSchema.parse({ ...record, sync: true, extra: 1 })).toEqual({
      ...record,
      sync: true,
    });
    for (const bad of [
      { ...record, app: "nope" },
      { ...record, url: "https://evil.example/" },
      { ...record, artifactId: "No Spaces" },
      { ...record, version: 0 },
      { ...record, sha256: "x" },
      { ...record, publishedAt: -1 },
      { ...record, sync: "yes" },
    ]) {
      expect(P.AppRecordSchema.safeParse(bad).success).toBe(false);
    }
  });

  test("the `apps` log entry is known and NOT critical", () => {
    expect((P.LOG_ENTRY_CRITICAL as Record<string, boolean>).apps).toBe(false);
    const entry = { type: "apps", seq: 1, id: "i/1", ts: 0, apps: [] };
    expect(P.KnownLogEntrySchema.safeParse(entry).success).toBe(true);
    expect(P.KnownLogEntrySchema.safeParse({ ...entry, critical: true }).success).toBe(false);
    expect(P.KnownLogEntrySchema.safeParse({ ...entry, apps: [{}] }).success).toBe(false);
  });

  test("session/open takes the records of a resumed worker session", () => {
    const base = { sessionId: "s", create: true };
    expect(P.OpenParamsSchema.parse({ ...base, apps: [] })).toMatchObject({ apps: [] });
    expect(P.OpenParamsSchema.safeParse({ ...base, apps: [{}] }).success).toBe(false);
  });

  test("session/app_republish is registered with its params and result", () => {
    expect(String(P.Method.AppRepublish)).toBe("session/app_republish");
    const entry = P.RequestSchemas[P.Method.AppRepublish];
    expect(entry.params.safeParse({ sessionId: "s", app: ROW.app }).success).toBe(true);
    expect(entry.params.safeParse({ sessionId: "s" }).success).toBe(false);
    expect(entry.result.parse({ ok: true, row: ROW })).toEqual({ ok: true, row: ROW });
    expect(entry.result.parse({ ok: false, reason: "gone" })).toEqual({
      ok: false,
      reason: "gone",
    });
  });

  test("keep-updated: the option, the row's flag, and a method that can only stop", () => {
    // The option's id is private to its tool now (generic-ask D2: core's
    // `APP_SYNC_OPTION`), never a protocol constant.
    expect("APP_SYNC_OPTION" in P).toBe(false);
    expect(P.AppRowSchema.parse({ ...ROW, sync: true }).sync).toBe(true);
    const entry = P.RequestSchemas[P.Method.AppSync];
    expect(String(P.Method.AppSync)).toBe("session/app_sync");
    expect(entry.params.safeParse({ sessionId: "s", app: ROW.app, sync: false }).success).toBe(
      true,
    );
    expect(entry.params.safeParse({ sessionId: "s", app: ROW.app, sync: true }).success).toBe(
      false,
    );
  });

  test("one exit bound for both ends: the client outwaits the daemon", () => {
    expect(P.APPS_CLOSE_WAIT_MS).toBe(3000);
    expect(P.APPS_EXIT_WAIT_MS).toBe(P.APPS_CLOSE_WAIT_MS + 500);
  });
});
