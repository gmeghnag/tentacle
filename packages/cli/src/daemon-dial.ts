/**
 * The ONE dial of the project's `serve` daemon (acp-adapter-daemon step 4,
 * extracted from `hop-targets.ts`'s `daemonTarget` verbatim). Two frontends
 * share it: `/move daemon` (the hop) and `tentacle acp` (an ACP editor's
 * sessions), so the pick → start → dial → `createLocalRuntime` shape has ONE
 * copy and no second agent loop (AGENTS §7: a new frontend is a transport +
 * lifecycle, never a copied send/stream path).
 *
 * Why this runtime is trusted like `connect`'s (three bits, `daemonWakes`,
 * `sharedAutoAccept`, `hostDesktop`): the daemon runs on THIS host with THIS
 * config, not in a pod (RA3′ design 6). Nothing is saved by the runtime
 * (`persist: false`) — the daemon owns the session file.
 */
import {
  ChannelError,
  type ConnectOptions,
  explainVersionMismatch,
  webSocketChannelFactory,
} from "@tentacle/client";
import { type Notice, type PermissionBroker, info, warning } from "@tentacle/core";
import { type DaemonRecord, processAlive, readDaemonRecords } from "@tentacle/daemon";
import type { DuplexChannel } from "@tentacle/transport";
import type { TentacleConfig } from "./config.ts";
import { DEFAULT_STALE_AFTER_MS } from "./discovery.ts";
import { envRemoteToken } from "./flags.ts";
import { type LocalRuntime, createLocalRuntime } from "./local-runtime.ts";
import {
  DAEMON_TOKEN_MISMATCH,
  DAEMON_TOKEN_REFUSAL,
  type DaemonPick,
  pickDaemon,
} from "./serve-pick.ts";
import type { EnsureDaemonResult } from "./serve-start.ts";
import { errorText } from "./session-hop.ts";
import type { SessionSaver } from "./session-saver.ts";
import { untrustedText } from "./untrusted-text.ts";

/** A notice carrying a peer's words: both halves made safe for the screen. */
export const untrustedNotice = (n: Notice): Notice => ({
  level: n.level,
  text: untrustedText(n.text),
  ...(n.detail === undefined ? {} : { detail: untrustedText(n.detail) }),
});

/**
 * The hop's own refusal word. `ensureDaemon` bakes it into ITS notices
 * (`serve-start.ts`), so it is stripped here: the caller owns the prefix and
 * every reason this module returns is prefix-free.
 */
const NOT_MOVED = "not moved: ";

const reasonOf = (notice: string): string =>
  notice.startsWith(NOT_MOVED) ? notice.slice(NOT_MOVED.length) : notice;

/** What a caller may not invent: the config, the ONE broker and saver, the sinks. */
export interface DaemonDialDeps {
  readonly config: TentacleConfig;
  /** The ONE broker and the ONE saver, shared with the rest of the process (AGENTS §7). */
  readonly permissions: PermissionBroker;
  readonly saver: SessionSaver;
  /** A START's choice only: `false` ⇒ `--no-relay` (a daemon already running is reused as it is). */
  readonly relay: boolean;
  /**
   * Handed to `createLocalRuntime`; `false` declines a project-hooks trust ask
   * with a notice instead of asking (acp-adapter-daemon D2 a). Absent: the
   * runtime's own default (interactive).
   */
  readonly interactive?: boolean;
  /** A phase line; never the terminal (§7, P8, D6). */
  readonly status: (line: string) => void;
  /** One notice (a warning, a started daemon); never the terminal (D6). */
  readonly notify: (notice: Notice) => void;
  /** Test seam: the daemon records on this laptop (production reads them from the config dir). */
  readonly daemonRecords?: () => Promise<readonly DaemonRecord[]>;
  /** Test seam: the ONE dial of a daemon URL (production `webSocketChannelFactory`). */
  readonly dialDaemon?: (url: string, options: ConnectOptions) => () => Promise<DuplexChannel>;
  /**
   * The bearer token the dial presents (OD2 reversed, docs/fix/remote-control-start.md):
   * absent = `TENTACLE_REMOTE_TOKEN` from this process's environment — the same
   * variable `ensureDaemon` lets the daemon child inherit, so the two agree.
   */
  readonly token?: string;
  /** ABSENT = no auto-start is possible, so a missing daemon is one honest refusal. */
  readonly ensureDaemon?: (input: {
    readonly config: TentacleConfig;
    readonly relay?: boolean;
    /** The hop's single status row: a start's progress (§7, never the terminal). */
    readonly status?: (line: string) => void;
  }) => Promise<EnsureDaemonResult>;
}

export type DaemonDial =
  | { readonly kind: "built"; readonly runtime: LocalRuntime }
  /** A refusal in ONE sentence, the caller's prefix NOT included. */
  | { readonly kind: "failed"; readonly reason: string };

