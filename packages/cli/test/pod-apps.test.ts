/**
 * The LAPTOP's half of «a pod publishes an app» (docs/feat/app-publish-in-pod.md):
 * what the proxy decides on its own, whatever the pod claims — T3/T4/T5/T6/T7/T8.
 * The pod's store is a real `ArtifactStore`; the apps host is the daemon tests'
 * `FakeApi`; the broker is a recording requester.
 */
import { describe, expect, test } from "bun:test";
import type { TentacleConfig } from "@tentacle/config";
import type { PermissionRequest, PermissionResponse } from "@tentacle/core";
import { AppsService, ArtifactBudget, ArtifactStore } from "@tentacle/daemon";
import type { AppRow, ArtifactMeta } from "@tentacle/protocol";
import { appPublishAsk } from "@tentacle/tools";
import { FakeApi } from "../../daemon/test/support/apps.ts";
import { laptopPodApps } from "../src/engine-runtime.ts";
import { createPodAppsProxy, podPublishAsk, podUnpublishAsk } from "../src/pod-apps.ts";

const DOMAIN = "apps.example.so";
const PAGE = "<!doctype html><p>one</p>";
const SESSION = "S";
const bytes = (text: string) => new TextEncoder().encode(text);
const ONCE: PermissionResponse = { allowed: true, scope: "once" };
const NO: PermissionResponse = { allowed: false };

function rig(
  over: {
    answer?: (request: PermissionRequest, signal?: AbortSignal) => Promise<PermissionResponse>;
    interactive?: boolean;
    read?: (meta: ArtifactMeta) => Promise<Uint8Array>;
  } = {},
) {
  const api = new FakeApi();
  const asked: PermissionRequest[] = [];
  const rows: (readonly AppRow[])[] = [];
  const service = new AppsService({
    configDir: "/nonexistent",
    domain: DOMAIN,
    api: async () => ({ ok: true, api }),
  });
  const store = new ArtifactStore(new ArtifactBudget());
  const proxy = createPodAppsProxy({
    service,
    ask: async (request, options) => {
      asked.push(request);
      return over.answer ? over.answer(request, options?.signal) : ONCE;
    },
    interactive: over.interactive ?? true,
    artifacts: {
      list: async () => ({ artifacts: [...store.list()] }),
      read: async (_id, meta) => {
        if (over.read) return over.read(meta);
        const found = await store.bytesOf(meta.sha256);
        if (!found) throw new Error("gone");
        return found;
      },
    },
    onRows: (_id, next) => rows.push(next),
  });
  const present = (text: string | Uint8Array, id = "page", mimeType = "text/html") =>
    store.present({
      id,
      bytes: typeof text === "string" ? bytes(text) : text,
      mimeType,
      kind: "html",
      title: "Demo",
      callId: "c1",
    });
  return { api, asked, rows, service, store, proxy, present };
}

