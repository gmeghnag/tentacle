/** D12 on the phone, over the REAL auto-accept link (docs/feat/notices-wording.md). */
import { describe, expect, test } from "bun:test";
import { type Notice, info } from "@tentacle/core";
import { createAutoAcceptHandle } from "../../../packages/client/src/auto-accept-link.ts";
import { watchAutoAccept } from "../src/auto-accept-news.ts";

function rig() {
  const handle = createAutoAcceptHandle({
    shared: true,
    initial: false,
    send: async (on) => ({ on }),
  });
  const said: Notice[] = [];
  const news = watchAutoAccept(handle.link, (n) => said.push(n));
  handle.sync(false);
  return { handle, said, news };
}

describe("auto-accept news", () => {
  test("another device's flips are each said, with who", () => {
    const r = rig();
    r.handle.receive(true, "iPad");
    r.handle.receive(false);
    expect(r.said).toEqual([
      info("Auto-accept on · from iPad"),
      info("Auto-accept off · from iPad"),
    ]);
  });

  test("this phone's own set and its echo say nothing", async () => {
    const r = rig();
    r.news.own(true);
    await r.handle.link.set(true);
    r.handle.receive(true, "this phone");
    expect(r.said).toEqual([]);
  });

  test("a snapshot is never news", () => {
    const r = rig();
    r.handle.sync(true);
    expect(r.said).toEqual([]);
  });

  test("no name is «another device»; a hostile one is made display-safe", () => {
    const r = rig();
    r.handle.receive(true);
    r.handle.receive(false, "ev‮il\nline\u0007");
    expect(r.said.map((n) => n.text)).toEqual([
      "Auto-accept on · from another device",
      "Auto-accept off · from evil line",
    ]);
  });
});
