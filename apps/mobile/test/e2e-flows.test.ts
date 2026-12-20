/**
 * Flow guards (docs/feat/mobile-app-shell.md "Tests", extended by
 * docs/feat/mobile-session-view.md 12c; AGENTS §9): an e2e flow whose last
 * assertion is on a container that is on screen in EVERY state proves nothing.
 * Review round 1 finding 2 was exactly that — flow 05 "checked" a recovery by
 * asserting `sessions-list` (the ScrollView), so it passed while the list still
 * said "Reconnecting…".
 *
 * 12c adds the other half of the rule: every NEW flow must end on DAEMON truth
 * (a `runScript` whose body throws unless a hook says so), because RN's new
 * architecture exposes no text to XCUITest (plan P9) — an id on screen can only
 * say what the app DREW, never what the daemon DID.
 *
 * A line scan, not a YAML parse: the flows are flat and the guard only needs the
 * assertion ids, where a `runScript` sits among them, and what each script asserts.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseFlowMeta } from "../e2e/gate.ts";
import { ANDROID_PQ_FLOW } from "../e2e/kem-backend.ts";
import { VIEW_PAIRS } from "../e2e/live-picture-check.ts";
import { FAST_HOLDS } from "../e2e/mock-model.ts";
import { PERF_BUDGET, PERF_FLOW } from "../e2e/perf-budget.ts";
import { FLOWS } from "../e2e/run.ts";
import { wholePcText } from "../src/desktop-lease-view.ts";
import type { HubContext, HubEntries } from "../src/hub-actions.ts";
import { hubActions } from "../src/hub-actions.ts";
import { hubContextOf } from "../src/hub-session.ts";
import { sessionMeta } from "../src/session-groups.ts";
import type { SessionRow } from "../src/session-list.ts";

const FLOWS_DIR = join(import.meta.dir, "..", "e2e", "flows");

/** The flows this task owns (11a's are checked for the weaker rule only). */
const NEW_FLOWS = [
  "06-session-open",
  "07-prompt",
  "08-permission",
  "08b-permission-deny",
  "08c-permission-reply",
  "09-foreign-turn",
  "10-background-ask",
  "11-disconnect-mid-turn",
] as const;

/** 13d's compose flows: the same daemon-truth rule, plus their own list. */
const COMPOSE_FLOWS = [
  "12-steer",
  "13-send-now",
  "14-returned-mine",
  "15-returned-other",
  "16-offline-outbox",
  "17-outbox-changed",
  "18-photos",
  // docs/feat/mobile-ui-polish.md Slice 0 (B1/B2): the same rules — its own
  // session, an id inside the compose bar, the daemon's history last.
  "23-composer-keyboard",
] as const;

/**
 * The flows that end BEFORE a computer is paired: they pair through their own
 * steps rather than the shared prefix, and so have no `computer-<id>` to name.
 * 11b.1's three refusal/expiry/paste cases, and 11b.2's deep link (F-P17: the
 * link must stop at the review, so nothing is ever stored by it), and R6's relay-only flow.
 */
const PAIRING_FLOWS = [
  "12-pair-declined",
  "13-pair-expired",
  "14-pair-bad-text",
  "19-deep-link",
  "64-pair-consent",
  // R6's relay-only flow (docs/feat/mobile-relay.md): it opens its own window
  // (`pair-start-relay-only.js`, over a `--no-relay` record) rather than the
  // shared `_pair` prefix — it must, or the QR it proves would carry a direct
  // address too. Same "no `computer-<id>` from a shared prefix" consequence.
  "22-relay-only",
] as const;

/**
 * One assertion: `- assertVisible:` / `- assertNotVisible:`, or the `visible:` /
 * `notVisible:` block of an `extendedWaitUntil` (a WAIT is an assertion too — a
 * flow that only waits for its container asserts nothing about the content).
 */
interface Assertion {
  readonly kind: "assertVisible" | "assertNotVisible";
  readonly id: string;
  /** The `file:` of the `runScript` before it, if any (the step it follows). */
  readonly afterScript?: string;
}

function assertions(flow: string): readonly Assertion[] {
  const out: Assertion[] = [];
  let lastScript: string | undefined;
  let pending: Assertion["kind"] | undefined;
  for (const raw of flow.split("\n")) {
    const line = raw.trim();
    const kind =
      /^- (assertVisible|assertNotVisible):$/.exec(line)?.[1] ??
      (/^(visible|notVisible):$/.exec(line)?.[1] === "visible"
        ? "assertVisible"
        : /^(visible|notVisible):$/.exec(line)?.[1] === "notVisible"
          ? "assertNotVisible"
          : undefined);
    if (kind !== undefined) {
      pending = kind as Assertion["kind"];
      continue;
    }
    const script = /^file: "(.+)"$/.exec(line)?.[1];
    if (script !== undefined) {
      lastScript = script;
      pending = undefined;
      continue;
    }
    const id = /^id: "(.+)"$/.exec(line)?.[1];
    if (id !== undefined && pending !== undefined) {
      out.push({
        kind: pending,
        id,
        ...(lastScript === undefined ? {} : { afterScript: lastScript }),
      });
      pending = undefined;
    }
    // Any other structural line ends a pending wait (an id belongs to the key
    // directly above it, and `timeout:`/`optional:` close the block).
    if (line !== "" && !line.startsWith("#") && !line.startsWith("- ")) {
      pending = undefined;
    }
  }
  return out;
}

/** The shared session open (docs/fix/e2e-flaky-flows.md): `runFlow` it, never inline it. */
const OPEN_SESSION = "_open-session.yaml";

/** A `runFlow` of the shared open, with the session id it is given. */
const OPEN_SESSION_CALL =
  /- runFlow:\n {4}file: _open-session\.yaml\n {4}env:\n {6}SESSION_ID: (\S+)\n/g;

/** The shared tap on a session row (centred scroll + one tap), which `_open-session` runs too. */
const TAP_SESSION = "_tap-session.yaml";

/** A `runFlow` of the shared tap, with the session id it is given. */
const TAP_SESSION_CALL =
  /- runFlow:\n {4}file: _tap-session\.yaml\n {4}env:\n {6}SESSION_ID: (\S+)\n/g;

/**
 * The shared tap that CLOSES an open swipe row (fix/swipe-axis-lock, review
 * finding 1): one tap, no scroll, so it cannot close the row first (F14).
 */
const CLOSE_ROW = "_close-swipe-row.yaml";

/** A `runFlow` of the shared close, with the session id it is given. */
const CLOSE_ROW_CALL =
  /- runFlow:\n {4}file: _close-swipe-row\.yaml\n {4}env:\n {6}SESSION_ID: (\S+)\n/g;

/** A subflow's steps (after its `---`), with `${SESSION_ID}` set to `id`. */
function subflowSteps(file: string, id: string): string {
  const body = readFileSync(join(FLOWS_DIR, file), "utf8");
  return body.slice(body.indexOf("\n---\n") + "\n---\n".length).replaceAll("${SESSION_ID}", id);
}

/** A flow's text with each `runFlow` of the shared open, then of the shared tap, replaced by its steps. */
function withOpenInlined(text: string): string {
  return text
    .replace(OPEN_SESSION_CALL, (_call, id: string) => subflowSteps(OPEN_SESSION, id))
    .replace(TAP_SESSION_CALL, (_call, id: string) => subflowSteps(TAP_SESSION, id));
}

function readFlow(name: string): readonly Assertion[] {
  return assertions(withOpenInlined(readFileSync(join(FLOWS_DIR, `${name}.yaml`), "utf8")));
}

/** The `runScript` file names of a flow, in order (indented under `runScript:`). */
function scripts(name: string): readonly string[] {
  const flow = readFileSync(join(FLOWS_DIR, `${name}.yaml`), "utf8");
  return [...flow.matchAll(/^\s*file: "(.+)"$/gm)].flatMap((match) =>
    match[1] === undefined ? [] : [match[1]],
  );
}

/** A script's body, for the daemon-truth rules below. */
function scriptBody(file: string): string {
  return readFileSync(join(FLOWS_DIR, file), "utf8");
}

describe("flow 33 asserts the hub state it actually sets up (mobile-hub-tap review round 1)", () => {
  const body = readFileSync(join(FLOWS_DIR, "33-hub.yaml"), "utf8");
  const flow = readFlow("33-hub");

  test("tapping Activity asserts the fan's inline label, never a sheet or a stale notice", () => {
    // By this point the `HOLD hub` turn has been STOPPED and nothing else runs:
    // Activity is dimmed, so the FAN's own pill says «Nothing running» (`hub-flash.ts`,
    // the empty-action standard). `hub-notice` is the menu/VoiceOver path's line
    // and a Stop leaves a stale «Already finished» on it: asserting it passed on
    // that residue (fix/qa-2611). Nor may the sheet be asserted visible.
    expect(body).toContain('text: "Nothing running"');
    expect(flow.some((a) => a.id === "hub-notice" && a.kind === "assertVisible")).toBe(false);
    expect(flow.some((a) => a.id === "activity-sheet" && a.kind === "assertVisible")).toBe(false);
  });

  test("the tap really reached the fan's Activity item first", () => {
    // The label can only come from tapping the dimmed item.
    expect(body).toContain('id: "hub-item-activity"');
    expect(body.indexOf('id: "hub-item-activity"')).toBeLessThan(
      body.indexOf('text: "Nothing running"'),
    );
  });

  test("no comment still claims a tap opens Activity", () => {
    // The header said "a tap is still Activity", which this task makes false.
    expect(body).not.toContain("tap is still Activity");
    const runner = readFileSync(join(import.meta.dir, "..", "e2e", "run.ts"), "utf8");
    expect(runner).not.toContain("tap = Activity");
  });
});

