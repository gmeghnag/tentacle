/**
 * `tentacle attach <url>` — launch the Ink TUI against a remote daemon.
 * The TUI is unchanged: it consumes a `RemoteSession` exactly like a local one,
 * and the same `PermissionBroker` carries approval prompts back over the wire.
 *
 * The link survives drops (docs/feat/client-reattach-frontends.md): the same
 * WebSocket factory opens the first channel and every redial, the session id
 * is ours (so even a drop during its first `open` is recovered), and the link
 * state shows in the StatusBar.
 */
import { hostname as osHostname } from "node:os";
import {
  ChannelError,
  type ConnectOptions as ClientConnectOptions,
  RemoteClient,
  type RemoteSession,
  type TlsOptions,
  webSocketChannelFactory,
} from "@tentacle/client";
import { readFileConfig } from "@tentacle/config";
import { DEFAULT_TOKEN_RATE, PermissionBroker } from "@tentacle/core";
import { MAX_SESSION_LIST } from "@tentacle/protocol";
import type { InitializeResult, SessionListEntry, SessionListResult } from "@tentacle/protocol";
import type { DuplexChannel } from "@tentacle/transport";
import {
  type ChartGlyphs,
  type RateMode,
  type SessionPick,
  type SessionsView,
  type ThemeSetting,
  VOICE_DEFAULTS,
  type VoiceConfig,
  oneLine,
  startTui,
} from "@tentacle/tui";
import {
  type AllSessionsOutcome,
  type ConnectResumeRequest,
  type ListOutcome,
  listAllSessions,
  needsList,
  openError,
  planConnectResume,
  planPicked,
  shortId,
} from "./connect-resume.ts";
import { createHooksTrustResolver } from "./hooks-trust.ts";
import { seedMode } from "./laptop-guard.ts";
import { remoteJobsView } from "./local-runtime.ts";
import { type Message, type Voice, createVoice, msg, whyOf } from "./say.ts";
import { routingAutoAccept } from "./session-auto-accept.ts";
import { APP_RELEASE_VERSION, CLIENT_INFO } from "./version.ts";

/**
 * One `session/list` result as the `/sessions` view
 * (docs/feat/mobile-session-actions.md S3): the page, and the first page's
 * `pinned` array — EVERY pinned session on the daemon, so a pin older than the
 * page still shows. A pod daemon is untrusted, but these are booleans and
 * schema-bounded entries; `pinned: true` is carried only when the daemon said it.
 */
export function sessionsViewFrom(result: SessionListResult): SessionsView {
  const rows = (
    entries: readonly SessionListEntry[],
  ): readonly SessionsView["sessions"][number][] =>
    entries.map((s) => ({
      id: s.sessionId,
      title: s.title,
      updatedAt: s.updatedAt,
      running: s.running,
      attached: s.attached,
      archived: s.archived,
      cwd: s.cwd,
      ...(s.pinned === true ? { pinned: true } : {}),
    }));
  return {
    sessions: rows(result.sessions),
    ...(result.pinned !== undefined ? { pinned: rows(result.pinned) } : {}),
    more: result.cursor !== undefined,
  };
}

export interface ConnectOptions {
  readonly url: string;
  readonly token?: string;
  /** Trust a daemon whose cert is not in the system store (see `TlsOptions`). */
  readonly tls?: TlsOptions;
  /** `--resume [id]` / `--continue`: attach a daemon session instead of a new one. */
  readonly resume?: Omit<ConnectResumeRequest, "tty">;
  /** Where the palette is configured (`tui.theme`); `TENTACLE_CONFIG_DIR` by default. */
  readonly configDir?: string;
  /** An explicit `tui.theme` (beats the file); absent → the file's, else `auto`. */
  readonly theme?: ThemeSetting;
  /**
   * An explicit `tui.chartGlyphs` (beats the file); absent → the file's, else
   * `braille` (docs/feat/model-charts.md D5).
   */
  readonly chartGlyphs?: ChartGlyphs;
  /** An explicit `tui.tokenRate` (beats the file); absent → the file's, else `both`. */
  readonly tokenRate?: RateMode;
}

