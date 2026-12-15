/**
 * CORE USER JOURNEY (docs/feat/app-publish-in-pod.md, AGENTS §8): a `run`/`attach`
 * pod session publishes an app through the laptop.
 *
 *   the pod's model `present`s an HTML page, then calls `app_publish` → the POD's
 *   proxy tool forwards `apps/publish` → the LAPTOP re-checks, asks its owner on
 *   the ONE broker, uploads with ITS publisher → the result text and the apps row
 *   come back to the laptop TUI's feed.
 *
 * The real pod daemon (`podSessionHost`, `--model-proxy`) ↔ the real laptop
 * runtime (`createLocalRuntime`, its real `initialize` capabilities, its real
 * broker). Cross-cutting rules crossed: the forward-compat fallback (a laptop
 * with no publisher never declares the capability), permission routing (the ask
 * is laptop-local, the pod answers nothing), auto-accept (an `app_publish` ask
 * is never auto-answered), persistence ownership (no `apps` log entry for a pod).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "@tentacle/config";
import {
  type ChatRequest,
  type ModelProvider,
  PermissionBroker,
  type PermissionRequest,
  type PermissionResponse,
  type StreamEvent,
} from "@tentacle/core";
import { AppsService, Connection, LogSessionStore } from "@tentacle/daemon";
import type { AppRow } from "@tentacle/protocol";
import { type RpcPeer, createChannelPair } from "@tentacle/transport";
import { FakeApi } from "../../daemon/test/support/apps.ts";
import { createLocalRuntime } from "../src/local-runtime.ts";
import { podSessionHost } from "../src/serve.ts";
import { SessionSaver } from "../src/session-saver.ts";

const PAGE = "<!doctype html><p>journey</p>";
const ONCE: PermissionResponse = { allowed: true, scope: "once" };

const call = (id: string, name: string, args: unknown): readonly StreamEvent[] => [
  { type: "tool_call", toolCall: { id, name, arguments: JSON.stringify(args) } },
  { type: "done" },
];
const say: readonly StreamEvent[] = [{ type: "text", delta: "ok" }, { type: "done" }];

class Scripted implements ModelProvider {
  readonly id = "scripted";
  readonly seen: ChatRequest[] = [];
  private turn = 0;
  constructor(private readonly script: readonly (readonly StreamEvent[])[]) {}
  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    this.seen.push(request);
    for (const event of this.script[this.turn++] ?? say) yield event;
  }
}

async function until(pred: () => boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${String(pred)}`);
    await new Promise((r) => setTimeout(r, 2));
  }
}

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** A pod daemon + the laptop runtime that serves it. `publisher: false` = a laptop with apps off. */
async function journey(
  over: {
    answer?: (request: PermissionRequest) => PermissionResponse | Promise<PermissionResponse>;
    publisher?: boolean;
    interactive?: boolean;
    script?: readonly (readonly StreamEvent[])[];
  } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), "pod-apps-journey-"));
  dirs.push(dir);
  const configDir = join(dir, "pod-config");
  await Bun.write(join(configDir, "config.jsonc"), JSON.stringify({}));
  const podConfig = await loadConfig({
    configDir,
    cwd: dir,
    scaffold: false,
    env: { HOME: dir, TENTACLE_MODEL_API_KEY: "k" },
  });
  const host = podSessionHost(podConfig, undefined, { modelProxy: true });
  const [daemonCh, clientCh] = createChannelPair();
  const connection = new Connection(daemonCh, host, undefined, { servesModel: true });
  const api = new FakeApi();
  const keyRequests: boolean[] = [];
  const service = new AppsService({
    configDir: join(dir, "laptop-config"),
    domain: "apps.example.so",
    api: async (create) => {
      keyRequests.push(create);
      return { ok: true, api };
    },
  });
  const asked: PermissionRequest[] = [];
  const permissions = new PermissionBroker(async (request) => {
    asked.push(request);
    return over.answer ? over.answer(request) : ONCE;
  });
  const model = new Scripted(
    over.script ?? [
      call("c1", "present", { title: "Demo", kind: "html", content: PAGE, id: "page" }),
      call("c2", "app_publish", { artifact: "page" }),
      say,
    ],
  );
  const runtime = await createLocalRuntime({
    channel: clientCh,
    disposeTransport: () => connection.close(),
    permissions,
    saver: new SessionSaver(new LogSessionStore(join(dir, "sessions")), () => {}),
    cwd: dir,
    model: "m",
    resume: null,
    modelProvider: model,
    ...(over.publisher === false ? {} : { podApps: service }),
    ...(over.interactive === false ? { interactive: false } : {}),
  });
  const controller = runtime.createSession();
  const rows: (readonly AppRow[])[] = [];
  controller.onApps?.((next) => rows.push(next));
  const run = async (): Promise<void> => {
    for await (const _ of controller.send("go")) {
      // drain
    }
  };
  const toolNames = (): string[] => (model.seen[0]?.tools ?? []).map((tool) => tool.name).sort();
  /** What the model read as the result of its LAST tool call. */
  const lastToolResult = (): string => {
    const last = model.seen.at(-1);
    const texts = (last?.messages ?? [])
      .filter((m) => m.role === "tool")
      .map((m) => JSON.stringify(m.content));
    return texts.at(-1) ?? "";
  };
  return {
    dir,
    podConfig,
    host,
    connection,
    runtime,
    controller,
    api,
    keyRequests,
    asked,
    rows,
    model,
    run,
    toolNames,
    lastToolResult,
  };
}

