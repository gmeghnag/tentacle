/**
 * The validator hook of the visuals table (docs/eval/visual-api.md V4): a spec
 * that did NOT come from our own tool (an MCP server's
 * `_meta["so.tentacle/visual"]`) is run through OUR validator and, if valid,
 * becomes the canonical artifact the built-in tool itself would present. Third
 * parties ship data, never code; a forged or invalid spec draws nothing.
 */
import { CHART_MIME_TYPE, canonicalChartJson, validateChartSpec } from "./chart/index.ts";
import { canonicalSceneJson } from "./scene3d/canonical.ts";
import { SCENE3D_MIME_TYPE } from "./scene3d/spec.ts";
import { validateScene } from "./scene3d/validate.ts";

/** The `_meta` key an MCP result carries a tentacle visual under. */
export const VISUAL_META_KEY = "so.tentacle/visual";
/** The envelope `{kind, v, spec}`'s own version. */
export const VISUAL_META_VERSION = 1;

export type VisualArtifact =
  | {
      readonly ok: true;
      readonly kind: string;
      readonly title: string;
      readonly mimeType: string;
      readonly bytes: Uint8Array;
    }
  | { readonly ok: false; readonly error: string };

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

/** Validate an envelope `{kind, v, spec}` into the canonical artifact, or say why not. */
export function visualArtifactOf(envelope: unknown): VisualArtifact {
  if (typeof envelope !== "object" || envelope === null || Array.isArray(envelope)) {
    return { ok: false, error: "not an object {kind, v, spec}" };
  }
  const { kind, v, spec } = envelope as Record<string, unknown>;
  if (v !== VISUAL_META_VERSION) {
    return { ok: false, error: `v must be ${VISUAL_META_VERSION}` };
  }
  if (kind === "chart") {
    const r = validateChartSpec(spec);
    if (!r.ok) return { ok: false, error: r.errors.join("; ") };
    return {
      ok: true,
      kind: "chart",
      title: r.spec.title,
      mimeType: CHART_MIME_TYPE,
      bytes: enc(canonicalChartJson(r.spec)),
    };
  }
  if (kind === "scene3d") {
    const r = validateScene(spec, { mode: "tool" });
    if (!r.ok) return { ok: false, error: r.errors.join("; ") };
    return {
      ok: true,
      kind: "scene3d",
      title: r.spec.title,
      mimeType: SCENE3D_MIME_TYPE,
      bytes: enc(canonicalSceneJson(r.spec)),
    };
  }
  return { ok: false, error: `unknown kind ${JSON.stringify(String(kind)).slice(0, 40)}` };
}
