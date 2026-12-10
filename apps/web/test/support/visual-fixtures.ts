/** Tool-row fixtures for the inline-visuals tests (docs/feat/web-inline-visuals.md). */
import { DIAGRAM_RESULT_PREFIX, diagramModel, lintDiagram, summarizeDiagram } from "@tentacle/core";
import type { ArtifactMeta } from "@tentacle/protocol";
import type { ToolRow } from "../../../mobile/src/transcript-rows.ts";
import { REVENUE } from "../../../mobile/test/chart-fixtures.ts";

export const DIAGRAM_SOURCE =
  "flowchart TD\n  A[Richiesta] --> B{Token valido?}\n  B -->|si| C[Ok]\n  B -->|no| D[Errore]";

const DIAGRAM_LINE = (() => {
  const lint = lintDiagram(DIAGRAM_SOURCE);
  if (!lint.ok) throw new Error("the fixture source must lint");
  return summarizeDiagram(diagramModel(lint.canonical, lint.type), lint.type, {
    title: "Flusso di login",
  }).line;
})();

export const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

const base = (key: string, name: string, args: string): ToolRow =>
  ({ kind: "tool", key, id: key, name, label: name, args, status: "ok" }) as unknown as ToolRow;

export const chartRow = (key = "c1", over: Partial<ToolRow> = {}): ToolRow =>
  ({ ...base(key, "chart", JSON.stringify(REVENUE)), output: "ok", ...over }) as ToolRow;

export const diagramRow = (key = "d1", over: Partial<ToolRow> = {}): ToolRow =>
  ({
    ...base(key, "diagram", JSON.stringify({ title: "Flusso di login", mermaid: DIAGRAM_SOURCE })),
    output: DIAGRAM_LINE,
    ...over,
  }) as ToolRow;

export const meta = (over: Partial<ArtifactMeta> = {}): ArtifactMeta => ({
  artifactId: "a1",
  version: 1,
  sha256: "0".repeat(64),
  size: PNG.length,
  mimeType: "image/png",
  kind: "image",
  title: "Foto del balcone",
  callId: "i1",
  createdAt: 1,
  ...over,
});

export const imageRow = (key = "i1", over: Partial<ToolRow> = {}): ToolRow =>
  ({ ...base(key, "present", "{}"), output: "presented", artifact: meta(), ...over }) as ToolRow;

export const bashRow = (key = "b1"): ToolRow => base(key, "bash", "{}");

export { DIAGRAM_RESULT_PREFIX };