describe("flow 05: the daemon-down recovery is actually asserted", () => {
  const flow = readFlow("05-daemon-down");
  const afterRestart = flow.filter((a) => a.afterScript === "05-start-serve.js");

  test("it asserts a seeded session row again, not just the ScrollView", () => {
    // `sessions-list` is on screen in every state: asserting it alone is vacuous.
    expect(afterRestart.some((a) => a.id.startsWith("session-"))).toBe(true);
  });

  test("it asserts the stale notice is GONE (a successful page clears it)", () => {
    expect(
      afterRestart.some((a) => a.kind === "assertNotVisible" && a.id === "sessions-stale"),
    ).toBe(true);
  });

  test("its last assertion is not the always-visible container", () => {
    const last = flow[flow.length - 1];
    expect(last?.id).not.toBe("sessions-list");
  });
});

describe("every flow asserts something narrower than its container", () => {
  test("no flow's only assertion is its own list/screen container", () => {
    for (const name of FLOWS) {
      const ids = new Set(readFlow(name).map((a) => a.id));
      expect(ids.size).toBeGreaterThan(1);
    }
  });

  test("no flow ENDS on the container it starts on", () => {
    // A flow that closes with `assertVisible: sessions-list` proves only that the
    // list is still on screen — the review's finding 2. Ending on a container is
    // allowed ONLY when a `runScript` follows it (a daemon-truth check is the real
    // last step then: `06-session-open`'s back-navigation case).
    const containers = new Set(["sessions-list", "computers-list", "session-view", "transcript"]);
    for (const name of FLOWS) {
      const flow = readFlow(name);
      const last = flow[flow.length - 1];
      if (last === undefined || !containers.has(last.id)) {
        continue;
      }
      const files = scripts(name);
      if (files.length === 0) {
        // 01-shell has no hook to end on: its two ids are its own observable.
        continue;
      }
      const body = readFileSync(join(FLOWS_DIR, `${name}.yaml`), "utf8");
      const idAt = body.lastIndexOf(`id: "${last.id}"`);
      const scriptAt = Math.max(...files.map((file) => body.lastIndexOf(`file: "${file}"`)), -1);
      expect(scriptAt).toBeGreaterThan(idAt);
    }
  });
});

describe("every 12c flow ends on DAEMON truth (plan P9: an id only says what was drawn)", () => {
  test("each new flow's last step is a runScript whose body asserts a hook's answer", () => {
    for (const name of NEW_FLOWS) {
      const files = scripts(name);
      expect(files.length).toBeGreaterThan(0);
      const last = files[files.length - 1] as string;
      const body = scriptBody(last);
      // A daemon-truth script reads a hook and THROWS when the answer is wrong:
      // an `output.x = "true"` with no check would be a vacuous last step.
      expect(body).toContain("http.get");
      expect(body).toMatch(/throw new Error/);
      expect(body).toMatch(/MAESTRO_HOOKS/);
    }
  });

  test("each 13d compose flow ends the same way (13d: its own last step is a hook)", () => {
    for (const name of COMPOSE_FLOWS) {
      const files = scripts(name);
      expect(files.length).toBeGreaterThan(0);
      const last = files[files.length - 1] as string;
      const body = scriptBody(last);
      expect(body).toContain("http.get");
      expect(body).toMatch(/throw new Error/);
      expect(body).toMatch(/MAESTRO_HOOKS/);
    }
  });

  test("the daemon-truth hooks the 12c flows read are the ones the harness serves", () => {
    const served = readFileSync(join(import.meta.dir, "..", "e2e", "hooks.ts"), "utf8");
    for (const name of [...NEW_FLOWS, ...COMPOSE_FLOWS]) {
      for (const file of scripts(name)) {
        const body = scriptBody(file);
        for (const match of body.matchAll(/\$\{MAESTRO_HOOKS\}\/([a-z-]+)/g)) {
          const hook = match[1];
          expect(hook).toBeDefined();
          expect(served).toContain(`"${hook}"`);
        }
      }
    }
  });
});

describe("13d's compose flows (docs/feat/mobile-compose.md)", () => {
  test("every one opens the session screen and asserts something INSIDE the compose bar", () => {
    // `session-view` alone is on screen whatever happens (12c's round-1 finding).
    const inside = (id: string): boolean =>
      id.startsWith("composer-") ||
      id.startsWith("chip-") ||
      id.startsWith("pending-") ||
      id.startsWith("returned-") ||
      id.startsWith("take-") ||
      id.startsWith("outbox-") ||
      id.startsWith("waiting-network") ||
      id.startsWith("banner-");
    for (const name of COMPOSE_FLOWS) {
      const ids = new Set(readFlow(name).map((a) => a.id));
      expect(ids.has("session-view")).toBe(true);
      expect([...ids].some(inside)).toBe(true);
    }
  });

  test("flow 12 asserts the QUEUE cleared the field, not that it kept the text", () => {
    // D1: the tap queues the text and clears the field in the same step (a double
    // tap must not queue twice). The first run asserted `composer-filled` here and
    // failed — correctly, because queueing empties the field. Mutation: flip this
    // assertion back → red.
    //
    // docs/feat/mobile-queued-compose.md D4 moved the row out of the card above the
    // field and into the transcript as a pending bubble: `composer-queue` is now
    // another device's RETURNED rows only, so a queued steer waits for
    // `pending-bubbles` — the footer, and the bubble inside it.
    const ids = readFlow("12-steer").map((a) => `${a.kind}:${a.id}`);
    expect(ids).toContain("assertVisible:pending-bubbles");
    expect(ids).toContain("assertVisible:pending-.*-mine");
    expect(ids).toContain("assertNotVisible:composer-filled");
    // The bubble carries the daemon's key, so no flow may pin a literal id.
    expect(ids).not.toContain("assertVisible:composer-queue");
  });

  test("the pending bubble's ids are the ones the renderer sets (D1)", () => {
    // A rename on one side only would be a flow that silently never matches.
    const src = readFileSync(
      join(import.meta.dir, "..", "src", "screens", "compose", "PendingBubble.tsx"),
      "utf8",
    );
    expect(src).toContain('`pending-${bubble.id}-${bubble.mine ? "mine" : "other"}`');
    expect(src).toContain('testID="pending-bubbles"');
    for (const action of ["edit", "send-now", "cancel"]) {
      expect(src).toContain("`pending-${bubble.id}-${action}`");
    }
  });

  test("each uses its OWN session, created for it just before it runs", () => {
    // A shared session would leak a queued/returned row from one flow into the next
    // one's screen (12c's permission-flow lesson). And they are NOT seeded up front:
    // eight extra rows pushed the earlier flows' sessions off the visible list (the
    // first iOS 26 run: flows 02/05/06/07/08 failed) — so `run.ts` creates each one
    // lazily through `COMPOSE_SESSION_VARS`.
    const vars = new Set<string>();
    for (const name of COMPOSE_FLOWS) {
      const body = withOpenInlined(readFileSync(join(FLOWS_DIR, `${name}.yaml`), "utf8"));
      for (const match of body.matchAll(/session-\$\{([A-Z0-9_]+)\}/g)) {
        vars.add(match[1] as string);
      }
    }
    // One distinct id per flow, none of them the list's own rows.
    expect(vars.size).toBe(COMPOSE_FLOWS.length);
    expect(vars.has("ALPHA_ID")).toBe(false);
    expect(vars.has("CHARLIE_ID")).toBe(false);
    const runner = readFileSync(join(import.meta.dir, "..", "e2e", "run.ts"), "utf8");
    for (const variable of vars) {
      expect(runner).toContain(`"${variable}"`);
    }
  });
});

describe("the flows the task replaced are gone, and its ids exist", () => {
  test("11a's placeholder flow is deleted (the placeholder screen is gone)", () => {
    expect(() => readFileSync(join(FLOWS_DIR, "04-session-placeholder.yaml"), "utf8")).toThrow();
    // And no flow still asserts the placeholder's id.
    for (const name of FLOWS) {
      expect(readFlow(name).some((a) => a.id === "session-placeholder")).toBe(false);
    }
  });

  test("11b.1: every flow pairs through `_pair`, and no flow names the dev computer", () => {
    // The app has no build-time computer any more: a flow that still expected
    // `computer-dev` would pass only against a build that cannot be shipped.
    for (const name of FLOWS) {
      const body = readFileSync(join(FLOWS_DIR, `${name}.yaml`), "utf8");
      expect(body).not.toContain("computer-dev");
      // The pairing prefix, or the pairing path the flow itself asserts.
      const pairs =
        body.includes("- runFlow: _pair.yaml") ||
        (PAIRING_FLOWS as readonly string[]).includes(name) ||
        body.includes("pair-start.js");
      expect({ name, pairs }).toEqual({ name, pairs: true });
      // A flow that ends BEFORE a computer is paired (the refusal/expiry/paste
      // flows, and `_pair` itself) has no id to name — the rest must.
      const pairsFirst = (PAIRING_FLOWS as readonly string[]).includes(name);
      if (!pairsFirst) {
        // Directly, or through a script of the flow that reads it (flow 37
        // keeps the paired id as `rowA` before a second pairing overwrites it).
        const scripts = [...body.matchAll(/file: "([\w-]+\.js)"/g)].map((m) =>
          readFileSync(join(FLOWS_DIR, m[1] ?? ""), "utf8"),
        );
        const names =
          body.includes("${output.computerId}") ||
          scripts.some((s) => s.includes("output.computerId"));
        expect({ name, names }).toEqual({ name, names: true });
      }
    }
  });

  test("11b.1: `_pair` asserts BOTH ends' compare code (the security property)", () => {
    const body = readFileSync(join(FLOWS_DIR, "_pair.yaml"), "utf8");
    // The code the terminal shows comes from the hook; the phone's own testID
    // must be asserted against exactly it.
    expect(body).toContain('file: "pair-confirm.js"');
    expect(body).toContain("pair-sas-${output.sas}");
    // `y` is answered only after that comparison: the order is the property.
    const confirmAt = body.indexOf("pair-confirm.js");
    const sasAt = body.indexOf("pair-sas-${output.sas}");
    const answerAt = body.indexOf("pair-answer.js");
    expect(confirmAt).toBeGreaterThan(-1);
    expect(sasAt).toBeGreaterThan(confirmAt);
    expect(answerAt).toBeGreaterThan(sasAt);
    // F-H2: `clearState` does not wipe the Keychain on iOS, so the flow clears it.
    expect(body).toContain("- clearKeychain");
  });

  test("the flow list is the files that exist: no flow is silently not run", () => {
    for (const name of FLOWS) {
      expect(() => readFileSync(join(FLOWS_DIR, `${name}.yaml`), "utf8")).not.toThrow();
    }
    expect(FLOWS).toContain("06-session-open");
    expect(FLOWS).not.toContain("04-session-placeholder");
  });

  test("every 12c flow opens the session screen and asserts something INSIDE it", () => {
    // The screen's own frame is on screen whatever happens: a flow that only
    // asserts `session-view` cannot tell a working screen from a dead one.
    const inside = (id: string): boolean =>
      id.startsWith("row-") ||
      id.startsWith("tool-") ||
      id.startsWith("banner-") ||
      id.startsWith("diff-") ||
      id === "turn-running" ||
      id === "turn-idle" ||
      id === "perm-sheet" ||
      id === "composer-send";
    for (const name of NEW_FLOWS) {
      const ids = new Set(readFlow(name).map((a) => a.id));
      expect(ids.has("session-view")).toBe(true);
      expect([...ids].some(inside)).toBe(true);
    }
  });
});

