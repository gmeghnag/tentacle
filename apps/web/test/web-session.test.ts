/**
 * docs/feat/web-app-chat.md Tests §4 — the boundary contract, over a REAL
 * `Connection` with a `web` principal on a `serve`-shaped host where a phone
 * holds session `S`: attach + send + ask + enqueue + cancel succeed, and the
 * page sends ZERO `session/resolve_permission`, `session/answer_question` or
 * `session/reclaim` frames and gets zero `Unauthorized` across the run —
 * including an ask the phone answers and a returned row of mine.
 * Mutations: the requester resolves `{allowed:true}` → `resolve_permission`
 * is sent → red; the page forwards reclaims → `session/reclaim` → red.
 */
import { describe, expect, test } from "bun:test";
import { DomainErrorCode } from "@tentacle/protocol";
import { until } from "../../../packages/client/test/support/fakes.ts";
import type { EndedWhy } from "../src/page.ts";
import { type WebSession, startWebSession } from "../src/web-session.ts";
import { call, done, newSpy, phoneOn, serveHost, text, webDialer } from "./support/daemon.ts";

const FORBIDDEN = ["session/resolve_permission", "session/answer_question", "session/reclaim"];

function lastAssistant(web: WebSession): string {
  const rows = web.view().transcript.rows.filter((r) => r.kind === "assistant");
  const row = rows[rows.length - 1];
  return row?.kind === "assistant" ? row.text : "";
}

