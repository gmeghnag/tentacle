/**
 * The desktop's state reaches a client twice: in the snapshot (`DesktopLeaseStateSchema`)
 * and live (the `desktop_lease` update). Both strip what they do not name, so a field
 * added to one and forgotten in the other is lost with no error: `pictureEnded` was, and
 * the phone never heard live that a site had ended the picture.
 */
import { expect, test } from "bun:test";
import type { ZodTypeAny } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import * as P from "../src/index.ts";

/** Each field as the wire says it. */
function fieldsOf(schema: ZodTypeAny): Record<string, unknown> {
  const { properties } = zodToJsonSchema(schema, { $refStrategy: "none" }) as {
    properties?: Record<string, unknown>;
  };
  return properties ?? {};
}

// Mutation: drop a field from either schema, or give it another shape → red, by name.
test("the live update carries every field of the state, with the same shape", () => {
  const { type, ...update } = fieldsOf(P.DesktopLeaseUpdateSchema);
  expect(type).toMatchObject({ const: "desktop_lease" });
  const state = fieldsOf(P.DesktopLeaseStateSchema);
  expect(Object.keys(state).length).toBeGreaterThan(5);
  expect(update).toEqual(state);
});

test("a site that ended the picture is said live", () => {
  const update = { type: "desktop_lease", pictureEnded: "never-page" } as const;
  expect(P.DesktopLeaseUpdateSchema.parse(update)).toEqual(update);
});
