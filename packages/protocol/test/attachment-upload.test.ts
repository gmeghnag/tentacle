/**
 * `blob/*` on the wire (docs/feat/blob-upload.md T8).
 *
 * The property: params are validated BEFORE any handler (AGENTS §7), so a
 * wrong-shaped id, an empty blob, an out-of-range size or a stream id outside
 * the frame header's u32 never reaches the store — and the method/notification
 * shapes are the shared truth both ends bind to. `attachment/put` is gone.
 */
import { describe, expect, test } from "bun:test";
import {
  BLOB_ERROR_MESSAGE_MAX,
  BlobCloseParamsSchema,
  BlobHaveParamsSchema,
  BlobOpenParamsSchema,
  BlobOpenResultSchema,
  DomainErrorCode,
  MAX_IMAGE_BYTES,
  Method,
  Notification,
  NotificationSchemas,
  RequestSchemas,
} from "../src/index.ts";

const ID = "a".repeat(64);
const params = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  sessionId: "s1",
  id: ID,
  size: 4,
  ...over,
});

describe("BlobOpenParamsSchema", () => {
  test("accepts a well-formed open", () => {
    expect(BlobOpenParamsSchema.safeParse(params()).success).toBe(true);
  });

  test("the id must be a lowercase hex sha256", () => {
    for (const id of ["", "A".repeat(64), "a".repeat(63), "a".repeat(65), "g".repeat(64)]) {
      expect(BlobOpenParamsSchema.safeParse(params({ id })).success).toBe(false);
    }
  });

  test("size is a positive integer within MAX_IMAGE_BYTES", () => {
    for (const size of [0, -1, 1.5, MAX_IMAGE_BYTES + 1]) {
      expect(BlobOpenParamsSchema.safeParse(params({ size })).success).toBe(false);
    }
    expect(BlobOpenParamsSchema.safeParse(params({ size: MAX_IMAGE_BYTES })).success).toBe(true);
  });

  test("`sessionId` is required", () => {
    const { sessionId: _drop, ...rest } = params();
    expect(BlobOpenParamsSchema.safeParse(rest).success).toBe(false);
  });

  test("unknown fields are stripped, never refused (the forward-compat rule)", () => {
    const parsed = BlobOpenParamsSchema.parse(params({ data: "YWJjZA==", offset: 0 }));
    expect(Object.hasOwn(parsed, "data")).toBe(false);
    expect(Object.hasOwn(parsed, "offset")).toBe(false);
  });
});

describe("BlobOpenResultSchema", () => {
  test("`stream` is optional; unknown fields are stripped", () => {
    expect(BlobOpenResultSchema.parse({ have: 4, complete: true, extra: 1 })).toEqual({
      have: 4,
      complete: true,
    });
    expect(BlobOpenResultSchema.parse({ have: 0, complete: false, stream: 7 }).stream).toBe(7);
  });

  test("refuses a bad `have` or a stream outside 1..u32", () => {
    expect(BlobOpenResultSchema.safeParse({ have: -1, complete: false }).success).toBe(false);
    expect(BlobOpenResultSchema.safeParse({ have: 1 }).success).toBe(false);
    for (const stream of [0, -1, 1.5, 0x1_0000_0000]) {
      expect(BlobOpenResultSchema.safeParse({ have: 0, complete: false, stream }).success).toBe(
        false,
      );
    }
  });
});

describe("BlobHaveParamsSchema / BlobCloseParamsSchema", () => {
  const have = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    stream: 1,
    offset: 0,
    have: 4,
    complete: true,
    ...over,
  });

  test("an ack, with or without an `error` triple, and unknown fields stripped", () => {
    expect(BlobHaveParamsSchema.parse(have({ extra: 1 }))).toEqual({
      stream: 1,
      offset: 0,
      have: 4,
      complete: true,
    });
    const error = { code: -32016, message: "no", reason: "busy", extra: 1 };
    expect(BlobHaveParamsSchema.parse(have({ error })).error).toEqual({
      code: -32016,
      message: "no",
      reason: "busy",
    });
  });

  test("bounds: negative numbers, an over-long message or reason", () => {
    for (const over of [
      { stream: 0 },
      { offset: -1 },
      { have: -1 },
      { error: { code: 1, message: "m".repeat(BLOB_ERROR_MESSAGE_MAX + 1) } },
      { error: { code: 1, message: "m", reason: "r".repeat(65) } },
    ]) {
      expect(BlobHaveParamsSchema.safeParse(have(over)).success).toBe(false);
    }
  });

  test("close names a stream", () => {
    expect(BlobCloseParamsSchema.parse({ stream: 3, extra: 1 })).toEqual({ stream: 3 });
    expect(BlobCloseParamsSchema.safeParse({}).success).toBe(false);
  });
});

describe("the method registry", () => {
  test("`blob/open` is a request, `blob/have` and `blob/close` are notifications", () => {
    expect(Method.BlobOpen).toBe("blob/open");
    expect(RequestSchemas[Method.BlobOpen].params).toBe(BlobOpenParamsSchema);
    expect(RequestSchemas[Method.BlobOpen].result).toBe(BlobOpenResultSchema);
    expect(Notification.BlobHave).toBe("blob/have");
    expect(NotificationSchemas[Notification.BlobHave]).toBe(BlobHaveParamsSchema);
    expect(Notification.BlobClose).toBe("blob/close");
    expect(NotificationSchemas[Notification.BlobClose]).toBe(BlobCloseParamsSchema);
  });

  test("`attachment/put` is gone from both registries (no compat path)", () => {
    expect(Object.values(Method) as string[]).not.toContain("attachment/put");
    expect(Object.hasOwn(RequestSchemas, "attachment/put")).toBe(false);
  });

  test("the refusal code is unchanged", () => {
    expect(DomainErrorCode.AttachmentRefused).toBe(-32016);
  });
});