describe("the page over a real web-principal Connection", () => {
  test("attach, send, ask on the phone, queue, stop, returned row: nothing forbidden leaves the page", async () => {
    const { host, runs } = serveHost([
      [text("hello"), done], // turn 1
      [call("c1"), done], // turn 2: asks
      [text("end"), done], // turn 2 after the tool
      [call("c2"), done], // turn 3: asks, then stopped
    ]);
    const phone = phoneOn(host);
    const spy = newSpy();
    const ended: EndedWhy[] = [];
    const web = await startWebSession({
      channelFactory: webDialer(() => host, spy),
      sessionId: "S",
      version: "0",
      onEnded: (why) => ended.push(why),
    });
    expect(web).not.toBeNull();
    if (web === null) return;

    // Turn 1: plain text.
    web.send("hi");
    await until(() => lastAssistant(web) === "hello" && web.view().transcript.turn === null);

    // Turn 2: an ask — shown as «waiting on the phone», answered by the PHONE.
    web.send("tool please");
    await until(() => phone.asks().length === 1);
    await until(
      () => spy.sent.includes("session/resolve_permission") || web.view().asks.length === 1,
    );
    expect(spy.sent.filter((m) => FORBIDDEN.includes(m))).toEqual([]);
    expect(runs).toEqual([]);
    web.queue("steer this");
    await until(() => spy.sent.includes("session/enqueue"));
    phone.hosted.resolvePermission(phone.asks()[0]?.requestId ?? "", "allow_once");
    await until(() => web.view().asks.length === 0); // `permission_resolved` withdrew the row
    await until(() => web.view().transcript.turn === null);
    expect(runs).toEqual(["askme"]);

    // Turn 3: an ask, a queued row of mine, then Stop → my row comes back.
    web.send("again");
    await until(() => web.view().asks.length === 1);
    web.queue("bring me back");
    await until(() => web.view().compose.pending.some((b) => b.text === "bring me back"));
    await until(() => spy.sent.filter((m) => m === "session/enqueue").length === 2);
    web.stop();
    await until(() => web.view().transcript.turn === null);
    await until(() => web.view().giveBack.text === "bring me back");
    await until(() => web.view().asks.length === 0);

    expect(spy.sent).toContain("session/cancel");
    expect(spy.sent.filter((m) => FORBIDDEN.includes(m))).toEqual([]);
    expect(spy.errors.filter((c) => c === DomainErrorCode.Unauthorized)).toEqual([]);
    expect(ended).toEqual([]);
    web.close();
  });

  test("Edit on my pending row withdraws it INTO the field; Cancel withdraws it and gives nothing back", async () => {
    const { host } = serveHost([
      [call("c1"), done], // the turn holds on an ask while rows are queued
      [text("end"), done],
    ]);
    const phone = phoneOn(host);
    const spy = newSpy();
    const web = await startWebSession({
      channelFactory: webDialer(() => host, spy),
      sessionId: "S",
      version: "0",
      onEnded: () => {},
    });
    if (web === null) throw new Error("did not open");
    web.send("tool please");
    await until(() => web.view().asks.length === 1);
    const pendingId = (t: string): string =>
      web.view().compose.pending.find((b) => b.text === t)?.id ?? "";

    web.queue("fix the tests");
    await until(() => spy.sent.filter((m) => m === "session/enqueue").length === 1);
    await until(() => pendingId("fix the tests") !== "");
    const before = web.view().giveBack.seq;
    await web.act("edit", pendingId("fix the tests"));
    expect(spy.sent).toContain("session/unqueue");
    expect(web.view().compose.pending.map((b) => b.text)).toEqual([]);
    expect(web.view().giveBack).toEqual({ seq: before + 1, text: "fix the tests" });

    web.queue("drop me");
    await until(() => spy.sent.filter((m) => m === "session/enqueue").length === 2);
    await until(() => pendingId("drop me") !== "");
    await web.act("cancel", pendingId("drop me"));
    expect(spy.sent.filter((m) => m === "session/unqueue").length).toBe(2);
    expect(web.view().compose.pending.map((b) => b.text)).toEqual([]);
    expect(web.view().giveBack.seq).toBe(before + 1); // Cancel gives nothing back

    phone.hosted.resolvePermission(phone.asks()[0]?.requestId ?? "", "allow_once");
    await until(() => web.view().transcript.turn === null);
    web.close();
  });

  test("the view carries the sub-agent rows the daemon reports (S5b sidebar); still nothing forbidden", async () => {
    const { host } = serveHost([
      [call("c1"), done],
      [text("end"), done],
    ]);
    const phone = phoneOn(host);
    const spy = newSpy();
    const web = await startWebSession({
      channelFactory: webDialer(() => host, spy),
      sessionId: "S",
      version: "0",
      onEnded: () => {},
    });
    if (web === null) throw new Error("did not open");
    expect(web.view().subagents).toEqual([]);
    const row = {
      id: "sa-1",
      callId: "c0",
      agentType: "explore",
      description: "map the repo",
      state: "running",
      toolUses: 3,
      tokens: 10,
      startedAt: 1,
      tail: [],
      name: "mapper",
    };
    // The daemon's own `subagents` update (what `publishSubagents` emits), through the real wire.
    const daemonSide = phone.hosted as unknown as { emit(u: unknown): void };
    daemonSide.emit({ type: "subagents", agents: [row] });
    await until(() => web.view().subagents.length === 1);
    expect(web.view().subagents[0]).toMatchObject({ id: "sa-1", name: "mapper", toolUses: 3 });
    // An ask while sub-agents exist: its origin is main and it names the asker.
    web.send("tool please");
    await until(() => web.view().asks.length === 1);
    expect(web.view().asks[0]).toMatchObject({ origin: "main", asker: "Asked by: main agent" });
    daemonSide.emit({ type: "subagents", agents: [] });
    await until(() => web.view().subagents.length === 0);
    phone.hosted.resolvePermission(phone.asks()[0]?.requestId ?? "", "allow_once");
    await until(() => web.view().transcript.turn === null);
    expect(spy.sent.filter((m) => FORBIDDEN.includes(m))).toEqual([]);
    expect(spy.errors.filter((c) => c === DomainErrorCode.Unauthorized)).toEqual([]);
    web.close();
  });

  test("an attach the daemon refuses (no such session) → ended{session-gone}, never a create", async () => {
    const { host } = serveHost([]);
    const spy = newSpy();
    const ended: EndedWhy[] = [];
    const web = await startWebSession({
      channelFactory: webDialer(() => host, spy),
      sessionId: "S",
      version: "0",
      onEnded: (why) => ended.push(why),
    });
    expect(web).toBeNull();
    expect(ended).toEqual(["session-gone"]);
    expect(host.get("S") !== undefined).toBe(false);
  });

  test("the daemon lost the session mid-link: the recreate is refused → ended{session-gone}; no browser history lands", async () => {
    const first = serveHost([[text("hello"), done]]);
    phoneOn(first.host);
    const second = serveHost([]); // the daemon after a restart: S is gone
    let current = first.host;
    const spy = newSpy();
    const ended: EndedWhy[] = [];
    const web = await startWebSession({
      channelFactory: webDialer(() => current, spy),
      sessionId: "S",
      version: "0",
      onEnded: (why) => ended.push(why),
    });
    if (web === null) throw new Error("did not open");
    web.send("hi");
    await until(() => lastAssistant(web) === "hello" && web.view().transcript.turn === null);
    current = second.host;
    spy.channels[0]?.close();
    await until(() => ended.length > 0, 5000);
    expect(ended).toEqual(["session-gone"]);
    expect(spy.errors).toContain(DomainErrorCode.Unauthorized); // the allowlist refused create/messages
    expect(second.host.get("S") !== undefined).toBe(false);
    web.close();
  });

  // docs/fix/web-blank-after-pair.md T1: `view` is React's `getSnapshot`
  // (Session.tsx), so it must return the SAME object until the store emits.
  // Mutations: no invalidation in `emit` → (b) red; invalidating after the
  // listeners run → (c) red.
  test("view() is one stable snapshot per notification, fresh inside the notification", async () => {
    const { host } = serveHost([[text("hello"), done]]);
    phoneOn(host);
    const web = await startWebSession({
      channelFactory: webDialer(() => host, newSpy()),
      sessionId: "S",
      version: "0",
      onEnded: () => {},
    });
    expect(web).not.toBeNull();
    if (web === null) return;

    // (a) Stable between store changes.
    const a = web.view();
    expect(web.view()).toBe(a);

    // (c, sync) `a` is cached; `send` emits synchronously. The listener's read
    // inside that FIRST notification must already be a new snapshot (React's
    // `handleStoreChange` compares exactly this), and it is the one kept.
    const seen: ReturnType<WebSession["view"]>[] = [];
    const off = web.subscribe(() => seen.push(web.view()));
    web.send("hi");
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0]).not.toBe(a);
    expect(web.view()).toBe(seen[seen.length - 1] ?? a);

    // (b) A change gives a new snapshot, itself stable.
    await until(() => lastAssistant(web) === "hello" && web.view().transcript.turn === null);
    expect(web.view()).not.toBe(a);
    expect(web.view()).toBe(web.view());

    // (c) The snapshot read inside the last notification is the finished turn.
    const last = seen[seen.length - 1];
    expect(last?.transcript.turn).toBeNull();
    const rows = last?.transcript.rows.filter((r) => r.kind === "assistant") ?? [];
    const lastRow = rows[rows.length - 1];
    expect(lastRow?.kind === "assistant" ? lastRow.text : "").toBe("hello");
    off();
    web.close();
  });
});
