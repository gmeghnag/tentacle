/**
 * The phone's post-quantum backends, proven on the device (docs/feat/pq-ios-cryptokit.md,
 * Review round 1; docs/feat/pq-native-android.md): after a flow that pairs, the
 * app's OWN log must carry the selection lines `App.tsx` writes once per launch,
 * naming the backend the device requires. A green pairing alone proves nothing.
 * Pure — no I/O: `run.ts` reads the log and writes the report.
 *
 * iOS: the KEM line, per major. Android: the KEM line AND the signer line, both
 * aws-lc (the only Android backend; a refused selection logs `backend=none`).
 */
import type { AttemptStatus } from "./gate.ts";
import type { IosMajor } from "./preflight.ts";

/** The flow the backend is checked after: it pairs (the handshake ran). */
export const KEM_FLOW = "01-shell";

/** Android's flow: a v4 pairing, then a relaunch that reconnects from the stored record. */
export const ANDROID_PQ_FLOW = "android-pq";

/** The device a check is held to: an iOS major, or Android. */
export type PqTarget = IosMajor | "android";

const KEM_PREFIX = "info link-status pq=kem ";
const SIG_PREFIX = "info link-status pq=sig ";

/** What every launch's KEM line must say after its timestamp, for this iOS major. */
export function expectedKemLine(major: IosMajor): string {
  return major >= 26
    ? `${KEM_PREFIX}backend=cryptokit reason=ios26`
    : `${KEM_PREFIX}backend=aws-lc reason=ios<26`;
}

/** Every line every launch must carry after its timestamp, for this target. */
export function expectedPqLines(target: PqTarget): readonly string[] {
  if (target === "android") {
    return [
      `${KEM_PREFIX}backend=aws-lc reason=android`,
      `${SIG_PREFIX}backend=aws-lc reason=android`,
    ];
  }
  return [expectedKemLine(target)];
}

export interface KemReport {
  readonly ok: boolean;
  readonly expected: string;
  /** Every selection line of a checked kind in the log, timestamp dropped. */
  readonly found: readonly string[];
}

/**
 * Every launch logs one line per checked kind; ALL of them must be an expected
 * one (a launch that fell back or refused is a fail), and every expected line
 * must be there at least once (none at all is no evidence — a fail).
 */
export function checkKemBackend(log: string, target: PqTarget): KemReport {
  const expected = expectedPqLines(target);
  const prefixes = target === "android" ? [KEM_PREFIX, SIG_PREFIX] : [KEM_PREFIX];
  const found = log
    .split("\n")
    .map((line) => line.slice(line.indexOf(" ") + 1))
    .filter((rest) => prefixes.some((prefix) => rest.startsWith(prefix)));
  const ok =
    expected.every((line) => found.includes(line)) &&
    found.every((rest) => expected.includes(rest));
  return { ok, expected: expected.join(" + "), found };
}

export function kemReportText(report: KemReport): string {
  const head = report.ok ? "KEM OK" : "KEM FAIL";
  const seen =
    report.found.length === 0 ? "(no selection line in the log)" : report.found.join(" | ");
  return `${head} — expected "${report.expected}"; found: ${seen}`;
}

export function kemOutcome(outcome: AttemptStatus, report: KemReport): AttemptStatus {
  return outcome === "pass" && !report.ok ? "fail" : outcome;
}
