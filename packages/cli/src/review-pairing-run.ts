/**
 * The review computer's pairing runner (docs/feat/review-pairing-code.md):
 * `main` starts it AFTER `startDaemon` returns (the daemon then holds the
 * store's `.lock`, so this is the single writer of the review state) and stops
 * it through the daemon's own `pairAbort`.
 *
 * It does the human's half of `pair` in place of the human:
 * 1. it writes `<daemonStoreDir>/review-pairing.json` (0600, atomic) and the
 *    paste line `<daemonStoreDir>/review-pairing.line` (0600) — the payload
 *    carries the code, so it is a FILE, never stdout (`show`);
 * 2. it opens one window at a time with `pairCommand` (`requireLive`: this
 *    daemon's own record; `show`: the payload goes to the file), and re-opens
 *    it with the SAME code after each acceptance, TTL `until - now`;
 * 3. `answerClaim`'s review branch calls `accept`, which RESERVES the slot
 *    (state written) before `pair` writes the registry (fails closed);
 * 4. `onWrongCode` (wired through the daemon's `onWrongPairingCode`) spends the
 *    persistent budget; at `REVIEW_MAX_WRONG_CODES` the state is closed for
 *    good and this window is aborted.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pairingCodeHash } from "@tentacle/daemon";
import { type PairOptions, type PairShow, pairCommand } from "./pair.ts";
import {
  REVIEW_CODE_FILE_MAX_BYTES,
  REVIEW_DEFAULT_DEVICES,
  REVIEW_LINE_FILENAME,
  REVIEW_STATE_FILENAME,
  type ReviewState,
  type ReviewStateRead,
  checkStart,
  noteWrongCode,
  parseCodeFile,
  readReviewStateText,
  reserve,
} from "./review-pairing.ts";
import type { Voice } from "./say.ts";
import { untrustedText } from "./untrusted-text.ts";

export interface ReviewRunnerOptions {
  readonly configDir: string;
  /** `<configDir>/daemon/<projectKey>`: the daemon holds its `.lock` for the runner's life. */
  readonly storeDir: string;
  /** The project the window pairs (`config.cwd`). */
  readonly projectDir: string;
  /** The operator's code, from the 0600 file — never logged, never on argv. */
  readonly code: string;
  /** Epoch ms: the window's hard end, pinned in the state at its first start. */
  readonly until: number;
  /** The state `checkStart` produced (already written by the daemon start path). */
  readonly state: ReviewState;
  /** The daemon's `pairAbort`: shutdown closes the window and writes the decline. */
  readonly signal: AbortSignal;
  readonly say: Voice;
  /** STDERR: the daemon's log lines (the operator's). */
  readonly err: (text: string) => void;
  /** The config file's `relay` section, for `pair`'s offline path (unused on the live path). */
  readonly relay?: PairOptions["relay"];
  readonly now?: () => number;
  /** Default `pairCommand`; injected so a test drives the loop without a daemon. */
  readonly pair?: (options: PairOptions) => Promise<number>;
}

export interface ReviewRunner {
  /** Resolves when the runner stops (window closed, aborted, or the daemon stopped). */
  readonly done: Promise<void>;
  /** One wrong code seen by the daemon (`ServeOptions.onWrongPairingCode`). */
  onWrongCode(): void;
  /** Stop now (the daemon's shutdown path ends the loop). */
  stop(): void;
}

/**
 * How long a window that refused to open waits before it is re-opened. Never
 * zero: `pair` can refuse at once and take no slot (identity unreadable, no
 * address, this daemon's record unreadable, the window file unwritable), and a
 * retry chained in microtasks starves the daemon's own event loop — no timers,
 * no SIGTERM handler — while it floods stderr.
 */
const REVIEW_RETRY_DELAY_MS = 3_000;

/** What `main` decided about the review flags BEFORE `startDaemon`. */
export type ReviewPlan =
  | { readonly kind: "none" }
  /** Exit 1 with this message: nothing bound, nothing written. */
  | { readonly kind: "refuse"; readonly message: string }
  /** Start the daemon, but open NO window (used up, or the budget is burnt). */
  | { readonly kind: "closed"; readonly state: ReviewState }
  | {
      readonly kind: "open";
      readonly code: string;
      readonly until: number;
      readonly max: number;
      readonly state: ReviewState;
    };

