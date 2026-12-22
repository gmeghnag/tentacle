import { describe, expect, test } from "bun:test";
import {
  EMPTY_DRAFT,
  modelTextWithTokens,
  newTokenMarkers,
  orderedAttachments,
  removeTokens,
  shortTokenLabel,
  tokenLabels,
  uploadProgress,
  uploadStatusText,
  withChips,
} from "../src/attach-draft.ts";
import type { AttachedImage } from "../src/attach-files.ts";
import { tokenChar } from "../src/token-text.ts";

const A = tokenChar(0);
const B = tokenChar(1);

const image = (name: string, byte: number): AttachedImage => ({
  path: `/tmp/${name}`,
  ref: { id: `${byte}`.repeat(64).slice(0, 64), mimeType: "image/png", size: 1, name },
  bytes: new Uint8Array([byte]),
});

describe("attachment token labels", () => {
  test("a macOS screenshot loses its date", () => {
    expect(shortTokenLabel("Screenshot 2026-11-06 at 17.09.08.png")).toBe(
      "Screenshot 17.09.08.png",
    );
  });

  test("a long name is cut in the middle, extension kept", () => {
    const label = shortTokenLabel("diagramma-architettura-molto-lunga-v2.png");
    expect(label.length).toBeLessThanOrEqual(24);
    expect(label).toContain("…");
    expect(label.endsWith(".png")).toBe(true);
    expect(shortTokenLabel("a.png")).toBe("a.png");
  });

  test("two images with the same name get distinct labels and markers", () => {
    const { draft } = withChips(EMPTY_DRAFT, [image("foto.png", 1), image("foto.png", 2)]);
    expect(draft.chips.map((chip) => chip.label)).toEqual(["foto.png", "foto.png #2"]);
    expect(draft.chips.map((chip) => chip.token)).toEqual([A, B]);
    expect(tokenLabels(draft).get(A)).toBe("foto.png");
    expect(tokenLabels(draft).get(B)).toBe("foto.png #2");
  });

  test("a restored chip keeps its token and label", () => {
    const first = withChips(EMPTY_DRAFT, [image("a.png", 1)]).draft;
    const chip = first.chips[0];
    if (chip === undefined) throw new Error("no chip");
    const second = withChips(EMPTY_DRAFT, [chip]).draft;
    expect(second.chips[0]).toMatchObject({ token: A, label: "a.png" });
  });

  test("a session-wide allocator never reuses a marker after a removal", () => {
    let n = 0;
    const allocate = (): string => tokenChar(n++);
    const first = withChips(EMPTY_DRAFT, [image("a.png", 1)], allocate).draft;
    const both = withChips(first, [image("b.png", 2)], allocate).draft;
    expect(both.chips.map((chip) => chip.token)).toEqual([A, B]);
    const removed = removeTokens(both, [A]);
    const third = withChips(removed, [image("c.png", 3)], allocate).draft;
    // The next marker is a NEW one, not the freed A: a restored raw text that
    // still carries A can never be mistaken for the new attachment.
    expect(third.chips.map((chip) => chip.token)).toEqual([B, tokenChar(2)]);
  });

  test("newTokenMarkers reports only what a decision added", () => {
    const first = withChips(EMPTY_DRAFT, [image("a.png", 1)]).draft;
    const second = withChips(first, [image("b.png", 2)]).draft;
    expect(newTokenMarkers(first, second)).toEqual([B]);
  });

  test("orderedAttachments follows the tokens in the text, not the paste order", () => {
    const first = withChips(EMPTY_DRAFT, [image("a.png", 1)]).draft;
    const both = withChips(first, [image("b.png", 2)]).draft;
    const ordered = orderedAttachments(`${B} ${A}`, both.chips, []);
    expect(ordered.images.map((chip) => chip.ref.name)).toEqual(["b.png", "a.png"]);
    // A chip whose token left the text is dropped, never sent behind the user's
    // back; only a legacy chip with no token at all is appended.
    const removed = orderedAttachments("no tokens", both.chips, []);
    expect(removed.images).toEqual([]);
    const legacy = {
      path: "/tmp/c.png",
      ref: { id: "c", mimeType: "image/png", size: 1 },
      bytes: new Uint8Array([3]),
    };
    expect(orderedAttachments("no tokens", [legacy], []).images).toEqual([legacy]);
  });

  test("removeTokens drops the image whose token left the buffer", () => {
    const first = withChips(EMPTY_DRAFT, [image("a.png", 1)]).draft;
    const both = withChips(first, [image("b.png", 2)]).draft;
    expect(removeTokens(both, [A]).chips.map((chip) => chip.ref.name)).toEqual(["b.png"]);
    expect(removeTokens(both, []).chips).toHaveLength(2);
  });

  test("the model text has the tokens in place", () => {
    const draft = withChips(EMPTY_DRAFT, [image("a.png", 1)]).draft;
    expect(modelTextWithTokens(`look ${A} here`, draft)).toBe("look [a.png] here");
  });

  test("upload progress is the status-line sentence", () => {
    const draft = withChips(EMPTY_DRAFT, [image("a.png", 1)]).draft;
    expect(uploadStatusText(draft)).toBeNull();
    const uploading = uploadProgress(draft, 0, 1, "a.png", 5, 10);
    expect(uploadStatusText(uploading)).toBe("uploading a.png 50% (1/1)");
  });
});