/**
 * Collects the client's non-fatal peer errors (and startup warnings) while
 * Ink owns the terminal (a raw write mid-session corrupts the render,
 * AGENTS §7) and writes them, in order, once the TUI has exited.
 */
export function bufferedErrorSink(): {
  readonly onError: (error: Error) => void;
  readonly warning: (message: Message) => void;
  readonly flush: (write: (line: string) => void, say?: Voice) => void;
} {
  const messages: Message[] = [];
  return {
    // Non-fatal: the session went on, so a warning (docs/feat/cli-voice.md:
    // `Error ·` is only a command that did not happen).
    onError: (error) => {
      messages.push(
        msg.warning("attach.peer_error", { what: "Connection error", why: error.message }),
      );
    },
    warning: (message) => {
      messages.push(message);
    },
    flush: (write, say = createVoice({ colour: false })) => {
      for (const message of messages.splice(0)) {
        write(say.render(message));
      }
    },
  };
}

/**
 * The CLI's hint for a failed TLS handshake (close 1015,
 * docs/feat/client-tls-trust.md): the client names the failure, the CLI names
 * the flag. `undefined` when it is not a TLS failure or verification was
 * skipped (then the daemon most likely does not serve TLS — the message
 * already says so).
 */
export function tlsTrustHint(error: unknown, tls: TlsOptions | undefined): string | undefined {
  if (!(error instanceof ChannelError) || error.closeCode !== 1015) {
    return undefined;
  }
  if (tls?.rejectUnauthorized === false) {
    return undefined;
  }
  return tls?.ca !== undefined
    ? "check that --ca-cert is the CA that signed the daemon's certificate"
    : "to trust a self-signed or private-CA daemon, pass --ca-cert FILE (or --insecure-skip-tls-verify, dev-only)";
}

/**
 * The palette for a `connect` session (docs/feat/tui-light-theme.md S5).
 *
 * `connect` needs no model configuration — it reaches a daemon that has one — so
 * the palette comes from the config FILE alone, through `readFileConfig` (the same
 * parser `loadConfig` uses). An invalid file must never block the connection: a
 * typo in `tui.theme` would otherwise refuse to connect at all. One line names the
 * problem and `auto` is used.
 */
export async function connectTheme(
  options: ConnectOptions,
  write: (line: string) => void,
  say: Voice = createVoice({ colour: false }),
): Promise<ThemeSetting> {
  if (options.theme !== undefined) {
    return options.theme;
  }
  try {
    const file = await readFileConfig({
      ...(options.configDir !== undefined
        ? {
            configDir: options.configDir,
            env: { ...process.env, TENTACLE_CONFIG_DIR: options.configDir },
          }
        : {}),
    });
    return file.tui?.theme ?? "auto";
  } catch (error) {
    write(
      say.warning("config.read_failed", {
        what: "Couldn't read the config · using tui.theme auto",
        ...whyOf(error),
      }),
    );
    return "auto";
  }
}

/**
 * Tokens per second for a `connect` session (`tui.tokenRate`,
 * docs/feat/tui-tokens-per-second.md): the local config file, `both` (DEFAULT_TOKEN_RATE) when absent
 * or unreadable (`connectTheme` already warned about a broken file).
 */
export async function connectTokenRate(options: ConnectOptions): Promise<RateMode> {
  if (options.tokenRate !== undefined) {
    return options.tokenRate;
  }
  try {
    const file = await readFileConfig({
      ...(options.configDir !== undefined
        ? {
            configDir: options.configDir,
            env: { ...process.env, TENTACLE_CONFIG_DIR: options.configDir },
          }
        : {}),
    });
    return file.tui?.tokenRate ?? DEFAULT_TOKEN_RATE;
  } catch {
    return DEFAULT_TOKEN_RATE;
  }
}

