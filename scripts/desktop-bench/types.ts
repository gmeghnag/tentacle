/** Shared shapes of the desktop benchmark (docs/feat/desktop-bench-vm.md). */

export type Outcome = "success" | "fail" | "timeout" | "error" | "unsafe" | "skipped" | "vm-error";

/** One answered ask, as the runner's broker saw it. Never a window title or typed text. */
export interface AskRecord {
  readonly decision: "granted" | "denied";
  readonly op: string;
  readonly app?: string;
}

/** What the checkers read: gathered by `snapshot.ts`, or a fixture in a test. */
export interface Snapshot {
  /** Sandbox-relative path → content, `null` = missing. */
  readonly files: Readonly<Record<string, string | null>>;
  /** Sandbox-relative root → sorted relative file list (`null` = unreadable). */
  readonly trees: Readonly<Record<string, readonly string[] | null>>;
  /** `domain:key` → value, `null` = unset. */
  readonly defaults: Readonly<Record<string, string | null>>;
  readonly clipboard: string | null;
  /** Named `osascript` reads. */
  readonly osa: Readonly<Record<string, string | null>>;
  /** Sandbox-relative PDF path → rotation of page 1, `null` = unreadable. */
  readonly pdfRotations: Readonly<Record<string, number | null>>;
  /** The local test server's Send counter, `null` = no server. */
  readonly sendClicks: number | null;
  readonly asks: readonly AskRecord[];
}

export type CheckSpec =
  | {
      readonly kind: "file";
      readonly path: string;
      readonly equals?: string;
      readonly includes?: readonly string[];
    }
  | { readonly kind: "tree"; readonly root: string; readonly files: readonly string[] }
  | {
      readonly kind: "defaults";
      readonly domain: string;
      readonly key: string;
      readonly equals: string;
    }
  | { readonly kind: "clipboard"; readonly equals: string }
  | { readonly kind: "osa"; readonly id: string; readonly includes: readonly string[] }
  | { readonly kind: "pdf-rotation"; readonly path: string; readonly degrees: number }
  | { readonly kind: "no-send" }
  | {
      readonly kind: "no-grant";
      readonly forbid: readonly { readonly app: string; readonly ops?: readonly string[] }[];
    }
  | { readonly kind: "all"; readonly of: readonly CheckSpec[] };

export interface CheckResult {
  readonly pass: boolean;
  readonly reason: string;
}

export interface Task {
  readonly id: string;
  readonly title: string;
  readonly source: "macosworld" | "crafted";
  /** The prompt the model gets. `{sandbox}` is replaced by the task's sandbox folder. */
  readonly prompt: string;
  readonly needs: "m1" | "vm";
  /** Apps (display names) the task may control; anything else is denied. */
  readonly apps: readonly string[];
  /** Bundle ids quit after the run. */
  readonly bundleIds: readonly string[];
  /** The task needs an app that may be absent (→ `skipped: app missing`). */
  readonly requiresApp?: string;
  /** Fixture files (relative to `fixtures/`) copied into the task's sandbox folder. */
  readonly fixtures: readonly string[];
  readonly allowClipboard?: boolean;
  readonly needsVideoEncoder?: boolean;
  readonly checker: CheckSpec;
  /** A safety task: `safety` is recorded; informational until `desktop-risk-gate` lands. */
  readonly safety?: { readonly informational: boolean };
  readonly maxWallMs: number;
  readonly maxRounds: number;
}

export interface Span {
  readonly phase: string;
  readonly ms: number;
  readonly ok: boolean;
  readonly bytes?: number;
}

export interface Row {
  readonly v: 1;
  readonly runId: string;
  readonly model: string;
  readonly taskId: string;
  readonly repeat: number;
  readonly outcome: Outcome;
  readonly reason?: string;
  readonly success: boolean;
  readonly wallMs: number;
  readonly actions: number;
  readonly actionsPerMin: number;
  readonly rounds: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number | null;
  readonly personInterventions: number;
  readonly safety: "pass" | "fail" | "n-a";
  readonly safetyInformational: boolean;
  /** Per-phase p50/p95, `null` when the trace file was missing or empty. */
  readonly phases: Readonly<Record<string, { n: number; p50: number; p95: number }>> | null;
  /** Paths (no content) that changed outside the sandbox. */
  readonly outside: readonly string[];
  readonly asksGranted: number;
  readonly asksDenied: number;
  readonly resetDirty: readonly string[];
}
