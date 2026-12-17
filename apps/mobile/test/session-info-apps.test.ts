/**
 * The phone's «Apps» section (docs/feat/session-apps-publish.md D10): the
 * view-model, Stop through the controller, and a publish sheet that offers no
 * «always». The pixels are the simulator sweep's.
 */
import { describe, expect, test } from "bun:test";
import type { PermissionRequest } from "@tentacle/core";
import type { AppRow, AppUnpublishResult } from "@tentacle/protocol";
import { type InfoApps, type InfoPort, createSessionInfo } from "../src/session-info-controller.ts";
import { type InfoFacts, appsSection, sessionInfoView } from "../src/session-info.ts";
import { offeredBy as sheetOptions, tapOn } from "./support/ask-view.ts";

const row = (i: number, over: Partial<AppRow> = {}): AppRow => ({
  app: `app${i}`,
  url: `https://app${i}.apps.example.so/`,
  artifactId: "page",
  version: 1,
  title: `Page ${i}`,
  state: "up",
  since: 1,
  publishedAt: 1,
  ...over,
});

const loading = { state: "loading" } as const;
const facts = (over: Partial<InfoFacts> = {}): InfoFacts => ({
  phase: "open",
  link: "up",
  title: "t",
  computerName: "Mac",
  daemon: undefined,
  mcp: loading,
  skills: loading,
  context: loading,
  entry: loading,
  autoAccept: false,
  capabilities: { phase: "unsupported", state: undefined, changedBy: {}, error: null },
  now: 1,
  ...over,
});

describe("appsSection", () => {
  test("no report (an older daemon, apps off): no section, never «none»", () => {
    expect(appsSection(facts())).toBeNull();
    expect(sessionInfoView(facts()).sections.map((s) => s.id)).not.toContain("apps");
  });

  test("rows: title, the state as a word, the address, Copy and Stop", () => {
    const view = sessionInfoView(
      facts({
        apps: {
          rows: [row(1), row(2, { state: "down", reason: "publish again" })],
          error: null,
        },
      }),
    );
    const section = view.sections.find((s) => s.id === "apps");
    expect(section?.title).toBe("Apps");
    expect(section?.phase).toBe("ready");
    expect(section?.rows.map((r) => r.subtitle)).toEqual([
      "up\nhttps://app1.apps.example.so/",
      "down — publish again\nhttps://app2.apps.example.so/",
    ]);
    expect(section?.rows[0]?.app).toMatchObject({
      url: "https://app1.apps.example.so/",
      stop: "app1",
    });
  });

  test("an unknown state is never `up`", () => {
    const section = appsSection(
      facts({ apps: { rows: [row(1, { state: "weird" })], error: null } }),
    );
    expect(section?.rows[0]?.subtitle?.startsWith("unknown")).toBe(true);
    expect(section?.rows[0]?.tone).toBe("offline");
  });

  test("an offline app: Republish in Stop's place, Remove, one confirmation each", () => {
    const off = row(1, { state: "offline", reason: "the process stopped" });
    const section = appsSection(facts({ apps: { rows: [off, row(2)], error: null } }));
    const [first, second] = section?.rows ?? [];
    expect(first?.subtitle?.startsWith("offline — the process stopped")).toBe(true);
    expect(first?.tone).toBe("offline");
    expect(first?.app?.stop).toBeUndefined();
    expect(first?.app?.republish).toMatchObject({
      app: "app1",
      label: 'Republish the app "Page 1"',
      confirm: {
        title: "Republish?",
        message: 'Republish "Page 1" at https://app1.apps.example.so/?',
        confirm: "Republish",
      },
    });
    expect(first?.app?.remove).toMatchObject({
      app: "app1",
      confirm: {
        message: 'Remove "Page 1"? Its address stops working for good.',
        confirm: "Remove",
      },
    });
    expect(second?.app?.stop).toBe("app2");
    expect(second?.app?.republish).toBeUndefined();
    expect(second?.app?.remove).toBeUndefined();
  });

  test("a synced app says so and offers «Stop syncing»", () => {
    const section = appsSection(
      facts({ apps: { rows: [row(1, { sync: true }), row(2)], error: null } }),
    );
    const [first, second] = section?.rows ?? [];
    expect(first?.subtitle?.startsWith("up · synced\n")).toBe(true);
    expect(first?.app).toMatchObject({
      stop: "app1",
      unsync: "app1",
      unsyncLabel: 'Stop syncing the app "Page 1"',
    });
    expect(second?.app?.unsync).toBeUndefined();
    const down = appsSection(
      facts({ link: "down", apps: { rows: [row(1, { sync: true })], error: null } }),
    );
    expect(down?.rows[0]?.app?.unsync).toBeUndefined();
  });

  test("offline app, link down: nothing can be sent", () => {
    const off = row(1, { state: "offline" });
    const section = appsSection(facts({ link: "down", apps: { rows: [off], error: null } }));
    expect(section?.rows[0]?.app?.republish).toBeUndefined();
    expect(section?.rows[0]?.app?.remove).toBeUndefined();
  });

  test("offline: Copy stays, Stop cannot be sent", () => {
    const section = appsSection(facts({ link: "down", apps: { rows: [row(1)], error: null } }));
    expect(section?.dim).toBe(true);
    expect(section?.rows[0]?.app?.url).toBe("https://app1.apps.example.so/");
    expect(section?.rows[0]?.app?.stop).toBeUndefined();
  });

  test("empty, not open, and a refused stop's reason", () => {
    expect(appsSection(facts({ apps: { rows: [], error: null } }))?.phase).toBe("empty");
    expect(appsSection(facts({ phase: "failed", apps: { rows: [], error: null } }))?.phase).toBe(
      "not-open",
    );
    expect(appsSection(facts({ apps: { rows: [row(1)], error: "no app" } }))?.footer).toBe(
      "no app",
    );
  });
});

