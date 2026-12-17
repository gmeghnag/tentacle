import { describe, expect, test } from "bun:test";
/**
 * The `/apps` panel's pure half (docs/feat/session-apps-publish.md D10/D12):
 * rows, keys, the status words, the quit warning. A state this build does not
 * know is never shown as up.
 */
import { info, warning } from "@tentacle/core";
import type { AppRow } from "@tentacle/protocol";
import {
  appConfirmText,
  appRepublishNotice,
  appStateOf,
  appStopNotice,
  appSyncNotice,
  appsKey,
  appsMove,
  appsPress,
  appsQuitText,
  appsStatusLabel,
  appsView,
  liveAppCount,
} from "../src/apps-view.ts";
import { quitCommandStep, quitConfirmText } from "../src/commands.ts";
import { choicesFor as buildPermissionChoices } from "./support-ask-menu.ts";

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

describe("appsView", () => {
  test("two rows per app: state and title, then URL and reason", () => {
    const view = appsView([row(1), row(2, { state: "down", reason: "publish again" })], 1, 80, 20);
    expect(view.title).toBe("Apps (2)");
    expect(view.rows.map((r) => r.text)).toEqual([
      "  up · Page 1",
      "    https://app1.apps.example.so/",
      "▸ down · Page 2",
      "    https://app2.apps.example.so/ — publish again",
    ]);
    expect(view.hint).toContain("s stop");
  });

  test("an unknown state is `unknown`, never `up`; rows never exceed the width", () => {
    expect(appStateOf("weird")).toBe("unknown");
    const view = appsView([row(1, { state: "weird", title: "x".repeat(200) })], 0, 40, 20);
    expect(view.rows[0]?.text.startsWith("▸ unknown · ")).toBe(true);
    for (const line of view.rows) expect(line.text.length).toBeLessThanOrEqual(40);
  });

  test("not reported and none are different claims", () => {
    expect(appsView(undefined, 0, 80, 20).rows[0]?.text).toContain("not reported");
    expect(appsView([], 0, 80, 20).rows[0]?.text).toContain("No published apps");
  });

  test("a long list is windowed by whole apps", () => {
    const view = appsView(
      Array.from({ length: 9 }, (_, i) => row(i)),
      8,
      80,
      6,
    );
    expect(view.rows).toHaveLength(6);
    expect(view.start).toBe(6);
    expect(view.hint).toContain("7–9 of 9");
  });

  test("keys and moves", () => {
    expect(appsKey("s", {})).toBe("stop");
    expect(appsKey("x", {})).toBe("none");
    expect(appsKey("", { escape: true })).toBe("close");
    expect(appsKey("r", {})).toBe("republish");
    // While asked, `y` is the only yes: anything else cancels, esc included.
    expect(appsKey("y", {}, true)).toBe("yes");
    for (const [input, key] of [
      ["n", {}],
      ["r", {}],
      ["s", {}],
      ["", { escape: true }],
      ["", { downArrow: true }],
    ] as const) {
      expect(appsKey(input, key, true)).toBe("cancel");
    }
    expect(appsMove(0, "up", 3)).toBe(2);
    expect(appsMove(2, "down", 3)).toBe(0);
    expect(appsMove(5, "down", 0)).toBe(0);
  });
});

describe("an offline app: Republish or Remove, one confirmation each", () => {
  const off = row(1, { state: "offline", reason: "the session's process stopped" });

  test("the state is a word; the hint offers what the row under the cursor takes", () => {
    const view = appsView([off, row(2)], 0, 100, 20);
    expect(view.rows[0]?.text).toContain("offline · Page 1");
    expect(view.hint).toContain("r republish");
    expect(view.hint).toContain("s remove");
    const live = appsView([off, row(2)], 1, 100, 20);
    expect(live.hint).toContain("s stop");
    expect(live.hint).not.toContain("republish");
  });

  test("republish and remove ask first; a live app's stop goes at once", () => {
    expect(appsPress(off, "republish")).toEqual({
      kind: "ask",
      confirm: { app: "app1", action: "republish" },
    });
    expect(appsPress(off, "stop")).toEqual({
      kind: "ask",
      confirm: { app: "app1", action: "remove" },
    });
    expect(appsPress(row(2), "stop")).toEqual({ kind: "unpublish", app: "app2" });
    expect(appsPress(row(2), "republish")).toMatchObject({ kind: "notice" });
    expect(appsPress(row(2, { state: "removed" }), "republish")).toMatchObject({
      kind: "notice",
    });
  });

  test("the question names the app and the address; the panel shows it", () => {
    expect(appConfirmText(off, "republish")).toBe(
      'Republish "Page 1" at https://app1.apps.example.so/?',
    );
    expect(appConfirmText(off, "remove")).toBe(
      'Remove "Page 1"? Its address stops working for good.',
    );
    const view = appsView([off], 0, 100, 20, { app: "app1", action: "republish" });
    expect(view.rows.at(-1)).toMatchObject({
      kind: "note",
      text: expect.stringContaining('Republish "Page 1"'),
    });
    expect(view.hint).toBe("y yes · any other key cancels");
    // A question about a row that left is no question.
    expect(appsView([row(2)], 0, 100, 20, { app: "app1", action: "remove" }).hint).toContain(
      "s stop",
    );
  });

  test("the republish notice says what happened", () => {
    expect(appRepublishNotice("a", { ok: true, row: off })).toEqual(info(`Republished ${off.url}`));
    expect(appRepublishNotice("a", { ok: false, reason: "gone" })).toEqual(
      warning("Couldn't republish it", "gone"),
    );
  });

  test("the status line counts offline apps apart from broken ones", () => {
    expect(appsStatusLabel([off])).toBe("1 app offline");
    expect(appsStatusLabel([off, row(2, { state: "offline" })])).toBe("2 apps offline");
    expect(appsStatusLabel([off, row(2, { state: "down" }), row(3)])).toBe(
      "app down · 1 app offline",
    );
    expect(liveAppCount([off])).toBe(0);
  });
});