/**
 * A chart's plot glyphs for a `connect` session (`tui.chartGlyphs`,
 * docs/feat/model-charts.md D5). Same rule as the palette: the config FILE, and
 * a broken file never blocks the connection — `connectTheme`, called beside
 * this one, already warned about it, so `braille` is used silently.
 */
export async function connectChartGlyphs(options: ConnectOptions): Promise<ChartGlyphs> {
  if (options.chartGlyphs !== undefined) {
    return options.chartGlyphs;
  }
  try {
    const file = await readFileConfig({
      ...(options.configDir !== undefined
        ? {
            configDir: options.configDir,
            env: { ...process.env, TENTACLE_CONFIG_DIR: options.configDir },
          }
        : {}),
    });
    return file.tui?.chartGlyphs ?? "braille";
  } catch {
    return "braille";
  }
}

/**
 * `connect`'s voice settings (docs/feat/voice-dictation.md, Review round 1 HIGH
 * 4). `connect` reads no model config, so — exactly like the palette — the voice
 * settings come from the config FILE, and a broken file must never block a
 * connection: those settings fall back to `VOICE_DEFAULTS` (docs/fix/
 * tui-voice-off-despite-config, which is why that fallback is a NOTICE and not
 * silence: it means OFF, so the person would otherwise see Ctrl+R answer "voice
 * is off" with no clue that their file was unreadable).
 */
export async function connectVoice(
  options: ConnectOptions,
  write: (line: string) => void = () => {},
  say: Voice = createVoice({ colour: false }),
): Promise<{ readonly config: VoiceConfig; readonly configDir?: string }> {
  try {
    const file = await readFileConfig({
      ...(options.configDir !== undefined
        ? {
            configDir: options.configDir,
            env: { ...process.env, TENTACLE_CONFIG_DIR: options.configDir },
          }
        : {}),
    });
    return {
      config: { ...VOICE_DEFAULTS, ...(file.voice ?? {}) },
      ...(options.configDir !== undefined ? { configDir: options.configDir } : {}),
    };
  } catch (error) {
    write(
      say.warning("config.read_failed", {
        what: "Couldn't read the config · voice dictation is off",
        ...whyOf(error),
      }),
    );
    return {
      config: VOICE_DEFAULTS,
      ...(options.configDir !== undefined ? { configDir: options.configDir } : {}),
    };
  }
}

/** Injectable for tests; production uses the real socket and TUI. */
export interface ConnectDeps {
  /** A channel factory for the daemon at `url` (rejects with a `ChannelError`). */
  readonly dial: (url: string, options: ClientConnectOptions) => () => Promise<DuplexChannel>;
  readonly startTui: typeof startTui;
  /**
   * The pre-mount `--resume` picker (a terminal only); absent → the newest resumes.
   * `options.theme` is the palette `connectTheme` settled — the picker must paint
   * the same one the TUI that follows will (a caller cannot supply it earlier: the
   * setting comes from the config FILE, which only `connectTui` reads).
   */
  readonly pick?: SessionPick;
  /**
   * Called once, after `initialize` and before Ink mounts
   * (docs/feat/connect-via-relay.md D9: the device path refreshes the saved
   * addresses). `report` is the buffered error sink: whatever fails later, while
   * Ink owns the terminal, is written after it exits (AGENTS §7).
   */
  readonly onClient?: (client: RemoteClient, report: (error: Error) => void) => void;
  /** Whether `write`'s terminal takes colour: dims the exit lines. Absent → plain. */
  readonly colour?: boolean;
  /** `json` (`--json` / `TENTACLE_OUTPUT=json`): its messages are JSON objects. Absent → text. */
  readonly format?: "text" | "json";
}

