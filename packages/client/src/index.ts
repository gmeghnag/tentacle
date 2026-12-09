/**
 * `@tentacle/client` — the client runtime. Connects to a daemon, performs
 * the handshake, and exposes a `RemoteSession` the Ink TUI consumes exactly like
 * a local `Session`, plus the WebSocket channel adapter and the wire↔local
 * mappings.
 */
// The ONE sub-agent name grammar, for the TUI (which does not depend on
// `@tentacle/protocol` at runtime): docs/feat/subagent-slug-model.md D4.
export { isSubagentName, SUBAGENT_NAME_MAX } from "@tentacle/protocol";
export * from "./address-dial.ts";
export * from "./apps.ts";
export * from "./previews.ts";
export * from "./constants.ts";
export * from "./link-machine.ts";
export * from "./mapping.ts";
export * from "./permission-map.ts";
export * from "./permission-router.ts";
export * from "./queue.ts";
export * from "./ws-channel.ts";
export * from "./remote-client.ts";
export * from "./auto-accept-link.ts";
export * from "./remote-session.ts";
export * from "./session-reducer.ts";
export * from "./version-mismatch.ts";
export * from "./workflows.ts";
export * from "./workflow-run-graph.ts";
export * from "./upload-window.ts";
export * from "./read-window.ts";
export * from "./watch.ts";
export * from "./image-input.ts";
export * from "./web-grants-view.ts";
export * from "./document-input.ts";
export * from "./laptop-images.ts";
export * from "./restore-images.ts";
export * from "./discovery.ts";
export * from "./schedules.ts";
export * from "./pending-capabilities.ts";
export * from "./browser-status-view.ts";
export * from "./ask-origin.ts";
export * from "./asker-line.ts";
export * from "./model-catalogue.ts";