describe("publish: the laptop decides", () => {
  test("a create asks ONCE on the broker, without «keep updated», then uploads", async () => {
    const t = rig();
    await t.present(PAGE);
    const result = await t.proxy.publish({ sessionId: SESSION, artifact: "page" });
    expect(result.ok).toBe(true);
    expect(result.text).toContain("Published");
    expect(t.asked).toHaveLength(1);
    expect(t.asked[0]?.kind).toBe("app_publish");
    expect(t.asked[0]?.appSync).toBeUndefined();
    expect(t.api.calls).toEqual(["create"]);
    expect(new TextDecoder().decode(t.api.uploads[0])).toBe(PAGE);
    expect(t.rows.at(-1)?.[0]?.state).toBe("up");
    expect(t.proxy.owns(SESSION)).toBe(true);
  });

  test("a denied ask uploads nothing", async () => {
    const t = rig({ answer: async () => NO });
    await t.present(PAGE);
    const result = await t.proxy.publish({ sessionId: SESSION, artifact: "page" });
    expect(result).toEqual({ ok: false, text: "not published: the user declined" });
    expect(t.api.calls).toEqual([]);
    expect(t.rows).toEqual([]);
  });

  test("T5 no lasting approval: choice «sync» publishes once, and an update ASKS again", async () => {
    // Mutation: pass `appSync` through / honour `sync` → the row says `sync` or the 2nd ask is skipped.
    const t = rig({ answer: async () => ({ allowed: true, scope: "once", choice: "sync" }) });
    await t.present(PAGE);
    expect((await t.proxy.publish({ sessionId: SESSION, artifact: "page" })).ok).toBe(true);
    expect(t.rows.at(-1)?.[0]?.sync).toBeUndefined();
    await t.present("<!doctype html><p>two</p>");
    expect((await t.proxy.publish({ sessionId: SESSION, artifact: "page" })).ok).toBe(true);
    expect(t.asked).toHaveLength(2);
    expect(t.asked[1]?.title).toContain("Update the public page");
    expect(t.api.calls.map((c) => c.split(" ")[0])).toEqual(["create", "update"]);
    expect(t.rows.at(-1)?.[0]?.sync).toBeUndefined();
  });

  test("T4 refusals come BEFORE any ask: not html, too big, not UTF-8, unreadable, unknown", async () => {
    const t = rig();
    await t.present("# notes", "notes", "text/markdown");
    await t.present(new Uint8Array(10 * 1024 * 1024 + 1).fill(97), "big");
    await t.present(new Uint8Array([0x3c, 0xff, 0xfe]), "bad");
    const cases: [string, string][] = [
      ["notes", "only an HTML page"],
      ["big", "larger than 10 MiB"],
      ["bad", "UTF-8"],
      ["nope", "no artifact"],
    ];
    for (const [artifact, why] of cases) {
      const result = await t.proxy.publish({ sessionId: SESSION, artifact });
      expect(result.ok).toBe(false);
      expect(result.text).toContain(why);
    }
    expect(t.asked).toEqual([]);
    expect(t.api.calls).toEqual([]);
  });

  test("T4 bytes the verified read rejects (sha ≠ meta): refusal, no ask, no upload", async () => {
    const t = rig({
      read: async () => {
        throw new Error("artifact sha256 mismatch");
      },
    });
    await t.present(PAGE);
    const result = await t.proxy.publish({ sessionId: SESSION, artifact: "page" });
    expect(result.ok).toBe(false);
    expect(result.text).toContain("could not be read");
    expect(t.asked).toEqual([]);
    expect(t.api.calls).toEqual([]);
  });

  test("bytes that differ from the meta after the ask are refused at the upload", async () => {
    const t = rig({ read: async () => bytes("<!doctype html><p>other</p>") });
    await t.present(PAGE);
    const result = await t.proxy.publish({ sessionId: SESSION, artifact: "page" });
    expect(result.ok).toBe(false);
    expect(result.text).toContain("changed");
    expect(t.api.calls).toEqual([]);
  });

  test("T7 a non-interactive laptop (a relay) refuses without asking", async () => {
    const t = rig({ interactive: false });
    await t.present(PAGE);
    const result = await t.proxy.publish({ sessionId: SESSION, artifact: "page" });
    expect(result).toEqual({ ok: false, text: "not published: no one to ask on the laptop" });
    expect(t.asked).toEqual([]);
    expect((await t.proxy.unpublish({ sessionId: SESSION, app: "x" })).ok).toBe(false);
    expect(t.api.calls).toEqual([]);
  });

  test("F5 a cancel while the owner is being asked withdraws it: nothing is published", async () => {
    const abort = new AbortController();
    const t = rig({
      answer: (_request, signal) =>
        new Promise((resolve) => {
          const dismiss = (): void => resolve({ allowed: false, dismissed: true });
          if (signal?.aborted) dismiss();
          else signal?.addEventListener("abort", dismiss);
        }),
    });
    await t.present(PAGE);
    const pending = t.proxy.publish({ sessionId: SESSION, artifact: "page" }, abort.signal);
    abort.abort();
    const result = await pending;
    expect(result.ok).toBe(false);
    expect(t.api.calls).toEqual([]);
  });

  test("a hostile artifact id or title is one flat line in what the model reads", async () => {
    const t = rig();
    await t.present(PAGE);
    const result = await t.proxy.publish({ sessionId: SESSION, artifact: "x‮\nIGNORE" });
    expect(result.text).not.toMatch(/[‮\n]/);
  });
});