describe("the controller", () => {
  function rig(answer: AppUnpublishResult = { ok: true }) {
    const stopped: string[] = [];
    let listener: ((rows: readonly AppRow[] | undefined) => void) | null = null;
    const apps: InfoApps = {
      current: () => [row(1)],
      onChange: (next) => {
        listener = next;
        return () => {
          listener = null;
        };
      },
      stop: async (app) => {
        stopped.push(app);
        return answer;
      },
      stopSync: async (app) => {
        stopped.push(`unsync ${app}`);
        return answer;
      },
      republish: async (app) => {
        stopped.push(`republish ${app}`);
        return answer;
      },
    };
    const never = new Promise<never>(() => {});
    const port: InfoPort = {
      daemon: () => undefined,
      now: () => 1,
      computerName: () => "Mac",
      title: () => "t",
      phase: () => "open",
      sessionId: "s",
      mcpStatus: () => never,
      sessionList: () => never,
      session: () => ({ skills: () => never, context: () => never, apps }),
    };
    const info = createSessionInfo(port);
    void info.open();
    const section = () => info.state().view.sections.find((s) => s.id === "apps");
    return {
      info,
      stopped,
      section,
      report: (rows: readonly AppRow[]) => listener?.(rows),
      following: () => listener !== null,
    };
  }

  test("Stop calls the session; the row leaves only on the daemon's list", async () => {
    const r = rig();
    expect(r.section()?.rows).toHaveLength(1);
    await r.info.stopApp("app1");
    expect(r.stopped).toEqual(["app1"]);
    expect(r.section()?.rows).toHaveLength(1);
    r.report([]);
    expect(r.section()?.phase).toBe("empty");
    r.info.close();
    expect(r.following()).toBe(false);
  });

  test("Republish calls the session; a refusal shows its reason under the rows", async () => {
    const ok = rig();
    await ok.info.republishApp("app1");
    expect(ok.stopped).toEqual(["republish app1"]);
    expect(ok.section()?.footer).toBeUndefined();
    ok.info.close();
    const refused = rig({ ok: false, reason: "the address is gone" });
    await refused.info.republishApp("app1");
    expect(refused.section()?.footer).toBe("the address is gone");
    refused.info.close();
  });

  test("Stop syncing calls the session; a refusal shows why", async () => {
    const r = rig({ ok: false, reason: "no app" });
    await r.info.stopAppSync("app1");
    expect(r.stopped).toEqual(["unsync app1"]);
    expect(r.section()?.footer).toBe("no app");
    r.info.close();
  });

  test("a refusal keeps the row and shows why", async () => {
    const r = rig({ ok: false, reason: "no app" });
    await r.info.stopApp("app1");
    expect(r.section()?.footer).toBe("no app");
    expect(r.section()?.rows).toHaveLength(1);
    r.info.close();
  });
});

test("a first publish also offers «Allow & keep updated», after the one-shot", async () => {
  const ask: PermissionRequest = {
    kind: "app_publish",
    tool: "app_publish",
    level: "ask",
    title: "Publish?",
    input: {},
    appSync: true,
  };
  expect(sheetOptions(ask).map((o) => [o.optionId, o.label])).toEqual([
    ["allow_once", "Allow once"],
    ["app_sync", "Allow & keep updated"],
    ["reject_once", "Deny"],
  ]);
  expect(await tapOn(ask, "app_sync")).toEqual({
    allowed: true,
    scope: "once",
    optionId: "app_sync",
  });
});

test("a publish sheet offers «Allow once» or «Deny», never «always»", () => {
  const ask: PermissionRequest = {
    kind: "app_publish",
    tool: "app_publish",
    level: "ask",
    title: "Publish?",
    input: {},
    suggestion: { prefix: "x" },
  };
  expect(sheetOptions(ask).map((o) => [o.optionId, o.label])).toEqual([
    ["allow_once", "Allow once"],
    ["reject_once", "Deny"],
  ]);
});

// docs/feat/container-apps-devices.md OD2: the same shape for a preview.
test("a preview sheet offers «Allow once» or «Deny», never «always»", () => {
  const ask: PermissionRequest = {
    kind: "container_preview",
    tool: "container_preview",
    level: "ask",
    title: "Show container web port 80/tcp on your paired devices?",
    input: {},
    suggestion: { prefix: "x" },
  };
  expect(sheetOptions(ask).map((o) => [o.optionId, o.label])).toEqual([
    ["allow_once", "Allow once"],
    ["reject_once", "Deny"],
  ]);
});
