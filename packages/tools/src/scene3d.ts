/**
 * The model's `scene3d` tool (docs/feat/scene3d-core.md, slice S1): a 3D scene as
 * declarative JSON — a room, a balcony, furniture, a staircase.
 *
 * Like `chart`, the spec IS the call's arguments, so a client draws from the
 * row it already has and nothing here touches the wire or a protocol bump. The
 * tool's job is the model's feedback: validate (every error with its fix), then
 * ONE summary line. A valid scene is ALSO presented as a `scene3d` artifact —
 * its canonical JSON — so the gallery keeps it after compaction
 * (docs/feat/scene3d-gallery.md); a failed present is a note, never an error.
 *
 * `permission: "none"`: a scene is showing, never acting (AGENTS §7 — a pod can
 * forge the arguments; a client re-validates in `client` mode before drawing).
 */
import type { Tool, ToolContext, ToolResult } from "@tentacle/core";
import {
  SCENE3D_JSON_SCHEMA,
  SCENE3D_MIME_TYPE,
  type SceneSpec,
  canonicalSceneJson,
  decodeStringifiedFields,
  summarizeScene,
  validateScene,
} from "@tentacle/core";
import { z } from "zod";

export const SCENE3D_TOOL_NAME = "scene3d";

/** Appended to the registry's JSON error when the raw arguments carry NaN/Infinity. */
export const SCENE3D_ARGUMENTS_HINT = "NaN/Infinity are not JSON — write a finite number in metres";

export function scene3dArgumentsHint(rawArguments: string): string | undefined {
  return /\b(NaN|Infinity|undefined)\b/.test(rawArguments) ? SCENE3D_ARGUMENTS_HINT : undefined;
}

const DESCRIPTION = `Draw an interactive 3D scene in the conversation: the user sees it inline, rotates and zooms it, and switches your variants.

When to use it: a physical thing with real measures — a room, a balcony, furniture, a staircase, an object. Not for charts or diagrams.

Coordinates: metres, y is UP, the floor is y=0, right-handed; "at" is the CENTRE of a box/sphere/cylinder; rotations in DEGREES. Every object is a primitive: box (size [w,h,d]), cylinder (radius, height; radiusTop/radiusBottom for a cone), sphere (radius), plane (size [w,d], horizontal), extrusion (a 2D polygon "profile" [[x,y],…] in the x/y plane extruded along +z by "depth"; optional "holes"), lathe (a profile [[radius,y],…] revolved around the y axis), group (children; transforms compose). Colours/finish live in named "materials" (color, roughness, metalness, opacity — no textures); objects refer to them by name. Lights: a preset (day, evening, night, studio) plus up to 8 extra lights. Give "dimensions" for the measures that matter (the label is your text) and "labels" to name parts. A dimension or label about one object gets "for":"<that object's id>", so it hides when the object is hidden. A room needs "wall":true on its walls: the viewer cuts away the ones facing the camera so the inside stays visible. The camera only gives the view direction; the app frames the whole scene.

Variants are EXCLUSIVE presets the user taps one at a time ("Evening", "Awning", "Top view"): each overrides the base scene — show/hide object ids, per-object material, light preset, camera. The base scene is already the "Default" button — never add a variant for it. One preset per view the user asked for; add a combination of two presets only if they asked for it. Objects shown only in a variant are "hidden": true in the base.

Example:
{"v":1,"title":"Balcony","units":"m","objects":[{"id":"slab","type":"box","size":[4.2,0.15,1.3],"at":[0,0.075,0],"material":"concrete"},{"id":"railing","type":"extrusion","profile":[[0,0],[4.2,0],[4.2,1.0],[0,1.0]],"depth":0.02,"at":[-2.1,0.15,0.64],"material":"glass"},{"id":"pot","type":"lathe","profile":[[0.12,0],[0.16,0.35],[0.15,0.36]],"at":[1.6,0.15,0.3],"material":"clay"},{"id":"awning","type":"box","size":[4.2,0.02,1.4],"at":[0,2.6,0.1],"rotate":[-12,0,0],"material":"canvas","hidden":true},{"id":"table","type":"group","at":[0,0.15,0],"children":[{"type":"cylinder","radius":0.35,"height":0.03,"at":[0,0.72,0],"material":"metal"},{"type":"cylinder","radius":0.03,"height":0.7,"at":[0,0.35,0],"material":"metal"}]}],"materials":{"concrete":{"color":"#b9b4ab","roughness":0.9},"glass":{"color":"#cfe8f0","opacity":0.3},"clay":{"color":"#b5651d"},"canvas":{"color":"#c0392b"},"metal":{"color":"#555555","metalness":0.8}},"lights":{"preset":"day"},"camera":{"position":[3,2.2,4],"target":[0,0.8,0]},"dimensions":[{"from":[-2.1,0.15,0.65],"to":[2.1,0.15,0.65],"label":"4.20 m"}],"labels":[{"at":[1.6,0.6,0.3],"text":"pot","for":"pot"}],"variants":[{"name":"Evening","lights":{"preset":"evening"}},{"name":"Awning","show":["awning"]},{"name":"Top view","camera":{"position":[0,6,0.01],"target":[0,0,0]}}]}

Limits: ≤ 500 objects, groups ≤ 8 deep, ≤ 64 points per profile, segments 3–64, ≤ 12 variants, ≤ 50 labels and dimensions, the whole scene ≤ 64 KiB. Returns one line saying what the user now sees; if something is wrong you get every error with its fix — correct them all and call again.`;

// Permissive on purpose: the validator owns every error, with its fix.
const inputSchema = z.record(z.unknown());

export const scene3dTool: Tool<Record<string, unknown>> = {
  name: SCENE3D_TOOL_NAME,
  description: DESCRIPTION,
  inputSchema,
  jsonSchema: SCENE3D_JSON_SCHEMA,
  argumentsHint: scene3dArgumentsHint,
  permission: "none",
  // Touches no resource: two scenes never conflict.
  concurrency: () => [],
  async execute(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
    // A field the model sent as a JSON string is recovered and SAID so; the
    // artifact is the canonical re-serialization either way.
    const decoded = decodeStringifiedFields(input);
    const validation = validateScene(decoded.input, { mode: "tool" });
    if (!validation.ok) {
      return { content: [...decoded.notes, ...validation.errors].join("\n"), isError: true };
    }
    const note = await presentScene(validation.spec, ctx);
    const notes = [...decoded.notes, ...validation.notes, ...(note === undefined ? [] : [note])];
    return { content: summarizeScene(validation.spec, { notes }).line };
  },
};

/**
 * The artifact registration (the `presentChart` shape): `undefined` when there is
 * no store (a sub-agent, a one-shot, an older daemon) or when it accepted the
 * scene, else the note the model reads. CANONICAL bytes, never the model's text:
 * they are what a client re-validates. Never throws — a store failure may not
 * cost the model its scene.
 */
async function presentScene(spec: SceneSpec, ctx: ToolContext): Promise<string | undefined> {
  const sink = ctx.artifacts;
  if (sink === undefined) {
    return undefined;
  }
  try {
    await sink.present({
      title: spec.title,
      bytes: new TextEncoder().encode(canonicalSceneJson(spec)),
      mimeType: SCENE3D_MIME_TYPE,
      kind: "scene3d",
      callId: ctx.toolCallId ?? SCENE3D_TOOL_NAME,
    });
    return undefined;
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return `not added to the gallery (the scene is still shown): ${why}`;
  }
}
