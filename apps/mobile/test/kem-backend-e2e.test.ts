/**
 * docs/feat/pq-ios-cryptokit.md Review round 1: the e2e gate's check that the
 * simulator's launch chose the backend its iOS major requires, over the app's
 * REAL log line format (`createAppLog` + `entriesToText`, as `App.tsx` writes it).
 */
import { describe, expect, test } from "bun:test";
import {
  ANDROID_PQ_FLOW,
  KEM_FLOW,
  checkKemBackend,
  kemOutcome,
  kemReportText,
} from "../e2e/kem-backend.ts";
import { createAppLog, entriesToText } from "../src/app-log.ts";

/** The log as the app writes it: one selection line per launch, then other noise. */
function logOf(selections: readonly { backend: string; reason: string }[]): string {
  const log = createAppLog({ now: () => Date.parse("2026-12-05T10:00:00.000Z"), capacity: 50 });
  for (const selection of selections) {
    log.log("info", "link-status", { pq: "kem", ...selection });
    log.log("info", "app-state", { state: "active" });
  }
  return entriesToText(log.entries());
}

/** Same, with the kind (`kem` / `sig`) given per line. */
function pqLogOf(lines: readonly { pq: string; backend: string; reason: string }[]): string {
  const log = createAppLog({ now: () => Date.parse("2026-12-05T10:00:00.000Z"), capacity: 50 });
  for (const line of lines) {
    log.log("info", "link-status", line);
  }
  return entriesToText(log.entries());
}

describe("kem backend e2e check", () => {
  test("is checked after the flow that pairs", () => {
    expect(KEM_FLOW).toBe("01-shell");
  });

  test("iOS 26: every launch chose CryptoKit → ok", () => {
    const log = logOf([
      { backend: "cryptokit", reason: "ios26" },
      { backend: "cryptokit", reason: "ios26" },
    ]);
    const report = checkKemBackend(log, 26);
    expect(report.ok).toBe(true);
    expect(report.found.length).toBe(2);
    expect(kemOutcome("pass", report)).toBe("pass");
  });

  test("iOS 26: the module did not reach JS (noble fallback) → fail", () => {
    const report = checkKemBackend(logOf([{ backend: "noble", reason: "module-unavailable" }]), 26);
    expect(report.ok).toBe(false);
    expect(kemOutcome("pass", report)).toBe("fail");
    expect(kemReportText(report)).toContain("backend=noble reason=module-unavailable");
  });

  test("iOS 26: one launch of several fell back → fail", () => {
    const log = logOf([
      { backend: "cryptokit", reason: "ios26" },
      { backend: "noble", reason: "module-absent" },
    ]);
    expect(checkKemBackend(log, 26).ok).toBe(false);
  });

  test("no selection line at all is no evidence → fail", () => {
    const report = checkKemBackend(logOf([]), 26);
    expect(report.ok).toBe(false);
    expect(kemReportText(report)).toContain("no selection line");
    expect(checkKemBackend("", 18).ok).toBe(false);
  });

  test("iOS 18: aws-lc for ios<26 → ok; noble or CryptoKit there → fail (pq-ios-awslc)", () => {
    expect(checkKemBackend(logOf([{ backend: "aws-lc", reason: "ios<26" }]), 18).ok).toBe(true);
    expect(checkKemBackend(logOf([{ backend: "noble", reason: "ios<26" }]), 18).ok).toBe(false);
    expect(checkKemBackend(logOf([{ backend: "noble", reason: "module-absent" }]), 18).ok).toBe(
      false,
    );
    expect(checkKemBackend(logOf([{ backend: "cryptokit", reason: "ios26" }]), 18).ok).toBe(false);
  });

  test("iOS 26: the Debug override line is not the Release gate's line → fail", () => {
    expect(checkKemBackend(logOf([{ backend: "aws-lc", reason: "override" }]), 26).ok).toBe(false);
  });

  test("Android: KEM AND signer on aws-lc at every launch → ok (pq-native-android)", () => {
    expect(ANDROID_PQ_FLOW).toBe("android-pq");
    const launch = [
      { pq: "kem", backend: "aws-lc", reason: "android" },
      { pq: "sig", backend: "aws-lc", reason: "android" },
    ];
    const report = checkKemBackend(pqLogOf([...launch, ...launch]), "android");
    expect(report.ok).toBe(true);
    expect(report.found.length).toBe(4);
  });

  test("Android: a missing signer line, a refused launch or an iOS line → fail", () => {
    const kem = { pq: "kem", backend: "aws-lc", reason: "android" };
    const sig = { pq: "sig", backend: "aws-lc", reason: "android" };
    expect(checkKemBackend(pqLogOf([kem]), "android").ok).toBe(false);
    expect(checkKemBackend(pqLogOf([sig]), "android").ok).toBe(false);
    const refused = [
      { pq: "kem", backend: "none", reason: "update-app" },
      { pq: "sig", backend: "none", reason: "update-app" },
    ];
    const report = checkKemBackend(pqLogOf([kem, sig, ...refused]), "android");
    expect(report.ok).toBe(false);
    expect(kemReportText(report)).toContain("backend=none reason=update-app");
    expect(checkKemBackend(pqLogOf([kem, sig]), 18).ok).toBe(false);
    expect(checkKemBackend(logOf([{ backend: "aws-lc", reason: "ios<26" }]), "android").ok).toBe(
      false,
    );
  });

  test("a flow that already failed stays failed", () => {
    const report = checkKemBackend(logOf([{ backend: "cryptokit", reason: "ios26" }]), 26);
    expect(kemOutcome("fail", report)).toBe("fail");
  });
});
