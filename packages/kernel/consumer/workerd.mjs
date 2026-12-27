// Run the bundled worker (dist/worker.js) on workerd via miniflare and check the journey.
import { readFileSync } from "node:fs";
import { Miniflare } from "miniflare";
import { check } from "./scenario.mjs";

const fx = JSON.parse(
  readFileSync(new URL("../test/fixtures/journey.json", import.meta.url), "utf8"),
);
const mf = new Miniflare({
  modules: true,
  scriptPath: new URL("./dist/worker.js", import.meta.url).pathname,
  compatibilityDate: "2025-01-01",
});
try {
  const res = await mf.dispatchFetch("http://devkit.test/");
  const body = /** @type {{ ok: boolean, outcome?: unknown, error?: string }} */ (await res.json());
  const failures = body.ok ? check(body.outcome, fx) : [`the worker threw: ${body.error}`];
  if (failures.length > 0) {
    console.error(`devkit journey FAILED on workerd:\n- ${failures.join("\n- ")}`);
    process.exitCode = 1;
  } else {
    console.log("devkit journey OK on workerd");
  }
} finally {
  await mf.dispose();
}
