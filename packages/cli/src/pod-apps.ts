import type { AppsProxyHandler } from "@tentacle/client";
/**
 * The LAPTOP's half of «a pod session publishes an app» (docs/feat/app-publish-in-pod.md).
 *
 * The pod REQUESTS (`apps/publish`, `apps/unpublish`: an artifact id, nothing
 * else); everything that decides happens here, on the laptop (AGENTS §7): the
 * artifact's bytes are read back through the verified `artifact/read`, the page
 * is checked by the SAME `SessionApps.prepare` a worker uses, the owner is asked
 * on THE single broker EVERY time (never «keep updated», never a lasting
 * approval), and the upload is signed with the laptop's own publisher key.
 *
 * Pure: `podPublishAsk`, `podUnpublishAsk`, the result texts. I/O: `createPodAppsProxy`.
 */
import {
  APP_PUBLISH_TOOL,
  APP_UNPUBLISH_TOOL,
  type PermissionRequest,
  type PermissionResponse,
  type PreparedPublish,
} from "@tentacle/core";
import type { AppsService, SessionApps } from "@tentacle/daemon";
import type {
  AppRow,
  AppsProxyResult,
  AppsPublishParams,
  AppsUnpublishParams,
  ArtifactListResult,
  ArtifactMeta,
} from "@tentacle/protocol";
import { appPublishAsk } from "@tentacle/tools";
import { untrustedText } from "./untrusted-text.ts";

/** One line of pod- or host-supplied text, for a result the model and the user read. */
const flat = (text: string, cap = 200): string => untrustedText(text).slice(0, cap);

/**
 * The ask for a pod's publish: the worker's own ask MINUS «Allow & keep
 * updated» (`appSync`) — a pod-originated prompt never creates a lasting approval.
 */
export function podPublishAsk(prepared: PreparedPublish): PermissionRequest {
  const { appSync: _appSync, ...ask } = appPublishAsk(prepared);
  return ask;
}

/** The ask before a pod's request takes one of its public pages offline. Pure. */
export function podUnpublishAsk(row: Pick<AppRow, "app" | "url" | "title">): PermissionRequest {
  const url = flat(row.url);
  return {
    kind: "app_publish",
    tool: APP_UNPUBLISH_TOOL,
    level: "ask",
    title: `Take the public page ${url} offline?`,
    detail: [`URL: ${url}`, `Title: ${flat(row.title, 120)}`, "The session asked to stop it"].join(
      "\n",
    ),
    input: { op: "unpublish", app: flat(row.app, 64) },
  };
}

const notPublished = (why: string): AppsProxyResult => ({
  ok: false,
  text: `not published: ${why}`,
});

/** Why an ask ended in no, in words for the model. Pure. */
export function declinedText(answer: PermissionResponse): string {
  if (answer.reason !== undefined) return `no one could be asked (${flat(answer.reason)})`;
  return "the user declined";
}

export interface PodAppsDeps {
  readonly service: AppsService;
  /** THE single broker's `request` (AGENTS §7). */
  readonly ask: (
    request: PermissionRequest,
    options?: { readonly signal?: AbortSignal },
  ) => Promise<PermissionResponse>;
  /** A relay has no one to ask: every request is refused, nothing is asked. */
  readonly interactive: boolean;
  /** The pod's artifacts, through the client's verified reads: untrusted input. */
  readonly artifacts: {
    list(sessionId: string): Promise<ArtifactListResult>;
    read(sessionId: string, meta: ArtifactMeta): Promise<Uint8Array>;
  };
  /** The laptop's own rows for a session (trusted, unlike the pod's `apps` claim). */
  readonly onRows: (sessionId: string, rows: readonly AppRow[]) => void;
}

export interface PodAppsProxy extends AppsProxyHandler {
  /** Every session's apps offline, bounded by `maxMs` (the runtime is ending). */
  takeOffline(maxMs: number): Promise<void>;
}

