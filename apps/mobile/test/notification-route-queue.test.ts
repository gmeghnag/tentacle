/**
 * docs/fix/mobile-push-tap-open.md Design 2: a tap that arrives before the
 * navigator is ready (a cold start from a banner) is PARKED and replayed once.
 * docs/fix/mobile-push-tap-lands-on-computers.md Design 3: it also waits for the
 * app lock's cover to be gone — never navigate under it.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRouteQueue } from "../src/notification-route-queue.ts";

const SESSION = { computerId: "c1", sessionId: "s1", title: "t", archived: false };

const READY = { navigator: true, covered: false };
const NO_NAV = { navigator: false, covered: false };
const LOCKED = { navigator: true, covered: true };
const NO_NAV_LOCKED = { navigator: false, covered: true };

function setup(): { sent: unknown[]; q: ReturnType<typeof createRouteQueue<unknown>> } {
  const sent: unknown[] = [];
  return { sent, q: createRouteQueue<unknown>((r) => sent.push(r)) };
}

describe("createRouteQueue", () => {
  test("a route before the navigator is not lost: replayed once at ready", () => {
    const { sent, q } = setup();
    expect(q.route(SESSION, NO_NAV)).toBe("parked-nav");
    expect(sent).toEqual([]);
    expect(q.flush(READY)).toBe(true);
    expect(q.flush(READY)).toBe(false);
    expect(sent).toEqual([SESSION]);
  });
  test("the 'computers' route is parked too", () => {
    const { sent, q } = setup();
    q.route("computers", NO_NAV);
    q.flush(READY);
    expect(sent).toEqual(["computers"]);
  });
  test("two parks before ready: the last wins, one navigation", () => {
    const { sent, q } = setup();
    q.route("computers", NO_NAV);
    q.route(SESSION, LOCKED);
    q.flush(READY);
    expect(sent).toEqual([SESSION]);
  });
  test("flush while the navigator is not up keeps it parked", () => {
    const { sent, q } = setup();
    q.route(SESSION, NO_NAV);
    expect(q.flush(NO_NAV)).toBe(false);
    expect(sent).toEqual([]);
    q.flush(READY);
    expect(sent).toEqual([SESSION]);
  });
  test("a route when ready goes straight through, and drops an older parked one", () => {
    const { sent, q } = setup();
    q.route("computers", NO_NAV);
    expect(q.route(SESSION, READY)).toBe("sent");
    expect(sent).toEqual([SESSION]);
    q.flush(READY);
    expect(sent).toEqual([SESSION]);
  });
});

describe("createRouteQueue: never under the lock's cover", () => {
  test("a ready navigator under the cover parks; the uncover sends once", () => {
    const { sent, q } = setup();
    // Mutation: drop `covered` from the gate → sent under the cover → red.
    const outcome = q.route(SESSION, LOCKED);
    expect(sent).toEqual([]);
    expect(outcome).toBe("parked-lock");
    q.flush(READY);
    q.flush(READY);
    expect(sent).toEqual([SESSION]);
  });
  test("navigator first, unlock later: one send", () => {
    const { sent, q } = setup();
    q.route(SESSION, NO_NAV_LOCKED);
    q.flush(LOCKED);
    expect(sent).toEqual([]);
    q.flush(READY);
    q.flush(READY);
    expect(sent).toEqual([SESSION]);
  });
  test("unlock first, navigator later: one send", () => {
    const { sent, q } = setup();
    q.route(SESSION, NO_NAV_LOCKED);
    q.flush(NO_NAV);
    expect(sent).toEqual([]);
    q.flush(READY);
    q.flush(READY);
    expect(sent).toEqual([SESSION]);
  });
  test("re-covered before the deferred flush: still parked", () => {
    const { sent, q } = setup();
    q.route(SESSION, LOCKED);
    // The flush re-reads the gate when it runs, and finds the cover back.
    q.flush(LOCKED);
    expect(sent).toEqual([]);
    q.flush(READY);
    expect(sent).toEqual([SESSION]);
  });
  test("two taps under the cover: the last wins", () => {
    const { sent, q } = setup();
    q.route("computers", LOCKED);
    q.route(SESSION, LOCKED);
    q.flush(READY);
    expect(sent).toEqual([SESSION]);
  });
});

describe("App wiring", () => {
  const app = readFileSync(join(import.meta.dir, "..", "App.tsx"), "utf8");
  test("navigate goes through the queue and onReady flushes it", () => {
    expect(app).toContain("createRouteQueue");
    expect(app).toContain("routeQueue.route(");
    expect(app).toContain("routeQueue.flush(routeGate())");
    expect(app).toContain("onReady={onNavigatorReady}");
  });
  test("the gate is the navigator AND the lock's cover", () => {
    expect(app).toContain("navigator: navigationRef.isReady()");
    expect(app).toContain('covered: lock.current?.view().cover === "lock"');
  });
  test("the uncover flushes, one frame later", () => {
    expect(app).toMatch(
      /lockInstance\.subscribe\(\(view\) => \{\s*if \(view\.cover !== "none"[^}]*\}\s*frame = requestAnimationFrame\(\(\) => \{\s*frame = undefined;\s*flushRoute\(\);/,
    );
    expect(app).toMatch(/onNavigatorReady = useCallback\(\(\) => \{[^}]*flushRoute\(\);/);
  });
  test("an unopened landing says so, after it navigates", () => {
    expect(app).toContain("unopenedNotice(");
    expect(app).toContain("Alert.alert(notice.title, notice.message)");
  });
  test("the unopened reason is queued with its route, and read where it lands", () => {
    expect(app).toContain("routeQueue.route({ route, ...options }, routeGate())");
    expect(app).toContain("const { route, unopened } = landing as NotificationLanding;");
    expect(app).toContain("if (unopened !== undefined) {");
  });
  test("the paired computers carry their record's project", () => {
    expect(app).toMatch(
      /computers: async \(\) =>\s*withRecordProjects\(\s*\(await material\(\)\)\.peers,\s*await KEYCHAIN_STORE\.list\(\)/,
    );
  });
});
