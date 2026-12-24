/** docs/fix/guard-unavailable-notice.md: the startup lines of refused keys, through `configNotices`. */
import { expect, test } from "bun:test";
import { type RefusedConfigKey, planDecision } from "@tentacle/config";
import { configNotices } from "../src/config-notices.ts";

const lines = (refusedConfigKeys: readonly RefusedConfigKey[]) =>
  configNotices({ autoTitle: false, refusedConfigKeys }).map((n) =>
    typeof n === "string" ? n : n.text,
  );

test("a foreign file with five decision keys is ONE line, with the right consequence", () => {
  const plan = planDecision(
    {
      decision: { url: "http://x/d", apiKey: "k", model: "m", timeoutMs: 5 },
      guard: { allowAt: 0.9 },
    },
    "/c/config.jsonc",
    "it is inside the project /p",
  );
  const out = lines(plan.refused);
  expect(out.length).toBe(1);
  expect(out[0]).toContain("No guardrail runs");
  expect(out[0]).not.toContain("per app");
});

test("the desktop's line is unchanged, byte for byte", () => {
  expect(
    lines([
      {
        path: "desktop.autoAllowApps",
        file: "/c/config.jsonc",
        reason: "it is inside the project /p",
      },
    ]),
  ).toEqual([
    "⚠ desktop.autoAllowApps is ignored: it counts only in your own config, and /c/config.jsonc may not be yours (it is inside the project /p). One question per app, as by default",
  ]);
});
