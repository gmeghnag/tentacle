/**
 * Recovers a scene3d call whose `objects` (or `variants`) arrived as a JSON
 * STRING (docs/fix/scene3d-stringified-objects.md), or whose `v` arrived as the
 * supported version in a string (`"1"`, `"1.0"` — docs/fix/scene3d-version-string.md).
 * Seen in the wild: the model closes the string late, so it holds the rest of
 * the object body too
 * (`[…],"materials":{…},"lights":…}`). Pure, never throws, one level only; it
 * only runs in the tool path, a viewer never repairs a stored scene.
 */
import { SCENE3D_CAPS } from "./spec.ts";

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
