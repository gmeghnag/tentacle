import { describe, expect, test } from "bun:test";
import { type Notice, info, warning } from "@tentacle/core";
import { NoticeHub } from "../src/notice-hub.ts";

describe("NoticeHub", () => {
  test("buffers until the first subscriber, then delivers live; unsubscribe stops delivery", () => {
    const hub = new NoticeHub();
    hub.notify(info("before mount"));
    const seen: string[] = [];
    const off = hub.onNotice((n) => seen.push(n.text));
    expect(seen).toEqual(["before mount"]);
    hub.notify(info("live"));
    expect(seen).toEqual(["before mount", "live"]);
    off();
    hub.notify(info("after unmount"));
    expect(seen).toEqual(["before mount", "live"]);
    // Buffered again for a later subscriber, delivered once.
    const later: string[] = [];
    hub.onNotice((n) => later.push(n.text));
    expect(later).toEqual(["after unmount"]);
  });

  test("the typed notice keeps its level and reason, buffered or live", () => {
    const hub = new NoticeHub();
    hub.notify(warning("Save failed", "disk full"));
    const seen: Notice[] = [];
    hub.onNotice((n) => seen.push(n));
    hub.notify(info("live", "(h2)"));
    expect(seen).toEqual([
      { level: "warning", text: "Save failed", detail: "disk full" },
      { level: "info", text: "live", detail: "(h2)" },
    ]);
  });
});
