/**
 * The ONE table of the session's built-in visuals (docs/feat/visual-api.md V1):
 * every per-client name list a visual must join derives from it, so a new
 * visual is one entry here plus its renderers — never a hunt through the lists
 * (the `visuals` tool group, the never-to-a-child rule, the TUI's solo rows,
 * the phone's summarised rows).
 *
 * Pure data, no I/O, no Node — the TUI and the phone's bundle read it through
 * `@tentacle/core` (they never import `@tentacle/tools`).
 */

export interface VisualKind {
  /** The visual's name, which is also the client renderer registry's key. */
  readonly kind: string;
  /** The tool that draws it (or presents it, for `present`). */
  readonly tool: string;
  /**
   * On-demand FORMAT tools (no args, they return a guide: `scene3d_motion`).
   * They share the `visuals` group with the drawing tool, but draw nothing, so
   * they are neither a solo row nor withheld from a child.
   */
  readonly formatTools: readonly string[];
  /**
   * The artifact kind the drawing tool presents (`protocol/artifact.ts`
   * `ARTIFACT_KINDS`), when it presents ONE fixed kind; `present` presents any.
   */
  readonly artifactKind?: string;
  /** The row's one-line summary is the call's `title` arg, never its spec. */
  readonly titleSummary: boolean;
}

/** In the `visuals` group's order (docs/feat/tool-toggles.md D1). */
export const VISUAL_KINDS: readonly VisualKind[] = [
  { kind: "chart", tool: "chart", formatTools: [], artifactKind: "chart", titleSummary: true },
  { kind: "diagram", tool: "diagram", formatTools: [], titleSummary: true },
  {
    kind: "scene3d",
    tool: "scene3d",
    formatTools: ["scene3d_physics", "scene3d_motion"],
    artifactKind: "scene3d",
    titleSummary: true,
  },
  { kind: "present", tool: "present", formatTools: [], titleSummary: false },
];

/** Every tool of the `visuals` group: drawing tools, each followed by its format tools. */
export function visualGroupTools(table: readonly VisualKind[] = VISUAL_KINDS): string[] {
  return table.flatMap((v) => [v.tool, ...v.formatTools]);
}

/**
 * The tools that draw in the USER's transcript: never given to a child (a
 * child's steps are not rows there, docs/feat/model-charts.md D3) and always a
 * row of their own in the TUI's grouping (they draw themselves).
 */
export function visualDrawTools(table: readonly VisualKind[] = VISUAL_KINDS): string[] {
  return table.map((v) => v.tool);
}

/** The tools whose row summary is their `title` arg (the phone/TUI subtitle). */
export function visualTitledTools(table: readonly VisualKind[] = VISUAL_KINDS): string[] {
  return table.filter((v) => v.titleSummary).map((v) => v.tool);
}

/** The visual a tool NAME draws, or `undefined` (MCP, unknown, a format tool). */
export function visualKindOfTool(
  name: string,
  table: readonly VisualKind[] = VISUAL_KINDS,
): VisualKind | undefined {
  return table.find((v) => v.tool === name);
}

/**
 * A client's renderer-registry resolution (V2): the visual a tool row is drawn
 * as INLINE, among the kinds this client has a renderer for, or `undefined` ⇒
 * that client's generic tool row (which already shows an attached artifact's
 * card). By tool NAME: an MCP row never resolves to a built-in renderer.
 */
export function inlineVisualOf<K extends string>(
  toolName: string,
  rendered: readonly K[],
  table: readonly VisualKind[] = VISUAL_KINDS,
): K | undefined {
  const kind = visualKindOfTool(toolName, table)?.kind;
  return rendered.find((k) => k === kind);
}

/** The visual an ARTIFACT kind is drawn as, or `undefined` (a plain artifact card). */
export function visualKindOfArtifact(
  artifactKind: string,
  table: readonly VisualKind[] = VISUAL_KINDS,
): VisualKind | undefined {
  return table.find((v) => v.artifactKind === artifactKind);
}
