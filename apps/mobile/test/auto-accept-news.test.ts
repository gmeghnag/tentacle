/** D12 on the phone, over the REAL auto-accept link (docs/feat/notices-wording.md). */
import { describe, expect, test } from "bun:test";
import { type Notice, info } from "@tentacle/core";
import { createAutoAcceptHandle } from "../../../packages/client/src/auto-accept-link.ts";
import { watchAutoAccept } from "../src/auto-accept-news.ts";

function rig() {
  const handle = createAutoAcceptHandle({
    shared: true,
    initial: "off",
    send: async (on) => ({ mode: on }),
  });
  const said: Notice[] = [];
  const news = watchAutoAccept(handle.link, (n) => said.push(n));
  handle.sync("off");
  return { handle, said, news };
}

describe("auto-accept news", () => {
  // D12 amended 2026-12-15 (docs/fix/auto-accept-news-device.md): only ON is news.
  test("another device's ON is said, with who; its OFF is silent", () => {
    const r = rig();
    r.handle.receive("on", "iPad");
    r.handle.receive("off", "iPad");
    expect(r.said).toEqual([info("Auto-accept on · from iPad")]);
  });

  test("OFF then ON from another device: one notice, not zero", () => {
    const r = rig();
    r.handle.receive("on", "iPad");
    r.handle.receive("off", "iPad");
    r.handle.receive("on", "iPad");
    expect(r.said.map((n) => n.text)).toEqual([
      "Auto-accept on · from iPad",
      "Auto-accept on · from iPad",
    ]);
  });

  test("this phone's own set and its echo say nothing", async () => {
    const r = rig();
    await r.handle.link.set("on");
    r.handle.receive("on", "this phone");
    expect(r.said).toEqual([]);
  });

  test("a set made with no prior announcement (the permission sheet) says nothing", async () => {
    const r = rig();
    await r.handle.link.set("on");
    expect(r.said).toEqual([]);
    r.handle.receive("on", "this phone");
    expect(r.said).toEqual([]);
  });

  test("an own flip does not hide a real other-device flip after it", async () => {
    const r = rig();
    await r.handle.link.set("on");
    r.handle.receive("off", "iPad");
    r.handle.receive("on", "iPad");
    expect(r.said.map((n) => n.text)).toEqual(["Auto-accept on · from iPad"]);
  });

  test("an own set before the first confirmation says nothing, before or after sync", () => {
    const handle = createAutoAcceptHandle({
      shared: true,
      initial: "off",
      send: async (on) => ({ mode: on }),
    });
    const said: Notice[] = [];
    watchAutoAccept(handle.link, (n) => said.push(n));
    handle.link.set("on");
    handle.sync("off");
    expect(said).toEqual([]);
    expect(handle.link.current()).toBe("on");
  });

  test("a snapshot is never news", () => {
    const r = rig();
    r.handle.sync("on");
    expect(r.said).toEqual([]);
  });

  test("no name is «another device»; a hostile one is made display-safe", () => {
    const r = rig();
    r.handle.receive("on");
    // A second ON of the same value is not a change (the daemon emits only on
    // one), so the hostile label rides a real OFF → ON flip.
    r.handle.receive("off");
    r.handle.receive("on", "ev‮il\nline\u0007");
    expect(r.said.map((n) => n.text)).toEqual([
      "Auto-accept on · from another device",
      "Auto-accept on · from evil line",
    ]);
  });
});