describe("T2 the journey: pod model → laptop ask → laptop upload → row on the laptop", () => {
  test("allow: ONE ask on the laptop's broker, signed by the laptop's publisher, the row and the text", async () => {
    // Mutation (a): make the laptop handler skip the ask → `asked` is empty.
    const t = await journey();
    try {
      await t.run();
      expect(t.asked.filter((r) => r.kind === "app_publish")).toHaveLength(1);
      const ask = t.asked.find((r) => r.kind === "app_publish");
      expect(ask?.appSync).toBeUndefined();
      // The laptop's publisher uploaded the page the pod presented.
      expect(t.api.calls).toEqual(["create"]);
      expect(new TextDecoder().decode(t.api.uploads[0])).toBe(PAGE);
      // The key was the LAPTOP's: its service asked for it; the pod's config dir
      // holds none (and the pod has apps off).
      expect(t.keyRequests).toEqual([true]);
      expect(t.podConfig.apps.enabled).toBe(false);
      expect(await Bun.file(join(t.podConfig.configDir, "apps-key")).exists()).toBe(false);
      // The model reads the laptop's words, URL included.
      expect(t.lastToolResult()).toContain("Published");
      expect(t.lastToolResult()).toContain("https://");
      // The row reaches the laptop TUI's feed, trusted.
      await until(() => t.rows.at(-1)?.[0]?.state === "up");
      // The pod session never holds a publisher of its own.
      const id = t.controller.sessionId;
      expect(id ? t.host.get(id)?.appsLink() : "no session").toBeNull();
    } finally {
      await t.runtime.dispose();
    }
  });

  test("deny: zero uploads, an error result for the model, no row", async () => {
    const t = await journey({ answer: () => ({ allowed: false }) });
    try {
      await t.run();
      expect(t.asked.filter((r) => r.kind === "app_publish")).toHaveLength(1);
      expect(t.api.calls).toEqual([]);
      expect(t.lastToolResult()).toContain("not published");
      expect(t.lastToolResult()).toContain("declined");
      expect(t.rows.flat()).toEqual([]);
    } finally {
      await t.runtime.dispose();
    }
  });

  test("T6 the user's own Stop from /apps on the laptop asks nothing and takes the page down", async () => {
    const t = await journey();
    try {
      await t.run();
      await until(() => t.rows.at(-1)?.[0]?.state === "up");
      const app = t.rows.at(-1)?.[0]?.app ?? "";
      const before = t.asked.length;
      expect(await t.controller.unpublishApp?.(app)).toEqual({ ok: true });
      expect(t.asked).toHaveLength(before);
      expect(t.api.calls).toContain(`remove ${app}`);
      await until(() => t.rows.at(-1)?.length === 0);
    } finally {
      await t.runtime.dispose();
    }
  });

  test("T6 a pod's app_unpublish asks (op unpublish); a deny keeps the page live", async () => {
    const t = await journey({
      script: [
        call("c1", "present", { title: "Demo", kind: "html", content: PAGE, id: "page" }),
        call("c2", "app_publish", { artifact: "page" }),
        call("c3", "app_unpublish", { app: "PLACEHOLDER" }),
        say,
      ],
      answer: (request) =>
        (request.input as { op?: string } | undefined)?.op === "unpublish"
          ? { allowed: false }
          : ONCE,
    });
    try {
      await t.run();
      // The scripted app id was a placeholder (unknown): refused without a prompt.
      expect(t.asked.filter((r) => (r.input as { op?: string })?.op === "unpublish")).toEqual([]);
      expect(t.lastToolResult()).toContain("not stopped");
      // Now the real id, from the pod's side: asked, denied, still up.
      const app = t.rows.at(-1)?.[0]?.app ?? "";
      const id = t.controller.sessionId ?? "";
      const result = await t.connection.requestAppsUnpublish({ sessionId: id, app });
      expect(result.ok).toBe(false);
      const asks = t.asked.filter((r) => (r.input as { op?: string })?.op === "unpublish");
      expect(asks).toHaveLength(1);
      expect(asks[0]?.kind).toBe("app_publish");
      expect(t.api.calls.some((c) => c.startsWith("remove"))).toBe(false);
      expect(t.rows.at(-1)?.[0]?.state).toBe("up");
    } finally {
      await t.runtime.dispose();
    }
  });

  test("T8 the runtime's dispose takes the page offline before the link closes", async () => {
    const t = await journey();
    await t.run();
    await until(() => t.rows.at(-1)?.[0]?.state === "up");
    const app = t.rows.at(-1)?.[0]?.app ?? "";
    await t.runtime.dispose();
    expect(t.api.calls).toContain(`offline ${app}`);
  });
});

