/**
 * `apps/publish` / `apps/unpublish` — pod → laptop (docs/feat/app-publish-in-pod.md).
 * A pod session cannot publish an app itself (the publisher key is the laptop's,
 * AGENTS §7): it REQUESTS, and the laptop re-checks, asks its owner on its one
 * broker and uploads. The request names only an artifact — it can claim no
 * hash, size, URL or approval (strip schemas drop them). Additive: an older
 * laptop answers `MethodNotFound`.
 */
import { z } from "zod";
import { SessionIdSchema } from "./session.ts";

export const AppsPublishParamsSchema = z.object({
  sessionId: SessionIdSchema,
  /** An artifact id of the session's store. */
  artifact: z.string().min(1).max(64),
  /** Absent: its latest version. */
  version: z.number().int().positive().optional(),
});
export type AppsPublishParams = z.infer<typeof AppsPublishParamsSchema>;

export const AppsUnpublishParamsSchema = z.object({
  sessionId: SessionIdSchema,
  /** The app's id: the first label of its URL. */
  app: z.string().min(1).max(64),
});
export type AppsUnpublishParams = z.infer<typeof AppsUnpublishParamsSchema>;

/** The laptop's verdict, in words for the model (`ok: false` = an error result). */
export const AppsProxyResultSchema = z.object({
  ok: z.boolean(),
  text: z.string().max(2000),
});
export type AppsProxyResult = z.infer<typeof AppsProxyResultSchema>;
