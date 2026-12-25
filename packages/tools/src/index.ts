/**
 * `@tentacle/tools` — the tool registry and built-in host tools.
 */
export * from "./registry.ts";
export * from "./builtins.ts";
export * from "./background.ts";
export * from "./agent-status.ts";
export * from "./agent-control.ts";
export * from "./task.ts";
export * from "./skill.ts";
export * from "./context-reset.ts";
export * from "./move-session.ts";
export * from "./schedule.ts";
export * from "./tool-arguments.ts";
export * from "./workload-shell.ts";
export * from "./workload-shell-frame.ts";
export * from "./concurrency.ts";
export * from "./search.ts";
export * from "./search-tool.ts";
export * from "./chart.ts";
// The model's 3D scene (docs/feat/scene3d-core.md; registered with its first
// client, the phone, in docs/feat/scene3d-phone-viewer.md).
export * from "./scene3d.ts";
// Its physics format, on demand (docs/feat/scene3d-physics.md OD1).
export * from "./scene3d-physics.ts";
// Its motion format (mechanisms), on demand (docs/eval/scene3d-motion.md OD3).
export * from "./scene3d-motion.ts";
// The model's Mermaid diagram (docs/feat/model-diagrams.md D2). Mermaid itself is
// imported lazily, on the first parse — never through this index.
export * from "./diagram.ts";
export * from "./diagram-parse.ts";
export * from "./subagent-tools.ts";
export * from "./present.ts";
export * from "./image-view.ts";
// HEIC → JPEG through the OS's own decoder (docs/feat/image-heic.md D3); the
// child edge both hosts share.
export * from "./heic-child.ts";
export * from "./heic-convert.ts";
export * from "./browser.ts";
// The read-only desktop tools and their native helper's wire (docs/feat/desktop-control.md, D1).
export * from "./desktop-typed.ts";
export * from "./desktop-wire.ts";
export * from "./desktop.ts";
// The lease store (d3b): the daemon's link owns ONE per helper, and the tools
// take it — it is not a tool, so it is exported beside them.
export * from "./desktop-leases.ts";
export * from "./desktop-views.ts";
// The paired phone's read-only sensor tools (docs/feat/mobile-sensors-tools.md D5).
export * from "./sensors.ts";
export * from "./a2a-add-agent.ts";
export * from "./app-publish.ts";
export * from "./container-preview.ts";
export * from "./container-share.ts";
// PDF text extraction (docs/feat/pdf-read.md D2). Main-thread API only: pdf.js
// itself loads inside the worker, never through this index.
export * from "./pdf/extract.ts";
export * from "./workflow.ts";