describe("R6's relay-only flow (docs/feat/mobile-relay.md)", () => {
  const RELAY_FLOW = "22-relay-only";
  const body = readFileSync(join(FLOWS_DIR, `${RELAY_FLOW}.yaml`), "utf8");

  test("it is run: in the harness's list, and its files exist", () => {
    expect(FLOWS).toContain(RELAY_FLOW);
    for (const file of scripts(RELAY_FLOW)) {
      expect(() => scriptBody(file)).not.toThrow();
    }
  });

  test("it pairs over the relay-only window, not the shared `_pair` prefix", () => {
    // `_pair` opens its window against the shared daemon, whose record also has a
    // direct address: reusing it would prove nothing about a relay-only QR.
    expect(body).toContain('file: "pair-start-relay-only.js"');
    expect(body).not.toContain("- runFlow: _pair.yaml");
  });

  test("it ends on DAEMON truth, and the LAST step is the relay-only QR", () => {
    const files = scripts(RELAY_FLOW);
    expect(files.length).toBeGreaterThan(1);
    expect(files[files.length - 1]).toBe("22-relay-qr.js");
    // Every step it ends on reads a hook and THROWS when the answer is wrong: an
    // `output.x = …` with no check would be a vacuous last step.
    for (const file of files) {
      const script = scriptBody(file);
      expect(script).toContain("http.get");
      expect(script).toMatch(/throw new Error/);
      expect(script).toMatch(/MAESTRO_HOOKS/);
    }
  });

  test("the hooks it reads are the ones the harness serves", () => {
    // The 12c/13d guard covers those flows' scripts; this flow's own are added
    // here so a renamed hook is red rather than a flow that silently 404s.
    const served = readFileSync(join(import.meta.dir, "..", "e2e", "hooks.ts"), "utf8");
    for (const file of scripts(RELAY_FLOW)) {
      for (const match of scriptBody(file).matchAll(/\$\{MAESTRO_HOOKS\}\/([a-z-]+)/g)) {
        expect(served).toContain(`"${match[1]}"`);
      }
    }
  });

  test("`relay-qr` asserts exactly one address AND its relay shape", () => {
    // The property, not a weaker correlate: "one address" alone would pass on a
    // truncated QR, and "the relay shape" alone on a QR that also carries a
    // direct address (the loopback bind's, which R5b must NOT contribute).
    const script = scriptBody("22-relay-qr.js");
    expect(script).toContain("addresses.length !== 1");
    expect(script).toContain("/d/");
    expect(script).toContain("/e2e");
  });

  test("the harness runs a LOCAL relay, points `serve` at it, and keeps its own loopback address", () => {
    // Without the first two, the flow would pair over `relay.tentacle.so`: a test
    // reaching real infra (forbidden), and a QR whose address no local daemon
    // registers. The third is what makes the QR relay-ONLY: `pair` is given no
    // `--address` for this flow, and a loopback bind contributes none by itself.
    const runner = readFileSync(join(import.meta.dir, "..", "e2e", "run.ts"), "utf8");
    expect(runner).toContain("relay/src/server.ts");
    expect(runner).toContain("startRelay({");
    expect(runner).toContain('"--relay"');
    expect(runner).toContain("startRelayOnly");
    const pairing = readFileSync(join(import.meta.dir, "..", "e2e", "pairing.ts"), "utf8");
    // The design of `relayOnly` is the ABSENCE of the harness's own address: a
    // future edit that always injects one again would quietly un-prove the flow.
    // (`address` is the window's: `deps.address` unless a flow names another
    // project's `serve`, flow 37.)
    expect(pairing).toContain("const address = options.address ?? deps.address;");
    expect(pairing).toContain("relayOnly === true ? {} : { extraAddresses: [address] }");
  });
});

