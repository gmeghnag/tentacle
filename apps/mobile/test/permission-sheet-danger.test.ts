/**
 * The danger step of the phone's sheet (docs/feat/generic-ask-phone.md Design 3,
 * OD7–OD9): a danger option leaves the phone only through `confirmDanger`, after
 * a full hold that started once the second step had armed.
 */
import { describe, expect, test } from "bun:test";
import type { AutoAcceptLink } from "@tentacle/client";
import type { AskView, PermissionRequest, PermissionResponse } from "@tentacle/core";
import type { PermissionOption } from "@tentacle/protocol";
import { DANGER_HOLD_MS } from "../src/ask-options.ts";
import { ARM_MS, createPermissionSheet } from "../src/permission-sheet.ts";

const risky: PermissionOption = {
  optionId: "risky",
  name: "Anyway…",
  role: "allow",
  danger: { risk: "privileged" },
};
const deny: PermissionOption = { optionId: "no", name: "No", role: "deny", quick: true };
const talk: PermissionOption = { optionId: "talk", name: "Talk", role: "reply" };
const req: PermissionRequest = {
  tool: "container_share",
  level: "ask",
  title: "Share?",
  input: {},
  reply: { maxChars: 100 },
};

function rig(options: PermissionOption[] = [deny, talk, risky], autoAccept = false) {
  let at = 1_000;
  const scheduled: (() => void)[] = [];
  let changes = 0;
  const sheet = createPermissionSheet({
    now: () => at,
    onChange: () => {
      changes += 1;
    },
    schedule: (fn) => {
      scheduled.push(fn);
      return { cancel: () => {} };
    },
    autoAccept: () =>
      ({ shared: () => autoAccept, current: () => autoAccept }) as unknown as AutoAcceptLink,
  });
  const answers: PermissionResponse[] = [];
  const raise = (id: string, over: Partial<AskView> = {}, signal?: AbortSignal) => {
    const ask: AskView = { options, undrawn: 0, ...over };
    void sheet
      .requester(req, {
        requestId: id,
        turnId: "t1",
        ask,
        ...(signal === undefined ? {} : { signal }),
      })
      .then((r) => {
        answers.push(r);
      });
    return ask;
  };
  return {
    sheet,
    raise,
    answers,
    scheduled,
    changes: () => changes,
    at: (ms: number) => {
      at = ms;
    },
    step: () => {
      const view = sheet.view();
      return view.kind === "asking" ? (view.dangerStep ?? null) : null;
    },
  };
}

/** A rig with the risky ask on screen and its second step opened at 2 000. */
function opened() {
  const r = rig();
  r.raise("r1");
  r.at(2_000);
  expect(r.sheet.openDanger("risky")).toBe("opened");
  return r;
}
const START = 2_000 + ARM_MS;
const END = START + DANGER_HOLD_MS;
const flush = () => Promise.resolve();

describe("opening the step", () => {
  test("ignored while the ask itself is arming, and for an id that is no danger option", () => {
    const r = rig();
    r.raise("r1");
    r.at(1_000 + ARM_MS - 1);
    expect(r.sheet.openDanger("risky")).toBe("ignored");
    r.at(2_000);
    expect(r.sheet.openDanger("no")).toBe("ignored");
    expect(r.sheet.openDanger("nope")).toBe("ignored");
    expect(r.step()).toBeNull();
  });

  test("it re-arms from the opening, and says so when the window ends", () => {
    const r = opened();
    expect(r.step()).toEqual({ optionId: "risky", armed: false, armedInMs: ARM_MS });
    r.at(START);
    expect(r.step()).toEqual({ optionId: "risky", armed: true, armedInMs: 0 });
    const before = r.changes();
    r.scheduled.at(-1)?.();
    expect(r.changes()).toBe(before + 1);
  });

  test("opening sends nothing", async () => {
    const r = opened();
    await flush();
    expect(r.answers).toEqual([]);
  });
});

describe("the hold", () => {
  test("a full hold that started after the step armed sends the option by id", async () => {
    const r = opened();
    expect(r.sheet.confirmDanger(START, END)).toBe("sent");
    await flush();
    expect(r.answers).toEqual([{ allowed: true, scope: "once", optionId: "risky" }]);
  });

  test("a press that started before the step armed never counts, however long", async () => {
    const r = opened();
    expect(r.sheet.confirmDanger(START - 1, END + 60_000)).toBe("ignored");
    expect(r.sheet.confirmDanger(1_500, END + 60_000)).toBe("ignored");
    await flush();
    expect(r.answers).toEqual([]);
  });

  test("a hold one millisecond short sends nothing", async () => {
    const r = opened();
    expect(r.sheet.confirmDanger(START, END - 1)).toBe("ignored");
    await flush();
    expect(r.answers).toEqual([]);
  });

  test("no step open: a hold of any length sends nothing", async () => {
    const r = rig();
    r.raise("r1");
    expect(r.sheet.confirmDanger(5_000, 9_000)).toBe("ignored");
    await flush();
    expect(r.answers).toEqual([]);
  });

  test("the option must still be offered, and still be danger", async () => {
    for (const change of ["gone", "safe"] as const) {
      const options = [deny, talk, risky];
      const r = rig(options);
      const ask = r.raise("r1");
      r.at(2_000);
      expect(r.sheet.openDanger("risky")).toBe("opened");
      const live = ask.options as PermissionOption[];
      live.splice(2, 1, ...(change === "gone" ? [] : [{ ...risky, danger: undefined }]));
      expect(r.sheet.confirmDanger(START, END)).toBe("ignored");
      await flush();
      expect(r.answers).toEqual([]);
    }
  });
});

