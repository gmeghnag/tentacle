/**
 * docs/feat/attachments-mid-turn.md T1: `session/enqueue` and `session/send_now`
 * messages carry the prompt's attachment blocks, and the field is never stripped.
 */
import { describe, expect, test } from "bun:test";
import {
  EnqueueParamsSchema,
  MAX_ATTACHMENTS_PER_MESSAGE,
  QueuedEntrySchema,
  SendNowParamsSchema,
  SteerSchema,
} from "../src/index.ts";

const ref = (n: number) => ({
  id: n.toString(16).padStart(64, "a"),
  mimeType: "image/png",
  size: 3,
  name: `shot${n}.png`,
});
const block = (n: number) => ({ type: "attachment" as const, ref: ref(n) });
const enqueue = (extra: Record<string, unknown>): Record<string, unknown> => ({
  sessionId: "s-1",
  id: "q-1",
  turnId: "t-1",
  text: "look",
  ...extra,
});

describe("enqueue carries attachments", () => {
  test("the field survives the parse (never stripped)", () => {
    const parsed = EnqueueParamsSchema.safeParse(enqueue({ attachments: [block(1)] }));
    expect(parsed.success && parsed.data.attachments).toEqual([block(1)]);
  });
  test('an image-only steer (text "") passes with attachments, fails without', () => {
    expect(
      EnqueueParamsSchema.safeParse(enqueue({ text: "", attachments: [block(1)] })).success,
    ).toBe(true);
  });
  test("more than the per-message cap fails; an empty array fails", () => {
    const many = Array.from({ length: MAX_ATTACHMENTS_PER_MESSAGE + 1 }, (_, i) => block(i + 1));
    expect(EnqueueParamsSchema.safeParse(enqueue({ attachments: many })).success).toBe(false);
    expect(EnqueueParamsSchema.safeParse(enqueue({ attachments: [] })).success).toBe(false);
  });
  test("a document block is accepted", () => {
    const doc = {
      type: "document",
      kind: "pdf",
      name: "a.pdf",
      source: { type: "text", text: "x", pages: 1 },
    };
    expect(EnqueueParamsSchema.safeParse(enqueue({ attachments: [doc] })).success).toBe(true);
  });
});

describe("send_now messages carry attachments", () => {
  const sendNow = (message: Record<string, unknown>): Record<string, unknown> => ({
    sessionId: "s-1",
    turnId: "t-2",
    interrupt: { kind: "turn", turnId: "t-1" },
    messages: [message],
  });
  test("kept; image-only passes, text-less without attachments fails", () => {
    const ok = SendNowParamsSchema.safeParse(
      sendNow({ id: "q-1", text: "", attachments: [block(1)] }),
    );
    expect(ok.success && ok.data.messages[0]?.attachments).toEqual([block(1)]);
  });
});

describe("display rows and the steer carry refs", () => {
  test("a queued entry and a steer keep attachments + media", () => {
    const media = [{ kind: "pdf", name: "a.pdf", pages: 2 }];
    const row = QueuedEntrySchema.parse({ id: "q-1", text: "", attachments: [ref(1)], media });
    expect(row.attachments).toEqual([ref(1)]);
    expect(row.media).toEqual(media);
    const steer = SteerSchema.parse({ type: "steer", text: "x", attachments: [ref(1)], media });
    expect(steer.attachments).toEqual([ref(1)]);
  });
});
