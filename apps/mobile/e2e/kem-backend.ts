/**
 * The phone's ML-KEM backend, proven on the simulator (docs/feat/pq-ios-cryptokit.md,
 * Review round 1): after a flow that pairs, the app's OWN log must carry the
 * selection line `App.tsx` writes once per launch, naming the backend the
 * simulator's iOS major requires. A green pairing alone proves nothing — noble
 * passes the same flows. Pure — no I/O: `run.ts` reads the log and writes the report.
 */
import type { AttemptStatus } from "./gate.ts";
import type { IosMajor } from "./preflight.ts";

/** The flow the backend is checked after: it pairs (the handshake ran). */
export const KEM_FLOW = "01-shell";

/** What every launch's line must say after its timestamp, for this iOS major. */
export function expectedKemLine(major: IosMajor): string {
  return major >= 26
    ? "info link-status pq=kem backend=cryptokit reason=ios26"
    : "info link-status pq=kem backend=aws-lc reason=ios<26";
}

export interface KemReport {
  readonly ok: boolean;
  readonly expected: string;
  /** Every selection line in the log, timestamp dropped. */
  readonly found: readonly string[];
}

/**
 * Every launch logs one selection line; ALL of them must be the expected one
 * (a launch that fell back is a fail), and none at all is no evidence (a fail).
 */
export function checkKemBackend(log: string, major: IosMajor): KemReport {
  const expected = expectedKemLine(major);
  const found = log
    .split("\n")
    .map((line) => line.slice(line.indexOf(" ") + 1))
    .filter((rest) => rest.startsWith("info link-status pq=kem "));
  return { ok: found.length > 0 && found.every((rest) => rest === expected), expected, found };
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
