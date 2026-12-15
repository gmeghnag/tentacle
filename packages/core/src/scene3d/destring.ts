/**
 * Recovers a scene3d call whose `objects` (or `variants`) arrived as a JSON
 * STRING (docs/fix/scene3d-stringified-objects.md), or whose `v` arrived as the
 * supported version in a string (`"1"`, `"1.0"` — docs/fix/scene3d-version-string.md).
 * Seen in the wild: the model closes the string late, so it holds the rest of
 * the object body too
 * (`[…],"materials":{…},"lights":…}`). Pure, never throws, one level only.
 *
 * The repair runs in the tool AND in every row, through `validateSceneCall`, so
 * a row draws exactly the scene the tool accepted (docs/fix/scene3d-repaired-scene-rows.md).
 * It never accepts anything wider than these two repairs: the result still goes
 * through full `client`-mode validation (a pod can forge the args).
 */
import { SCENE3D_CAPS, type SceneValidation } from "./spec.ts";
import { validateScene } from "./validate.ts";

export interface DestringResult {
  input: Record<string, unknown>;
  /** What was repaired, for the model to read (empty = nothing was touched). */
  notes: string[];
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function decodeStringifiedFields(input: Record<string, unknown>): DestringResult {
  let out = input;
  const notes: string[] = [];
  const set = (key: string, value: unknown): void => {
    if (out === input) {
      out = { ...input };
    }
    out[key] = value;
  };

  // Only the supported version, in a string: nothing wider (`"2"`, `"1.5"`,
  // `" 1"`, `"01"` are left to the validator's clear error).
  if (typeof input.v === "string" && /^1(\.0+)?$/.test(input.v)) {
    set("v", 1);
    notes.push(
      `v arrived as the string "${input.v}" and was normalised to the number 1 — send "v":1 (a number) next time`,
    );
  }

  const objects = input.objects;
  if (typeof objects === "string" && objects.length <= SCENE3D_CAPS.maxBytes) {
    const plain = parse(objects);
    if (Array.isArray(plain)) {
      set("objects", plain);
      notes.push(
        "objects arrived as a string and was decoded — send the array itself next time, not a quoted string",
      );
    } else if (plain === undefined) {
      const tail = parse(`{"objects":${objects}`);
      if (isRecord(tail) && Array.isArray(tail.objects)) {
        const extra = Object.keys(tail).filter((k) => k !== "objects");
        if (extra.every((k) => !(k in input))) {
          set("objects", tail.objects);
          for (const k of extra) {
            set(k, tail[k]);
          }
          notes.push(
            `objects arrived as a string that also held ${extra.length > 0 ? extra.join("/") : "the rest of the scene"}: decoded — send the array itself and keep title, materials, lights, camera, variants as top-level fields beside it`,
          );
        }
      }
    }
  }

  const variants = input.variants;
  if (typeof variants === "string" && variants.length <= SCENE3D_CAPS.maxBytes) {
    const plain = parse(variants);
    if (Array.isArray(plain) && !("variants" in out && out.variants !== variants)) {
      set("variants", plain);
      notes.push(
        "variants arrived as a string and was decoded — send the array itself next time, not a quoted string",
      );
    }
  }

  return { input: out, notes };
}

/**
 * The scene a ROW derives for a call's raw, stored arguments: the tool's own
 * repair first (`decodeStringifiedFields`), then strict `client` validation.
 * `raw` that is not a plain object is validated as is, exactly as before. Pure
 * and deterministic in the args alone, so the row's scene is the tool's.
 */
export function validateSceneCall(raw: unknown): SceneValidation {
  return validateScene(isRecord(raw) ? decodeStringifiedFields(raw).input : raw, {
    mode: "client",
  });
}
