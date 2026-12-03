/**
 * docs/feat/remote-access-ra5.md — `/remote-control`'s pure view-model: which
 * side a spec puts the session on, and the exact words the owner fixed (30/11
 * decisions, OD1/OD6). No React, no terminal: the strings ARE the contract.
 */
import { describe, expect, test } from "bun:test";
import {
  NO_PHONE_YET,
  remoteLine,
  remoteSide,
  remoteStepText,
} from "../src/remote-control-view.ts";
import { words } from "./support/notice-plain.ts";
import { plain } from "./support/notice-plain.ts";

describe("RA5 `remoteSide`: what a settled spec changed", () => {
  test("the daemon is `on`; a local hop carrying `remoteOff` is `off`", () => {
    // Mutation: returning null for `target === "daemon"` → the on-line never prints.
    expect(remoteSide({ target: "daemon", keep: true })).toBe("on");
    expect(remoteSide({ target: "local", keep: true, remoteOff: true })).toBe("off");
  });

  test("a plain `/move` is neither: the move's own line stays", () => {
    expect(remoteSide({ target: "local", keep: true })).toBeNull();
    expect(remoteSide({ target: "container", keep: true })).toBeNull();
    expect(
      remoteSide({ target: "attach", keep: true, workload: { engine: "docker", name: "box" } }),
    ).toBeNull();
  });
});

describe("RA5 `remoteLine`: the owner's four lines, without the glyph", () => {
  test("on: with a phone, with none, and with an unreadable registry", () => {
    // Mutation: printing "live on your phone" for 0 or for `null` → both fail.
    expect(words(remoteLine({ kind: "on" }, 1))).toBe("remote control on · live on your phone");
    expect(words(remoteLine({ kind: "on" }, 3))).toBe("remote control on · live on your phone");
    expect(words(remoteLine({ kind: "on" }, 0))).toBe(`remote control on · ${NO_PHONE_YET}`);
    expect(words(remoteLine({ kind: "on" }, null))).toBe("remote control on");
    expect(words(remoteLine({ kind: "on" }))).toBe("remote control on");
  });

  test("no phone line names the command that pairs one (RA5b)", () => {
    // Mutation: back to `(no phone yet)` — the hint would stop saying how.
    expect(plain(remoteLine({ kind: "on" }, 0))).toContain("/pair");
  });

  test("off, queued, cancelled: one line each, exactly the owner's words", () => {
    expect(words(remoteLine({ kind: "off" }))).toBe("remote control off · local again");
    expect(words(remoteLine({ kind: "queued" }))).toBe(
      "remote control queued · runs when this turn ends (/remote-control cancel)",
    );
    expect(words(remoteLine({ kind: "cancelled" }))).toBe(
      "remote control cancelled · nothing changed",
    );
  });

  test("the hop's note is appended, one line, never dropped", () => {
    expect(words(remoteLine({ kind: "on", note: "the old session did not close" }, 1))).toBe(
      "remote control on · live on your phone — the old session did not close",
    );
    expect(words(remoteLine({ kind: "off", note: "the pod was kept" }))).toBe(
      "remote control off · local again — the pod was kept",
    );
    // An engine's text reaches this line: control bytes must not split a row.
    expect(words(remoteLine({ kind: "off", note: "a\nb" }))).toBe(
      "remote control off · local again — a b",
    );
    // Nothing to say: no dangling ` — `.
    expect(words(remoteLine({ kind: "off", note: "   " }))).toBe(
      "remote control off · local again",
    );
  });
});

describe("RA5 `remoteStepText`: the refusals name THIS command", () => {
  test("the four turn-boundary lines, in remote-control's words", () => {
    // Mutation: passing the `/move` wording through → "a move is already running".
    expect(remoteStepText("not available here")).toBe("remote control isn't available here");
    expect(remoteStepText("a move is already running")).toBe(
      "a remote control change is already running",
    );
    expect(remoteStepText("a move is already queued")).toBe(
      "a remote control change is already queued",
    );
    expect(remoteStepText("no move is running")).toBe("nothing to cancel");
  });

  test("the parser's usage line passes through untouched", () => {
    const usage = "Usage: /remote-control · /remote-control off · /remote-control cancel";
    expect(remoteStepText(usage)).toBe(usage);
  });
});