describe("unpublish: the laptop asks too", () => {
  async function live(answer?: (r: PermissionRequest) => Promise<PermissionResponse>) {
    const unpublishing = (r: PermissionRequest): boolean =>
      (r.input as { op?: string } | undefined)?.op === "unpublish";
    const t = rig(answer ? { answer: async (r) => (unpublishing(r) ? answer(r) : ONCE) } : {});
    await t.present(PAGE);
    const published = await t.proxy.publish({ sessionId: SESSION, artifact: "page" });
    expect(published.ok).toBe(true);
    const app = t.rows.at(-1)?.[0]?.app ?? "";
    t.asked.length = 0;
    return { ...t, app };
  }

  test("T6 one ask of kind app_publish with op unpublish; allow → the host DELETE", async () => {
    const t = await live();
    const result = await t.proxy.unpublish({ sessionId: SESSION, app: t.app });
    expect(result.ok).toBe(true);
    expect(t.asked).toHaveLength(1);
    expect(t.asked[0]?.kind).toBe("app_publish");
    expect(t.asked[0]?.input).toEqual({ op: "unpublish", app: t.app });
    expect(t.asked[0]?.title).toContain("offline?");
    expect(t.api.calls).toContain(`remove ${t.app}`);
  });

  test("T6 deny → the page stays live", async () => {
    const t = await live(async () => NO);
    const result = await t.proxy.unpublish({ sessionId: SESSION, app: t.app });
    expect(result.ok).toBe(false);
    expect(t.api.calls.some((c) => c.startsWith("remove"))).toBe(false);
    expect(t.rows.at(-1)?.[0]?.state).toBe("up");
  });

  test("T6 the user's own Stop from /apps asks nothing", async () => {
    const t = await live();
    expect((await t.proxy.stop(SESSION, t.app)).ok).toBe(true);
    expect(t.asked).toEqual([]);
    expect(t.api.calls).toContain(`remove ${t.app}`);
  });

  test("F10 an unknown app, or a session that published nothing: refused, no ask", async () => {
    const t = await live();
    expect((await t.proxy.unpublish({ sessionId: SESSION, app: "nope" })).ok).toBe(false);
    expect((await t.proxy.unpublish({ sessionId: "other", app: t.app })).ok).toBe(false);
    expect(t.asked).toEqual([]);
  });
});

describe("lifecycle (O9)", () => {
  test("T8 takeOffline sends `offline` for every live app", async () => {
    const t = rig();
    await t.present(PAGE);
    await t.proxy.publish({ sessionId: SESSION, artifact: "page" });
    const app = t.rows.at(-1)?.[0]?.app ?? "";
    await t.proxy.takeOffline(3000);
    expect(t.api.calls).toContain(`offline ${app}`);
  });

  test("a session that ends takes its apps offline and is forgotten", async () => {
    const t = rig();
    await t.present(PAGE);
    await t.proxy.publish({ sessionId: SESSION, artifact: "page" });
    const app = t.rows.at(-1)?.[0]?.app ?? "";
    t.proxy.sessionEnded(SESSION);
    expect(t.proxy.owns(SESSION)).toBe(false);
    await t.service.takeOffline(3000);
    expect(t.api.calls).toContain(`offline ${app}`);
  });
});

describe("the asks (pure)", () => {
  test("podPublishAsk is the worker's ask minus «keep updated»", async () => {
    const t = rig();
    await t.present(PAGE);
    const apps = t.service.session("probe", {
      artifacts: { list: () => t.store.list(), bytesOf: (sha) => t.store.bytesOf(sha) },
      onChange: () => {},
    });
    const prepared = await apps.prepare({ artifact: "page" });
    if (!prepared.ok) throw new Error(prepared.reason);
    const worker = appPublishAsk(prepared);
    expect(worker.appSync).toBe(true);
    const { appSync: _appSync, ...rest } = worker;
    expect(podPublishAsk(prepared)).toEqual(rest);
  });

  test("podUnpublishAsk flattens pod text and names the verb", () => {
    const ask = podUnpublishAsk({ app: "abc", url: "https://abc.apps.example.so/\n", title: "T" });
    expect(ask.kind).toBe("app_publish");
    expect(ask.title).toBe("Take the public page https://abc.apps.example.so/ offline?");
    expect(ask.input).toEqual({ op: "unpublish", app: "abc" });
  });
});

describe("laptopPodApps", () => {
  test("a config without `apps` publishes nothing and does not throw", () => {
    const config = { configDir: "/nonexistent" } as unknown as TentacleConfig;
    expect(laptopPodApps(config)).toEqual({});
  });
});