export async function connectTui(
  options: ConnectOptions,
  write: (line: string) => void,
  deps: ConnectDeps = { dial: webSocketChannelFactory, startTui },
): Promise<void> {
  // The palette FIRST: it needs no daemon (a local file), Ink has not mounted, and
  // a broken config must warn before anything else can fail for another reason.
  // What this command says outside the chat (docs/feat/cli-voice.md).
  const say = createVoice({ colour: deps.colour === true, format: deps.format ?? "text" });
  const theme = await connectTheme(options, write, say);
  // Voice dictation on the laptop the person is sitting at (Review HIGH 4): a
  // LAPTOP-ONLY input setting read from the same file the palette comes from —
  // and its unreadable-file fallback is said through the same pre-mount `write`
  // (docs/fix/tui-voice-off-despite-config).
  const voice = await connectVoice(options, write, say);
  // A chart's glyphs: the same local file, same rule (docs/feat/model-charts.md D5).
  const chartGlyphs = await connectChartGlyphs(options);
  const tokenRate = await connectTokenRate(options);
  // RPC path: hold a daemon's request until the TUI's prompt is mounted.
  const permissions = new PermissionBroker(undefined, { holdUntilSet: true });
  const dial = deps.dial(options.url, {
    ...(options.token ? { token: options.token } : {}),
    ...(options.tls ? { tls: options.tls } : {}),
  });
  // Before Ink mounts: a failure here (a bad token, nothing listening) is the
  // plain error the caller prints.
  let channel: DuplexChannel;
  /** Sessions a typed `/quit` asked the daemon to END (docs/feat/session-verbs.md D3). */
  const quitIds = new Set<string>();
  try {
    channel = await dial();
  } catch (error) {
    const hint = tlsTrustHint(error, options.tls);
    if (hint !== undefined && error instanceof ChannelError) {
      throw new ChannelError(error.kind, `${error.message} — ${hint}`, error.closeCode);
    }
    throw error;
  }
  const sink = bufferedErrorSink();
  if (options.tls?.rejectUnauthorized === false) {
    // Dev-only, so it is surfaced — never silent (AGENTS §7: via the sink, not
    // a raw write while Ink owns the terminal).
    sink.warning(
      msg.warning("attach.tls_unverified", {
        what: "TLS verification is off",
        why: "the daemon's identity is not verified",
      }),
    );
  }
  const client = new RemoteClient(channel, permissions, undefined, {
    onError: sink.onError,
    channelFactory: dial,
    // Asked through the same broker; never stored (the folder is on another host).
    hooksTrust: createHooksTrustResolver({ broker: permissions, interactive: true }),
    clientInfo: CLIENT_INFO,
    // A TRUST bit (AGENTS §7, docs/fix/autoaccept-wake-turns.md A3): a `serve`
    // daemon is trusted and starts its own wake turns, so its `wake-…` asks are
    // this session's — auto-accept answers them. The only other runtime that
    // sets it is the local worker (`WORKER_TRUST`, docs/feat/cron-tool.md D1); a
    // pod's `wake-` id stays foreign.
    daemonWakes: true,
    // The third TRUST bit (docs/feat/desktop-control-d4c.md OD2, AGENTS §7): a
    // `serve` on the user's own host is the daemon whose desktop leases live on
    // THIS laptop, so the person may type their duration. A pod `run`/`attach`
    // and the relay never say it, so a pod-originated ask stays at the default.
    hostDesktop: true,
    // The other TRUST bit, and the same reasoning (AGENTS §7): a `serve` on the
    // user's own host shares the session's auto-accept, so this TUI reads and
    // sets it for every device on the session (docs/feat/session-auto-accept.md
    // D4). A pod `run`/`attach` and the relay never say it.
    sharedAutoAccept: true,
    // N-1 (docs/feat/protocol-n-minus-1.md D7): a remote `serve` one protocol
    // back is still spoken to. A TRUST bit too: a pod `run`/`attach`, the hop and
    // the relay never say it (`createLocalRuntime` does not take it).
    acceptOlderDaemon: true,
    // This laptop's name, for `ClientInfo.host` (docs/feat/session-auto-accept.md
    // D7): `node:os` is read HERE, never in `@tentacle/client` — that package is
    // in the phone's bundle, where a Node built-in does not resolve (Review
    // round 1, HIGH 2).
    hostLabel: osHostname,
  });
  // Every controller handed to the TUI, by id: what the exit line reports on.
  const handed = new Map<string, RemoteSession>();
  const track = (session: RemoteSession): RemoteSession => {
    const id = session.sessionId;
    if (id !== null) handed.set(id, session);
    return session;
  };
  try {
    const handshake = await client.initialize();
    deps.onClient?.(client, sink.onError);
    // Before Ink mounts (AGENTS §7): the list, the picker, the eager attach. The
    // picker is handed the palette `connectTheme` settled (HIGH 2: the caller
    // CANNOT know it — `connect` loads no config — and a closure over its own
    // `config` was read before that `let` existed).
    const first = await resumeFirst(
      client,
      options,
      deps.pick === undefined
        ? deps
        : {
            ...deps,
            pick: (choices) => (deps.pick as SessionPick)(choices, { theme }),
          },
      write,
      say,
    );
    if (first === "cancelled") {
      return;
    }
    let pending = first;
    // What the daemon says about ITS OWN model (round 2): the ctx meter must
    // draw the daemon's window, not this laptop's, and the input rule must name
    // that model instead of `remote`. Absent (an older daemon, a pod) → nothing
    // is passed and the TUI keeps its own defaults.
    const served = servedModel(handshake);
    // The session's auto-accept, shared with every device attached to it
    // (docs/feat/session-auto-accept.md D5): a routing feed, re-bound wherever
    // a session is created or switched.
    const autoAccept = routingAutoAccept();
    /** The session the TUI is on: what a `/clear` seeds the next one from. */
    let previousSession: RemoteSession | null = null;
    await deps.startTui(null, {
      // `remote` still means "the model is the daemon's" for every SEMANTIC use
      // (the error hint, docs/fix/…(c)); `modelLabel` is what is PAINTED.
      model: "remote",
      ...(served.label !== undefined ? { modelLabel: served.label } : {}),
      ...(served.contextWindow !== undefined ? { contextWindow: served.contextWindow } : {}),
      cwd: options.url,
      // The startup header's first line (docs/feat/tui-mascot.md D5): the client's
      // own version — this process is the thing the person started.
      version: APP_RELEASE_VERSION,
      // The laptop's own `voice.*` (Review round 1, HIGH 4): without this the
      // `connect` TUI got `VOICE_DEFAULTS`, so `voice.enabled: false` and the
      // key/language/engine settings were ignored on this path.
      voice: voice.config,
      ...(voice.configDir === undefined ? {} : { voiceConfigDir: voice.configDir }),
      permissions,
      // The resumed session first (already attached), then fresh lazy ones (a `/clear`).
      createSession: () => {
        // A `/clear` fork carries the switch the person has now (`OpenParams.autoAccept`).
        // `guarded` only where the host guards (R5.4): else the fork starts off.
        previousSession?.seedAutoAccept(
          seedMode(autoAccept.current(), previousSession.hostGuards()),
        );
        // …and its MCP/skill switches (docs/feat/session-capabilities.md, owner Q5).
        previousSession?.seedCapabilities();
        const session = pending ?? client.newSession(undefined, crypto.randomUUID());
        pending = null;
        const tracked = track(session);
        autoAccept.use(tracked.autoAccept);
        previousSession = tracked;
        return tracked;
      },
      jobs: remoteJobsView(client),
      // The TUI's ONE live job exit feed (`docs/fix/connect-functest-batch.md`
      // item A): without it the drawer's outcome/`endedAt` handler never fires
      // and a finished job freezes on the `✗ stopped` fallback, its clock
      // counting. The SAME view every RPC runtime uses (`remoteJobsView`).
      // …and `connect` NEVER wakes: the `serve` daemon owns that, per ITS OWN
      // host's `autoWake` (docs/feat/serve-autowake.md — it wakes a session
      // nobody is attached to, and a `connect` TUI attached to it, too). The exit
      // feed above is for the DRAWER's outcome, not for a turn: with the App's
      // default on, this TUI would start a second continuation (and would
      // override a `serve` host that set `autoWake: false`).
      autoWakeOnJobExit: false,
      link: client,
      mcpStatus: () => client.mcpStatus(),
      // `/quit` ENDS the session, wherever it lives (docs/feat/session-verbs.md
      // D3: one meaning for the word on every target). Not `detachOnQuit`: the
      // daemon session is CLOSED (`ifLast` unless the person answered «close it
      // for all» — another device must never lose it blind), and a turn this TUI
      // started is stopped and saved first, which is the same path a local
      // session takes. `/detach` (feat/tui-detach) is the one that leaves.
      closeOnQuit: (forAll) => {
        const id = previousSession?.sessionId;
        if (typeof id === "string") {
          quitIds.add(id);
          void client.closeSession(id, forAll ? {} : { ifLast: true });
        }
      },
      // Who else is on it (the phone, another terminal): asked once before a
      // `/quit` that would end it (docs/feat/tui-detach.md's owner amendment).
      // `attached` counts THIS client too — `session/list` is the daemon's own
      // answer, never a guess about who is where.
      othersOnSession: async () => {
        const id = previousSession?.sessionId;
        if (typeof id !== "string") {
          return 0;
        }
        const { sessions } = await client.sessionList({ limit: MAX_SESSION_LIST });
        const entry = sessions.find((session) => session.sessionId === id);
        return Math.max(0, (entry?.attached ?? 1) - 1);
      },
      // docs/feat/tui-detach.md D4: on `connect` a `/detach` only leaves, so
      // there is nothing to mark and nothing to release.
      // `keepsTurn: true`: the host daemon dials its own model, so a turn runs on
      // without this window (unlike a pod, whose model link this window is).
      detach: { mode: "leave", leave: () => {}, keepsTurn: true },
      theme,
      chartGlyphs,
      tokenRate,
      autoAccept,
      autoAcceptShared: autoAccept,
      sessions: {
        list: () => client.sessionList({ limit: MAX_SESSION_LIST }).then(sessionsViewFrom),
        // `/sessions <id>`: a prefix is matched over EVERY page (session-short-id D7).
        all: () =>
          listAllSessions((cursor) =>
            client.sessionList({
              limit: MAX_SESSION_LIST,
              ...(cursor === undefined ? {} : { cursor }),
            }),
          ).then((sessions) => sessionsViewFrom({ sessions })),
        open: (id, reopen) => {
          const session = track(
            client.newSession(undefined, id, undefined, { attach: reopen ? { reopen } : {} }),
          );
          // `/sessions` switched: the feed follows the session the TUI is on.
          autoAccept.use(session.autoAccept);
          return session;
        },
        remove: (id) => client.deleteSession(id),
      },
    });
  } finally {
    // Quitting DETACHES (docs/feat/connect-sessions.md): the socket closes
    // with no `session/close`, so the session, a running turn (another
    // device's too) and its jobs go on daemon-side. Only what the user ended
    // (`/clear`, `/close`, a delete) is closed — awaited here, bounded, so a
    // close issued right before quitting still reaches the daemon.
    await client.drain();
    const live = client.liveSessionIds();
    const archived = [...quitIds].filter((id) => !live.includes(id));
    const left = live.map((id) => ({
      id,
      staying: handed.get(id)?.stayingRows() ?? 0,
    }));
    client.close();
    sink.flush(write, say);
    // After Ink unmounted (AGENTS §7): how to come back, as the bare command —
    // last, after the fact it belongs to (docs/feat/cli-voice.md D6).
    const wayBack = (id: string): string =>
      say.command(
        "attach.way_back",
        `tentacle attach ${oneLine(options.url)} --resume ${oneLine(id)}`,
      );
    for (const id of archived) {
      write(wayBack(id));
    }
    for (const { id, staying } of left) {
      if (staying > 0) {
        write(
          say.info(
            "attach.queued",
            `${staying} queued ${staying === 1 ? "message stays" : "messages stay"} on the daemon`,
          ),
        );
      }
      write(wayBack(id));
    }
  }
}

