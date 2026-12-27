// The core journey on Node (`node --test journey.mjs`) or Bun (`bun journey.mjs`),
// against the INSTALLED tarball: `@tentacle-so/devkit` resolves from node_modules.
import { readFileSync } from "node:fs";
import * as devkit from "@tentacle-so/devkit";
import * as devkitZod from "@tentacle-so/devkit/zod";
import { z } from "zod";
import { check, runJourney } from "./scenario.mjs";

const fx = JSON.parse(
  readFileSync(new URL("../test/fixtures/journey.json", import.meta.url), "utf8"),
);
const outcome = await runJourney(devkit, devkitZod, z, fx);
const failures = check(outcome, fx);

// Decision 4, enforced by the exports map: a deep import is not a path of the package.
if (typeof globalThis.Bun === "undefined") {
  try {
    await import("@tentacle-so/devkit/dist/loop.js");
    failures.push("a deep import (@tentacle-so/devkit/dist/loop.js) resolved");
  } catch (error) {
    if (/** @type {{ code?: string }} */ (error).code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") {
      failures.push(
        `a deep import failed with ${String(error)}, not ERR_PACKAGE_PATH_NOT_EXPORTED`,
      );
    }
  }
}

const runtime =
  typeof globalThis.Bun !== "undefined"
    ? `bun ${globalThis.Bun.version}`
    : `node ${process.version}`;
if (failures.length > 0) {
  console.error(`devkit journey FAILED on ${runtime}:\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log(`devkit journey OK on ${runtime}`);