describe("P10's push flow (docs/feat/mobile-push.md)", () => {
  // The flow's WHOLE value is that what it places is the daemon's own sealed
  // envelope, and that it says out loud what a simulator cannot prove. A flow
  // that hand-wrote a payload, or that claimed to have exercised APNs, would be
  // worse than none: it would read as coverage of Apple's path.
  const PUSH_FLOW = "push-placeholder";
  const body = readFileSync(join(FLOWS_DIR, `${PUSH_FLOW}.yaml`), "utf8");

  test("it is run, and every file it names exists", () => {
    expect(FLOWS).toContain(PUSH_FLOW);
    for (const file of scripts(PUSH_FLOW)) {
      expect(() => scriptBody(file)).not.toThrow();
    }
  });

  test("its payload comes from the daemon, never from the flow", () => {
    // The one hook that does the work, and the assertion that it produced a
    // sealed envelope: `push-place` is the harness's register + push + place.
    expect(scripts(PUSH_FLOW)).toContain("push-place.js");
    const place = scriptBody("push-place.js");
    expect(place).toContain("${MAESTRO_HOOKS}/push-place");
    // A hand-written payload would need `aps` in the flow's own files: assert the
    // alert text NEVER appears in a script (it may appear in the yaml as the
    // banner's text to tap, which is the OS's own drawing).
    for (const file of scripts(PUSH_FLOW)) {
      expect(scriptBody(file)).not.toContain("mutable-content");
      expect(scriptBody(file)).not.toMatch(/aps\s*:/);
    }
  });

  test("it ends on DAEMON truth: the envelope's key id, enc and padding bucket", () => {
    const files = scripts(PUSH_FLOW);
    expect(files[files.length - 1]).toBe("push-assert.js");
    const last = scriptBody("push-assert.js");
    expect(last).toContain("http.get");
    expect(last).toMatch(/throw new Error/);
    // The three properties: a 12-char key id, a 43-char enc, and ONE OF THE THREE
    // padded ciphertext lengths (Design 2's metadata claim). Asserting the numbers
    // rather than `c.length > 0` is the difference between a real check and a
    // vacuous one.
    expect(last).toContain("!== 12");
    expect(last).toContain("!== 43");
    expect(last).toContain("704");
    expect(last).toContain("2752");
  });

  test("the harness pushes through the REAL chain, on a local fake APNs", () => {
    const runner = readFileSync(join(import.meta.dir, "..", "e2e", "run.ts"), "utf8");
    // A local h2c APNs (never Apple), the relay pointed at it with the `origins`
    // override, and `push` in `ready.features` because an `apns` client is passed.
    expect(runner).toContain("startFakeApns");
    expect(runner).toContain("origins: { sandbox: apns.origin, production: apns.origin }");
    expect(runner).toContain("apns: {");
    // The grace is 0 for the run, or the flow would sit out 30 s (and the ask
    // would have to stay unanswered the whole time).
    expect(runner).toContain('"--push-grace"');
    // The payload is placed with `simctl push`, which is the ONLY way a simulator
    // draws a banner — and it is what makes the flow unable to prove APNs.
    expect(runner).toContain('"simctl", "push"');
  });

  test("it registers the phone's device in the daemon's own store, not the app", () => {
    // A simulator has no APNs token, so the APP cannot register itself. The
    // harness registers the paired device through the DAEMON'S OWN STORE.
    //
    // Review round 1, finding 2: it used to hand-build `{v:1,…,at}` under
    // `devices/push/`, which is a SECOND writer for a persisted format — a change
    // to `push-store.ts` would leave the flow failing with the misleading "the
    // relay must announce push" error. So the assertion is now on the import that
    // makes the reuse true, and against the hand-built record coming back.
    const runner = readFileSync(join(import.meta.dir, "..", "e2e", "run.ts"), "utf8");
    expect(runner).toMatch(
      /import \{\s*writePushRegistration as daemonWritePushRegistration\s*\} from "@tentacle\/daemon"/,
    );
    // The single writer, called once and checked: a refused record is thrown, not
    // swallowed (a silent failure here would surface as the wrong error later).
    expect(runner).toContain("daemonWritePushRegistration(configDir, {");
    expect(runner).toContain("if (!written.ok)");
    // And the format itself is NOT reproduced here any more — no version literal,
    // no `at:` timestamp key, no hand-built path. That is the whole finding. The
    // comment above the writer explains the old shape, so this looks for the
    // STATEMENTS (`JSON.stringify({ v: 1` → a record built here) rather than any
    // mention of them.
    expect(runner).not.toMatch(/JSON\.stringify\(\{\s*v:\s*1/);
    expect(runner).not.toContain('"devices", "push"');
    expect(runner).not.toMatch(/\bat: Date\.now\(\)/);
  });

  test("the hooks it reads are the ones the harness serves", () => {
    const served = readFileSync(join(import.meta.dir, "..", "e2e", "hooks.ts"), "utf8");
    for (const file of scripts(PUSH_FLOW)) {
      for (const match of scriptBody(file).matchAll(/\$\{MAESTRO_HOOKS\}\/([a-z-]+)/g)) {
        expect(served).toContain(`"${match[1]}"`);
      }
    }
  });

  test("the flow STATES what a simulator cannot prove (Apple's delivery)", () => {
    // The honesty half. A green run of this flow proves the entitlement, the
    // plugin wiring and the sealed payload — never APNs, which needs D2a + a
    // device (docs/ops/relay-deploy.md §6.4).
    expect(body).toMatch(/simctl push/);
    expect(body).toMatch(/D2a/);
    expect(body).toMatch(/does \*\*NOT\*\* prove/i);
  });
});

describe("N8's notification flows (docs/feat/mobile-notifications.md)", () => {
  // The flows' whole value is three things: what is placed is a REALLY sealed
  // payload (so the app's decrypt path is what runs), what is injected goes
  // through the app's real dispatcher, and the last step reads the DAEMON — never
  // a screen. A flow that hand-wrote a payload or asserted a banner would read as
  // coverage of work it never touched.
  const NOTIFY_FLOWS = [
    "22-notify-render",
    "22-notify-approve",
    "22-notify-deny",
    "22-notify-reply",
    "22-notify-forged",
  ] as const;

  test("every one is run, and every file it names exists", () => {
    for (const flow of NOTIFY_FLOWS) {
      expect(FLOWS).toContain(flow);
      for (const file of scripts(flow)) {
        expect(() => scriptBody(file)).not.toThrow();
      }
    }
  });

  test("each answer flow names the daemon's REAL pending ask, never a synthetic one", () => {
    // Mutation: seal a made-up `requestId` → the answer gets PermissionNotPending
    // and the "daemon truth: answered" step could never pass. So the sealing step
    // must READ the daemon first.
    for (const flow of [
      "22-notify-approve",
      "22-notify-deny",
      "22-notify-reply",
      "22-notify-forged",
    ]) {
      const files = scripts(flow);
      const seal = files.find((f) => f.startsWith("22-notify-seal"));
      expect(seal).toBeDefined();
      const body = scriptBody(seal ?? "");
      expect(body).toContain("pending-ask?session=");
      expect(body).toContain("&request=");
    }
  });

  test("the answer flows end on DAEMON truth, and the negative one expects PENDING", () => {
    // A flow asserting "nothing happened" by looking at a screen passes on a
    // stale frame; the forged case MUST read the daemon's pending list.
    const forged = readFileSync(join(FLOWS_DIR, "22-notify-forged.yaml"), "utf8");
    expect(forged).toContain('MAESTRO_NOTIFY_EXPECT: "pending"');
    for (const flow of ["22-notify-approve", "22-notify-deny", "22-notify-reply"]) {
      const body = readFileSync(join(FLOWS_DIR, `${flow}.yaml`), "utf8");
      expect(body).toContain('MAESTRO_NOTIFY_EXPECT: "answered"');
      const files = scripts(flow);
      // The reply flow's last step is its own model assertion; the others end on
      // the daemon's pending list. Both are DAEMON truth, never a screen.
      const last = files[files.length - 1] ?? "";
      expect(last === "22-notify-assert.js" || last === "22-notify-reply-assert.js").toBe(true);
    }
  });

  test("the flows say what a simulator CANNOT prove (the NSE needs a device build)", () => {
    // D3a is an owner step: until it exists there is no extension in the app, so
    // no flow may claim to have exercised it.
    for (const flow of NOTIFY_FLOWS) {
      const body = readFileSync(join(FLOWS_DIR, `${flow}.yaml`), "utf8");
      expect(body).toMatch(/CANNOT|placeholder|device build/);
    }
  });

  test("no flow CONSTRUCTS a payload (it is sealed by the harness, from the real keys)", () => {
    // Reading a placed payload back is fine (that is the assertion); BUILDING one
    // in a script is not — a hand-written `aps`/`tp` would prove nothing about
    // the app's decrypt path. So: no object literal with `tp:`/`aps:` keys, and
    // every script goes through a hook.
    for (const flow of NOTIFY_FLOWS) {
      for (const file of scripts(flow)) {
        const body = scriptBody(file);
        expect(body).not.toMatch(/\b(aps|tp)\s*:\s*\{/);
        expect(body).toMatch(/MAESTRO_HOOKS/);
      }
    }
  });
});

/**
 * docs/feat/mobile-native-sheets.md S6: the five session sheets are native
 * `formSheet` ROUTES now (S3–S5), so three things the e2e suite relied on are no
 * longer true and must be asserted here, where a source edit cannot quietly undo
 * them (AGENTS §9):
 *
 *  1. a sheet opens at the MIDDLE detent (0.5 of the screen, `SHEET_SPEC`), not a
 *     pageSheet: its content no longer all fits, so a flow that reaches for a low
 *     item must SCROLL to it — an `assertVisible`/`tapOn` that assumes it is on
 *     screen is a flow that fails on the simulator;
 *  2. an unanswered ask is never blocking (docs/fix/mobile-ask-surfaces.md): a swipe
 *     PARKS it (`ask-banner`), and the banner brings it back. Nothing in the unit
 *     suite can prove a native gesture — it is driven here;
 *  3. the lock drains every sheet before the app leaves the screen (S3's L1): with
 *     a sheet up, backgrounding must still raise `lock-screen`, and the sheet must
 *     be back after the unlock (`desired` survives the drain).
 */
const SHEET_FLOWS = [
  "08-permission",
  "08c-permission-reply",
  "25-session-info",
  "29-tool-rows",
  "34-hub-tools",
  "34-hub-info",
] as const;

/** The line index of `needle` in a flow's text, asserting it exists. */
function flowIndexOf(name: string, needle: string): number {
  const body = readFileSync(join(FLOWS_DIR, `${name}.yaml`), "utf8");
  const at = body.indexOf(needle);
  expect({ name, needle, found: at > -1 }).toEqual({ name, needle, found: true });
  return at;
}

/** A `scrollUntilVisible` block that names `id` (the fold, D3's middle detent). */
function scrollsTo(name: string, id: string): boolean {
  const body = readFileSync(join(FLOWS_DIR, `${name}.yaml`), "utf8");
  return new RegExp(
    `- scrollUntilVisible:\\n    element:\\n      id: "${id}"\\n    direction: (UP|DOWN)`,
  ).test(body);
}

describe("native sheets S6: a sheet's below-the-fold content is scrolled to", () => {
  test("every sheet flow scrolls to the item it reaches for low in the sheet", () => {
    // The permission sheet's four options plus "Not now" do not fit 0.5, and
    // Session info's MCP/skills sections start below it: each of these is reached
    // by a `scrollUntilVisible`, so the flow works whatever the detent ends up as.
    const lows: readonly (readonly [string, string])[] = [
      ["08c-permission-reply", "perm-reply-send"],
      ["34-hub-tools", "tools-mcp:demo"],
    ];
    for (const [flow, id] of lows) {
      expect({ flow, id, scrolled: scrollsTo(flow, id) }).toEqual({ flow, id, scrolled: true });
    }
  });

  test("a scrolled-to sheet item is scrolled to BEFORE it is tapped or asserted", () => {
    // Order is the property: scrolling after the tap is a flow that already failed.
    const body = readFileSync(join(FLOWS_DIR, "08c-permission-reply.yaml"), "utf8");
    const scrollAt = body.indexOf(
      '- scrollUntilVisible:\n    element:\n      id: "perm-reply-send"',
    );
    const tapAt = body.indexOf('- tapOn:\n    id: "perm-reply-send"');
    expect(scrollAt).toBeGreaterThan(-1);
    expect(tapAt).toBeGreaterThan(scrollAt);
  });

  test("a flow drags the sheet to LARGE before its first scroll inside it", () => {
    // Fix round (simulator): Maestro's `scrollUntilVisible` starts at the SCREEN's
    // centre, which at the middle detent is the backdrop above the sheet — the
    // scroll moved nothing (gate run 1795466539487: 08, 08c, 25). `_sheet-expand`
    // is a slow drag on the sheet's one scroller, which takes it to L.
    const firsts: readonly (readonly [string, string])[] = [
      ["08c-permission-reply", "perm-reply-send"],
    ];
    for (const [flow, id] of firsts) {
      const expandAt = flowIndexOf(flow, "- runFlow: _sheet-expand.yaml");
      const scrollAt = flowIndexOf(flow, `- scrollUntilVisible:\n    element:\n      id: "${id}"`);
      expect({ flow, expandFirst: expandAt < scrollAt }).toEqual({ flow, expandFirst: true });
    }
  });

  test("`_sheet-expand` is a SLOW coordinate drag from low in the sheet to near the top", () => {
    const body = readFileSync(join(FLOWS_DIR, "_sheet-expand.yaml"), "utf8");
    expect(body).toMatch(
      /- swipe:\n {4}start: "50%, (8\d|9\d)%"\n {4}end: "50%, (\d|1\d)%"\n {4}duration: (\d{3,})/,
    );
  });

  test("the sheet flows are the ones the task names, and they exist", () => {
    for (const name of SHEET_FLOWS) {
      expect(() => readFileSync(join(FLOWS_DIR, `${name}.yaml`), "utf8")).not.toThrow();
      expect(FLOWS).toContain(name);
    }
  });
});

describe("mobile-ask-surfaces: the swipe PARKS the ask, it is driven not assumed", () => {
  const body = readFileSync(join(FLOWS_DIR, "08-permission.yaml"), "utf8");

  const SWIPE = '- swipe:\n    start: "50%, 54%"\n    end: "50%, 99%"';

  test("flow 08 swipes DOWN on the ask, then asserts the banner and no buttons", () => {
    const swipeAt = body.indexOf(SWIPE);
    const bannerAt = body.indexOf('      id: "ask-banner"');
    expect(swipeAt).toBeGreaterThan(-1);
    expect(bannerAt).toBeGreaterThan(swipeAt);
    expect(body.indexOf('- assertNotVisible:\n    id: "perm-allow_once"')).toBeGreaterThan(swipeAt);
  });

  test("the banner's tap brings the ask back, BEFORE it is answered", () => {
    const tapBanner = body.indexOf('- tapOn:\n    id: "ask-banner"');
    const answerAt = body.lastIndexOf('- tapOn:\n    id: "perm-allow_once"');
    expect(tapBanner).toBeGreaterThan(body.indexOf(SWIPE));
    expect(answerAt).toBeGreaterThan(tapBanner);
  });

  test("nothing of the old blocking surface is left in the sheet flows", () => {
    for (const name of SHEET_FLOWS) {
      const text = readFileSync(join(FLOWS_DIR, `${name}.yaml`), "utf8");
      expect(text).not.toContain("perm-later");
      expect(text).not.toContain("perm-hold");
    }
  });

  test("the rare options are reached through the `…` menu", () => {
    for (const name of ["08-permission", "08c-permission-reply"]) {
      const text = readFileSync(join(FLOWS_DIR, `${name}.yaml`), "utf8");
      expect(text).toContain('- tapOn:\n    id: "perm-menu"');
    }
  });
});

describe("native sheets S6: the lock gate with a sheet up (S3's L1, run here)", () => {
  const LOCK_FLOW = "43-native-sheets-lock";
  const body = readFileSync(join(FLOWS_DIR, `${LOCK_FLOW}.yaml`), "utf8");
  const at = (needle: string): number => body.indexOf(needle);

  test("it is run, on its own session, and it changes the lock setting", () => {
    expect(FLOWS).toContain(LOCK_FLOW);
    expect(body).toContain("SESSION_ID: ${SHEETLOCK_ID}\n");
    const runner = readFileSync(join(import.meta.dir, "..", "e2e", "run.ts"), "utf8");
    expect(runner).toContain('"SHEETLOCK_ID"');
    // `immediately`: with the default delay this flow would assert nothing.
    expect(body).toContain('id: "lock-delay-immediately"');
  });

  test("a sheet is really up before the app leaves (or the drain proves nothing)", () => {
    const sheetAt = at('id: "tools-sheet"');
    const homeAt = at("- pressKey: Home");
    expect(sheetAt).toBeGreaterThan(-1);
    expect(homeAt).toBeGreaterThan(sheetAt);
  });

  // The unlock is inlined (Fix round (simulator)): `_unlock` keys on `app-content`,
  // which a presented formSheet hides from XCUITest, so it keys on the sheet here.
  const UNLOCK = 'file: "faceid-match.js"';

  test("the cover wins over the sheet: `lock-screen`, and no sheet in front", () => {
    // The exact property F5a failed: while the cover is up, the sheet's route is
    // GONE (the drain popped it), not merely hidden behind the cover.
    const lockAt = at('id: "lock-screen"');
    const notSheetAt = at('- assertNotVisible:\n    id: "tools-sheet"');
    const unlockAt = at(UNLOCK);
    expect(lockAt).toBeGreaterThan(-1);
    expect(notSheetAt).toBeGreaterThan(lockAt);
    expect(notSheetAt).toBeLessThan(unlockAt);
  });

  test("after the unlock the sheet is BACK (the drain pops the route, `desired` survives)", () => {
    const unlockAt = at(UNLOCK);
    expect(unlockAt).toBeGreaterThan(at('id: "lock-screen"'));
    const after = body.slice(unlockAt);
    expect(after).toMatch(/- extendedWaitUntil:\n {4}visible:\n {6}id: "tools-sheet"/);
  });

  test("once the sheet is closed the app is IN: `_unlock`'s own signal, after the sheet", () => {
    const closedAt = at('- extendedWaitUntil:\n    notVisible:\n      id: "tools-sheet"');
    const inAt = at('- assertVisible:\n    id: "app-content"');
    expect(closedAt).toBeGreaterThan(at(UNLOCK));
    expect(inAt).toBeGreaterThan(closedAt);
  });

  test("it ends on daemon truth, never on the screen it came back to", () => {
    const files = scripts(LOCK_FLOW);
    expect(files.length).toBeGreaterThan(0);
    expect(files[files.length - 1]).toBe("20-log-dialled.js");
  });
});

describe("native sheets S6: the sheet shots flow (Validation's evidence set)", () => {
  const SHOTS = "42-native-sheets-shots";
  const body = readFileSync(join(FLOWS_DIR, `${SHOTS}.yaml`), "utf8");

  test("it is run, on its own session, and it is registered as a shots flow", () => {
    expect(FLOWS).toContain(SHOTS);
    expect(body).toContain("SESSION_ID: ${NATIVESHEETS_ID}\n");
    const runner = readFileSync(join(import.meta.dir, "..", "e2e", "run.ts"), "utf8");
    expect(runner).toContain('"NATIVESHEETS_ID"');
  });

  test("it shoots each detent of a sheet, and every shot name is its own", () => {
    const shots = [...body.matchAll(/SHOT: "([^"]+)"/g)].map((m) => m[1] as string);
    expect(shots).toEqual(
      expect.arrayContaining(["42-commands-M", "42-tools-M", "42-tools-L", "42-tools-S"]),
    );
    expect(new Set(shots).size).toBe(shots.length);
  });

  test("it drags the sheet between detents (a shot of M alone says nothing about S/L)", () => {
    // Fix round (simulator): slow COORDINATE drags — UP on the list (`_sheet-expand`,
    // owner A: no pull-to-refresh to take it), DOWN on the pinned head (a
    // `from: id` flick scrolled the list instead).
    const tools = body.slice(body.indexOf('SHOT: "42-tools-M"'), body.indexOf('SHOT: "42-info-M"'));
    const drags = [
      ...tools.matchAll(
        /- runFlow: _sheet-expand\.yaml|- swipe:\n {4}start: "50%, (\d+)%"\n {4}end: "50%, (\d+)%"\n {4}duration: \d{3,}/g,
      ),
    ].map((m) =>
      m[0].startsWith("- runFlow") ? "UP" : Number(m[2]) > Number(m[1]) ? "DOWN" : "UP",
    );
    expect(drags).toEqual(["UP", "DOWN", "DOWN", "UP"]);
  });

  test("L is proven, not named: a backdrop-at-M tap leaves the sheet up before the L shot", () => {
    // Fix round (simulator): run 1795476170131 shot `42-tools-L` at M — the list
    // drag scrolled the list, and `assertVisible tools-sheet` held at any detent.
    const lShotAt = body.indexOf('SHOT: "42-tools-L"');
    const tapAt = body.indexOf('- tapOn:\n    point: "4%,30%"');
    expect(tapAt).toBeGreaterThan(body.indexOf('SHOT: "42-tools-M"'));
    expect(tapAt).toBeLessThan(lShotAt);
    const between = body.slice(tapAt, lShotAt);
    expect(between).toContain('- assertVisible:\n    id: "tools-sheet"');
  });

  test("S is proven by what it cuts: Refresh is on screen at M, gone at S", () => {
    const sShotAt = body.indexOf('SHOT: "42-tools-S"');
    const goneAt = body.indexOf('- assertNotVisible:\n    id: "tools-refresh"');
    expect(goneAt).toBeGreaterThan(body.indexOf('SHOT: "42-tools-L"'));
    expect(goneAt).toBeLessThan(sShotAt);
    expect(body.indexOf('- assertVisible:\n    id: "tools-refresh"')).toBeLessThan(goneAt);
  });

  test("every sheet it opens asserts that it opened", () => {
    for (const id of ["commands-sheet", "tools-sheet", "session-info-sheet", "perm-sheet"]) {
      expect({ id, asserted: body.includes(`id: "${id}"`) }).toEqual({ id, asserted: true });
    }
  });

  test("it ends on daemon truth (a screenshot proves only what was drawn)", () => {
    const files = scripts(SHOTS);
    expect(files[files.length - 1]).toBe("42-native-sheets-file.js");
    const last = scriptBody(files[files.length - 1] as string);
    expect(last).toContain("http.get");
    expect(last).toMatch(/throw new Error/);
    expect(last).toContain("MAESTRO_HOOKS");
  });
});

describe("a flow reaches a hub item through the helper that can actually hold it", () => {
  // `_hub-fan` taps the button and WAITS for `hub-item-${ITEM}`; `_hub-more` goes
  // one step further, through the fan's More disc into the plain menu and waits
  // for `hub-menu-${ITEM}`. The fan holds `FAN_MAX` (6) items, so an entry that
  // sits deeper is only ever in More — a flow asking `_hub-fan` for it can never
  // pass. That is exactly how flow 44 failed twice on device (Workflows is 9th
  // in `CANONICAL`, in neither the idle nor the turn fan).
  const noop = (): void => undefined;
  // Present for ANY id: the guard must not hardcode the entry list and drift.
  const ALL: HubEntries = new Proxy({} as HubEntries, { get: () => noop });
  const ids = (items: readonly { readonly id: string }[]): string[] => items.map((i) => i.id);
  const entitled = (ctx: HubContext): { fan: string[]; more: string[] } => {
    const a = hubActions(ctx, ALL);
    return { fan: ids(a.fan), more: ids(a.more) };
  };
  // The conditional entries (Dictate on, a wake scheduled, a run waiting) exist
  // only for a context that holds them, and a BADGE promotes an item into the
  // fan — so one item can move between fan and More across the app's states.
  // Hence the general rule below only asks "does the hub offer it at all"; the
  // rule that pins THIS bug is the flow-specific one after it.
  const base = (): HubContext =>
    hubContextOf({ link: "up", turn: null, ended: null, dictation: true });
  const shapes = [
    base(),
    { ...base(), schedules: 2, nextWakeInMs: 60_000 },
    { ...base(), workflowsNeedYou: 3 },
    // «Watch a window» (docs/feat/desktop-live-view-phone.md).
    {
      ...base(),
      watch: { label: "Watch", detail: null, emptyLabel: null, live: false, liveLabel: "" },
    },
    hubContextOf({
      link: "up",
      turn: { kind: "turn", key: "t", turnId: "t", own: true },
      ended: null,

      dictation: true,
    }),
  ].map(entitled);
  const FAN = new Set(shapes.flatMap((s) => s.fan));
  const MORE = new Set(shapes.flatMap((s) => s.more));

  /** Every `{file, ITEM}` pair a flow hands a hub helper. */
  const helperCalls = (file: string): readonly { file: string; item: string }[] => {
    const lines = readFileSync(join(FLOWS_DIR, file), "utf8").split("\n");
    const out: { file: string; item: string }[] = [];
    for (let i = 0; i < lines.length; i += 1) {
      const helper = /file: (_hub-(?:fan|more))\.yaml/.exec(lines[i] ?? "")?.[1];
      if (helper === undefined) {
        continue;
      }
      const item = /ITEM: "(.+)"/.exec(lines.slice(i, i + 4).join("\n"))?.[1];
      if (item !== undefined) {
        out.push({ file: helper, item });
      }
    }
    return out;
  };

  test("every helper ITEM is an entry the hub offers at all (no typo, no dead id)", () => {
    const offered = new Set([...FAN, ...MORE]);
    const wrong: string[] = [];
    for (const file of readdirSync(FLOWS_DIR).filter((f) => f.endsWith(".yaml"))) {
      for (const call of helperCalls(file)) {
        if (!offered.has(call.item)) {
          wrong.push(`${file}: ${call.file} ITEM=${call.item}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  test("flow 44 reaches Workflows on the fan — it holds the first slot (workflows-ux D6)", () => {
    // Flow 44's setup (no `.tentacle/workflows/`, so the runs list is EMPTY; the
    // session idle): Workflows is FIRST in CANONICAL, so it is on the fan, and an
    // empty list does not dim it (workflow-editor D8/E1). `_hub-more` would wait
    // for a menu row that is not there.
    const flow44 = entitled(
      hubContextOf({
        link: "up",
        turn: null,
        ended: null,
        dictation: false,
        workflows: { needYou: 0, empty: null },
      }),
    );
    expect(flow44.fan).toContain("workflows");
    expect(flow44.more).not.toContain("workflows");
    expect(helperCalls("44-workflow-editor.yaml")).toContainEqual({
      file: "_hub-fan",
      item: "workflows",
    });
    expect(helperCalls("44-workflow-editor.yaml")).not.toContainEqual({
      file: "_hub-more",
      item: "workflows",
    });
  });
});

describe("flow 44 proves a step sheet can be CLOSED (validation round 3, P1)", () => {
  // The BLOCKER was a `large` detent of 1.0: the sheet's own Done sat under the
  // status bar and the tap never reached the app, so a step sheet could only be
  // escaped by relaunching. The unit test pins the height; only a flow can prove
  // the CONTROL is reachable, so the flow must open a step sheet, close it with
  // Done, and assert the sheet is gone — in that order.
  const body = readFileSync(join(FLOWS_DIR, "44-workflow-editor.yaml"), "utf8");

  test("it opens a STEP's sheet (not only the kind picker) and fills a field", () => {
    const open = body.indexOf('id: "workflow-edit-node-gate"');
    const typed = body.indexOf('id: "workflow-sheet-input-run"');
    expect(open).toBeGreaterThan(-1);
    expect(typed).toBeGreaterThan(open);
  });

  test("Done closes it, and the flow ASSERTS the sheet is gone", () => {
    const done = body.indexOf('tapOn:\n    id: "workflow-sheet-done"');
    expect(done).toBeGreaterThan(body.indexOf('id: "workflow-sheet-input-run"'));
    const gone = body.indexOf('id: "workflow-sheet"', done);
    expect(gone).toBeGreaterThan(done);
    // A VISIBLE assertion on `workflow-sheet` after Done would pass while the
    // sheet stayed up (which is exactly the bug): it must be `assertNotVisible`.
    const after = body.slice(done, gone + 'id: "workflow-sheet"'.length + 80);
    expect(after).toContain("assertNotVisible");
  });

  test("the keyboard is dismissed before Done, so the tap lands on the control", () => {
    // Round 3's `09-run-filled.png`: the keyboard covered the sheet's footer.
    const typed = body.indexOf('id: "workflow-sheet-input-run"');
    const keyboard = body.indexOf("hideKeyboard", typed);
    const done = body.indexOf('tapOn:\n    id: "workflow-sheet-done"');
    expect(keyboard).toBeGreaterThan(typed);
    expect(keyboard).toBeLessThan(done);
  });
});

describe("flow 45's seeder speaks the trust bit workflows hang on (the gate's red)", () => {
  // `45-workflow-run-view` failed its SETUP, not its assertions:
  // "workflow run-view-pass did not start: this client does not trust its daemon
  // to run workflows". `RemoteSession.workflow()` refuses `start` locally when
  // `daemonWakes` is off — and `RemoteClient` drops every `workflows` update on
  // the same bit, so the end-wait could never have fired either. The phone's own
  // client carries it (`connection.ts` `APP_CLIENT_OPTIONS`); the seeder dials
  // the same `serve` on this host and must too.
  const seed = readFileSync(join(import.meta.dir, "..", "e2e", "seed.ts"), "utf8");

  /** One function's body, from its name to the next top-level function. */
  function fnBody(name: string): string {
    const start = seed.indexOf(`async function ${name}(`);
    if (start === -1) {
      return "";
    }
    const end = seed.indexOf("async function ", start + 1);
    return seed.slice(start, end === -1 ? undefined : end);
  }

  /** The one options object this client is built with (its `new RemoteClient(…, {…})`). */
  function optionsOf(name: string): string {
    const body = fnBody(name);
    const start = body.indexOf("new RemoteClient(");
    if (start === -1) {
      return "";
    }
    return body.slice(start, body.indexOf("await live.initialize()"));
  }

  test("the seeder's own client is built with daemonWakes: true", () => {
    // Mutation: drop the bit → red, and the flow's setup fails with
    // WORKFLOW_UNTRUSTED_DAEMON (exactly the gate's message).
    const options = optionsOf("workflowRunsOf");
    expect(options).toContain("channelFactory: factory");
    expect(options).toContain("daemonWakes: true");
  });

  test("no OTHER harness client claims the trust bit (it fails closed, §7)", () => {
    // The bit says "this daemon is a trusted `serve` that starts its own turns".
    // Only the seeder, which runs a workflow on this host, may say it; a
    // copy-paste into the plain attach/laptop links would widen what a pod's
    // frames can make the harness act on.
    for (const name of ["attach", "laptopLink"]) {
      expect(fnBody(name)).not.toContain("daemonWakes");
    }
  });

  test("the flow taps the run row by its LABEL, not its bare name", () => {
    // The second half of the same red: run rows carry `name, status, position`
    // (`WorkflowRuns.tsx` `RunRow`), and Maestro's `text` is a FULL match, so
    // `text: "run-view-pass"` matches nothing and the flow dies on that tap.
    const flow = readFileSync(join(FLOWS_DIR, "45-workflow-run-view.yaml"), "utf8");
    expect(flow).toContain('text: "run-view-pass,.*"');
    expect(flow).not.toContain('text: "run-view-pass"\n');
  });
});

describe("flow 48 pins 'Open the session' (docs/fix/mobile-session-open-empty.md)", () => {
  const flow = () => readFileSync(join(FLOWS_DIR, "48-workflow-open-session.yaml"), "utf8");
  const runner = readFileSync(join(import.meta.dir, "..", "e2e", "run.ts"), "utf8");

  test("it runs, on a session of its own seeded with ENDED runs", () => {
    expect(FLOWS).toContain("48-workflow-open-session");
    expect(runner).toContain('"48-workflow-open-session": "OPENSESSION_ID"');
    expect(runner).toContain("RUN_SEEDED_FLOWS.has(name)");
    const seeded = runner.slice(runner.indexOf("const RUN_SEEDED_FLOWS"));
    expect(seeded.slice(0, seeded.indexOf(";"))).toContain('"48-workflow-open-session"');
  });

  test("the ask is raised under the run, and the Session it opens has rows", () => {
    const steps = flow();
    // A main-turn ask raised while the run screen is on top is the only way to
    // the «Open the session» bar over an ENDED run.
    const run = steps.indexOf('id: "workflow-graph"');
    const ask = steps.indexOf('file: "48-laptop-edit.js"');
    const open = steps.indexOf('id: "workflow-ask-foreign"', ask);
    const row = steps.indexOf('id: "row-r.*"', open);
    const gone = steps.indexOf('id: "sessions-list"', open);
    expect(run).toBeGreaterThan(-1);
    expect(ask).toBeGreaterThan(run);
    expect(open).toBeGreaterThan(ask);
    expect(row).toBeGreaterThan(open);
    // Nothing leaves the Session by the list: the rows are the opened screen's.
    expect(gone).toBe(-1);
  });

  test("it ends on daemon truth", () => {
    expect(flow().trimEnd().endsWith('file: "48-file.js"')).toBe(true);
    const script = readFileSync(join(FLOWS_DIR, "48-file.js"), "utf8");
    expect(script).toContain("/file-exists?file=w48.txt");
    expect(script).toContain("throw new Error");
  });
});

describe("the flow list is the flow files (the other direction)", () => {
  test("no flow file is silently not run", () => {
    // 12c's guard checks the list's entries exist; this checks the reverse, which
    // is how a new flow (42/43 here) can be written and never driven.
    const files = readdirSync(FLOWS_DIR)
      .filter((file) => file.endsWith(".yaml") && !file.startsWith("_"))
      .map((file) => file.slice(0, -".yaml".length))
      .sort();
    // The Android flow is driven by `--platform android` only (pq-native-android).
    expect(files).toEqual([...FLOWS, ANDROID_PQ_FLOW].sort());
  });
});

describe("flow 90: the perf gate (docs/feat/mobile-ui-fluidity-s0.md)", () => {
  const flow = () => scriptBody(`${PERF_FLOW}.yaml`);
  /** Where `needle` sits; it must be there. */
  const at = (body: string, needle: string): number => {
    expect(body).toContain(needle);
    return body.indexOf(needle);
  };

  test("it runs, tagged known-bug, on a long session of its own", () => {
    expect(FLOWS).toContain(PERF_FLOW);
    expect(parseFlowMeta(PERF_FLOW, flow()).tags).toEqual(["known-bug"]);
    expect(flow()).toContain("SESSION_ID: ${PERF_ID}\n");
    // Its waits are generous on purpose (the perf checker gives the verdict): the
    // shared tap, then its own 60 s wait for the view, not `_open-session`'s 20 s.
    expect(flow()).toContain(
      '    file: _tap-session.yaml\n    env:\n      SESSION_ID: ${PERF_ID}\n- extendedWaitUntil:\n    visible:\n      id: "session-view"\n    timeout: 60000\n',
    );
    const runner = readFileSync(join(import.meta.dir, "..", "e2e", "run.ts"), "utf8");
    expect(runner).toContain(`"${PERF_FLOW}": "PERF_ID"`);
    expect(runner).toMatch(/PERF_FLOW\s*\?\s*longSessionOf\(endpoint\)/);
  });

  test("the stream starts after the open settled, covers every open, then stops", () => {
    const body = flow();
    const opened = at(body, 'id: "floating-activity"');
    const think = at(body, 'file: "90-laptop-think.js"');
    const repeat = at(body, "- repeat:");
    const stillRunning = at(body, '- assertVisible:\n    id: "turn-running"');
    const cancel = at(body, 'file: "90-laptop-cancel.js"');
    const idle = at(body, 'id: "turn-idle"');
    const order = [opened, think, repeat, stillRunning, cancel, idle];
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(body).toContain(`times: ${PERF_BUDGET.minStreamingFans}\n`);
    expect(scriptBody("90-laptop-think.js")).toContain("laptop-prompt?session=${PERF_ID}");
    expect(scriptBody("90-laptop-think.js")).toContain("THINKHOLD%20FAST");
    expect(scriptBody("90-laptop-cancel.js")).toContain("laptop-cancel?session=${PERF_ID}");
  });

  test("the Thinking clock is read before and after the opens (s2)", () => {
    const body = flow();
    const read = '- copyTextFrom:\n    id: "thinking-clock"';
    expect(body.split(read).length - 1).toBe(2);
    const order = [
      at(body, 'file: "90-laptop-think.js"'),
      at(body, read),
      at(body, 'file: "90-clock-mark.js"'),
      at(body, "- repeat:"),
      body.lastIndexOf(read),
      at(body, 'file: "90-clock-check.js"'),
      at(body, 'file: "90-laptop-cancel.js"'),
    ];
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  test("the clock check holds the label to wall time within 2 s (s2)", () => {
    /** Run the two flow scripts with Maestro's globals, `wallMs` apart. */
    const run = (first: string, second: string, wallMs: number): void => {
      const output: Record<string, string> = {};
      let now = 1_800_000_000_000;
      const script = (file: string, copiedText: string): void => {
        new Function("maestro", "output", "Date", scriptBody(file))({ copiedText }, output, {
          now: () => now,
        });
      };
      script("90-clock-mark.js", first);
      now += wallMs;
      script("90-clock-check.js", second);
    };
    expect(() => run("5 s", "17 s", 12_000)).not.toThrow();
    expect(() => run("5 s", "19 s", 12_000)).not.toThrow();
    expect(() => run("55 s", "1 min 07 s", 12_000)).not.toThrow();
    // A frozen label, one that jumped back to 0 s, and one running ahead.
    expect(() => run("1 s", "1 s", 12_000)).toThrow("off wall time");
    expect(() => run("40 s", "0 s", 12_000)).toThrow("off wall time");
    expect(() => run("5 s", "20 s", 12_000)).toThrow("off wall time");
    // Nothing readable is a failure, never a silent pass.
    expect(() => run("", "12 s", 12_000)).toThrow("unreadable thinking clock");
    expect(() => run("5 s", "Thinking", 12_000)).toThrow("unreadable thinking clock");
  });

  test("the load outlasts every wait the flow can spend before its last assert", () => {
    const body = flow();
    const under = body.slice(
      at(body, 'file: "90-laptop-think.js"'),
      at(body, '- assertVisible:\n    id: "turn-running"'),
    );
    const waits = (part: string): number =>
      [...part.matchAll(/timeout: (\d+)/g)].reduce((sum, match) => sum + Number(match[1]), 0);
    const [before = "", opens = ""] = under.split("- repeat:");
    expect(waits(opens)).toBeGreaterThan(0);
    const worstMs = waits(before) + PERF_BUDGET.minStreamingFans * waits(opens);
    const runner = readFileSync(join(import.meta.dir, "..", "e2e", "run.ts"), "utf8");
    const hold = /startMockModel\(\{ holdMs: ([\d_]+) \}\)/.exec(runner)?.[1] ?? "";
    expect(FAST_HOLDS * Number(hold.replaceAll("_", ""))).toBeGreaterThan(worstMs);
  });

  test("the runner holds the app's log to the budget after the flow", () => {
    const runner = readFileSync(join(import.meta.dir, "..", "e2e", "run.ts"), "utf8");
    expect(runner).toMatch(/checkPerf\(/);
    expect(runner).toMatch(/outcome = perfOutcome\(outcome, report\)/);
    expect(runner).toContain('"perf.txt"');
    expect(runner).toContain('"ptrace.txt"');
    // Both halves of a rotated log: the predecessor first, then the live file.
    expect(runner).toMatch(/\["tentacle-log\.1\.txt", "tentacle-log\.txt"\]/);
  });
});

describe("the rename field is never tapped (docs/fix/e2e-26-drawer-pro.md)", () => {
  const INPUT = 'id: "session-rename-input"';

  /** A flow's lines without comments and blanks, indentation trimmed. */
  function steps(file: string): readonly string[] {
    return readFileSync(join(FLOWS_DIR, file), "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#"));
  }

  test("no flow taps or long-presses the rename input", () => {
    // The field is auto-focused and the card MOVES as the keyboard rises: a tap
    // aimed at its old place hits the scrim, which cancels the rename.
    const offenders: string[] = [];
    for (const file of readdirSync(FLOWS_DIR).filter((f) => f.endsWith(".yaml"))) {
      const lines = steps(file);
      lines.forEach((line, at) => {
        if (/^(- )?(tapOn|longPressOn):$/.test(line) && lines[at + 1] === INPUT) {
          offenders.push(`${file}: ${line}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  test("flows 25 and 26 let the sheet settle before they type", () => {
    for (const flow of ["25-session-info", "26-drawer"]) {
      const lines = steps(`${flow}.yaml`);
      const at = lines.findIndex(
        (line, i) => line === INPUT && lines[i - 1] === "- assertVisible:",
      );
      expect({ flow, found: at > -1 }).toEqual({ flow, found: true });
      const settle = lines[at + 1];
      const erase = lines[at + 2]?.split(":")[0];
      expect({ flow, settle, erase }).toEqual({
        flow,
        settle: "- waitForAnimationToEnd",
        erase: "- eraseText",
      });
    }
  });

  test("guard: the field still focuses itself, which is why no flow needs to tap it", () => {
    const sheet = readFileSync(
      join(import.meta.dir, "..", "src", "screens", "RenameSheet.tsx"),
      "utf8",
    );
    expect(sheet).toMatch(/^\s+autoFocus$/m);
  });
});

describe("the shared session open (docs/fix/e2e-flaky-flows.md)", () => {
  const files = readdirSync(FLOWS_DIR).filter((f) => f.endsWith(".yaml"));
  /** A tap on a session row straight followed by a `session-view` check. */
  const INLINE_OPEN =
    /- tapOn:\n {4}id: "session-\$\{[A-Z0-9_]+\}"\n- (assertVisible:|extendedWaitUntil:\n {4}visible:)\n {4,6}id: "session-view"/;

  test("no flow opens a session row inline: it runs `_open-session`", () => {
    // An inline open taps a row Maestro counts visible while it sits under the
    // bottom bar (it then does not scroll), so the tap hits the bar: ~1 red per
    // full gate on a random flow. Mutation: re-inline one flow's open → red.
    const inline = files.filter(
      (f) => f !== OPEN_SESSION && INLINE_OPEN.test(readFileSync(join(FLOWS_DIR, f), "utf8")),
    );
    expect(inline).toEqual([]);
  });

  test("no flow taps a session row itself: it runs `_tap-session`", () => {
    // Any scroll → tap on a session row loses the tap when the row stops under
    // the bottom bar, whatever the flow checks next (perm-sheet, a banner…), so
    // only `_tap-session` taps a row. Mutation: re-inline one flow's tap → red.
    // The ROW's id only: a revealed swipe action (`session-${ID}-archive`,
    // docs/feat/sessions-swipe.md) is not a row tap.
    const ROW_TAP = /- tapOn:\n {4}id: "session-\$\{[A-Z0-9_.a-zA-Z]+\}"\n/;
    const tapping = files.filter(
      (f) =>
        f !== TAP_SESSION &&
        f !== CLOSE_ROW &&
        ROW_TAP.test(readFileSync(join(FLOWS_DIR, f), "utf8")),
    );
    expect(tapping).toEqual([]);
  });

  test("`_tap-session` centres the row, waits for the list to settle, and never re-taps", () => {
    const body = readFileSync(join(FLOWS_DIR, TAP_SESSION), "utf8");
    expect(body).toContain("    centerElement: true\n");
    expect(body).toMatch(/\n {4}waitToSettleTimeoutMs: \d+\n/);
    expect(body.match(/- tapOn:/g)?.length).toBe(1);
  });

  test("`_close-swipe-row` is ONE tap and NEVER scrolls (a scroll would close the row)", () => {
    // Review finding 1: `_tap-session` scrolls before it taps, and a scroll of
    // more than 40 pt closes the open row (F14) — the tap then OPENS the
    // session instead of closing the row. Mutation: add a scroll → red.
    const body = readFileSync(join(FLOWS_DIR, CLOSE_ROW), "utf8");
    expect(body.match(/- tapOn:/g)?.length).toBe(1);
    expect(body).not.toContain("scrollUntilVisible");
    expect(body).toContain('id: "session-${SESSION_ID}"');
  });

  test("every `_close-swipe-row` call passes a SESSION_ID", () => {
    for (const f of files) {
      const text = readFileSync(join(FLOWS_DIR, f), "utf8");
      const named = text.split(`file: ${CLOSE_ROW}`).length - 1;
      const wellFormed = [...text.matchAll(CLOSE_ROW_CALL)].length;
      expect({ f, named }).toEqual({ f, named: wellFormed });
    }
  });

  test("flow 60 closes its open rows with `_close-swipe-row`, never `_tap-session`", () => {
    // Its two closes are taps on a row that is ALREADY open: `_tap-session`
    // would scroll (>40 pt) and close it first, then the tap would OPEN it.
    // Mutation: put one of them back to `_tap-session` → red.
    const body = readFileSync(join(FLOWS_DIR, "60-sessions-swipe.yaml"), "utf8");
    expect(body).not.toContain("file: _tap-session.yaml");
    expect(body.match(/file: _close-swipe-row\.yaml/g)?.length).toBe(2);
  });

  test("flow 60 knows an unarchived row by its own label, never by what is on the screen", () => {
    // The list stays where it was after an unarchive: with 20 archived rows on a
    // 402 pt phone the active section is above the screen, and the row is fine.
    // Mutation: wait for `section-active` again → red.
    const body = readFileSync(join(FLOWS_DIR, "60-sessions-swipe.yaml"), "utf8");
    expect(body).not.toContain('id: "section-active"');
    const row = { title: "compose", attached: 0, subtitle: "now", wakes: undefined };
    const label = (state: { archived: boolean; running: boolean }) =>
      `compose, ${sessionMeta({ ...row, ...state } as unknown as SessionRow)}`;
    const texts = [...body.matchAll(/^ {6}text: "(.*)"$/gm)].map(
      (m) => new RegExp(`^${JSON.parse(`"${m[1]}"`)}$`),
    );
    expect(texts).toHaveLength(2);
    const [left, back] = texts;
    for (const running of [false, true]) {
      expect(left?.test(label({ archived: true, running }))).toBe(true);
      expect(back?.test(label({ archived: true, running }))).toBe(false);
      expect(left?.test(label({ archived: false, running }))).toBe(false);
      expect(back?.test(label({ archived: false, running }))).toBe(true);
    }
  });

  test("flow 60's drifting swipe starts inside the list's first row on both phones", () => {
    // The row as the simulators drew it, in points: at its lowest and at its highest
    // (docs/fix/desktop-flows-after-merge.md). Mutation: start at 29 % → red on 402 pt.
    const body = readFileSync(join(FLOWS_DIR, "60-sessions-swipe.yaml"), "utf8");
    const drift = /start: "85%, (\d+)%"\n {4}end: "25%, (\d+)%"/.exec(body);
    const [from, to] = [Number(drift?.[1]), Number(drift?.[2])];
    for (const phone of [
      { height: 874, top: 254, bottom: 317 },
      { height: 956, top: 254, bottom: 320 },
    ]) {
      expect((from / 100) * phone.height).toBeGreaterThan(phone.top + 8);
      expect((from / 100) * phone.height).toBeLessThan(phone.bottom - 8);
    }
    expect(to - from).toBe(3);
  });

  test("flow 51c's two shots of a picture are a whole second apart", () => {
    // `waitForAnimationToEnd` ends as soon as two looks are equal, which they are inside
    // one step of the bar: the shots came 348 ms apart and a live picture read as frozen.
    // Mutation: put it back between a pair → red.
    const body = readFileSync(join(FLOWS_DIR, "51c-desktop-view.yaml"), "utf8");
    for (const name of VIEW_PAIRS) {
      const between = body.split(`- takeScreenshot: ${name}-1\n`)[1]?.split(`${name}-2\n`)[0] ?? "";
      const steps = between.split("\n").filter((line) => !line.startsWith("#"));
      expect(steps).toEqual([
        "- extendedWaitUntil:",
        "    notVisible:",
        '      id: "desktop-view-live"',
        "    timeout: 1000",
        "    optional: true",
        "- takeScreenshot: ",
      ]);
    }
  });

  test("flow 63 looks at the pause while the phone's turn is HELD, then at its end", () => {
    // feat/desktop-whole-pc «True between two actions»: the pause lasts as long as the
    // phone's turn. A turn that ends by itself (130 ms here) shows it to nobody.
    // Mutation: drop `GATED`, or release before the pause is seen → red.
    const body = readFileSync(join(FLOWS_DIR, "63-desktop-whole-pc.yaml"), "utf8");
    const steps = [
      'inputText: "GATED CALL desktop_windows {}"',
      'id: "composer-send"',
      "Paused · [0-9]+ min",
      'id: "turn-running"',
      'file: "11b-model-release.js"',
      'id: "turn-idle"',
      "Whole computer · (60|5[0-9]) min",
      'id: "desktop-banner-whole-pc-stop"',
      "notVisible:",
    ];
    let at = body.indexOf("A turn the PHONE starts: kept");
    for (const step of steps) {
      const next = body.indexOf(step, at);
      expect({ step, found: next > at }).toEqual({ step, found: true });
      at = next;
    }
    // The words the flow reads are the app's own.
    expect(wholePcText(59, "remote").line).toBe("Paused · 59 min");
    expect(wholePcText(59, "remote").detail).toBe("Started elsewhere: every app asks");
    expect(wholePcText(59, undefined).line).toBe("Whole computer · 59 min");
  });

  test("`_open-session` runs `_tap-session` once, then waits for the session view", () => {
    const body = readFileSync(join(FLOWS_DIR, OPEN_SESSION), "utf8");
    expect(body.match(/- tapOn:/g)).toBeNull();
    expect(body).toContain(
      "- runFlow:\n    file: _tap-session.yaml\n    env:\n      SESSION_ID: ${SESSION_ID}\n",
    );
    expect(body.split("file: _tap-session.yaml").length - 1).toBe(1);
    expect(body).toMatch(
      /- extendedWaitUntil:\n {4}visible:\n {6}id: "session-view"\n {4}timeout: 20000\n/,
    );
  });

  test("every call passes a SESSION_ID, and the flows that opened a session inline use it", () => {
    let calls = 0;
    for (const f of files) {
      const text = readFileSync(join(FLOWS_DIR, f), "utf8");
      const named = text.split("file: _open-session.yaml").length - 1;
      const wellFormed = [...text.matchAll(OPEN_SESSION_CALL)].length;
      expect({ f, named }).toEqual({ f, named: wellFormed });
      calls += wellFormed;
    }
    // The 65 flows that opened a session inline, and 05-daemon-down.
    expect(calls).toBeGreaterThanOrEqual(66);
  });

  test("every `_tap-session` call passes a SESSION_ID, and the 8 flows that tapped a row inline use it", () => {
    let calls = 0;
    for (const f of files) {
      const text = readFileSync(join(FLOWS_DIR, f), "utf8");
      const named = text.split("file: _tap-session.yaml").length - 1;
      const wellFormed = [...text.matchAll(TAP_SESSION_CALL)].length;
      expect({ f, named }).toEqual({ f, named: wellFormed });
      calls += wellFormed;
    }
    // 10, 14, 16, 28, 31, 34, 55, 56, and `_open-session` itself.
    expect(calls).toBeGreaterThanOrEqual(9);
  });
});