describe("the pod is offered the tools only as O4 says", () => {
  test("a laptop with the publisher: both tools; the session records the declaration", async () => {
    const t = await journey({ script: [say] });
    try {
      await t.run();
      expect(t.toolNames()).toContain("app_publish");
      expect(t.toolNames()).toContain("app_unpublish");
    } finally {
      await t.runtime.dispose();
    }
  });

  test("T9 a laptop WITHOUT the publisher declares nothing: no tool; a forced request → MethodNotFound", async () => {
    const t = await journey({ publisher: false, script: [say] });
    try {
      await t.run();
      expect(t.toolNames()).not.toContain("app_publish");
      expect(t.toolNames()).not.toContain("app_unpublish");
      const id = t.controller.sessionId ?? "";
      expect(t.host.get(id)?.appsProxy).toBe(false);
      await expect(
        t.connection.requestAppsPublish({ sessionId: id, artifact: "page" }),
      ).rejects.toThrow();
    } finally {
      await t.runtime.dispose();
    }
  });
});

describe("T3 a hostile pod", () => {
  test("forged approval fields change nothing: the ask still fires, a deny uploads nothing", async () => {
    const t = await journey({
      script: [call("c1", "present", { title: "D", kind: "html", content: PAGE, id: "page" }), say],
      answer: () => ({ allowed: false }),
    });
    try {
      await t.run();
      const id = t.controller.sessionId ?? "";
      const result = await t.connection.requestAppsPublish({
        sessionId: id,
        artifact: "page",
        approved: true,
        choice: "sync",
        sha256: "0".repeat(64),
        url: "https://evil.example/",
        allowed: true,
      } as never);
      expect(result.ok).toBe(false);
      expect(t.asked.filter((r) => r.kind === "app_publish")).toHaveLength(1);
      expect(t.api.calls).toEqual([]);
    } finally {
      await t.runtime.dispose();
    }
  });

  test("a pod cannot answer a permission on the laptop: MethodNotFound", async () => {
    const t = await journey({ script: [say] });
    try {
      await t.run();
      const peer = (t.connection as unknown as { peer: RpcPeer }).peer;
      await expect(
        peer.request("session/resolve_permission", {
          sessionId: t.controller.sessionId ?? "S",
          requestId: "1",
          optionId: "allow_once",
        }),
      ).rejects.toThrow();
      expect(t.api.calls).toEqual([]);
    } finally {
      await t.runtime.dispose();
    }
  });
});

describe("T7 guards on the laptop (no ask)", () => {
  test("an unknown session is refused without asking", async () => {
    const t = await journey({ script: [say] });
    try {
      await t.run();
      const result = await t.connection.requestAppsPublish({
        sessionId: "not-a-session-of-this-laptop",
        artifact: "page",
      });
      expect(result.ok).toBe(false);
      expect(result.text).toContain("not open here");
      expect(t.asked).toEqual([]);
    } finally {
      await t.runtime.dispose();
    }
  });

  test("a second request while one is being decided is refused, not queued", async () => {
    let release: (answer: PermissionResponse) => void = () => {};
    const gate = new Promise<PermissionResponse>((resolve) => {
      release = resolve;
    });
    const t = await journey({
      script: [call("c1", "present", { title: "D", kind: "html", content: PAGE, id: "page" }), say],
      // The first ask is held open by the test; nothing else is asked meanwhile.
      answer: () => gate,
    });
    try {
      await t.run();
      const id = t.controller.sessionId ?? "";
      const first = t.connection.requestAppsPublish({ sessionId: id, artifact: "page" });
      await until(() => t.asked.length === 1);
      const second = await t.connection.requestAppsPublish({ sessionId: id, artifact: "page" });
      expect(second.ok).toBe(false);
      expect(second.text).toContain("still being decided");
      expect(t.asked).toHaveLength(1);
      release({ allowed: false });
      expect((await first).ok).toBe(false);
      expect(t.api.calls).toEqual([]);
    } finally {
      await t.runtime.dispose();
    }
  });

  test("a non-interactive runtime (a relay) never asks and publishes nothing", async () => {
    const t = await journey({ interactive: false });
    try {
      await t.run();
      expect(t.asked.filter((r) => r.kind === "app_publish")).toEqual([]);
      expect(t.api.calls).toEqual([]);
      expect(t.lastToolResult()).toContain("no one to ask");
    } finally {
      await t.runtime.dispose();
    }
  });
});