describe("what closes the step", () => {
  test("Back", () => {
    const r = opened();
    r.sheet.closeDanger();
    expect(r.step()).toBeNull();
    expect(r.sheet.asking).toBe(true);
    expect(r.sheet.confirmDanger(START, END)).toBe("ignored");
  });

  test("a swipe down: the banner brings back step 1", () => {
    const r = opened();
    r.sheet.park();
    r.sheet.unpark();
    expect(r.step()).toBeNull();
    expect(r.sheet.confirmDanger(START, END)).toBe("ignored");
  });

  test("a parked ask cannot open it", () => {
    const r = rig();
    r.raise("r1");
    r.sheet.park();
    r.at(2_000);
    expect(r.sheet.openDanger("risky")).toBe("ignored");
  });

  test("a withdrawal sends nothing", async () => {
    const r = rig();
    const controller = new AbortController();
    r.raise("r1", {}, controller.signal);
    r.at(2_000);
    expect(r.sheet.openDanger("risky")).toBe("opened");
    controller.abort();
    expect(r.sheet.confirmDanger(START, END)).toBe("ignored");
    await flush();
    expect(r.answers.map((a) => a.dismissed === true)).toEqual([true]);
  });

  test("the next ask opens at step 1: nothing carries over, not even the same id", async () => {
    const r = rig();
    const controller = new AbortController();
    r.raise("r1", {}, controller.signal);
    r.raise("r2");
    r.at(2_000);
    expect(r.sheet.openDanger("risky")).toBe("opened");
    controller.abort();
    expect(r.sheet.view()).toMatchObject({ kind: "asking", requestId: "r2" });
    expect(r.step()).toBeNull();
    expect(r.sheet.confirmDanger(2_000 + ARM_MS, 60_000)).toBe("ignored");
  });

  test("dismiss", () => {
    const r = opened();
    r.sheet.dismiss();
    expect(r.sheet.confirmDanger(START, END)).toBe("ignored");
  });
});

describe("no other path reaches a danger option", () => {
  test("answer, on a plain danger option and on one forged quick or lasting", async () => {
    for (const extra of [{}, { quick: true }, { lasting: true }, { primary: true }]) {
      const r = rig([deny, { ...risky, ...extra }]);
      r.raise("r1");
      r.at(2_000);
      expect(r.sheet.answer("risky")).toBe("ignored");
      await flush();
      expect(r.answers).toEqual([]);
    }
  });

  test("answer, on an undrawn or unknown id", () => {
    const r = rig();
    r.raise("r1");
    r.at(2_000);
    expect(r.sheet.answer("not-here")).toBe("ignored");
  });

  test("answer, when nothing is drawable", () => {
    const r = rig([talk]);
    r.raise("r1", { undrawn: 2 });
    r.at(2_000);
    expect(r.sheet.answer("talk")).toBe("ignored");
    expect(r.sheet.answerFor("r1", "reply")).toBe("ignored");
  });

  test("answerFor: a role with no quick option is ignored; a danger reply never opens", async () => {
    const r = rig([deny, { ...talk, danger: { risk: "r" } }, { ...risky, quick: true }]);
    r.raise("r1");
    r.at(2_000);
    expect(r.sheet.answerFor("r1", "allow")).toBe("ignored");
    expect(r.sheet.answerFor("r1", "reply")).toBe("ignored");
    expect(r.sheet.answerFor("r1", "deny")).toBe("sent");
    await flush();
    expect(r.answers).toEqual([{ allowed: false, optionId: "no" }]);
  });

  test("answerFor picks by flag, not by id or order", async () => {
    const r = rig([
      { optionId: "z", name: "Wide", role: "allow" },
      deny,
      { optionId: "y", name: "Narrow", role: "allow", quick: true },
    ]);
    r.raise("r1");
    r.at(2_000);
    expect(r.sheet.answerFor("r1", "allow")).toBe("sent");
    await flush();
    expect(r.answers).toEqual([{ allowed: true, scope: "once", optionId: "y" }]);
  });
});

describe("auto-accept (OD9)", () => {
  test("sends THE quick allow's id", async () => {
    const r = rig([deny, { optionId: "y", name: "Narrow", role: "allow", quick: true }], true);
    r.raise("r1");
    await flush();
    expect(r.answers).toEqual([{ allowed: true, scope: "once", optionId: "y" }]);
  });

  test("never answers an ask whose options have no quick allow", async () => {
    for (const options of [
      [deny, risky],
      [deny, { ...risky, quick: true }],
    ]) {
      const r = rig(options, true);
      r.raise("r1");
      await flush();
      expect(r.answers).toEqual([]);
      expect(r.sheet.asking).toBe(true);
    }
  });

  test("never answers a `human` ask, whatever its options say", async () => {
    const sheet = createPermissionSheet({
      now: () => 0,
      autoAccept: () => ({ shared: () => true, current: () => true }) as unknown as AutoAcceptLink,
    });
    void sheet.requester(
      { ...req, human: true },
      {
        turnId: "t1",
        ask: { options: [{ ...deny, optionId: "y", role: "allow" }], undrawn: 0 },
      },
    );
    expect(sheet.asking).toBe(true);
  });
});
