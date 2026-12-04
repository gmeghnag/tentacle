/**
 * Keeping a published app current (docs/fix/apps-down-on-exit.md S4): `present`
 * of a new version asks, or — only where the owner chose «keep updated» and
 * nothing looks secret — updates the same address without asking. The ask is the
 * SAME `app_publish` ask, on the session's one broker.
 */
import { describe, expect, test } from "bun:test";
import {
  type AppsLink,
  type PermissionRequest,
  type PermissionResponse,
  type PreparedPublish,
  type ToolContext,
  autoApproves,
} from "@tentacle/core";
import type { AppRow, ArtifactMeta } from "@tentacle/protocol";
import { appPublishAsk, createAppPublishTool, followingPresent } from "../src/app-publish.ts";
import { presentTool } from "../src/present.ts";

const URL_ = "https://abcdefghijklmnop.apps.example.so/";
const meta: ArtifactMeta = {
  artifactId: "demo",
  version: 2,
  sha256: "0123456789abcdef".repeat(4),
  size: 20,
  mimeType: "text/html",
  kind: "html",
  title: "Demo page",
  callId: "c0",
  createdAt: 1,
};
const ROW: AppRow = {
  app: "abcdefghijklmnop",
  url: URL_,
  artifactId: "demo",
  version: 2,
  title: "Demo page",
  state: "up",
  since: 1,
  publishedAt: 1,
};
const update: PreparedPublish = {
  ok: true,
  kind: "update",
  app: ROW.app,
  url: URL_,
  domain: "apps.example.so",
  meta,
  bytes: new Uint8Array([1]),
  findings: [],
};
const create: PreparedPublish = { ...update, kind: "create", app: undefined, url: undefined };
const secret = { rule: "github-token", line: 3 };

type Next = Awaited<ReturnType<AppsLink["onNewVersion"]>>;

function link(next: Next) {
  const calls: string[] = [];
  const apps: AppsLink = {
    prepare: async () => create,
    publish: async (prepared, options) => {
      calls.push(`publish ${prepared.kind}${options?.sync ? " sync" : ""}`);
      return { ok: true, row: ROW };
    },
    unpublish: async () => ({ ok: true }),
    list: () => [ROW],
    onNewVersion: async (presented) => {
      calls.push(`new ${presented.artifactId} v${presented.version}`);
      return next;
    },
  };
  return { apps, calls };
}

function broker(answer: PermissionResponse) {
  const seen: PermissionRequest[] = [];
  return {
    seen,
    ask: async (req: PermissionRequest) => {
      seen.push(req);
      return answer;
    },
  };
}

const ctx = {
  toolCallId: "call-1",
  signal: new AbortController().signal,
  artifacts: { present: async () => meta },
} as unknown as ToolContext;

async function present(next: Next, answer: PermissionResponse = { allowed: true }) {
  const l = link(next);
  const b = broker(answer);
  const tool = followingPresent(presentTool, { link: () => l.apps, ask: b.ask });
  const result = await tool.execute(
    { title: "Demo page", content: "<p>2</p>", kind: "html", id: "demo" } as never,
    ctx,
  );
  return { ...l, ...b, result };
}

describe("present of a new version", () => {
  test("keep updated, nothing secret: updated at the same address, no ask", async () => {
    const r = await present({ ok: true, prepared: update, sync: true });
    expect(r.seen).toEqual([]);
    expect(r.calls).toEqual(["new demo v2", "publish update"]);
    expect(r.result.isError).toBeUndefined();
    expect(r.result.content).toContain("Presented");
    expect(r.result.content).toEndWith(`updated app ${URL_}`);
    expect(r.result.details).toEqual({ kind: "artifact", artifact: meta });
  });

  test("keep updated, but it looks secret: asked again, with the findings", async () => {
    const prepared = { ...update, findings: [secret] };
    const r = await present({ ok: true, prepared, sync: true });
    expect(r.seen).toEqual([appPublishAsk(prepared)]);
    expect(autoApproves(r.seen[0] as PermissionRequest, true)).toBe(false);
    expect(r.calls).toEqual(["new demo v2", "publish update"]);
  });

  test("not kept updated: asked; no means the previous version stays", async () => {
    const r = await present({ ok: true, prepared: update, sync: false }, { allowed: false });
    expect(r.seen).toHaveLength(1);
    expect(r.seen[0]?.appSync).toBeUndefined();
    expect(r.calls).toEqual(["new demo v2"]);
    expect(r.result.isError).toBeUndefined();
    expect(r.result.content).toContain("still shows the previous version");
  });

  test("no live app of it: nothing asked, nothing said", async () => {
    const r = await present(null);
    expect(r.seen).toEqual([]);
    expect(r.calls).toEqual(["new demo v2"]);
    expect(r.result.content).not.toContain("app");
  });

  test("a refusal is said, and the present still succeeds", async () => {
    const r = await present({ ok: false, reason: "the page is larger than 10 MiB" });
    expect(r.result.isError).toBeUndefined();
    expect(r.result.content).toContain("was not updated: the page is larger than 10 MiB");
  });

  test("a host with no apps, and a failed present: the plain tool", async () => {
    const tool = followingPresent(presentTool, {
      link: () => null,
      ask: broker({ allowed: true }).ask,
    });
    const ok = await tool.execute({ title: "t", content: "x", kind: "markdown" } as never, ctx);
    expect(ok.content).toStartWith("Presented");
    const l = link({ ok: true, prepared: update, sync: true });
    const failing = followingPresent(presentTool, {
      link: () => l.apps,
      ask: broker({ allowed: true }).ask,
    });
    const bad = await failing.execute({ title: "t" } as never, ctx);
    expect(bad.isError).toBe(true);
    expect(l.calls).toEqual([]);
  });

  test("it keeps the tool's name and queues behind other app work", () => {
    const tool = followingPresent(presentTool, {
      link: () => null,
      ask: broker({ allowed: true }).ask,
    });
    expect(tool.name).toBe("present");
    const keys =
      typeof tool.concurrency === "function" ? tool.concurrency({ title: "t" } as never) : [];
    expect(keys).toContainEqual({ mode: "write", resource: "apps" });
    expect(keys).toContainEqual({ mode: "write", resource: "artifacts" });
  });
});

describe("the first publish ask", () => {
  const run = async (answer: PermissionResponse, prepared: PreparedPublish = create) => {
    const l = link(null);
    const apps: AppsLink = { ...l.apps, prepare: async () => prepared };
    const b = broker(answer);
    await createAppPublishTool({ link: () => apps, ask: b.ask }).execute({ artifact: "demo" }, ctx);
    return { ...l, ...b };
  };

  test("a create offers «keep updated»; choosing it publishes with sync", async () => {
    const r = await run({ allowed: true, scope: "once", choice: "sync" });
    expect(r.seen[0]?.appSync).toBe(true);
    expect(r.calls).toEqual(["publish create sync"]);
  });

  test("a plain yes publishes once; an update ask offers no such choice", async () => {
    expect((await run({ allowed: true })).calls).toEqual(["publish create"]);
    expect((await run({ allowed: true }, update)).seen[0]?.appSync).toBeUndefined();
  });
});