export function createPodAppsProxy(deps: PodAppsDeps): PodAppsProxy {
  const sessions = new Map<string, SessionApps>();
  const metas = new Map<string, readonly ArtifactMeta[]>();

  const sessionApps = (sessionId: string): SessionApps => {
    const existing = sessions.get(sessionId);
    if (existing) return existing;
    const created = deps.service.session(sessionId, {
      artifacts: {
        list: () => metas.get(sessionId) ?? [],
        bytesOf: async (sha256) => {
          const meta = (metas.get(sessionId) ?? []).find((m) => m.sha256 === sha256);
          return meta ? deps.artifacts.read(sessionId, meta) : undefined;
        },
      },
      onChange: (rows) => deps.onRows(sessionId, rows),
    });
    sessions.set(sessionId, created);
    return created;
  };

  const noOne = "no one to ask on the laptop";

  return {
    async publish(params: AppsPublishParams, signal?: AbortSignal): Promise<AppsProxyResult> {
      if (!deps.interactive) return notPublished(noOne);
      const apps = sessionApps(params.sessionId);
      let prepared: Awaited<ReturnType<SessionApps["prepare"]>>;
      try {
        // The pod's metas are claims: refreshed per request, checked by `prepare`,
        // and the bytes are verified against them by the read.
        metas.set(params.sessionId, (await deps.artifacts.list(params.sessionId)).artifacts);
        prepared = await apps.prepare({
          artifact: params.artifact,
          ...(params.version !== undefined ? { version: params.version } : {}),
        });
      } catch (error) {
        return notPublished(
          `the session's artifact could not be read (${flat(error instanceof Error ? error.message : String(error))})`,
        );
      }
      if (!prepared.ok) return notPublished(flat(prepared.reason));
      const answer = await deps.ask(podPublishAsk(prepared), signal ? { signal } : undefined);
      if (!answer.allowed) return notPublished(declinedText(answer));
      // Never `{ sync: true }`, whatever `choice` came back: once.
      const result = await apps.publish(prepared);
      if (!result.ok) return notPublished(flat(result.reason));
      return {
        ok: true,
        text: `Published "${flat(result.row.title, 120)}" at ${flat(result.row.url)} — live while this laptop's session is open`,
      };
    },

    async unpublish(params: AppsUnpublishParams, signal?: AbortSignal): Promise<AppsProxyResult> {
      if (!deps.interactive) return { ok: false, text: `not stopped: ${noOne}` };
      const apps = sessions.get(params.sessionId);
      const row = apps?.list().find((r) => r.app === params.app);
      if (!apps || !row) {
        return { ok: false, text: `not stopped: no app "${flat(params.app, 64)}" in this session` };
      }
      const answer = await deps.ask(podUnpublishAsk(row), signal ? { signal } : undefined);
      if (!answer.allowed) return { ok: false, text: `not stopped: ${declinedText(answer)}` };
      const result = await apps.unpublish(params.app);
      return result.ok
        ? { ok: true, text: `Stopped ${flat(params.app, 64)}` }
        : { ok: false, text: `not stopped: ${flat(result.reason ?? "unknown app")}` };
    },

    owns: (sessionId) => sessions.has(sessionId),

    async stop(sessionId, app) {
      const apps = sessions.get(sessionId);
      return apps ? apps.unpublish(app) : { ok: false, reason: "no apps in this session" };
    },

    async republish(sessionId, app) {
      const apps = sessions.get(sessionId);
      return apps ? apps.republish(app) : { ok: false, reason: "no apps in this session" };
    },

    async stopSync(sessionId, app) {
      const apps = sessions.get(sessionId);
      return apps ? apps.stopSync(app) : { ok: false, reason: "no apps in this session" };
    },

    sessionEnded(sessionId) {
      const apps = sessions.get(sessionId);
      if (!apps) return;
      sessions.delete(sessionId);
      metas.delete(sessionId);
      void apps.takeOffline();
    },

    takeOffline: (maxMs) => deps.service.takeOffline(maxMs),
  };
}
