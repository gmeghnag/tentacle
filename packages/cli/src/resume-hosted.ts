/**
 * `tentacle --resume <uid>` of a session the DAEMON holds
 * (docs/feat/remote-access-ra6.md D1): build the daemon target with the HOP's
 * own factory, attach to the uid, and hand the TUI a runtime already ON the
 * session plus the place view it paints.
 *
 * It is a module, not a block in `main.ts`, because every branch below is a
 * decision with a failure mode (D2 reopen, D6 adopt, the release-only rollback
 * D3 of the hop) and `main` has no seam to test it through.
 */
import { shortSessionId } from "@tentacle/core";
import type { HopSpec } from "@tentacle/tui";
import {
  type HopRuntimeDeps,
  type HopShared,
  type HopTargetView,
  placeView,
} from "./hop-runtime.ts";
import type { LocalRuntime } from "./local-runtime.ts";
import { type Voice, createVoice } from "./say.ts";
import { errorText } from "./session-hop.ts";
import { untrustedText } from "./untrusted-text.ts";

/** The one spec a resume builds: the daemon place, keeping what it has (D1). */
const DAEMON: HopSpec = { target: "daemon", keep: true };

export type HostedOpen =
  | {
      readonly kind: "opened";
      readonly runtime: LocalRuntime;
      /** Where the TUI starts: the daemon place, its badge painted by `placeView`. */
      readonly startup: HopTargetView;
    }
  /** Don't start: one line for stderr (pre-mount), nothing written. */
  | { readonly kind: "failed"; readonly line: string };

export interface HostedOpenDeps {
  /** The facade's own `build` (`hopBuilder`): the ONE daemon-target factory. */
  readonly build: HopRuntimeDeps["build"];
  /** The ONE broker and saver every runtime of this session is built on (AGENTS §7). */
  readonly shared: HopShared;
  readonly uid: string;
  /** A phase line while the dial runs; `null` clears it (the hop's status row). */
  readonly status: (line: string | null) => void;
  /** The voice of the failure line (docs/feat/cli-voice.md); default no colour. */
  readonly voice?: Voice;
}

/**
 * Open `uid` on the project's `serve` daemon — starting one if none runs (RA4's
 * `ensureDaemon`, through the factory) — and attach to it. Nothing is loaded,
 * seeded or saved here: `persist: false` and an attach (Preconditions).
 */
export async function openHosted(deps: HostedOpenDeps): Promise<HostedOpen> {
  // Pre-mount there is no Ink: the one phase line a resume has of its own.
  deps.status("opening the session on the daemon");
  const built = await deps.build(DAEMON, deps.shared, deps.uid, {});
  if (built.kind === "failed") {
    return { kind: "failed", line: refusal(deps, built.notice) };
  }
  const runtime = built.built.runtime;
  try {
    // D2: an explicit `--resume <id>` is a person's reopen, exactly as
    // `connect --resume <id>` is — an archived session comes back.
    // D6: a `host: "daemon"` marker the running daemon never claimed answers
    // `UnknownSession` to the attach; the adopt is the daemon's own CAS.
    const attached =
      (await runtime.attachTo(deps.uid, null, { reopen: true })) ||
      (await runtime.attachTo(deps.uid, null, { adopt: true }));
    if (!attached) {
      await built.built.rollback();
      return {
        kind: "failed",
        line: refusal(deps, "the daemon does not know this session — retry, or delete it"),
      };
    }
  } catch (error) {
    // The daemon target's rollback DETACHES (`release`), never closes: a close
    // would ARCHIVE a session it may already have claimed (session-hop.ts D3).
    await built.built.rollback();
    return { kind: "failed", line: refusal(deps, errorText(error, "the daemon refused it")) };
  } finally {
    deps.status(null);
  }
  return {
    kind: "opened",
    runtime,
    startup: placeView({ kind: "daemon" }, built.built.daemonInPod),
  };
}

/**
 * A FRESH `tentacle --remote-control` (docs/feat/remote-access-pair.md S2.2):
 * a session with no log yet cannot be handed over (Step 0's P4 check), so it
 * STARTS on the daemon — the same factory, with no attach: the TUI's
 * `createSession` mints the uid there, and the daemon creates it as its own.
 * A failure is one line (the factory's reason); the caller stays local.
 */
export async function openOnDaemon(deps: Omit<HostedOpenDeps, "uid">): Promise<HostedOpen> {
  deps.status("starting the session on the daemon");
  try {
    const built = await deps.build(DAEMON, deps.shared, "", {});
    if (built.kind === "failed") {
      const why = built.notice.startsWith("not moved: ")
        ? built.notice.slice("not moved: ".length)
        : built.notice;
      return {
        kind: "failed",
        line: `remote control is off — the daemon could not be reached: ${untrustedText(why)}`,
      };
    }
    return {
      kind: "opened",
      runtime: built.built.runtime,
      startup: placeView({ kind: "daemon" }, built.built.daemonInPod),
    };
  } finally {
    deps.status(null);
  }
}

/**
 * One pre-mount line. The factory's notice is written for a HOP (`not moved:
 * …`), which is not what a resume did: only its reason is reused, so a missing
 * daemon still names `tentacle daemon`.
 */
function refusal(deps: Pick<HostedOpenDeps, "uid" | "voice">, notice: string): string {
  const why = notice.startsWith("not moved: ") ? notice.slice("not moved: ".length) : notice;
  return (deps.voice ?? createVoice({ colour: false })).error("resume.hosted_failed", {
    what: `Couldn't open session ${shortSessionId(deps.uid)} on the daemon`,
    why: untrustedText(why),
    exit: 1,
  });
}
