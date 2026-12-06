/**
 * Maestro does not pre-grant iOS notifications, so every flow that pairs from a
 * clean install meets the app's own push explainer and has to answer it
 * (docs/fix/mobile-e2e-push-permission-regression.md). Read from the flow
 * sources: a forgotten step or a copy edit is red here, not on a simulator.
 */
import { describe, expect, test } from "bun:test";
import { PUSH_ASK_CONTINUE, PUSH_ASK_LATER, PUSH_ASK_TITLE } from "../src/push-registration.ts";

const FLOWS = `${import.meta.dir}/../e2e/flows`;
/** Answers «Not now» itself, on purpose. */
const DECLINES = "49-push-ask-undetermined.yaml";
/** Never shows the explainer: Maestro's Android `launchApp` grants POST_NOTIFICATIONS, so it stays granted. */
const ANDROID_GRANTED = "android-pq.yaml";

const read = (name: string) =>
  Bun.file(`${FLOWS}/${name}`)
    .text()
    .catch(() => "");

/** The flow without its comment lines, so prose never satisfies an assertion. */
const code = (source: string) =>
  source
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");

/** The top-level steps of a flow, each with its indented body. */
const steps = (source: string) =>
  code(source)
    .split(/^(?=- )/m)
    .map((step) => step.trimEnd());

const names = [...new Bun.Glob("*.yaml").scanSync(FLOWS)].sort();
const flows = await Promise.all(names.map(async (name) => ({ name, source: await read(name) })));
const cleanPairing = flows.filter(({ source }) => {
  const text = code(source);
  return text.includes("clearState: true") && text.includes('file: "pair-answer.js"');
});

describe("e2e flows answer the push explainer", () => {
  test("every clean-install pairing flow runs _push-allow right after pair-answer", () => {
    const checked = cleanPairing.filter(
      ({ name }) => name !== DECLINES && name !== ANDROID_GRANTED,
    );
    // The scan itself must see the flows, or the next assertion is vacuous.
    expect(checked.map(({ name }) => name)).toContain("_pair.yaml");
    const missing = checked
      .filter(({ source }) => {
        const all = steps(source);
        const answer = all.findIndex((step) => step.includes('file: "pair-answer.js"'));
        return all[answer + 1] !== "- runFlow: _push-allow.yaml";
      })
      .map(({ name }) => name);
    expect(missing).toEqual([]);
  });

  test("the Android flow asserts the explainer never shows", async () => {
    expect(code(await read(ANDROID_GRANTED))).toContain(`- assertNotVisible: "${PUSH_ASK_TITLE}"`);
  });

  test("the declining flow answers the explainer itself", async () => {
    expect(code(await read(DECLINES))).toContain(`- tapOn: "${PUSH_ASK_LATER}"`);
  });

  test("_push-allow waits for the app's explainer and continues, unconditionally", async () => {
    const subflow = code(await read("_push-allow.yaml"));
    expect(subflow).toContain(`visible: "${PUSH_ASK_TITLE}"`);
    expect(subflow).toContain(`- tapOn: "${PUSH_ASK_CONTINUE}"`);
    expect(subflow).toContain(`notVisible: "${PUSH_ASK_TITLE}"`);
    // A conditional step would race the alert, and could drop the ask silently.
    expect(subflow).not.toMatch(/\b(optional|when):/);
  });
});
