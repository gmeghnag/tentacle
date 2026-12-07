/**
 * `session/profiles` / `session/set_profile` shapes (docs/feat/model-providers-s4.md
 * D1): `name: null` is the base file, every list is bounded, unknown fields strip.
 */
import { describe, expect, test } from "bun:test";
import {
  ProfilesResultSchema,
  SetProfileParamsSchema,
  SetProfileResultSchema,
} from "../src/index.ts";

const row = { name: "work", label: "work", restart: [] as string[] };

describe("profiles wire", () => {
  test("set_profile takes a name or null, never empty or too long", () => {
    expect(SetProfileParamsSchema.parse({ sessionId: "s", name: "work" }).name).toBe("work");
    expect(SetProfileParamsSchema.parse({ sessionId: "s", name: null }).name).toBeNull();
    expect(() => SetProfileParamsSchema.parse({ sessionId: "s", name: "" })).toThrow();
    expect(() => SetProfileParamsSchema.parse({ sessionId: "s", name: "a".repeat(65) })).toThrow();
    // An omitted name is refused, never read as "the base".
    expect(() => SetProfileParamsSchema.parse({ sessionId: "s" })).toThrow();
  });

  test("the listing is bounded: 64 rows, 32 restart keys", () => {
    const ok = { start: null, active: null, profiles: Array.from({ length: 64 }, () => row) };
    expect(ProfilesResultSchema.parse(ok).profiles).toHaveLength(64);
    expect(() => ProfilesResultSchema.parse({ ...ok, profiles: [...ok.profiles, row] })).toThrow();
    const keys = Array.from({ length: 33 }, (_, index) => `k${index}`);
    expect(() =>
      ProfilesResultSchema.parse({
        start: null,
        active: null,
        profiles: [{ ...row, restart: keys }],
      }),
    ).toThrow();
    expect(() =>
      SetProfileResultSchema.parse({ active: null, model: "m", contextWindow: 1, restart: keys }),
    ).toThrow();
  });

  test("unknown fields strip (forward compat)", () => {
    const parsed = ProfilesResultSchema.parse({
      start: null,
      active: null,
      extra: 1,
      profiles: [{ ...row, color: "red" }],
    });
    expect("extra" in parsed).toBe(false);
    expect("color" in (parsed.profiles[0] ?? {})).toBe(false);
  });
});