describe("a synced app", () => {
  const synced = row(1, { sync: true });

  test("says so, and `u` stops syncing it", () => {
    const view = appsView([synced, row(2)], 0, 100, 20);
    expect(view.rows[0]?.text).toContain("up · synced · Page 1");
    expect(view.hint).toContain("u stop syncing");
    expect(appsView([synced, row(2)], 1, 100, 20).hint).not.toContain("u stop");
    expect(appsKey("u", {})).toBe("unsync");
    expect(appsPress(synced, "unsync")).toEqual({ kind: "unsync", app: "app1" });
    expect(appsPress(row(2), "unsync")).toMatchObject({ kind: "notice" });
    expect(appSyncNotice("a", { ok: true })).toEqual(info("a is no longer kept updated"));
    expect(appSyncNotice("a", { ok: false, reason: "gone" })).toEqual(
      warning("a is still kept updated", "gone"),
    );
  });

  test("the first publish ask offers «keep updated», never first (`a` picks it, OD4)", () => {
    const options = buildPermissionChoices({
      kind: "app_publish",
      tool: "app_publish",
      level: "ask",
      title: "Publish?",
      input: {},
      appSync: true,
    });
    expect(options.map((o) => [o.label, o.response])).toEqual([
      ["Allow once", { allowed: true, scope: "once" }],
      ["Allow & keep updated", { allowed: true, scope: "once", choice: "sync" }],
      ["Deny", { allowed: false }],
    ]);
  });
});

describe("the status line and the stop notice", () => {
  test("`1 app`, `2 apps`, `app down`", () => {
    expect(appsStatusLabel(undefined)).toBeNull();
    expect(appsStatusLabel([])).toBeNull();
    expect(appsStatusLabel([row(1)])).toBe("1 app");
    expect(appsStatusLabel([row(1), row(2, { state: "renewing" })])).toBe("2 apps");
    expect(appsStatusLabel([row(1), row(2, { state: "down" })])).toBe("app down");
    expect(appsStatusLabel([row(1, { state: "removed" }), row(2, { state: "weird" })])).toBe(
      "2 apps down",
    );
  });

  test("the stop notice says what happened", () => {
    expect(appStopNotice("a", { ok: true })).toEqual(info("Stopped a"));
    expect(appStopNotice("a", { ok: false, reason: "no app" })).toEqual(
      warning("Couldn't stop it", "no app"),
    );
  });
});

describe("quitting with live apps", () => {
  const base = {
    running: false,
    exitPending: false,
    foreign: false,
    detaches: false,
    endsSession: false,
    others: 0,
    agents: 0,
    confirmed: false,
  };

  test("only a quit that ends the session asks", () => {
    expect(liveAppCount([row(1), row(2, { state: "down" })])).toBe(1);
    expect(quitCommandStep({ ...base, apps: 1 })).toBe("confirm");
    expect(quitCommandStep({ ...base, apps: 1, confirmed: true })).toBe("exit");
    expect(quitCommandStep({ ...base, apps: 1, detaches: true })).toBe("exit");
    expect(quitCommandStep({ ...base, apps: 0 })).toBe("exit");
  });

  test("the warning, alone and beside other losses, stays one row", () => {
    expect(appsQuitText(0)).toBeNull();
    expect(quitConfirmText({ others: 0, agents: 0, names: [], apps: 1 })).toBe(
      "quitting takes 1 live app offline (Republish: /apps) — quit? (y/N)",
    );
    const jobs = quitConfirmText({ others: 0, agents: 0, names: [], jobs: 1, apps: 2 });
    expect(jobs).toContain("1 background shell job");
    expect(jobs).toContain("2 apps go offline");
    const long = quitConfirmText({
      others: 2,
      agents: 4,
      names: ["sa-1", "sa-2", "sa-3", "sa-4"],
      jobs: 3,
      apps: 2,
    });
    expect(long).toContain("2 live apps offline");
    expect(long.endsWith("(y/N)")).toBe(true);
    expect(long.length).toBeLessThanOrEqual(78);
  });
});

test("a publish ask offers «Publish once» or «No», never «always»", () => {
  const options = buildPermissionChoices({
    kind: "app_publish",
    tool: "app_publish",
    level: "ask",
    title: "Publish?",
    input: {},
    suggestion: { prefix: "x" },
  });
  expect(options.map((o) => o.label)).toEqual(["Allow once", "Deny"]);
  expect(options.some((o) => o.response.scope === "session")).toBe(false);
});

test("a pod's request to take a page offline asks «Stop once» or «No»", () => {
  const options = buildPermissionChoices({
    kind: "app_publish",
    tool: "app_unpublish",
    level: "ask",
    title: "Take the public page https://a.example/ offline?",
    input: { op: "unpublish", app: "a" },
  });
  expect(options.map((o) => o.label)).toEqual(["Allow once", "Deny"]);
  expect(options[0]?.response).toEqual({ allowed: true, scope: "once" });
});
