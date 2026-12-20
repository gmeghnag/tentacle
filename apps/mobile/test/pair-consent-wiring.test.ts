/**
 * The permission's WIRING (docs/feat/app-privacy-consent.md). `App.tsx` imports
 * React Native (Flow), so Bun cannot load it: the steps are tested in
 * `pair-consent.test.ts`, and this pins that every way into pairing passes
 * through the gate and that nothing outside it can contact a computer.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CONSENT_COPY, PRIVACY_POLICY_URL } from "../src/pair-consent.ts";
import { initialRoute } from "../src/routes.ts";

const ROOT = join(import.meta.dir, "..");
/** Comments name the same symbols, so only code counts. */
const code = (file: string): string =>
  readFileSync(join(ROOT, file), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n");
const app = code("App.tsx");
const count = (text: string, needle: string): number => text.split(needle).length - 1;

/** A top-level function's source, up to the next one. */
function body(name: string): string {
  const at = app.indexOf(`function ${name}(`);
  expect(at).toBeGreaterThan(-1);
  const next = app.slice(at + 1).search(/\n(?:async )?function /);
  return app.slice(at, next === -1 ? undefined : at + 1 + next);
}

describe("nothing is contacted before Continue", () => {
  test("the pairing is mounted in one place: the gate, on the `pair` step only", () => {
    const gate = body("PairGate");
    expect(count(app, "<PairRoute")).toBe(1);
    expect(gate).toMatch(/if \(step === "pair"\) \{\s*return <PairRoute \{\.\.\.props\} \/>;\s*\}/);
    expect(gate).toContain('PAIR_CONSENT.known() ? "pair" : "reading"');
  });

  test("only the mounted pairing dials, opens its camera or reads a line", () => {
    const pairing = body("PairRoute");
    for (const call of ["runPairing({", "dial: phoneDial", "usePairingCamera(", "<PairScreen"]) {
      expect(count(app, call)).toBe(1);
      expect(pairing).toContain(call);
    }
    const callers = readdirSync(join(ROOT, "src"), { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file))
      .filter((file) => /(?<!function )\brunPairing\(/.test(code(join("src", file))));
    expect(callers).toEqual([]);
  });

  test("Continue is stored; Not now and Read again store nothing", () => {
    const gate = body("PairGate");
    expect(count(app, "PAIR_CONSENT.allow()")).toBe(1);
    const allow = gate.slice(gate.indexOf("onAllow="), gate.indexOf("onRefuse="));
    expect(allow).toContain("PAIR_CONSENT.allow()");
    expect(allow).toContain('dispatch({ type: "continue" })');
    expect(gate).toContain('onRefuse={() => dispatch({ type: "not-now" })}');
    expect(gate).toContain('onReadAgain={() => dispatch({ type: "read-again" })}');
  });
});

describe("every way into pairing is the gated route", () => {
  const at = app.indexOf('name="Pair"');
  const screen = app.slice(at, app.indexOf("</Stack.Screen>", at));

  test("the `Pair` route draws the gate, and it is the only one", () => {
    expect(count(app, 'name="Pair"')).toBe(1);
    expect(count(app, "<PairGate")).toBe(1);
    expect(screen).toContain("<PairGate");
  });

  test("the first start and the last removal open it", () => {
    expect(initialRoute([])).toBe("Pair");
    expect(app).toContain('navigation.reset({ index: 0, routes: [{ name: "Pair" }] })');
  });

  test("add a computer and Pair again open it", () => {
    expect(count(app, 'navigation.navigate("Pair", undefined)')).toBe(2);
    expect(app).toContain('navigation.navigate("Pair", { again: row.id, againName: row.label })');
  });

  test("a link, warm or parked at a cold start, opens it with its line", () => {
    expect(app).toContain('navigationRef.navigate("Pair", { linkText: decision.text })');
    expect(app).toContain('navigationRef.navigate("Pair", { linkText: text })');
  });

  test("the line waits in the ROUTE, so it survives Not now and goes on after Continue", () => {
    expect(screen).toContain("linkText: route.params.linkText");
    expect(app).not.toContain("setParams(");
  });

  test("the lock covers the gate too: a link under the lock finds it after the unlock", () => {
    const navigator = app.indexOf("<NavigationContainer");
    expect(app.lastIndexOf("<LockGate", navigator)).toBeGreaterThan(-1);
    expect(app.indexOf("</NavigationContainer>")).toBeLessThan(app.lastIndexOf("</LockGate>"));
  });
});

describe("the privacy policy", () => {
  test("one address, opened in the browser from the question, the form and Settings", () => {
    expect(PRIVACY_POLICY_URL).toBe("https://tentacle.so/privacy");
    const link = code("src/ui/PrivacyLink.tsx");
    expect(link).toContain("openPolicy({");
    expect(link).toContain("open: (url) => Linking.openURL(url)");
    expect(link).toContain("Alert.alert(title, message,");
    expect(link).toContain("Clipboard.setStringAsync(message)");
    expect(code("src/screens/PairConsentScreen.tsx")).toContain("<PrivacyLink");
    expect(code("src/screens/PairScreen.tsx")).toContain("<PrivacyLink");
    const settings = code("src/screens/SettingsScreen.tsx");
    const row = settings.indexOf('testID="privacy-policy"');
    expect(row).toBeGreaterThan(settings.indexOf('testID="export-logs"'));
    expect(settings.slice(row)).toContain("openPrivacyPolicy");
    expect(settings.slice(row)).not.toContain("<BandSection");
  });

  test("the question says where the words go, and that Continue allows it", () => {
    const said = CONSENT_COPY.body.join(" ");
    expect(said).toContain("goes to your computer, then to the AI model");
    expect(said).toContain("such as Anthropic");
    expect(said).toContain("Tap “Continue” to allow this.");
  });
});

describe("the change between the question and «Pairing is off»", () => {
  const screen = code("src/screens/PairConsentScreen.tsx");

  test("each step starts at its top: the scroll view is a new one", () => {
    expect(screen).toMatch(/<ScrollView\s+key=\{step\}/);
  });

  test("no paragraph loses its last line at the largest text sizes", () => {
    // The padding makes Yoga round the paragraph's height up, never a pixel down.
    expect(screen).toMatch(/style=\{\[typography\.body, styles\.paragraph,/);
    expect(screen).toContain("paragraph: { paddingBottom: 0.1 }");
  });

  test("VoiceOver is told, in both directions, after its own focus change", () => {
    expect(screen).toMatch(/onRefuse\(\);\s*announce\(CONSENT_COPY\.refusedTitle\);/);
    expect(screen).toMatch(/onReadAgain\(\);\s*announce\(CONSENT_COPY\.title\);/);
    expect(screen).toContain(
      "AccessibilityInfo.announceForAccessibilityWithOptions(title, { queue: true })",
    );
  });
});