/**
 * Read the three flags, the code file and the state (READS only) and decide
 * whether this daemon serves a review window (docs/feat/review-pairing-code.md
 * «`main` wiring»). Every refusal names the file/path and never echoes the
 * code; the state file is left untouched when it is unreadable or foreign.
 */
export function planReviewStart(input: {
  readonly codeFile: string | undefined;
  readonly untilFlag: string | undefined;
  readonly maxFlag: string | undefined;
  readonly storeDir: string;
  readonly now?: number;
}): ReviewPlan {
  if (input.codeFile === undefined) {
    return { kind: "none" };
  }
  const now = input.now ?? Date.now();
  const codeFile = input.codeFile;
  let text: string;
  try {
    const stat = statSync(codeFile);
    if (!stat.isFile()) {
      return { kind: "refuse", message: `--pair-code-file ${codeFile}: not a file` };
    }
    if (stat.size > REVIEW_CODE_FILE_MAX_BYTES) {
      return {
        kind: "refuse",
        message: `--pair-code-file ${codeFile}: larger than ${REVIEW_CODE_FILE_MAX_BYTES} bytes`,
      };
    }
    text = readFileSync(codeFile, "utf8");
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    const why =
      code === "ENOENT"
        ? "no such file"
        : error instanceof Error
          ? untrustedText(error.message)
          : "unreadable";
    return { kind: "refuse", message: `--pair-code-file ${codeFile}: ${why}` };
  }
  const parsed = parseCodeFile(text);
  if (!parsed.ok) {
    // Never the content: the reason is the shape alone.
    return { kind: "refuse", message: `--pair-code-file ${codeFile}: not a pairing code` };
  }
  if (input.untilFlag === undefined) {
    return { kind: "refuse", message: "--pair-code-file needs --pair-until" };
  }
  const until = Date.parse(input.untilFlag);
  const max = input.maxFlag === undefined ? REVIEW_DEFAULT_DEVICES : Number(input.maxFlag);
  const statePath = reviewStatePath(input.storeDir);
  const verdict = checkStart({
    codeHash: pairingCodeHash(parsed.code),
    until,
    max,
    now,
    state: readState(input.storeDir),
    statePath,
    untilText: input.untilFlag,
  });
  if ("refuse" in verdict) {
    return { kind: "refuse", message: verdict.refuse };
  }
  if (verdict.start === "closed") {
    return { kind: "closed", state: verdict.state };
  }
  return { kind: "open", code: parsed.code, until: verdict.state.until, max, state: verdict.state };
}

