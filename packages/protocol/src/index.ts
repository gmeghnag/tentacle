/**
 * `@tentacle/protocol` — the shared wire protocol.
 *
 * JSON-RPC 2.0 framing + ACP-shaped session/tool/permission vocabulary, all as
 * Zod schemas with inferred types. This package is the single source of truth
 * used by both the daemon and every client.
 *
 * Forward compatibility (protocol 10, docs/feat/protocol-v10-forward-compat.md):
 * application payloads are STRIP objects, never `.strict()` — on inbound parse
 * an unknown field is dropped (never used), every known field keeps its full
 * validation. Only the JSON-RPC envelope (`jsonrpc.ts`) stays strict: its
 * members are fixed by JSON-RPC 2.0 and strictness tells its shapes apart.
 */
export * from "./version.ts";
export * from "./jsonrpc.ts";
export * from "./content.ts";
export * from "./attachment.ts";
export * from "./attachment-upload.ts";
export * from "./blob.ts";
export * from "./artifact.ts";
export * from "./pairing.ts";
export * from "./device.ts";
export * from "./sensor.ts";
export * from "./push.ts";
export * from "./live-activity.ts";
export * from "./session.ts";
export * from "./session-log.ts";
export * from "./spill.ts";
export * from "./updates.ts";
export * from "./permission-reply.ts";
export * from "./permission.ts";
export * from "./model.ts";
export * from "./mcp.ts";
export * from "./skills.ts";
export * from "./tools.ts";
export * from "./hooks.ts";
export * from "./apps-proxy.ts";
export * from "./daemon.ts";
export * from "./relay.ts";
export * from "./apps-host.ts";
export * from "./apps-tunnel.ts";
export * from "./preview.ts";
export * from "./desktop.ts";
export * from "./watch.ts";
export * from "./web-grant.ts";
export * from "./web-mailbox.ts";
export * from "./web-payload.ts";
export * from "./methods.ts";
export * from "./compat/types.ts";
export { type WireCodec, codecFor, servesVersion, stepsFor } from "./compat/codec.ts";
