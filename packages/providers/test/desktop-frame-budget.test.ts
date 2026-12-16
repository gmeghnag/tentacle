/**
 * The desktop frame budget (docs/feat/desktop-act-observe.md D6): only the newest
 * 2 frames of `desktop_shot`/`desktop_do` are inlined; the rest get a reason line.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { AttachmentRef, ChatMessage } from "@tentacle/core";
import {
  MAX_DESKTOP_FRAMES,
  NO_IMAGES,
  selectRequestImages,
  selectToolImageIds,
  selectToolImages,
  toolResultImages,
} from "../src/index.ts";

function refFor(text: string): AttachmentRef {
  const bytes = new TextEncoder().encode(text);
  return {
    id: createHash("sha256").update(bytes).digest("hex"),
    mimeType: "image/png",
    size: bytes.length,
  };
}
const call = (id: string, name: string): ChatMessage => ({
  role: "assistant",
  content: "",
  toolCalls: [{ id, name, arguments: "{}" }],
});
const result = (id: string, refs: AttachmentRef[]): ChatMessage => ({
  role: "tool",
  content: id,
  toolCallId: id,
  attachments: refs,
});

describe("desktop frame budget", () => {
  test("the newest 2 desktop frames and every other tool image are selected", () => {
    const shots = ["s1", "s2", "s3", "s4", "s5"].map(refFor);
    const views = ["v1", "v2", "v3"].map(refFor);
    const messages: ChatMessage[] = [];
    shots.forEach((r, i) => {
      messages.push(call(`d${i}`, i % 2 === 0 ? "desktop_shot" : "desktop_do"));
      messages.push(result(`d${i}`, [r]));
    });
    views.forEach((r, i) => {
      messages.push(call(`v${i}`, "image_view"));
      messages.push(result(`v${i}`, [r]));
    });
    const { chosen, desktopOmitted } = selectToolImages(messages);
    const ids = new Set(chosen.keys());
    expect(MAX_DESKTOP_FRAMES).toBe(2);
    expect(shots.filter((r) => ids.has(r.id)).map((r) => r.id)).toEqual([
      shots[3]?.id ?? "",
      shots[4]?.id ?? "",
    ]);
    expect(views.every((r) => ids.has(r.id))).toBe(true);
    expect([...desktopOmitted].sort()).toEqual(
      [shots[0]?.id ?? "", shots[1]?.id ?? "", shots[2]?.id ?? ""].sort(),
    );
    expect(selectToolImageIds(messages).size).toBe(5);
  });

  test("non-desktop tool images keep the 20 budget", () => {
    const messages: ChatMessage[] = [];
    for (let i = 0; i < 6; i++) {
      messages.push(call(`v${i}`, "image_view"), result(`v${i}`, [refFor(`v${i}`)]));
    }
    expect(selectToolImageIds(messages).size).toBe(6);
  });

  test("an omitted desktop frame gets its own reason line, never a silent drop", () => {
    const messages: ChatMessage[] = [];
    for (const [i, r] of [refFor("a"), refFor("b"), refFor("c")].entries()) {
      messages.push(call(`d${i}`, "desktop_shot"), result(`d${i}`, [r]));
    }
    const selection = selectRequestImages(messages, 5, 20, 5_000_000);
    const oldest = messages[1];
    expect(oldest).toBeDefined();
    if (oldest === undefined) return;
    const { lines, images } = toolResultImages(oldest, {
      ...NO_IMAGES,
      toolInlined: selection.tool,
      toolKeep: 20,
      desktopOmitted: selection.desktopOmitted,
    });
    expect(images).toEqual([]);
    expect(lines[0]).toContain("only the newest 2 desktop frames are sent");
  });
});