/** The daemon records a dial reads (RA1's `pairTargetOf` freshness, one constant). */
async function daemonRecordsOf(config: TentacleConfig): Promise<readonly DaemonRecord[]> {
  return readDaemonRecords(config.configDir, {
    alive: processAlive,
    freshWithinMs: DEFAULT_STALE_AFTER_MS,
  });
}

/**
 * Dial the project's `serve` daemon, starting it (detached) when none runs.
 * TOTAL: every failure is one `failed` reason, never a throw.
 */
export async function dialProjectDaemon(deps: DaemonDialDeps): Promise<DaemonDial> {
  const { config } = deps;
  // OD2 reversed: ONE token per dial — the env one `ensureDaemon` lets the
  // daemon child inherit, so a daemon we started needs exactly this one.
  const token = deps.token ?? envRemoteToken();
  deps.status("moving to the daemon — finding it");
  let pick: DaemonPick;
  try {
    pick = pickDaemon({
      records: await (deps.daemonRecords ?? (() => daemonRecordsOf(config)))(),
      cwd: config.cwd,
      alive: processAlive,
    });
  } catch (error) {
    return {
      kind: "failed",
      reason: `the daemon records could not be read (${errorText(error, "unreadable")})`,
    };
  }
  if (pick.kind === "none") {
    const ensure = deps.ensureDaemon;
    if (ensure === undefined) {
      // D11: no seam to start one, so a missing daemon is one honest refusal
      // that names the command (RA4's whole point is the arm below).
      return {
        kind: "failed",
        reason: "no tentacle daemon runs for this folder — start one: tentacle daemon",
      };
    }
    // OD1: no second question — a typed `/remote-control` IS the consent, and a
    // model-proposed hop already asked on the broker with this same fact in its
    // detail (design 3).
    deps.status("moving to the daemon — starting it");
    // TOTAL by contract: every failure is one `failed` notice, never a throw.
    // D2: a detach's daemon is the background worker of THIS laptop, not a
    // phone's (`--no-relay`); `/remote-control` keeps the config's choice.
    const started = await ensure({ config, relay: deps.relay, status: deps.status });
    if (started.kind === "failed") {
      return { kind: "failed", reason: reasonOf(started.notice) };
    }
    if (started.kind === "started") {
      // One line (owner Q2). The pid is the RECORD's — the daemon that actually
      // serves, which after a race (FM 3) need not be the child we spawned.
      deps.notify(
        info(
          "Background service started",
          `pid ${started.pid} · port ${started.pick.record.port} · log ${untrustedText(started.logPath)} · it keeps running after you quit`,
        ),
      );
    }
    pick = started.pick;
  }
  if (pick.kind === "refused") {
    return { kind: "failed", reason: pick.text };
  }
  deps.status("moving to the daemon — dialling it");
  const dial = deps.dialDaemon ?? webSocketChannelFactory;
  const open = dial(pick.url, token === undefined ? {} : { token });
  let channel: DuplexChannel;
  try {
    channel = await open();
  } catch (error) {
    // A 401 is a token the daemon wants and we did not present (D7), or one that
    // differs from TENTACLE_REMOTE_TOKEN (OD2 reversed, D2: refuse, never strip).
    if (error instanceof ChannelError && error.kind === "unauthorized") {
      return {
        kind: "failed",
        reason: token === undefined ? DAEMON_TOKEN_REFUSAL : DAEMON_TOKEN_MISMATCH,
      };
    }
    return {
      kind: "failed",
      reason: `the daemon did not answer (${untrustedText(errorText(error, "no answer"))})`,
    };
  }
  // The redial after a drop is the SAME factory (`channelFactory`), as
  // `connect` does: a `serve` daemon outlives the link.
  let current = channel;
  try {
    const runtime = await createLocalRuntime({
      channel,
      channelFactory: async () => {
        current = await open();
        return current;
      },
      disposeTransport: () => current.close(),
      permissions: deps.permissions,
      saver: deps.saver,
      // design 2/D4: the shared saver, gated — the daemon writes this uid.
      persist: false,
      cwd: config.cwd,
      model: config.model,
      resume: null,
      daemonKind: "serve",
      sharedAutoAccept: true,
      daemonWakes: true,
      hostDesktop: true,
      modelScope: "daemon",
      ...(deps.interactive === undefined ? {} : { interactive: deps.interactive }),
      notify: (notice) => deps.notify(untrustedNotice(notice)),
      onPeerError: (error) =>
        deps.notify(warning(untrustedText(errorText(error, "the daemon link failed")))),
    });
    return { kind: "built", runtime };
  } catch (error) {
    current.close();
    // A protocol skew fails at `initialize` (U0c bumped it): this build's line.
    const skew = explainVersionMismatch(error, "serve");
    return {
      kind: "failed",
      reason: untrustedText(errorText(skew ?? error, "the daemon link failed")),
    };
  }
}
