/**
 * The phone side of browser grants (docs/feat/web-grant-pairing.md, the web
 * client S3): a PAIRED phone mints, lists and revokes the short-lived grants
 * that admit one browser key on one daemon-hosted session (eval D4 step 5).
 *
 * Device principal only, checked on the daemon's side. Three additive methods
 * (AGENTS §7 forward compatibility): an older daemon answers `MethodNotFound`,
 * which the app shows as "update tentacle on <computer>". Strip schemas, every
 * field bounded. A refusal is a RESULT (`granted: false`) with a bounded
 * `reason` string, not an enum: a newer daemon's reason never fails an older
 * phone's parse (the phone maps an unknown one to a generic line).
 */
import { z } from "zod";
import { SessionIdSchema } from "./session.ts";
import { line } from "./text-line.ts";

/** The daemon's absolute cap on a grant's lifetime (owner Q2: 24 h). */
export const WEB_GRANT_TTL_MAX_MS = 24 * 60 * 60 * 1000;
/** A browser's self-described label (shown as such, never trusted). */
export const WEB_GRANT_LABEL_MAX = 64;
/** The origin the browser page was served from. */
export const WEB_GRANT_ORIGIN_MAX = 200;
/** The most rows `device/web_grants` returns. */
export const WEB_GRANTS_LIST_MAX = 64;
/** A refusal reason's cap (a bounded string, not an enum). */
export const WEB_GRANT_REASON_MAX = 40;

/** The refusals this build's daemon gives; a client maps any other to a generic line. */
export const WebGrantRefusal = {
  Ttl: "ttl",
  IssuerCap: "issuer-cap",
  DuplicateKey: "duplicate-key",
  RegistryKey: "registry-key",
  SessionNotLive: "session-not-live",
  Unavailable: "unavailable",
  /** A `read` grant never carries auto-accept (it starts no turn). */
  AutoAcceptScope: "auto-accept-scope",
} as const;

/** 32 bytes, unpadded base64url = exactly 43 characters (the pairing key rule). */
export const WebKey32Schema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const WebGrantIdSchema = z.string().min(1).max(64);

export const WebGrantScopeSchema = z.enum(["chat", "read"]);
export type WireWebGrantScope = z.infer<typeof WebGrantScopeSchema>;

export const DeviceWebGrantParamsSchema = z.object({
  /** The browser's X25519 static public key, base64url. */
  browserKey: WebKey32Schema,
  /** The browser's ML-DSA-65 fingerprint, base64url. */
  browserPqId: WebKey32Schema,
  label: line(WEB_GRANT_LABEL_MAX),
  origin: line(WEB_GRANT_ORIGIN_MAX),
  sessionId: SessionIdSchema.max(200),
  scope: WebGrantScopeSchema,
  ttlMs: z.number().int().positive().max(WEB_GRANT_TTL_MAX_MS),
  /**
   * The browser's turns follow this session's auto-accept, like the user's own
   * computer (docs/feat/web-grant-auto-accept.md). Absent = false. `read` scope
   * refuses it (`auto-accept-scope`).
   */
  autoAccept: z.boolean().optional(),
});
export type DeviceWebGrantParams = z.infer<typeof DeviceWebGrantParamsSchema>;

/**
 * Tagged by a STRING `status` (the JSON-Schema export requires a string
 * discriminant, `json-schema.ts` `tagOf`), not a `granted` boolean.
 */
export const DeviceWebGrantResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("granted"),
    grantId: WebGrantIdSchema,
    expiresAt: z.number().int().nonnegative(),
    /**
     * What the daemon STORED (absent = false). A phone that asked for ON and
     * sees it absent knows an older daemon stripped it and says so.
     */
    autoAccept: z.boolean().optional(),
  }),
  z.object({
    status: z.literal("refused"),
    reason: z.string().min(1).max(WEB_GRANT_REASON_MAX),
  }),
]);
export type DeviceWebGrantResult = z.infer<typeof DeviceWebGrantResultSchema>;

export const DeviceWebRevokeParamsSchema = z.object({ grantId: WebGrantIdSchema });
export type DeviceWebRevokeParams = z.infer<typeof DeviceWebRevokeParamsSchema>;
export const DeviceWebRevokeResultSchema = z.object({ revoked: z.boolean() });
export type DeviceWebRevokeResult = z.infer<typeof DeviceWebRevokeResultSchema>;

export const WebGrantInfoSchema = z.object({
  grantId: WebGrantIdSchema,
  label: line(WEB_GRANT_LABEL_MAX),
  origin: line(WEB_GRANT_ORIGIN_MAX),
  sessionId: SessionIdSchema.max(200),
  sessionTitle: z.string().max(200).optional(),
  scope: WebGrantScopeSchema,
  issuedAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().nonnegative(),
  /** A browser holds a live connection under this grant right now. */
  connected: z.boolean(),
  /** The calling phone issued it. */
  mine: z.boolean(),
  /** Absent → an older daemon; the phone hides its switch. */
  autoAccept: z.boolean().optional(),
});
export type WebGrantInfo = z.infer<typeof WebGrantInfoSchema>;

export const DeviceWebGrantsParamsSchema = z.object({});
export type DeviceWebGrantsParams = z.infer<typeof DeviceWebGrantsParamsSchema>;
export const DeviceWebGrantsResultSchema = z.object({
  grants: z.array(WebGrantInfoSchema).max(WEB_GRANTS_LIST_MAX),
});
export type DeviceWebGrantsResult = z.infer<typeof DeviceWebGrantsResultSchema>;

/**
 * Switch one live grant's auto-accept. A device principal only; ON requires the
 * issuing phone, OFF is allowed to any device of the project (it only removes
 * power, like revoke). A `read` grant refuses ON.
 */
export const DeviceWebGrantAutoAcceptParamsSchema = z.object({
  grantId: WebGrantIdSchema,
  autoAccept: z.boolean(),
});
export type DeviceWebGrantAutoAcceptParams = z.infer<typeof DeviceWebGrantAutoAcceptParamsSchema>;
export const DeviceWebGrantAutoAcceptResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("set"), autoAccept: z.boolean() }),
  z.object({
    status: z.literal("refused"),
    reason: z.string().min(1).max(WEB_GRANT_REASON_MAX),
  }),
]);
export type DeviceWebGrantAutoAcceptResult = z.infer<typeof DeviceWebGrantAutoAcceptResultSchema>;