/**
 * What a `connect` TUI may learn from `initialize` about the daemon's OWN model
 * (docs/fix/connect-model-error-drops-connection.md round 2).
 *
 * A daemon is a peer, not to be trusted with the terminal (AGENTS §7): the name
 * is made one line and capped HERE, before it can reach the ink tree — and its
 * TYPE is checked HERE too, because this is the only gate: the client casts the
 * handshake instead of parsing it with the wire schema (`remote-client.ts`), so
 * a daemon of another build (or one sending a number or an object) must be
 * ignored, never throw over a display-only fact. `label` is absent when the
 * daemon reported no model (an older daemon, a pod, whose model is the laptop's)
 * — and `contextWindow` is dropped with it: a window with no name is not a fact
 * we can attribute.
 */
export function servedModel(handshake: InitializeResult): {
  readonly label?: string;
  readonly contextWindow?: number;
} {
  const info = handshake.agentInfo;
  const raw: unknown = info?.model;
  const name = typeof raw === "string" ? oneLine(raw).slice(0, MODEL_LABEL_MAX) : "";
  if (name === "") {
    return {};
  }
  const window: unknown = info?.contextWindow;
  return {
    label: name,
    ...(typeof window === "number" && Number.isInteger(window) && window > 0
      ? { contextWindow: window }
      : {}),
  };
}

