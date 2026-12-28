/**
 * The devkit's public surface, pinned (docs/feat/tentacle-devkit.md «Design —
 * S3b» 9, R1; decision 4): (1) the façade's runtime export names are exactly
 * the allowlist; (2) the published `.d.ts` closure is exactly an ALLOWLIST of
 * files (a provider, `retry`, `model`, `tool`, `loop`, `executor`… reached
 * from a public declaration fails here, naming the file) and imports no
 * package but `zod/v4/core`; (3) the declarations equal the committed
 * snapshot `api/devkit.api.d.ts` (`bun run devkit:api` rewrites it).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { SNAPSHOT, apiReport } from "../../../scripts/devkit-api.ts";
import * as facade from "../src/index.ts";

const RUNTIME_EXPORTS = [
  "ContextWindowFullError",
  "DevkitUsageError",
  "ImageVerifyUnavailableError",
  "ModelConnectionError",
  "ModelRequestError",
  "ModelServerError",
  "ModelStreamCutError",
  "ToolCallLeakError",
  "createAnthropic",
  "createOpenAICompatible",
  "defineTool",
  "runAgent",
];

const CLOSURE = [
  "devkit/errors.d.ts",
  "devkit/model.d.ts",
  "devkit/run.d.ts",
  "devkit/tool.d.ts",
  "devkit/types.d.ts",
  "errors.d.ts",
  "index.d.ts",
  "zod.d.ts",
];

describe("devkit API report", () => {
  const report = apiReport();

  test("the declaration emit has no diagnostics", () => {
    expect(report.diagnostics).toEqual([]);
  });

  test("1. the façade's runtime exports are exactly the allowlist", () => {
    expect(Object.keys(facade).sort()).toEqual(RUNTIME_EXPORTS);
  });

  test("2. the .d.ts closure is exactly the allowlist; the only package is zod/v4/core", () => {
    expect([...report.files.keys()].sort()).toEqual(CLOSURE);
    expect(report.externals).toEqual(["zod/v4/core"]);
  });

  test("3. the declarations equal the committed snapshot (bun run devkit:api)", () => {
    expect(report.text).toBe(readFileSync(SNAPSHOT, "utf8"));
  });
});
