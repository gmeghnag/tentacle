/**
 * The cut-reply and empty-turn lines are built in ONE pure place, so the TUI,
 * the phone and the plain CLI cannot drift (docs/feat/notices-wording.md D13).
 */
import { describe, expect, test } from "bun:test";
import { emptyTurnNotice, info, truncationNotice, warning } from "../src/index.ts";

const INCOMPLETE = "this answer is incomplete — ask it to continue";

describe("truncationNotice", () => {
  test("a retry running is news, not a warning", () => {
    expect(truncationNotice("length", { answered: true, retrying: true })).toEqual(
      info("Reply cut · asking it to continue"),
    );
    expect(truncationNotice("length", { answered: false, retrying: true })).toEqual(
      info("Empty reply · asking it to continue"),
    );
  });

  test("no retry left: a warning that keeps what to do", () => {
    expect(truncationNotice("length", { answered: true, retrying: false })).toEqual(
      warning("Reply cut at the output limit", INCOMPLETE),
    );
    expect(truncationNotice("length", { answered: false, retrying: false })).toEqual(
      warning("Empty reply", "output limit reached"),
    );
  });

  test("the re-ask was cut again", () => {
    expect(truncationNotice("length", { answered: true, retrying: false, again: true })).toEqual(
      warning("Reply cut twice at the output limit", "this answer is incomplete"),
    );
    expect(truncationNotice("length", { answered: false, retrying: false, again: true })).toEqual(
      warning("Empty reply", "output limit reached twice"),
    );
  });

  test("a dropped connection is not a limit, and is never asked again", () => {
    expect(truncationNotice("cut", { answered: true, retrying: false, again: true })).toEqual(
      warning("Connection to the model dropped", "answer incomplete"),
    );
    // Nothing arrived: it must not claim an answer.
    expect(truncationNotice("cut", { answered: false, retrying: false })).toEqual(
      warning("Connection to the model dropped", "nothing arrived"),
    );
  });

  test("a turn that said nothing", () => {
    expect(emptyTurnNotice()).toEqual(warning("Empty reply", "retry failed"));
  });
});