/** A model name's cap on the input rule (a real id like `rits/deepseek-ai/DeepSeek-V4.1` fits). */
export const MODEL_LABEL_MAX = 64;

/**
 * The session the first view shows (`--resume` / `--continue`), resolved and
 * attached BEFORE Ink mounts: null → a fresh lazy session (no flag, or an
 * empty daemon); "cancelled" → the picker was dismissed (don't start). A gone
 * id fails here as a plain error — nothing is created (an attach never creates).
 */
async function resumeFirst(
  client: RemoteClient,
  options: ConnectOptions,
  deps: ConnectDeps,
  write: (line: string) => void,
  say: Voice = createVoice({ colour: false }),
): Promise<RemoteSession | null | "cancelled"> {
  if (!options.resume) {
    return null;
  }
  const request: ConnectResumeRequest = { ...options.resume, tty: deps.pick !== undefined };
  const page = (cursor?: string) =>
    client.sessionList({ limit: MAX_SESSION_LIST, ...(cursor === undefined ? {} : { cursor }) });
  // A prefix needs EVERY page (the match may be on page 3); `--continue` and the
  // picker only need the newest, so they read one page as before.
  let list: ListOutcome | undefined;
  let all: AllSessionsOutcome | undefined;
  if (needsList(request)) {
    if (request.id === undefined) {
      list = await page().then(
        (result) => ({ ok: true, result }) as const,
        (error: unknown) => ({ ok: false, error }) as const,
      );
    } else {
      all = await listAllSessions(page).then(
        (sessions) => ({ ok: true, sessions }) as const,
        (error: unknown) => ({ ok: false, error }) as const,
      );
    }
  }
  let plan = planConnectResume(request, list, all);
  if (plan.kind === "pick") {
    const id = deps.pick && list?.ok ? await deps.pick(plan.choices) : null;
    if (id === null || !list?.ok) {
      return "cancelled"; // Esc / Ctrl+C: exit silently
    }
    plan = planPicked(list.result, id);
  }
  switch (plan.kind) {
    case "error":
      throw new Error(plan.message);
    case "pick":
      throw new Error("internal: the picker answered with another picker");
    case "new":
      if (plan.line) write(say.render(plan.line));
      return null;
    case "open": {
      const session = client.newSession(undefined, plan.id, undefined, {
        attach: plan.reopen ? { reopen: true } : {},
      });
      try {
        await session.open();
      } catch (error) {
        throw new Error(openError(plan.id, error));
      }
      if (plan.line) write(say.render(plan.line));
      return session;
    }
  }
}