export const reviewStatePath = (storeDir: string): string => join(storeDir, REVIEW_STATE_FILENAME);
const writeState = (storeDir: string, state: ReviewState): void => {
  mkdirSync(storeDir, { recursive: true, mode: 0o700 });
  const path = reviewStatePath(storeDir);
  const tmp = `${path}.${process.pid}.${Date.now().toString(36)}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, path);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
};

const readState = (storeDir: string): ReviewStateRead => {
  let text: string;
  try {
    text = readFileSync(reviewStatePath(storeDir), "utf8");
  } catch {
    return { kind: "absent" };
  }
  return readReviewStateText(text);
};

export function startReviewPairing(options: ReviewRunnerOptions): ReviewRunner {
  const now = options.now ?? Date.now;
  const say = options.say;
  const storeDir = options.storeDir;
  const linePath = join(storeDir, REVIEW_LINE_FILENAME);
  const log = (event: string, fields: Record<string, string>): void => {
    options.err(say.log("daemon.log", event, fields, new Date(now())));
  };
  // The daemon's shutdown signal AND this runner's own stop (budget burnt), as ONE.
  const abort = new AbortController();
  let stopped = false;
  const stop = (): void => {
    if (!stopped) {
      stopped = true;
      abort.abort();
    }
  };
  // The daemon's shutdown stops the loop outright: `pair` returns at once on an
  // aborted signal, so an abort-blind `while` would retry it in a hot loop.
  const forward = (): void => stop();
  if (options.signal.aborted) {
    stop();
  } else {
    options.signal.addEventListener("abort", forward, { once: true });
  }
  let state = options.state;

  const save = (next: ReviewState): boolean => {
    state = next;
    try {
      writeState(storeDir, state);
      return true;
    } catch (error) {
      // Fails CLOSED (docs/feat/review-pairing-code.md failure modes): a state
      // that cannot be written must never pair another phone.
      log("review-pairing-state-failed", {
        why: error instanceof Error ? untrustedText(error.message) : "unknown",
      });
      return false;
    }
  };

  /** Reserve one slot BEFORE the registry write (decision 3: over-count, never over-pair). */
  const accept = (claim: { readonly id: string; readonly name: string }): boolean => {
    const verdict = reserve(state, claim, now());
    if (!verdict.ok) {
      if (verdict.reason === "used") {
        save({ ...state, closed: "used" });
      } else if (verdict.reason === "expired") {
        save({ ...state, closed: "expired" });
      }
      stop();
      return false;
    }
    if (!save(verdict.state)) {
      stop();
      return false;
    }
    return true;
  };

  const show = (view: PairShow): void => {
    try {
      mkdirSync(storeDir, { recursive: true, mode: 0o700 });
      writeFileSync(linePath, `${view.payload}\n`, { mode: 0o600 });
    } catch (error) {
      // No paste line means the reviewer cannot pair at all: say it, keep serving.
      log("review-pairing-line-failed", {
        why: error instanceof Error ? untrustedText(error.message) : "unknown",
      });
    }
  };

  const pair = options.pair ?? pairCommand;

  /** Sleep, but the daemon's shutdown (or a budget stop) wakes it at once. */
  const pause = async (ms: number): Promise<void> => {
    try {
      await delay(ms, undefined, { signal: abort.signal });
    } catch {
      // Aborted: the loop's own guard stops it, so there is nothing to wait for.
    }
  };

  if (!save(state)) {
    stop();
  }
  log("review-pairing", {
    used: `${state.accepted.length}/${state.max}`,
    until: new Date(state.until).toISOString(),
    line: linePath,
  });

  const done = (async (): Promise<void> => {
    while (!stopped && state.closed === undefined) {
      if (now() >= state.until) {
        save({ ...state, closed: "expired" });
        break;
      }
      const acceptedBefore = state.accepted.length;
      const verdict = await pair({
        configDir: options.configDir,
        projectDir: options.projectDir,
        qr: false,
        out: () => {},
        err: (text) => options.err(text),
        say,
        show,
        requireLive: true,
        signal: abort.signal,
        ...(options.relay !== undefined ? { relay: options.relay } : {}),
        // `expiresAt` is read again below, so a state re-read moves the window
        // with it; `until` is pinned and cannot move.
        review: {
          code: options.code,
          expiresAt: state.until,
          accept: (claim) => accept(claim),
        },
      });
      // A crash-consistent re-read: what landed on disk is the truth (nothing
      // else writes it, but a failed write must stop the loop).
      const disk = readState(storeDir);
      if (disk.kind === "ok") {
        state = disk.state;
      }
      if (state.closed === undefined && now() >= state.until) {
        save({ ...state, closed: "expired" });
      }
      if (
        verdict !== 0 &&
        !abort.signal.aborted &&
        state.closed === undefined &&
        state.accepted.length === acceptedBefore
      ) {
        // A refusal that took no slot: retried, but never in a hot loop.
        log("review-pairing-retry", {
          exit: String(verdict),
          wait: `${REVIEW_RETRY_DELAY_MS}ms`,
        });
        await pause(REVIEW_RETRY_DELAY_MS);
      }
    }
    options.signal.removeEventListener("abort", forward);
    if (state.closed !== undefined) {
      log("review-pairing-closed", {
        reason: state.closed,
        used: `${state.accepted.length}/${state.max}`,
      });
    }
  })();

  return {
    done,
    onWrongCode: (): void => {
      if (state.closed !== undefined) {
        return;
      }
      const next = noteWrongCode(state);
      if (!save(next)) {
        save({ ...state, closed: "wrong_codes" });
        stop();
        return;
      }
      if (state.closed === "wrong_codes") {
        // Budget spent: the window stops now (`pair`'s abort writes the decline).
        stop();
      }
    },
    stop,
  };
}
