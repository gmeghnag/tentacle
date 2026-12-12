/**
 * The ONE line a scene is described by: the model's feedback from the tool AND
 * what an old client shows as the call's result. Structured fields ride along so
 * a row or a VoiceOver text formats from them, never by parsing `line`.
 */
import { sceneBounds, visibleIds } from "./geometry.ts";
import type { SceneSpec } from "./spec.ts";

export interface SceneSummary {
  line: string;
  /** Every object entry, children and groups included. */
  objects: number;
  variants: number;
  /** [w, h, d] metres of the visible base scene; null when nothing is visible. */
  size: [number, number, number] | null;
}

export function countObjects(spec: SceneSpec): number {
  const count = (list: readonly { children?: unknown }[]): number =>
    list.reduce<number>(
      (n, o) =>
        n + 1 + (Array.isArray(o.children) ? count(o.children as { children?: unknown }[]) : 0),
      0,
    );
  return count(spec.objects);
}

const fmt = (n: number): string => String(Number(n.toFixed(2)));

export function summarizeScene(
  spec: SceneSpec,
  opts: { notes?: readonly string[] } = {},
): SceneSummary {
  const objects = countObjects(spec);
  const variants = spec.variants?.length ?? 0;
  const b = sceneBounds(spec, visibleIds(spec));
  const size: [number, number, number] | null = b
    ? [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]]
    : null;
  const parts = [`${objects} ${objects === 1 ? "object" : "objects"}`];
  if (variants > 0) parts.push(`${variants} ${variants === 1 ? "variant" : "variants"}`);
  if (size) parts.push(`${size.map(fmt).join(" × ")} m`);
  const bodies = spec.physics?.bodies.filter((b) => b.type === "dynamic").length;
  if (bodies !== undefined) parts.push(`physics: ${bodies} ${bodies === 1 ? "body" : "bodies"}`);
  const moving = spec.motion?.parts.length;
  if (moving !== undefined) parts.push(`motion: ${moving} ${moving === 1 ? "part" : "parts"}`);
  let line = `Scene "${spec.title}": ${parts.join(", ")}`;
  if (opts.notes && opts.notes.length > 0) {
    line += `. Notes: ${opts.notes.join("; ")}`;
  }
  return { line, objects, variants, size };
}
