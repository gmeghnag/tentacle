import { describe, expect, test } from "bun:test";
import {
  RENAME_RETRY_BUDGET_MS,
  renameBackoffMs,
  renameRetryable,
} from "../src/platform/fs-atomic.ts";

// docs/feat/windows-persistence-fs.md: the pure half of the atomic-replace
// policy. win32 alone retries (a sharing violation), POSIX never does (a
// retryable code there is a real error), and the schedule fits the budget.

describe("renameRetryable: win32 only", () => {
  for (const code of ["EPERM", "EACCES", "EBUSY"]) {
    test(`win32 retries ${code}`, () => {
      expect(renameRetryable(code, "win32")).toBe(true);
    });
  }

  test("win32 does NOT retry a real error (ENOENT, EXDEV, EISDIR, ENOSPC)", () => {
    for (const code of ["ENOENT", "EXDEV", "EISDIR", "ENOSPC", "EROFS", "EIO"]) {
      expect(renameRetryable(code, "win32")).toBe(false);
    }
  });

  test("POSIX never retries, even a code that is retryable on win32", () => {
    for (const platform of ["darwin", "linux"]) {
      for (const code of ["EPERM", "EACCES", "EBUSY", "ENOENT"]) {
        expect(renameRetryable(code, platform)).toBe(false);
      }
    }
  });
});

describe("renameBackoffMs: 1, 2, 4, … capped at 100", () => {
  test("the first seven re-attempts double from 1 ms", () => {
    const head = [1, 2, 3, 4, 5, 6, 7].map((attempt) => renameBackoffMs(attempt));
    expect(head).toEqual([1, 2, 4, 8, 16, 32, 64]);
  });

  test("capped at 100 ms, monotone and never negative", () => {
    let previous = 0;
    for (let attempt = 1; attempt <= 40; attempt++) {
      const delay = renameBackoffMs(attempt);
      expect(delay).toBeGreaterThanOrEqual(previous);
      expect(delay).toBeLessThanOrEqual(100);
      previous = delay;
    }
    expect(renameBackoffMs(8)).toBe(100);
    expect(renameBackoffMs(40)).toBe(100);
  });

  test("a nonsense attempt is one millisecond, not NaN or a negative sleep", () => {
    for (const attempt of [0, -3, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(renameBackoffMs(attempt)).toBe(1);
    }
  });

  test("the schedule fills the budget with many attempts and neither overruns nor starves it", () => {
    // Mirror the retry loop's budget rule: sleep only while elapsed + delay fits.
    let elapsed = 0;
    let attempts = 0;
    for (;;) {
      const delay = renameBackoffMs(attempts + 1);
      if (elapsed + delay > RENAME_RETRY_BUDGET_MS) break;
      elapsed += delay;
      attempts++;
    }
    expect(elapsed).toBeLessThanOrEqual(RENAME_RETRY_BUDGET_MS);
    // Far more than the 15 attempts the native storm needed at worst.
    expect(attempts).toBeGreaterThanOrEqual(12);
    // Under the 2 s session-lock wait, so a waiting writer is not timed out.
    expect(RENAME_RETRY_BUDGET_MS).toBeLessThan(2000);
  });
});
