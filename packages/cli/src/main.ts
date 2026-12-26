#!/usr/bin/env bun
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
/**
 * CLI entry point (F1).
 *
 *   tentacle                 → interactive TUI (when stdin is a TTY)
 *   tentacle <prompt...>     → one-shot run
 *   tentacle run [opts]      → run the agent inside a Kubernetes pod (F4)
 *   tentacle attach <pod>      → attach the TUI to an existing pod (F4)
 *   tentacle --help          → usage
 *   tentacle --version       → print the version and exit
 *
 * Configuration is layered (env > ~/.config/tentacle/config.jsonc >
 * defaults); see `@tentacle/config`. The config dir + PROMPT.md are
 * scaffolded on first run.
 *
 * NOTE: F1 auto-approves tool calls; the interactive permission engine arrives
 * in F4. Until then, point the CLI at a trusted model and workspace.
 */
import {
  BUILTIN_AGENT_TYPES,
  Session,
  mergeAgentTypes,
  projectKey,
  recordFromSnapshot,
} from "@tentacle/agent";
import { type ConnectOptions, type TlsOptions, webSocketChannelFactory } from "@tentacle/client";
import {
  DEFAULT_TOKEN_RATE,
  type Notice,
  PermissionBroker,
  findCommandsInPathOnly,
  info as infoNotice,
  isFullSessionId,
  warning,
} from "@tentacle/core";
import {
  processAlive,
  readAdoptions,
  readDaemonRecordsReport,
  readRegistry,
} from "@tentacle/daemon";
import { DELETE_CONTAINER_SUBCOMMAND, deleteContainerFromEnv } from "@tentacle/docker";
import { holdSignalExit } from "@tentacle/exec";
import { DELETE_POD_SUBCOMMAND, deletePodFromEnv, readKubeconfig } from "@tentacle/k8s";
import { McpStatusTracker, connectMcpServers } from "@tentacle/mcp";
import { APPS_EXIT_WAIT_MS } from "@tentacle/protocol";
import { listModels } from "@tentacle/providers";
import type { DuplexChannel } from "@tentacle/transport";
import {
  type AutoAcceptFeed,
  type HopSpec,
  type HopWorkload,
  type SessionController,
  VOICE_DEFAULTS,
  pickSession,
  startTui,
  startupCommands,
} from "@tentacle/tui";
import { acpMain } from "./acp.ts";
import { attachFailureNotice, unflushedExitsNotice } from "./attach-notice.ts";
import { type AttachPlan, plainResumeUid, planAttach } from "./attach-plan.ts";
import {
  type AttachIndexes,
  type AttachTarget,
  connectAliasArgs,
  needsSessions,
  renamedConnect,
  routeAttach,
} from "./attach-route.ts";
import { type Joined, joinRun } from "./attach-run.ts";
import { parseConfigArgs } from "./config-args.ts";
import { asLogEvent, asNotice, configNotices } from "./config-notices.ts";
import { runConfig } from "./config-run.ts";
import {
  CONFIG_FILENAME,
  PROVIDERS_PAGE,
  type TentacleConfig,
  configDirFromEnv,
  loadConfig,
  longToolNameWarnings,
  modelLabel,
  networkValueProblem,
  parseHomePorts,
  probeHomePorts,
  topLevelKeys,
  unknownTypeModelWarnings,
  withRunModel,
} from "./config.ts";
import {
  connectComputer,
  connectErrorText,
  forgetComputer,
  pairLaptop,
  routeConnect,
} from "./connect-device.ts";
import { type KeyStores, defaultKeyStores } from "./connect-keys.ts";
import { listRecordNames } from "./connect-store.ts";
import { connectTui } from "./connect.ts";
import { logDaemonError } from "./daemon-log.ts";
import { daemonStopCommand } from "./daemon-stop.ts";
import "./pdf-worker-url.ts";
import { BROWSER_HOST_SUBCOMMAND } from "@tentacle/browser";
import { browserHostMain } from "./browser-host.ts";
import { browserCommand, browserFacts } from "./browser-install.ts";
import { type ProbeReport, desktopCommand, desktopFacts, probeWithHelper } from "./desktop-cmd.ts";
import { detachedLine, workloadDetachMode } from "./detach-line.ts";
import { detachedRunOf } from "./detached-run-of.ts";
import {
  devicesWithBrowsersCommand,
  disconnectCommand,
  phonesForProject,
  resetCommand,
  revokeCommand,
} from "./devices-cmd.ts";
import { DEFAULT_STALE_AFTER_MS } from "./discovery.ts";
import { type EngineHost, type EngineKind, WorkloadNotFoundError } from "./engine-host.ts";
import {
  armSharedExitNet,
  attachEngineRuntime,
  provisionWorkload,
  startEngineRuntime,
} from "./engine-runtime.ts";
import {
  attachCommand,
  buildEngineHost,
  buildEngineHostBounded,
  chooseEngine,
  chooseNetwork,
  engineFlagProblem,
  engineNoun,
  hostOptionsFor,
  keptLocation,
  kubeNamespace,
  laptopWorkspaceInput,
  networkOnKubernetes,
  resolveRm,
  setupFailureLine,
} from "./engine-select.ts";
import { EXIT, type ExitCode, oneshotExit } from "./exit-code.ts";
import {
  explain,
  explainError,
  promptHint,
  renderExplainJson,
  renderExplainText,
} from "./explain.ts";
import {
  ARGS,
  type ParsedFlags,
  type ServeLimits,
  USAGE,
  cliMode,
  detachFlagProblem,
  extractSessionFlags,
  infoRequest,
  isPodDaemonLoad,
  modeUsesModel,
  parseArgs,
  parseServeLimits,
  resolveA2AToken,
  resolveMcpToken,
  resolveRunPrompt,
  resolveTls,
  resolveToken,
} from "./flags.ts";
import {
  type GuardReport,
  boxedReport,
  createFailureNotifier,
  failureWordsOf,
} from "./guard-failure.ts";
import { readHiddenLine } from "./hidden-input.ts";
import { fileTrustStore, hooksTrustCommand, projectHooksWireProblem } from "./hooks-trust.ts";
import { createHopFeed } from "./hop-feed.ts";
import { createHopLeave } from "./hop-leave.ts";
import type { HopPlace } from "./hop-plan.ts";
import type { HopNamespacePin } from "./hop-proposal.ts";
import { type HopTargetView, createHopRuntime } from "./hop-runtime.ts";
import {
  type HopEngineHost,
  type HopHostWhere,
  type HopTargetDeps,
  hopBuilder,
  hopHostNamespace,
  hopPromptFacts,
} from "./hop-targets.ts";
import { type KeptDeps, psCommand, resolveKeptAttach, rmCommand } from "./kept-cmd.ts";
import {
  forgetKept,
  keptDir,
  keptFileName,
  keptSessionNotice,
  locationKey,
  readKept,
  recordKept,
  trackKeptSession,
} from "./kept-index.ts";
import {
  KEPT_SCHEMA_VERSION,
  type KeptEntry,
  ambiguousMessage,
  keptMetadata,
  placeText,
} from "./kept.ts";
import { laptopGuard, seedMode } from "./laptop-guard.ts";
import { launchPlan, resolveDaemonSession } from "./launch-flags.ts";
import { hasLiteralApiKey } from "./literal-api-key.ts";
import { type LocalRuntime, startWorkerRuntime, workerStartFailure } from "./local-runtime.ts";
import { LOG_TAIL_DEFAULT, parseOnly } from "./log-events.ts";
import { logsCommand } from "./logs-cmd.ts";
import { unknownModelLine } from "./model-provider.ts";
import { createOneshotSession } from "./oneshot-session.ts";
import { jsonLines, outputFormat } from "./output-format.ts";
import { packagesCommand, spawnGit } from "./packages-cmd.ts";
import { createPairFeed } from "./pair-feed.ts";
import { type PairStyle, pairStyleFor } from "./pair-layout.ts";
import { pairCommand } from "./pair.ts";
import { laptopOnlyFlags, podLaptopOnlyNotice } from "./pod-laptop-only.ts";
import { POD_DAEMON_MODES, renamedServe, runResidentMode } from "./pod-resident.ts";
import { selfCommand } from "./pod-resident.ts";
import { failedLine, notListedLine, tildePath } from "./pod-stderr-log.ts";
import {
  PS_ENGINE_TIMEOUT_MS,
  explainConnectTarget,
  liveSessionIndex,
  psSessionsCommand,
} from "./ps-cmd.ts";
import { quitExitLine, settledQuitClose } from "./quit-exit.ts";
import { launchRelay, relayMain, type spawnRelayProcess } from "./relay.ts";
import { AnswerSplit } from "./render.ts";
import { openHosted, openOnDaemon } from "./resume-hosted.ts";
import { type ReviewRunner, planReviewStart, startReviewPairing } from "./review-pairing-run.ts";
import { runModelPlan } from "./run-model.ts";
import {
  RELAY_SUBCOMMAND,
  RUN_STATE_VERSION,
  elsewhereMessage,
  laptopProc,
  relayBlockingMessage,
  runDirFor,
  runStem,
} from "./run-state.ts";
import { localAutoAccept } from "./run-ui.ts";
import { RunUsage } from "./run-usage.ts";
import {
  type ErrorExit,
  type SayCode,
  type Voice,
  createVoice,
  msg,
  splitWhat,
  whyOf,
  withSubject,
} from "./say.ts";
import { secretsFacts, secretsRow } from "./secrets-status.ts";
import { sweepAsides } from "./self-replace.ts";
import { type ServeA2AOptions, describeA2A, parseA2AAsks } from "./serve-a2a.ts";
import {
  type ServeMcpOptions,
  describeMcp,
  hintUrl,
  mcpAddHint,
  parseMcpAsks,
} from "./serve-mcp-server.ts";
import { serveModelNotice } from "./serve-model-notice.ts";
import { relayChoice, relaySectionOf } from "./serve-relay.ts";
import { awaitServeShutdown } from "./serve-signals.ts";
import { ensureDaemon } from "./serve-start.ts";
import { daemonStoreDir, startDaemon, startStdioDaemon } from "./serve.ts";
import { autoAcceptOf, routingAutoAccept, seedAutoAcceptOf } from "./session-auto-accept.ts";
import { seedCapabilitiesOf } from "./session-capabilities.ts";
import { laptopSessionStore } from "./session-dirs.ts";
import {
  expandRefInProject,
  findInOtherProjects,
  findRefInOtherProjects,
} from "./session-projects.ts";
import { browserRow, desktopRow, voiceRow } from "./setup-status-view.ts";
import { statusCommand } from "./status-cmd.ts";
import { NOT_A_TERMINAL, dimIf, termOf } from "./streams.ts";
import { startTerminal } from "./terminal.ts";
import { type PresencePlace, trackPresence, withPresence } from "./tui-presence.ts";
import {
  type TuiSessions,
  openTuiSessions,
  readSessionRecord,
  runSessionTui,
  savingMessage,
} from "./tui-sessions.ts";
import { untrustedText } from "./untrusted-text.ts";
import { runUpdate, spawnVersion } from "./update.ts";
import { APP_BUILD, APP_RELEASE_VERSION, APP_VERSION } from "./version.ts";
import { runHelperCaptured, runHelperInherited, voiceCommand, voiceFacts } from "./voice-cmd.ts";
import { disconnectProjectWebGrant, listProjectWebGrants } from "./web-grants-admin.ts";
import { buildAgent, loadUserAgentTypes } from "./wiring.ts";
import {
  type WorkspacePlan,
  hideList,
  isYes,
  keyCommandsOf,
  keyFileUnknownOwners,
  mountGate,
  planWorkspace,
} from "./workspace-mount.ts";

/** The look of `pair` on stderr: colour and width read when each block is printed. */
function pairStyleOf(json: boolean): PairStyle {
  return pairStyleFor(json, termOf(process.stderr));
}

/**
 * `tentacle pair` / `tentacle devices …` — the dispatch only (docs/feat/
 * device-pairing.md 9d). The deciding lives in `pair.ts` and `devices-cmd.ts`;
 * this maps argv to one of them and owns nothing else, so `main` gains no branch
 * that a test cannot reach.
 */
async function runDeviceCommands(
  mode: "pair" | "devices",
  parsed: ParsedFlags,
  io: {
    readonly configDir: string;
    readonly out: (text: string) => void;
    readonly err: (text: string) => void;
    readonly say: Voice;
    readonly json: boolean;
    readonly now: () => number;
    readonly terminal: { stdin: boolean; stdout: boolean };
    readonly ask?: (prompt: string) => Promise<string>;
  },
): Promise<number> {
  if (mode === "pair") {
    const addresses = parsed.repeats?.get("address");
    const name = parsed.flags.get("name");
    const projectDir = parsed.flags.get("project");
    return pairCommand({
      configDir: io.configDir,
      // The folder whose daemon the phone pairs with (Owner Q6): `--project`,
      // else where `pair` runs (`pairTargetOf` defaults to the cwd).
      ...(projectDir !== undefined ? { projectDir } : {}),
      ...(addresses !== undefined ? { extraAddresses: addresses } : {}),
      ...(name !== undefined ? { name } : {}),
      // The relay section, read best effort: this runs BEFORE `loadConfig` (a
      // broken config.jsonc must not stop a pairing). It only feeds
      // `relayChoice`, which decides — see `relaySectionOf`.
      relay: relaySectionOf(io.configDir),
      // A QR needs a terminal to be read at all; a pipe gets the pasteable
      // line, which is printed beside the code in either case.
      qr: io.terminal.stdout,
      term: () => pairStyleOf(io.json),
      out: io.out,
      err: io.err,
      say: io.say,
      ...(io.ask !== undefined ? { ask: io.ask } : {}),
      // The window is deleted when `pair` is interrupted, not only on success
      // (F2). Ctrl+C is a normal way to stop waiting, so both paths share it.
      // The returned disposer detaches them when `pair` returns: a listener
      // left behind would run a stale cleanup on the NEXT signal in this
      // process — and, worse, re-raise it at a host that is no longer `pair`
      // (the test suite's own in-process SIGINT did exactly that).
      exitHooks: (cleanup) => {
        const onExit = (): void => cleanup();
        const onSignal = new Map<NodeJS.Signals, () => void>();
        process.once("exit", onExit);
        for (const signal of ["SIGINT", "SIGTERM"] as const) {
          const handler = (): void => {
            cleanup();
            // Do not swallow the signal: drop only OUR handler (never
            // `removeAllListeners` — the host may own others) and re-raise, so
            // the process still dies with 128+signum.
            process.removeListener(signal, handler);
            process.kill(process.pid, signal);
          };
          onSignal.set(signal, handler);
          process.once(signal, handler);
        }
        return () => {
          process.removeListener("exit", onExit);
          for (const [signal, handler] of onSignal) {
            process.removeListener(signal, handler);
          }
        };
      },
    });
  }
  const [verb, subject] = parsed.positional;
  if (verb === undefined) {
    return devicesWithBrowsersCommand({
      configDir: io.configDir,
      out: io.out,
      err: io.err,
      say: io.say,
      now: io.now,
    });
  }
  if (verb === "disconnect") {
    if (subject === undefined) {
      io.err(
        io.say.error("usage.invalid", {
          what: "missing argument",
          usage: USAGE.devices,
          exit: EXIT.usage,
        }),
      );
      return EXIT.usage;
    }
    return disconnectCommand(subject, {
      configDir: io.configDir,
      out: io.out,
      err: io.err,
      say: io.say,
      now: io.now,
    });
  }
  if (verb === "revoke") {
    if (subject === undefined) {
      io.err(
        io.say.error("usage.invalid", {
          what: "missing argument",
          usage: USAGE.devices,
          exit: EXIT.usage,
        }),
      );
      return EXIT.usage;
    }
    const projectDir = parsed.flags.get("project");
    return revokeCommand(subject, {
      configDir: io.configDir,
      out: io.out,
      err: io.err,
      say: io.say,
      now: io.now,
      // ONE project's entries (Owner Q7): `--project`, else the cwd's project if
      // the word matches there, else a unique computer-wide match.
      ...(projectDir !== undefined ? { projectDir } : {}),
      allProjects: parsed.bools.has("all-projects"),
    });
  }
  if (verb === "reset") {
    return resetCommand({
      configDir: io.configDir,
      out: io.out,
      err: io.err,
      say: io.say,
      now: io.now,
      yes: parsed.bools.has("yes"),
      ...(io.ask !== undefined ? { ask: io.ask } : {}),
    });
  }
  io.err(
    io.say.error("usage.invalid", {
      what: `unknown argument ${JSON.stringify(verb)}`,
      usage: USAGE.devices,
      exit: EXIT.usage,
    }),
  );
  return EXIT.usage;
}

const HELP = `tentacle — run an agent task

Usage:
  tentacle                 start the rich interactive TUI (when stdin is a TTY)
  tentacle -i              force the interactive TUI
  tentacle --plain         plain line-based REPL (for pipes / no TTY)
  tentacle --resume [uid]  resume a saved session of this folder (pick one if no uid;
                          a uid PREFIX of 4+ characters works)
  tentacle --continue      resume this folder's most recent session
  tentacle --path <dir>    start in <dir>, exactly as \`cd <dir> && tentacle\`
  tentacle --remote-control  start the session on this computer's daemon at once
                          (what /remote-control does); --pair pairs a phone
                          in the TUI (what /pair does) — with both, /pair runs
                          after the hop settles
  tentacle --json <command>  messages on stderr as one JSON object per line
                          (or TENTACLE_OUTPUT=json); see docs/guide/scripting.md
  tentacle run --image <ref> [--engine kubernetes|docker|podman] [--network <name|none>] [--rm[=true|false]] [--no-mount] [--confirm-mount] [-n|--namespace <ns>] [--bin-dir <dir>] [--resume [uid]|--continue] [--name <n>] [--auto-accept[=true|false]] ["<prompt>" | --prompt <text>]
                                run the agent inside a new Kubernetes pod or Docker/Podman
                                container (sandbox), local TUI (--name is its name; random
                                when omitted; "<prompt>" is sent at once as the first
                                message, raw text; not with --resume/--continue; --auto-accept starts the TUI with auto-accept on (Shift+Tab turns it off); sessions
                                persist on the laptop, so --resume works); kept on exit by
                                default (--rm removes it when the run ends)
  tentacle run -d|--detach ("<prompt>" | --prompt <text|->) [--auto-accept[=true|false]] --image <ref> [...] [--name <n>]
                                the same with no TUI (--prompt - reads the prompt from stdin,
                                only here): a background laptop process runs the
                                turn, serves the model and saves it, then leaves once the
                                session is idle. A tool that needs permission waits for
                                you unless --auto-accept (pod tool asks only, allow once,
                                logged; on for the terminals that attach, Shift+Tab in
                                any of them flips it for all on the session).
                                kill <pid> stops it; attach <name> takes it over, mid-turn.
                                --rm removes the workload when the run goes idle
                                or is stopped (a failed or interrupted run keeps it). On
                                macOS it stays awake during a turn (detach.keepAwake)
  tentacle attach <name> [--engine kubernetes|docker|podman] [-n|--namespace <ns>] [-c|--container <c>] [--bin-dir <dir>] [--resume [uid]|--continue]
                                attach the TUI to an EXISTING pod or container (tentacle is
                                injected if it is not there yet); --container is the
                                pod's container to exec into (default: its only one);
                                it is NOT deleted on exit — closing the TUI
                                detaches, it stays up. A kept one (see ps) needs
                                no --engine: its engine and location are looked up.
                                On a detached run it opens the run's session (from a
                                terminal, in the folder it ran in); more terminals
                                join it. /quit closes the session for every terminal
                                on it (y/N when others are attached), a running turn
                                stops; on a run made with --rm it removes the workload if
                                no other session is in use. Ctrl+C idle leaves alone
  tentacle ps [-o wide] [-q] [-v]
                                one table of what is live: open TUIs (engine tui),
                                running daemons (engine daemon) and kept workloads,
                                with the sessions each serves and who is attached,
                                then one "open:" line with the commands (an engine
                                that does not answer quickly is one note); -o wide
                                adds PID, PORT, AGE, HOST; -q session ids, -v
                                session details (neither asks an engine)
  tentacle ps --sessions|--daemons|--workloads [-q] [-v]
                                one view only. --workloads checks each kept one
                                against its engine, with a detached run's state (-q
                                names only, -v details: pid, session, log); it also
                                takes --engine <e> and -a (the gone ones too)
  tentacle status          is tentacle SET UP right: one table (NAME STATE NEXT)
                           over desktop, voice and browser; exit 1 only when
                           something set up is broken. (ps = what is RUNNING)
  tentacle logs [<uid>|<run-name>] [--tail N] [--only <cats>] [--json] [--summary] [-f]
                                read this folder's session log (the newest, or the
                                uid given) without a TUI: one line per event, the
                                last 20 by default; --summary counts tools, files
                                and turns; -f follows the FILE (committed events
                                only — a daemon's live stream is a later task)
  tentacle rm [--engine <e>] [-f] <name>
                                remove a kept pod/container (only one tentacle kept;
                                a running one asks y/N, -f skips the question). A
                                detached run is stopped first
  tentacle pair [--address <url>]... [--name <name>]
                           pair a phone: prints a QR code (and a text line to
                           paste) carrying this computer's key, the reachable
                           addresses and a one-time code (5 min, single use).
                           You confirm on THIS terminal, comparing the 6-digit
                           code the phone shows. One pairing covers every
                           tentacle on this computer
  tentacle devices         the phones paired with this computer: name, id,
                           when paired, when last seen; then the browsers
                           connected to this folder's daemon
  tentacle devices disconnect <grant-id-prefix>
                           cut one of those browsers off at once
  tentacle devices revoke <name|id-prefix>
                           remove one at once, on every daemon of this computer
  tentacle devices reset [--yes]
                           new identity key and an empty registry: every phone
                           must pair again (the recovery from a leaked key)
  tentacle desktop|voice|browser setup [--yes] | status | remove [--yes]
                           the native integrations, one shape. setup is
                           idempotent (already set up says so); status ends
                           with the next command when something is missing;
                           remove takes away what tentacle installed and names
                           the OS permissions you revoke by hand
  tentacle voice ...       Mac speech recogniser, models, microphone;
                           setup downloads the Parakeet model (only with
                           voice.engine: parakeet)
  tentacle desktop ...     macOS desktop helper and its two grants (Screen
                           Recording, Accessibility); setup asks for them,
                           then restart the daemon
  tentacle browser ...     the Chrome native host + extension files
  tentacle <prompt...>     run a single task and exit
  tentacle -- <prompt...>  the same, for a prompt that starts with '-' or
                           with a subcommand word (tentacle -- explain how
                           config works: the first bare word IS the subcommand)
  tentacle daemon [opts]   host the remote-control daemon. --address <url>
                           (repeatable) adds a URL this host's interfaces
                           cannot show (a tailnet name, a tunnel): paired
                           phones and this computer's other daemons are told
                           it. A daemon also announces its live siblings.
                           --path <dir> starts it in <dir>; --resume [uid] /
                           --continue makes a session live on it at start (a
                           laptop session is refused: expose it from a TUI
                           with tentacle --resume <id> --remote-control);
                           --pair pairs a phone with this daemon once it listens
                           (needs a terminal); --remote-control is a TUI
                           flag, refused here
  tentacle attach <url|folder|name|id> [--resume [id]|--continue]
                           put this terminal on a live session wherever it
                           lives (ONE verb): a daemon by ws(s) URL, a folder's
                           daemon, a paired computer, a session id, a workload;
                           no argument = this folder's daemon. It never starts
                           or deletes anything; quitting detaches (a daemon
                           session keeps running there)
  tentacle hooks trust --list | --revoke <folder>
                           list / revoke stored project-hooks trust decisions
  tentacle explain [key] [--all] [--json]
                           what a config.jsonc key means: no argument lists the
                           top-level keys, a section its sub-keys, a leaf the full
                           card (type, default, env, flag, carried, scope,
                           example); --all is every leaf; --json for scripts.
                           Reads no config file, so it works with a broken one
  tentacle config set <key> <value> | <key>=<value>
  tentacle config unset <key> [--yes] | get <key> [--json]
  tentacle config list [--json] | path
                           edit YOUR config.jsonc, keeping its comments, layout
                           and key order: the value is typed by the key (true/false,
                           a number, a listed value, JSON for an array or an
                           object); nothing is written unless the whole file still
                           validates. --profile <name> targets profiles.<name>.
                           A secret (model.apiKey, an MCP env/header) is refused
                           on the command line: use "-" for stdin or no value for
                           a hidden prompt. "path" prints the file's location
  tentacle config migrate [--yes]
                           rewrite an old-format config.jsonc with "providers" and
                           model aliases: shows the change, asks, keeps a backup
  tentacle config docs [key|providers] [--json]
                           what explain prints; "providers" adds the page on model
                           servers, ports, keys and the queue. Reads no config file
  tentacle package install <path|git-url>[#ref] | list | remove <name> | update [<name>]
                           manage packages (skills, agent types, MCP servers,
                           hooks) in <configDir>/packages; installing trusts
                           a package's hooks like your own
  tentacle install <path|git-url>[#ref]
                           alias of \`tentacle package install\`
  tentacle update [--check] [--version vX.Y.Z]
                           update tentacle and its Linux pod binaries (in
                           <configDir>/bin) from the GitHub release; --check
                           only reports (exit 10: an update is available)
  tentacle --help          show this help
  tentacle --version       print the version and exit
  --model <id|entry> | --profile <name>
                           flags of the commands that start a session, written
                           AFTER the command: run, attach, daemon, and the bare
                           session (tentacle --model X, -i --profile Y, --resume
                           --model X, --plain, tentacle --model X <prompt>).
                           --profile applies a profile from config.jsonc
                           ("profiles"); --model uses that model id on the
                           active profile's endpoint (beats TENTACLE_MODEL; the
                           context window stays the profile's). In a local
                           session (not run, attach, daemon) a \`models\` entry
                           name wins: the session starts on that entry, its
                           endpoint, key and window; /model switches between
                           entries. attach uses the run's own model unless one
                           is given. daemon: the model its connect clients use.
                           Not before a command
                           (tentacle --model X run is an error), and not on
                           connect, ps, rm, update, hooks, package

Remote control:
  tentacle daemon [--host 127.0.0.1] [--port 4000] [--token T|--token-command CMD]
                      [--tls-cert FILE --tls-key FILE] [--address <url>]...
                      [--relay <url> | --no-relay]
                      [--session-ttl 24h|never] [--session-admin-cap DUR] [--max-sessions 64]
                      [--max-detached-sessions 16] [--ws-idle-timeout 60s]
                      [--push-grace 30]
                      [--a2a-token T|--a2a-token-command CMD [--a2a-asks owner|both]
                       [--a2a-workflows]]
                      [--mcp-token T|--mcp-token-command CMD [--mcp-asks owner|both]]
  --a2a-token turns on A2A (POST /a2a + the public /.well-known/agent-card.json) with
  its OWN bearer token, never --token. --a2a-asks both lets the caller answer
  its tasks' tool asks (the owner still can; file approvals stay owner-only);
  --a2a-workflows lets it start workflow runs (default off).
  --mcp-token turns on an MCP server (POST /mcp: session_start/send/status/cancel/
  answer/list, and MCP tasks) with its OWN bearer token, never --token or the A2A
  one. --mcp-asks both lets the caller answer its sessions' tool asks (file
  approvals stay owner-only). Add it to Claude Code with the line the daemon prints.
  --push-grace <seconds> is how long a permission request waits for a phone
  before it is pushed to it (0 = at once; default push.graceSeconds, 30).
  With paired devices, the daemon dials OUT to the mobile relay (relay.tentacle.so by
  default, or relay.url / --relay <url>), so a phone reaches it from anywhere
  with no open port; --no-relay keeps it off. The relay sees only ciphertext.
  tentacle attach ws(s)://host:port [--token T|--token-command CMD]
                      [--ca-cert FILE | --insecure-skip-tls-verify]
                      [--resume [id] | --continue]
  tentacle attach <name> [--resume [id] | --continue]
                      drive a daemon with no reachable address, like a paired
                      phone (direct addresses first, the relay last): run
                      tentacle pair there and pair its line here once.
                      With no argument it attaches this folder's daemon.
  tentacle pair '<tentacle://pair?…>'   (- reads the line from stdin)
                      pair THIS laptop with a daemon (the other side prints the
                      line); tentacle pair alone still prints a code here.
  tentacle pair --forget <name>   drop a paired computer here (revoke it there).
                      No pairing: a tailnet plus daemon --address does it too
                      (attach ws://<tailnet-name>:<port> --token T).
  attach: quitting detaches — the session (and a running turn) stays on the
  daemon; --resume picks one of its sessions (or names one), --continue takes
  the newest; in the TUI /sessions switches, /quit ends one, /detach leaves it
  running, /clear = close + new.
  A non-loopback --host requires a token (remote code execution risk).
  Token env fallback: TENTACLE_REMOTE_TOKEN.
  TLS trust: --ca-cert is the CA (or the self-signed cert) that signed the
  daemon's cert — the trust anchor, not the daemon's own --tls-cert.
  --insecure-skip-tls-verify skips verification (dev-only).

Options are checked: an unknown flag, a missing value or a stray argument is
an error. Flags may come before or after a command's arguments
(tentacle attach mypod -n dev = tentacle attach -n dev mypod).

Configuration (precedence: env > profile > config file > defaults):
  ~/.config/tentacle/config.jsonc   settings (scaffolded on first run)
  ~/.config/tentacle/PROMPT.md       default system prompt

Environment:
  TENTACLE_CONFIG_DIR       override the config directory
  TENTACLE_PROFILE          profile to apply (overridden by --profile)
  TENTACLE_PROVIDER         provider kind: openai (default) | anthropic
  TENTACLE_MODEL_BASE_URL   base URL incl. version (default: localhost:8080/v1,
                            or https://api.anthropic.com/v1 for anthropic)
  TENTACLE_MODEL            model id (overridden by --model)
  TENTACLE_MODEL_API_KEY    bearer token / Anthropic x-api-key (overrides
                            config apiKey/apiKeyCommand)
  TENTACLE_SYSTEM_PROMPT    inline system prompt (overrides PROMPT.md)
  TENTACLE_NO_AGENTS_MD     do not auto-load the repo's AGENTS.md into the prompt
  TENTACLE_MAX_ITERATIONS   max model/tool iterations per turn
  TENTACLE_MAX_TOKENS       max output tokens per model response
  TENTACLE_SUBAGENTS        enable/disable sub-agents (on/off, default on)

Engines (tentacle run / attach --engine kubernetes|docker|podman):
  The default engine is "kubernetes"; set another with "engine" in config.jsonc
  (or a profile) or TENTACLE_ENGINE. Precedence: --engine > TENTACLE_ENGINE >
  profile > config file > kubernetes. An unknown value is an error.
  docker   the engine the docker CLI would use: --context <ctx> > DOCKER_HOST >
           DOCKER_CONTEXT > the current context > /var/run/docker.sock (unix,
           tcp:// with TLS, ssh://). No docker CLI needed.
  podman   the local Podman socket, found automatically (podman machine on
           macOS, rootless/rootful on Linux) — no DOCKER_HOST needed; CONTAINER_HOST
           overrides it; DOCKER_HOST is ignored. --context <ctx> uses a docker context.
  --insecure-docker-tcp   allow a plaintext tcp:// engine (unauthenticated root on
                          that host; refused by default — use TLS or ssh://)
  --network <name|none> (run only)
                          the docker/podman network of the container: a network
                          name, or "none" for an air-gapped run (no egress at all —
                          the agent's own git/HTTP tools fail; nothing tentacle does
                          needs it). Unset: the engine's default (bridge). Precedence:
                          --network > TENTACLE_NETWORK > profile > config "network:"
                          > the engine's default. A malformed value, and any network
                          with --engine kubernetes, is an error. Fixed at create, so
                          attach has no such flag.
  --rm[=true|false] (run only)
                          DEFAULT false: the pod/container is NOT deleted on exit or
                          Ctrl+C; tentacle prints the "tentacle attach --engine …" to
                          resume. --rm (or --rm=true) deletes it when the run ends;
                          --rm=false overrides a configured "rm": true. Config: "rm:" (user
                          config or profile); flag > profile > user config > false
  -d, --detach (run only) run with no TUI (see "tentacle run -d|--detach" above)
  Workspace (docker/podman run): a local engine bind-mounts the cwd read-write
  at the same path (the agent works in it); secrets inside it are hidden
  (config "mount.hide"/"mount.hideExtra"; tentacle's config dir and the
  apiKeyCommand key file always). /, /usr, /usr/local[/bin], ~/.ssh and the
  config dir are never mounted. A remote engine mounts nothing (a warning says so).
  --no-mount              do not mount the cwd (the workspace is the image's)
  --confirm-mount         mount a dangerous folder (your home, a system dir, a
                          hidden one) without the y/N question (required with
                          no terminal)
  -n/--namespace and -c/--container are kubernetes-only; --context,
  --insecure-docker-tcp, --no-mount and --confirm-mount are docker/podman-only
  (anything else is an error).

Pod execution (tentacle run --image <ref> [-n|--namespace <ns>] [--name <n>] ["<prompt>"]):
  the image must be a Linux glibc image with sh+head (tentacle is injected
  into the pod; musl images cannot run it). --namespace defaults to the
  kubeconfig context's namespace; a MISSING namespace fails with a clear error
  (it is not created). Cluster auth resolves from ~/.kube/config (or $KUBECONFIG)
  by default — current context, with CA trust + bearer/client-cert/exec-plugin.
  TENTACLE_K8S_SERVER       API server URL override (e.g. behind a proxy); skips kubeconfig
  TENTACLE_K8S_TOKEN        bearer token, used with TENTACLE_K8S_SERVER
  TENTACLE_POD_NAMESPACE    namespace (overridden by --namespace; else the context's)
  TENTACLE_POD_IMAGE        default pod image (overridden by --image)
  TENTACLE_POD_BIN          use this prebuilt tentacle binary for the pod instead of
                           the cached/built one (path to a bun-linux-x64/arm64 binary)
  TENTACLE_POD_BIN_DIR      install dir inside the pod (overridden by --bin-dir). Default:
                           picked in the pod before any upload, the first that can be
                           written to and executed from: /usr/local/bin, then
                           $HOME/.local/bin, then $TMPDIR/tentacle-<uid>/bin.

Pod attach (tentacle attach <pod> [-n|--namespace <ns>] [-c|--container <c>]):
  <pod> must already exist (kubectl get pods -n <ns>); --namespace defaults like
  run (context's namespace — pass it if the pod lives elsewhere). Multi-container
  pods need the target container: --container <c> (alias -c) — without it the
  pod's only container is used. The agent binary is injected only when the pod
  does not already have a working one (re-attaching to a used pod skips the
  transfer). The pod is left RUNNING on exit — delete it yourself when done.
  The install dir is picked automatically (a non-root or read-only pod works as
  is); --bin-dir <dir> forces one, and fails before any upload if it cannot be
  written to and executed from.
`;

/**
 * The CLI's output (docs/fix/cli-output-streams.md): `out` is STDOUT and carries
 * ONLY the data a command produces (tables, `-q` names, `--help`, `--version`, a
 * one-shot's answer, result lines); `err` is STDERR and carries everything else
 * outside Ink (progress, notes, warnings, errors, `usage:` after an error,
 * hints, the y/N prompt, logs). Each line picks one; there is no default sink.
 */
export interface CliIO {
  /** Test seam: STDOUT (data only). An injected sink is never a terminal. */
  out?: (text: string) => void;
  /** Test seam: STDERR (everything else). An injected sink is never a terminal. */
  err?: (text: string) => void;
  /** Test seam: the width `explain` fits its output to (default: stdout's). */
  columns?: number;
  /** Test seam: stdout is a terminal (`run --detach` prints its name only when not). Default: a real TTY stdout, `false` with an injected `out`. */
  outTty?: boolean;
  /** Test seam: replaces the `run` engine runtime (pins the flag/config → `resumeHint` wiring). */
  startEngineRuntime?: typeof startEngineRuntime;
  /** Test seam: `attach <name>` of a detached run's engine runtime (docs/feat/detached-handover.md). */
  attachEngineRuntime?: typeof attachEngineRuntime;
  /** Test seam: the plain (no run) `attach` of a workload — pins the config it gets. */
  attachPlainRuntime?: typeof attachEngineRuntime;
  /** Test seam: the TUI of an `attach` to a detached run (pins the single broker). */
  startTui?: typeof startTui;
  /**
   * Test seam: the local TUI's worker runtime. Default: `startWorkerRuntime`.
   * The ONE contract a test needs it for is the failure path: a worker that
   * cannot start must be an error line + exit 1 with NO Ink (docs/feat/
   * remove-in-process.md F1/F2, the task's Goal) — injectable, or the only way to
   * reach it is to break Bun.
   */
  startWorkerRuntime?: typeof startWorkerRuntime;
  /**
   * Test seam: which of stdin / stdout are a terminal. Default: the process's own
   * `isTTY` (resolved once, at the top of `main`). A test that omits this seam DOES
   * read the runner's terminal: pass it (`{ stdin: false, stdout: false }`) to be hermetic.
   */
  terminal?: { stdin: boolean; stdout: boolean };
  /** Test seam: the stream the pre-Ink y/N question reads. Default: `process.stdin`. */
  stdin?: NodeJS.ReadableStream;
  /**
   * Test seam: the pre-mount `--resume` picker. Default: the real one, on a
   * terminal (stdin AND stdout); `null` = none (the newest session resumes).
   */
  pickSession?: typeof pickSession | null;
  /**
   * Test seam: grey/dim on the lines `err` writes (they are the only styled
   * ones). Default: stderr's own decision (`termOf`: a TTY and no `NO_COLOR`).
   */
  colour?: boolean;
  /** Test seam: `serve`'s WebSocket daemon (a misplaced flag must never start a real one). */
  startDaemon?: typeof startDaemon;
  /** Test seam: `run --detach`'s workload creation (pins that no daemon starts in the foreground). */
  provisionWorkload?: typeof provisionWorkload;
  /** Test seam: `run --detach`'s relay process. */
  spawnRelay?: typeof spawnRelayProcess;
  /** Test seam: `--prompt -`'s stdin. Default: all of it. */
  readStdin?: () => Promise<string>;
  /**
   * Test seam: `config <key>`'s hidden prompt, when stdin is a terminal and no
   * value is given (docs/feat/config-set.md, eval A4). Default:
   * {@link readHiddenLine} — the prompt on stderr, no echo.
   */
  readSecret?: (prompt: string) => Promise<string>;
  /**
   * Test seam: the pre-Ink y/N question (a dangerous mount source); present =
   * interactive. Default: a readline prompt, when stdin and STDERR (where it is
   * asked) are terminals.
   */
  ask?: (prompt: string) => Promise<string>;
  /** Test seam: `logs -f`'s poll sleep (a test drives the follow without waiting). */
  logsSleep?: (ms: number) => Promise<void>;
  /** Test seam: `logs -f` stops when this aborts (Ctrl+C in a real run). */
  logsSignal?: AbortSignal;
  /** Test seam: `logs --connect`'s dial (a test hands it a channel pair, never a socket). */
  logsDial?: (url: string, options: ConnectOptions) => () => Promise<DuplexChannel>;
  /** Test seam: `logs -f <run-name>`'s engine host (a fake, never a real engine). */
  logsHostFor?: (entry: KeptEntry) => EngineHost;
  /** Test seam: where `connect <name>` keeps its keys (a test never touches the Keychain). */
  connectKeys?: (configDir: string) => KeyStores;
  /**
   * Test seam: `--path <dir>`'s `cd` (docs/feat/remote-access-pair.md OD8), so a
   * test never moves the runner's cwd. Default `process.chdir` + `PWD`.
   */
  chdir?: (dir: string) => void;
}

/** `cd <dir>`: the process cwd and `PWD`, as a shell's `cd` sets both. */
function defaultChdir(dir: string): void {
  process.chdir(dir);
  process.env.PWD = dir;
}

/**
 * One line from the terminal, BEFORE Ink mounts (the mount confirmation), asked
 * on STDERR (D4): `run … >out` still asks. Ctrl+C or EOF answers "" — the default No.
 */
function askLine(prompt: string, input: NodeJS.ReadableStream = process.stdin): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input, output: process.stderr });
    let done = false;
    const finish = (answer: string): void => {
      if (!done) {
        done = true;
        rl.close();
        resolve(answer);
      }
    };
    rl.on("SIGINT", () => {
      process.stderr.write("\n");
      finish("");
    });
    rl.on("close", () => finish(""));
    rl.question(prompt, finish);
  });
}

/**
 * The words `tentacle -- …` would send for this argv: everything after
 * `tentacle` as typed, minus the flags (a flag was asked for, not said).
 */
function promptWords(args: readonly string[]): readonly string[] {
  return args.filter((word) => !word.startsWith("-"));
}

/**
 * The way back to a prompt for a word `config` swallowed (owner Q-A, the same
 * trade-off `explain` settled): only when the first word after `config` could
 * not be a key — no `.` and no `=` in it, and not a top-level key — because then
 * it is a sentence, not a typo'd path (`model.foo=x` gets suggestions instead).
 */
function configPromptWords(
  positional: readonly string[],
  args: readonly string[],
): readonly string[] | undefined {
  const first = positional[0];
  if (
    first === undefined ||
    first === "set" ||
    first === "get" ||
    first === "unset" ||
    first === "docs"
  ) {
    return undefined;
  }
  if (first.includes(".") || first.includes("=")) {
    return undefined;
  }
  if (topLevelKeys().includes(first)) {
    return undefined;
  }
  return promptWords(args);
}

function configPromptHint(positional: readonly string[], args: readonly string[]): string {
  const words = configPromptWords(positional, args);
  return words === undefined ? "" : `\n${promptHint(words)}\n`;
}

/**
 * The hop's place as the presence record words it (docs/feat/tentacle-ps.md
 * Design 2): a workload is a `pod` — where a `run`/`attach` session lives.
 */
function presencePlace(place: HopPlace): PresencePlace {
  if (place.kind === "daemon") {
    return { kind: "daemon" };
  }
  if (place.kind === "local") {
    return { kind: "local" };
  }
  return { kind: "pod", name: place.name, engine: place.engine };
}

export async function main(argv: readonly string[], io: CliIO = {}): Promise<number> {
  // Before anything can start a program (docs/fix/compiled-autoload.md).
  findCommandsInPathOnly(process.platform, process.env);
  // Two sinks (docs/fix/cli-output-streams.md): `out` = data only (stdout),
  // `err` = everything else (stderr). Every styled line is an `err` line, so
  // colour, the y/N gate and the startup spinner follow STDERR's terminal.
  const out = io.out ?? ((text: string) => void process.stdout.write(text));
  const rawErr = io.err ?? ((text: string) => void process.stderr.write(text));
  // docs/feat/cli-voice-json.md: `--json` / `TENTACLE_OUTPUT=json` → every stderr
  // line is one JSON object, and stderr is never a terminal (no colour, no spinner, no ask).
  const format = outputFormat(argv.slice(2), process.env);
  const err = format.json ? (text: string) => rawErr(jsonLines(text)) : rawErr;
  const errTerm = io.err || format.json ? NOT_A_TERMINAL : termOf(process.stderr);
  const outTty = io.outTty ?? (!io.out && process.stdout.isTTY === true);
  // Informational engine/pod lines go through `info`, already rendered by the
  // voice (`say.info`/`say.progress`: dim on a stderr that takes colour, OD6);
  // `out` (data) is never styled.
  const colour = format.json ? false : (io.colour ?? errTerm.colour);
  const info = (text: string): void => err(text);
  // The ONE voice of everything said outside the chat (docs/feat/cli-voice.md).
  const say = createVoice({ colour, format: format.json ? "json" : "text" });
  if (format.warning !== undefined) err(say.render(format.warning));
  // A refusal before anything ran: `Error · <what>` + the dim usage. RETURNS the
  // exit it said (usage → 2 unless the caller names a failure), so the message and
  // the process exit are one value (docs/fix/exit-codes.md).
  const refuse = (
    what: string,
    usage?: string,
    code: SayCode = "usage.invalid",
    exit: ErrorExit = EXIT.usage,
  ): ExitCode => {
    err(
      say.error(
        code,
        usage === undefined
          ? { ...splitWhat(what), exit }
          : { ...splitWhat(what), usage, exit: EXIT.usage },
      ),
    );
    return usage === undefined ? exit : EXIT.usage;
  };
  // The key stores speak with this run's voice (text, or JSON with `--json`).
  const keyStoresOf = (configDir: string): KeyStores =>
    io.connectKeys
      ? io.connectKeys(configDir)
      : defaultKeyStores(configDir, undefined, undefined, undefined, say);
  // The y/N question (D4): stdin answers it, stderr shows it.
  const terminal = io.terminal ?? {
    stdin: process.stdin.isTTY === true,
    stdout: process.stdout.isTTY === true,
  };
  const canAsk = terminal.stdin && errTerm.tty;
  const pick: typeof pickSession | undefined =
    io.pickSession !== undefined
      ? (io.pickSession ?? undefined)
      : terminal.stdin && terminal.stdout
        ? pickSession
        : undefined;
  const askStdin = (prompt: string) => askLine(prompt, io.stdin);

  // D4 (docs/feat/windows-distribution.md): a self-replacement leaves the old
  // image renamed aside (`.<base>.<hex>.old`), and Windows only lets it go once
  // no process runs from it — so every compiled start on win32 tries, silently.
  // Fire-and-forget: it never writes to the terminal Ink may own (§7), and a
  // failure (still held) is simply retried next time.
  if (process.platform === "win32" && APP_RELEASE_VERSION !== "dev") {
    void sweepAsides(dirname(process.execPath), basename(process.execPath)).catch(() => {});
  }

  // `--model` / `--profile` are flags of the session commands (parsed below with
  // the rest of each command's flags). Here only what a spec cannot hold: a
  // one-shot prompt's options, the misplaced ones, `connect`'s refusal
  // (docs/fix/detach-live-followups.md F5).
  const session = extractSessionFlags(format.rest);
  if (!session.ok) {
    return refuse(session.error);
  }
  let args = session.rest;

  // Hidden subcommand: the detached pod-delete child when THIS process is a
  // compiled binary (so the delete-on-exit safety net needs no external `bun`).
  // It reads TENTACLE_POD_DELETE_* / TENTACLE_POD_TLS_* from the env and issues a
  // single best-effort DELETE, then exits — no config, no TTY, no model setup.
  // The name is ONE constant shared with the command builder (`podDeleteCommand`).
  if (args[0] === DELETE_POD_SUBCOMMAND) {
    await deletePodFromEnv();
    return 0;
  }
  // Its Docker/Podman twin: TENTACLE_CONTAINER_DELETE_ID + TENTACLE_DOCKER_ENDPOINT
  // (env only) → one bounded, owner-label-guarded remove, then exit.
  if (args[0] === DELETE_CONTAINER_SUBCOMMAND) {
    await deleteContainerFromEnv();
    return 0;
  }
  // The browser hub Chrome spawns through the native-messaging wrapper
  // (docs/feat/browser-inspect.md §1): stdio is Chrome's, never the terminal's.
  if (args[0] === BROWSER_HOST_SUBCOMMAND) {
    return browserHostMain(args[1], configDirFromEnv(process.env), {
      stdin: process.stdin as AsyncIterable<Uint8Array>,
      stdout: (bytes) => void process.stdout.write(bytes),
      err,
    });
  }
  // The relay of a detached run (`relay.ts`): its spec comes through the env.
  if (args[0] === RELAY_SUBCOMMAND) {
    return relayMain(process.env, err, say);
  }

  // `tentacle serve` was renamed to `daemon`; only a pod's daemon still uses the
  // word. Refused here: before `--help`, config, scaffold or key commands.
  const renamed = renamedServe(args, say);
  if (renamed !== undefined) {
    err(renamed);
    return 2;
  }

  // `connect` was united into `attach` (docs/feat/session-verbs.md D1), and
  // v0.11.0 is already public: `connect` is a HIDDEN alias for ONE minor
  // release. The deprecation line goes out here, PRE-MOUNT (a plain stderr
  // write, before Ink owns the terminal — AGENTS §7), and the word is rewritten
  // so the rest of `main` never knows: same arguments, same router. It never
  // echoes the arguments (a `--pair` line may carry a token). Gone next minor.
  const connectDeprecated = renamedConnect(args, say);
  if (connectDeprecated !== undefined) {
    err(connectDeprecated);
    // `--pair` / `--forget` moved to `tentacle pair` (D2): the alias follows
    // them there, so a copied line still does what it says (`pair` takes the
    // line as a POSITIONAL; `connect` had no positional for it).
    args = connectAliasArgs(args.slice(1));
  }

  // An explicit `--help` is the command's data (stdout); the help after an
  // error (an empty prompt, below) is stderr's.
  if (args[0] === "--help" || args[0] === "-h") {
    out(HELP);
    return 0;
  }

  // `--version` exits before config loading, model setup, or TTY handling —
  // it doubles as the post-injection health probe in a pod.
  // `--version --build-id` (docs/fix/stale-pod-binary.md) adds the compiled-in
  // build id on a second line (`dev` from source): what `attach` asks a
  // container's tentacle in the SAME exec. An older binary ignores the extra
  // argument and prints one line, which reads as "no build id".
  if (args[0] === "--version") {
    out(`tentacle ${APP_VERSION}\n${args[1] === "--build-id" ? `${APP_BUILD ?? "dev"}\n` : ""}`);
    return 0;
  }

  // Every command's arguments are validated HERE, before config, cluster or
  // model: an unknown flag, a missing value or a stray word is an error, never
  // ignored or sent as a prompt (docs/fix/cli-strict-args.md).
  const mode = cliMode(args);
  let parsed: ParsedFlags = { positional: [], flags: new Map(), bools: new Set() };
  if (mode !== "prompt" && mode !== "empty") {
    // `daemon stop` is TWO words of command (docs/feat/tentacle-ps.md Design 6).
    const own =
      mode === "tui" || mode === "plain"
        ? args
        : mode === "daemon-stop"
          ? args.slice(2)
          : args.slice(1);
    const result = parseArgs(own, ARGS[mode]);
    if (!result.ok) {
      // `--help` / `--version` after other options (`--model X --version`).
      const info = infoRequest(result.error);
      if (info !== undefined) {
        out(info === "help" ? HELP : `tentacle ${APP_VERSION}\n`);
        return 0;
      }
      // `tentacle explain how config works`: `explain` is now a subcommand, so
      // the words are not sent as a prompt — say exactly how to send them
      // (docs/feat/config-explain.md, review O1). The words are the WHOLE argv
      // after `tentacle` as typed, flags aside (a flag was asked for, not said).
      // `config` joins it for the same reason: `tentacle config how do I …` now
      // means the command, and the way back is one line, not a guess. `logs`
      // too: `tentacle logs the parser` used to be a prompt.
      const promptLine =
        (mode === "explain" || mode === "config" || mode === "logs") &&
        result.error.startsWith("unexpected argument")
          ? promptHint(promptWords(args))
          : "";
      err(
        say.error("usage.invalid", {
          what: result.error,
          why: promptLine,
          usage: USAGE[mode],
          exit: EXIT.usage,
        }),
      );
      return EXIT.usage;
    }
    parsed = result;
  }
  // `tentacle acp` (acp-adapter-daemon): an editor owns stdio, so this runs
  // right after its arguments (`--local` only) are validated — before the config,
  // the model, the terminal or Ink. `out` is never handed to it: `acp.ts` owns
  // the ONE stdout writer on this path (AGENTS §7, F6).
  if (mode === "acp") {
    return acpMain({
      stdin: Bun.stdin.stream(),
      stdout: new WritableStream<Uint8Array>({
        write: (chunk) => {
          process.stdout.write(chunk);
        },
      }),
      err: (line) => rawErr(`${line}\n`),
      version: APP_VERSION,
      // acp-in-process OD2: an explicit choice, never a fallback.
      place: parsed.bools.has("local") ? "local" : "daemon",
    });
  }
  // The launch flags (docs/feat/remote-access-pair.md OD8/OD9): every refusal
  // BEFORE config, model or daemon; then `--path` is exactly `cd <dir>` — the
  // launch folder is read once, by `loadConfig` below, and every other reader
  // takes `process.cwd()` at call time (the plan's S2 load-bearing check).
  // `daemon stop` resolves `--path` the SAME way `daemon` does (Design 6).
  const launchMode = mode === "daemon-stop" ? "daemon" : mode;
  const launch =
    launchMode === "tui" || launchMode === "daemon"
      ? launchPlan(launchMode, parsed, {
          cwd: process.cwd(),
          canAsk,
          canPick: pick !== undefined,
          stat: statSync,
        })
      : undefined;
  if (launch !== undefined && !launch.ok) {
    const usageLine =
      mode === "daemon-stop" ? USAGE["daemon-stop"] : USAGE[launchMode as "tui" | "daemon"];
    return refuse(launch.error, usageLine);
  }
  if (launch?.path !== undefined) {
    try {
      (io.chdir ?? defaultChdir)(launch.path);
    } catch (error) {
      err(
        say.error("launch.path_failed", {
          what: `Couldn't enter ${tildePath(launch.path)}`,
          ...whyOf(error),
          exit: 1,
        }),
      );
      return 1;
    }
  }
  // The model and profile this command names (a prompt's came off argv above).
  const profileFlag = session.profile ?? parsed.flags.get("profile");
  const modelFlag = session.model ?? parsed.flags.get("model");

  // Where `attach` puts this terminal on a DAEMON (docs/eval/session-verbs.md
  // D1): the token path (a URL) and a paired computer. Neither needs a local
  // model configuration, so both run before `loadConfig`. `id` is a session the
  // router resolved (`attach <id>`): the SAME `--resume <id>` a person would type.
  const resumeOf = (
    flags: Map<string, string>,
    bools: Set<string>,
    id?: string,
  ): { id?: string; resume: boolean; latest: boolean } | undefined => {
    const named = id ?? flags.get("resume");
    return named !== undefined || bools.has("resume") || bools.has("continue")
      ? {
          ...(named !== undefined ? { id: named } : {}),
          resume: bools.has("resume"),
          latest: bools.has("continue"),
        }
      : undefined;
  };
  /** `attach <url>` (and a folder, or an id a daemon holds). */
  const openDaemonUrl = async (
    url: string,
    flags: Map<string, string>,
    bools: Set<string>,
    id?: string,
  ): Promise<number> => {
    try {
      const resume = resumeOf(flags, bools, id);
      const token = await resolveToken(flags);
      const tls = await resolveTls(url, flags, bools);
      await connectTui(
        {
          url,
          configDir: configDirFromEnv(),
          ...(token ? { token } : {}),
          ...(tls ? { tls } : {}),
          ...(resume ? { resume } : {}),
        },
        err,
        {
          dial: webSocketChannelFactory,
          startTui,
          // The pre-mount picker, on a terminal only (as the local `--resume`).
          // The PALETTE is not passed here: this path loads no config, so
          // `connectTui` hands its `connectTheme` result to this picker (HIGH 2
          // -- reading `config` here was a use before its `let`, a ReferenceError
          // at the first multi-session `--resume`).
          ...(pick ? { pick } : {}),
          colour,
          format: format.json ? "json" : "text",
        },
      );
      return 0;
    } catch (error) {
      err(
        say.error("attach.failed", {
          what: "Couldn't attach",
          why: connectErrorText(error),
          exit: 1,
        }),
      );
      return 1;
    }
  };
  /** `attach <name>` of a paired computer (docs/feat/connect-via-relay.md D8). */
  const openDaemonComputer = async (
    name: string,
    flags: Map<string, string>,
    bools: Set<string>,
    id?: string,
  ): Promise<number> => {
    try {
      const resume = resumeOf(flags, bools, id);
      const configDir = configDirFromEnv();
      await connectComputer(name, resume ? { resume } : {}, {
        configDir,
        keys: keyStoresOf(configDir),
        write: err,
        colour,
        format: format.json ? "json" : "text",
        startTui,
        ...(pick ? { pick } : {}),
        explainMissing: (arg) =>
          explainConnectTarget(arg, {
            configDir,
            // The hint never asks an engine (`gatherPsFacts(..., false)`).
            workloads: {
              hostFor: async () => {
                throw new Error("not asked");
              },
            },
            out: () => {},
            err: () => {},
            now: Date.now,
            home: homedir(),
            dim: (text) => text,
            cwd: process.cwd(),
          }),
      });
      return 0;
    } catch (error) {
      err(
        say.error("attach.failed", {
          what: "Couldn't attach",
          why: connectErrorText(error),
          exit: 1,
        }),
      );
      return 1;
    }
  };
  /**
   * `attach`'s ROUTER (docs/eval/session-verbs.md D1): WHERE the argument points,
   * from this laptop's own indexes only -- the kept index, the paired computers,
   * the daemon records, and (for an id) what `ps` knows. It dials nothing, starts
   * nothing and decides no session path: every target opens through the path it
   * already had.
   */
  const routeAttachTarget = async (
    arg: string,
    flags: Map<string, string>,
    bools: Set<string>,
  ): Promise<AttachTarget> => {
    // The config DIR only — never the loaded config: this runs BEFORE
    // `loadConfig` for a daemon target (fix round 1, HIGH 1).
    const configDir = configDirFromEnv();
    const daemonRead = readDaemonRecordsReport(configDir, {
      alive: processAlive,
      freshWithinMs: DEFAULT_STALE_AFTER_MS,
    });
    const kept = readKept(keptDir(configDir));
    const indexes: AttachIndexes = {
      cwd: process.cwd(),
      home: homedir(),
      workloads: kept.entries.map(({ entry }) => ({ name: entry.name, engine: entry.engine })),
      computers: listRecordNames(configDir),
      daemons: daemonRead.records,
      alive: processAlive,
      sessions: [],
      shorts: new Map(),
    };
    if (!needsSessions(arg, indexes)) {
      return routeAttach(arg, { flags, bools }, indexes);
    }
    // An id: ask `ps` what it knows -- bounded, read-only, attaching nothing.
    const live = await liveSessionIndex({
      configDir,
      workloads: {
        hostFor: async () => {
          throw new Error("not asked");
        },
      },
      out: () => {},
      err: () => {},
      now: Date.now,
      home: homedir(),
      dim: (text) => text,
    });
    return routeAttach(arg, { flags, bools }, { ...indexes, ...live });
  };

  // `tentacle update` needs only the config DIR (for <configDir>/bin), never
  // the model config: it must work even when config.jsonc is broken.
  if (mode === "update") {
    const version = parsed.flags.get("version");
    return runUpdate(
      { check: parsed.bools.has("check"), ...(version !== undefined ? { version } : {}) },
      {
        appVersion: APP_RELEASE_VERSION,
        execPath: process.execPath,
        configDir: configDirFromEnv(),
        platform: process.platform,
        arch: process.arch,
        fetch,
        runVersion: spawnVersion,
        out,
        err,
        say,
      },
    );
  }

  // `tentacle explain [key] [--all] [--json]` (docs/feat/config-explain.md): the
  // key registry and nothing else, so — like `update` — it runs BEFORE
  // `loadConfig`: it must work with a broken or missing config.jsonc, offline
  // and in CI (eval Q8 = (a): the effective value is `config show`'s job).
  if (mode === "explain") {
    const result = explain(parsed.positional[0], { all: parsed.bools.has("all") });
    if (!result.ok) {
      // A quoted sentence (`tentacle explain "how does X work"`) reaches here as
      // one argument, so `parseArgs` saw nothing wrong; the way back is the
      // same line, built from the argv the old build would have sent.
      err(
        say.render(
          explainError(result, result.prompt === true ? { promptWords: promptWords(args) } : {}),
        ),
      );
      return EXIT.usage;
    }
    out(
      parsed.bools.has("json")
        ? renderExplainJson(result)
        : renderExplainText(result, { width: io.columns ?? process.stdout.columns }),
    );
    return 0;
  }

  // `tentacle config set/unset/get/list/path` (docs/feat/config-set.md): like
  // `explain`, BEFORE `loadConfig` — it must work on a BROKEN file (that is one
  // of the things it helps fix), it never rescaffolds, and it edits the laptop's
  // user file only. All the deciding is in `config-args.ts` / `config-run.ts`.
  if (mode === "config") {
    const parsedConfig = parseConfigArgs(parsed.positional, parsed.flags, parsed.bools);
    if (!parsedConfig.ok) {
      // Q-A: `tentacle config my nginx` is a SENTENCE the old build sent as a
      // prompt, now read as a command. A first word with no `.`/`=` cannot be a
      // key path, so say the way back (the same line `explain` prints).
      err(
        say.error("usage.invalid", {
          what: parsedConfig.error,
          why: configPromptHint(parsed.positional, args).trim(),
          usage: USAGE.config,
          exit: EXIT.usage,
        }),
      );
      return EXIT.usage;
    }
    // `config docs [key|providers]` (S3-D): what `explain` prints, so — like it —
    // it never reads the config file and works with a broken one.
    if (parsedConfig.op.kind === "docs") {
      const key = parsedConfig.op.key;
      const answer = explain(key, {});
      if (!answer.ok) {
        err(say.render(explainError(answer)));
        return EXIT.usage;
      }
      const json = parsedConfig.json;
      if (key === "providers") {
        out(
          json
            ? `${JSON.stringify({ ...(JSON.parse(renderExplainJson(answer)) as object), page: PROVIDERS_PAGE }, null, 2)}\n`
            : `${PROVIDERS_PAGE}\n${renderExplainText(answer, { width: io.columns ?? process.stdout.columns })}`,
        );
        return 0;
      }
      out(
        json
          ? renderExplainJson(answer)
          : renderExplainText(answer, { width: io.columns ?? process.stdout.columns }),
      );
      return 0;
    }
    const result = await runConfig({
      op: parsedConfig.op,
      configPath: join(configDirFromEnv(), CONFIG_FILENAME),
      json: parsedConfig.json,
      yes: parsedConfig.yes,
      show: out,
      ...(parsedConfig.profile !== undefined ? { profile: parsedConfig.profile } : {}),
      isStdinTerminal: terminal.stdin,
      ...(io.readStdin !== undefined
        ? { readStdin: io.readStdin }
        : { readStdin: () => Bun.stdin.text() }),
      ...(io.ask !== undefined ? { ask: io.ask } : canAsk ? { ask: askStdin } : {}),
      // A hidden prompt only on a terminal: a pipe is a VALUE (a non-terminal
      // stdin already sends the value down that road), and the prompt must never
      // echo — it may be a key.
      ...(io.readSecret !== undefined
        ? { readSecret: io.readSecret }
        : terminal.stdin
          ? {
              readSecret: (prompt: string) =>
                readHiddenLine(prompt, {
                  input: io.stdin ?? process.stdin,
                  output: process.stderr,
                }),
            }
          : {}),
    });
    // Q-A: an unknown key whose first word could not be a key path is a SENTENCE
    // (the old build sent it to the model) — say the way back.
    const sentence = configPromptWords(parsed.positional, args);
    if (result.out !== "") out(result.out);
    for (const m of result.messages) {
      err(
        say.render(
          m.level === "error" && m.code === "config.unknown_key" && sentence !== undefined
            ? msg.error("config.unknown_key", {
                what: m.what,
                why: "to send it as a prompt:",
                next: `tentacle -- ${sentence.join(" ")}`,
                exit: EXIT.usage,
              })
            : m,
        ),
      );
    }
    return result.code;
  }

  // `tentacle pair` / `tentacle devices …` (docs/feat/device-pairing.md 9d):
  // plain stdout programs over `<configDir>/devices` — no model, no session, no
  // Ink. They read the config DIR only, so like `update`/`explain` they run
  // before `loadConfig`: pairing a phone must work on a broken config.jsonc.
  // `tentacle pair <line>` / `pair --forget <name>` (docs/eval/session-verbs.md
  // D2): the LAPTOP side of pairing, which `connect` used to carry. Both are the
  // same code path as before — one verb for both sides of pairing.
  if (mode === "pair") {
    const forget = parsed.flags.get("forget");
    const line = parsed.positional[0];
    if (forget !== undefined && line !== undefined) {
      return refuse("--forget takes no pairing line", USAGE.pair);
    }
    if (forget !== undefined || line !== undefined) {
      const configDir = configDirFromEnv();
      const deps = {
        configDir,
        keys: keyStoresOf(configDir),
        write: err,
        voice: say,
      };
      try {
        if (forget !== undefined) {
          await forgetComputer(forget, deps);
          return 0;
        }
        let payload = line ?? "";
        if (payload === "-") {
          if (!io.readStdin && terminal.stdin) {
            err(say.info("pair.paste", "Paste the pairing line, then Enter and Ctrl+D"));
          }
          payload = await (io.readStdin ?? (() => Bun.stdin.text()))();
        }
        await pairLaptop(payload, deps);
        return 0;
      } catch (error) {
        err(
          say.error(forget !== undefined ? "pair.forget_failed" : "pair.failed", {
            what: forget !== undefined ? "Couldn't forget the computer" : "Couldn't pair",
            ...whyOf(error),
            exit: 1,
          }),
        );
        return 1;
      }
    }
  }
  // `attach`'s ROUTER runs BEFORE `loadConfig` (docs/eval/session-verbs.md D1,
  // fix round 1 HIGH 1): a DAEMON target — a URL, a paired computer, an id a
  // daemon serves — is served by ITS daemon (its model, its keys), exactly as
  // `connect` was, so this laptop's model configuration (a broken `config.jsonc`,
  // a failing `apiKeyCommand`) must not stop the dial. A WORKLOAD does run on
  // this laptop's model, so it falls through to the attach body below, which
  // needs the loaded config. Nothing is dialled for an error: one line, exit.
  const attachRouted =
    mode === "attach"
      ? await routeAttachTarget(parsed.positional[0] ?? "", parsed.flags, parsed.bools)
      : undefined;
  if (attachRouted !== undefined) {
    if (attachRouted.kind === "error") {
      return refuse(
        attachRouted.message,
        attachRouted.code === EXIT.usage ? USAGE.attach : undefined,
        "attach.refused",
        attachRouted.code,
      );
    }
    if (attachRouted.kind === "url") {
      return openDaemonUrl(attachRouted.url, parsed.flags, parsed.bools, attachRouted.id);
    }
    if (attachRouted.kind === "computer") {
      return openDaemonComputer(attachRouted.name, parsed.flags, parsed.bools, attachRouted.id);
    }
  }
  if (mode === "pair" || mode === "devices") {
    return runDeviceCommands(mode, parsed, {
      configDir: configDirFromEnv(),
      out,
      err,
      say,
      json: format.json,
      now: Date.now,
      terminal,
      ...(io.stdin !== undefined ? { stdin: io.stdin } : {}),
      ...(io.ask !== undefined ? { ask: io.ask } : canAsk ? { ask: askStdin } : {}),
    });
  }

  // Everything below needs configuration; load it once (scaffolds on first run).
  // EXCEPT the pod daemon (`serve --stdio`, and the resident modes
  // `--bridge`/`--resident`/`--resident-status`/`--resident-stop`): it runs in a possibly read-only
  // container with no writable HOME and needs NOTHING from the config dir (the
  // model is proxied over the wire, persistence is on the laptop). Scaffolding
  // there does `mkdir ~/.config` → EROFS → the daemon dies and the client sees
  // "connection closed". So the stdio daemon never scaffolds; missing config
  // files fall back to defaults.
  const isStdioDaemon =
    mode === "daemon" && POD_DAEMON_MODES.some((flag) => parsed.bools.has(flag));
  // A command that never calls a model (`ps`, `rm`, `hooks`, `package`) must not
  // run the user's `apiKeyCommand`s: one that fails (`exit 7`, a pinentry that
  // wants a terminal) would stop the very commands a user reaches for when
  // things are broken (docs/fix/key-commands-only-for-model-commands.md). The
  // same seam a pod daemon uses — nothing those commands read is resolved then.
  const usesModel = modeUsesModel(mode);
  let config: TentacleConfig;
  try {
    config = await loadConfig({
      cwd: process.cwd(),
      scaffold: !isStdioDaemon,
      ...(mode === "daemon" && isPodDaemonLoad(parsed.bools) ? { podDaemon: true } : {}),
      // A first start with no config file asks the ports a model server uses
      // (`TENTACLE_HOME_PORTS` is a test seam: the guard sets it to a closed port).
      ...(usesModel
        ? {
            resolveModel: listModels,
            probeHome: async () => {
              const ports = parseHomePorts(process.env.TENTACLE_HOME_PORTS);
              return (await probeHomePorts(ports))[0] ?? ports[0];
            },
          }
        : { podDaemon: true }),
      ...(profileFlag !== undefined ? { profile: profileFlag } : {}),
      ...(modelFlag !== undefined ? { model: modelFlag } : {}),
      // A local session may start on a `models` entry (docs/feat/model-switch.md D6).
      ...(mode === "tui" || mode === "plain" || mode === "prompt" || mode === "empty"
        ? { modelEntry: true as const }
        : {}),
      // Where `/model` works, and where an `agents/*.md` may name any alias
      // (docs/feat/model-providers.md D3): every provider's key command runs now.
      ...(mode === "tui" ||
      mode === "plain" ||
      mode === "prompt" ||
      mode === "empty" ||
      (mode === "daemon" && !isPodDaemonLoad(parsed.bools))
        ? { otherProviderKeys: true as const }
        : {}),
    });
  } catch (error) {
    err(
      say.error("config.load_failed", {
        what: "Couldn't load the config",
        ...whyOf(error),
        exit: 1,
      }),
    );
    return 1;
  }
  // These record a model ID and re-apply it on the main endpoint (`relay.ts`,
  // `attach`): an entry name would silently reach the wrong one (D6).
  // A host daemon records no model, so it takes a new-shape alias (D4).
  const newShape = Object.keys(config.providers).length > 0;
  const askedModel = modelFlag ?? (newShape ? process.env.TENTACLE_MODEL || undefined : undefined);
  if (
    askedModel !== undefined &&
    (mode === "run" || mode === "attach" || (mode === "daemon" && !newShape)) &&
    (Object.hasOwn(config.models, askedModel) ||
      (newShape && Object.hasOwn(config.providers, askedModel)))
  ) {
    err(
      say.error(
        "usage.model_alias",
        newShape
          ? {
              what: `${modelFlag === undefined ? "TENTACLE_MODEL=" : "--model "}${askedModel} is a ${Object.hasOwn(config.models, askedModel) ? "model alias" : "provider name"}, and ${mode} cannot record one`,
              why: "put it in a profile and pass --profile",
              exit: 2,
            }
          : {
              what: `--model ${askedModel} is a models entry: entries work for the local TUI only for now`,
              why: "pass a model id or --profile",
              exit: 2,
            },
      ),
    );
    return 2;
  }

  // A main model that names a provider whose server did not say which model to
  // use: a start nobody watches fails with one line; the screens start and warn
  // (docs/feat/model-providers-s3b.md S3-A).
  if ((mode === "prompt" || mode === "run") && config.mainProvider !== undefined) {
    refuse(unknownModelLine(config), undefined, "model.unknown", EXIT.failed);
    return 1;
  }

  // `tentacle package …` (docs/feat/packages.md): no TUI, plain output.
  if (mode === "package") {
    return packagesCommand(parsed.positional, {
      configDir: config.configDir,
      enabled: config.packagesEnabled,
      git: spawnGit,
      out,
      err,
      say,
    });
  }

  // `tentacle browser setup|status|remove` (docs/feat/browser-inspect.md B2).
  // `remove` of the three integrations confirms on a terminal (or `--yes`).
  const askRemove = io.ask ?? (canAsk ? askStdin : undefined);
  if (mode === "browser") {
    return browserCommand(
      parsed.positional,
      { configDir: config.configDir, home: homedir(), self: selfCommand() },
      {
        out,
        err,
        ...(parsed.bools.has("yes") ? { yes: true } : {}),
        ...(askRemove ? { ask: askRemove } : {}),
      },
    );
  }

  // `tentacle status` (docs/feat/tentacle-doctor.md): is tentacle SET UP right?
  // One table over the integrations, laptop-local (no daemon, no model). The
  // same facts `tentacle <x> status` prints, one row each.
  if (mode === "status") {
    const voiceDeps = {
      configDir: config.configDir,
      execPath: process.execPath,
      config: { ...VOICE_DEFAULTS, ...(config.voice ?? {}) },
      capture: (path: string, args: readonly string[]) => runHelperCaptured(path, args),
    };
    const desktopDeps = {
      configDir: config.configDir,
      execPath: process.execPath,
      probe: (path: string) => probeWithHelper(path),
    };
    const browserEnv = { configDir: config.configDir, home: homedir(), self: selfCommand() };
    return statusCommand(
      [
        { name: "desktop", run: async () => desktopRow((await desktopFacts(desktopDeps)).facts) },
        { name: "voice", run: async () => voiceRow((await voiceFacts(voiceDeps)).facts) },
        { name: "browser", run: async () => browserRow(await browserFacts(browserEnv)) },
        {
          name: "secrets",
          run: async () =>
            secretsRow(
              secretsFacts(config.configDir, {
                profile: homedir(),
                literalApiKey: hasLiteralApiKey(config.configPath),
              }),
            ),
        },
      ],
      { out },
    );
  }

  // `tentacle voice setup|status` (docs/feat/voice-dictation.md §6): the local
  // helper only — no model, no daemon, no session (`usesModel` is false, so no
  // `apiKeyCommand` runs). Ink is not mounted here, so the helper keeps the
  // terminal's stdio: that is exactly what lets macOS attribute the microphone
  // prompt to the terminal the user is sitting in.
  if (mode === "voice") {
    return voiceCommand(parsed.positional, {
      configDir: config.configDir,
      execPath: process.execPath,
      config: { ...VOICE_DEFAULTS, ...(config.voice ?? {}) },
      out,
      err,
      say,
      runHelper: runHelperInherited,
      capture: (path, args) => runHelperCaptured(path, args),
      ...(askRemove ? { ask: askRemove } : {}),
      // `--yes` is a BOOL in `ARGS.voice`, so the parser took it off the
      // positionals; it must still reach the helper or `setup --yes` prompts
      // (Review round 1, MEDIUM 7).
      ...(parsed.bools.has("yes") ? { yes: true } : {}),
    });
  }

  // `tentacle desktop setup|status` (docs/feat/desktop-control-d2.md B): the
  // local helper only — no model, no daemon, no session (`usesModel` is false).
  // `setup` hands the terminal to the helper (inherited stdio) so the person sees
  // macOS's own prompts; `status` prints one probe's facts, nothing cached.
  if (mode === "desktop") {
    // Ctrl+C ends `setup`'s wait (exit 130); the handler is removed after the call.
    const abort = new AbortController();
    const onSigint = (): void => abort.abort();
    // Only `setup` waits; `status`/`remove` keep the default Ctrl+C.
    const waits = parsed.positional[0] === "setup";
    if (waits) process.once("SIGINT", onSigint);
    try {
      return await desktopCommand(parsed.positional, {
        configDir: config.configDir,
        execPath: process.execPath,
        // A Windows logon task's working directory is the project (OD14).
        cwd: config.cwd,
        out,
        err,
        say,
        runHelper: runHelperInherited,
        runHelperQuiet: runHelperCaptured,
        signal: abort.signal,
        probe: (path) => probeWithHelper(path),
        // The switch behind `desktop_*` (docs/fix/desktop-setup-enable.md).
        configPath: config.configPath,
        ...(config.profile !== undefined ? { profile: config.profile } : {}),
        ...(config.toolsEnabled !== undefined ? { toolsEnabled: config.toolsEnabled } : {}),
        ...(parsed.bools.has("yes") ? { yes: true } : {}),
        ...(askRemove ? { ask: askRemove } : {}),
      });
    } finally {
      if (waits) process.off("SIGINT", onSigint);
    }
  }

  // `tentacle hooks trust --list | --revoke <folder>` (P3): no TUI, plain output.
  if (mode === "hooks") {
    const revoke = parsed.flags.get("revoke");
    return hooksTrustCommand(
      fileTrustStore(config.configDir),
      {
        positional: parsed.positional,
        list: parsed.bools.has("list"),
        ...(revoke !== undefined ? { revoke } : {}),
      },
      { out, err, say },
    );
  }

  // `tentacle daemon stop [--path <dir>]` (docs/feat/tentacle-ps.md Design 6):
  // this folder's daemon, PROVEN by its fresh record AND by the store lock's pid,
  // stopped with ONE SIGTERM so its session writes land. No model, no TUI.
  if (mode === "daemon-stop") {
    const askStop = io.ask ?? (canAsk ? askStdin : undefined);
    return daemonStopCommand(
      { yes: parsed.bools.has("yes") },
      {
        configDir: config.configDir,
        cwd: config.cwd,
        out,
        err,
        voice: say,
        dim: (text) => dimIf(text, colour),
        ...(askStop ? { ask: askStop } : {}),
      },
    );
  }

  // `tentacle logs [<uid>] …` (docs/feat/logs-cmd.md): the session log files on
  // this laptop, read-only. Like `ps` it needs no model and starts nothing — it
  // reaches here only after `loadConfig` has resolved `configDir`/`cwd` (with
  // `usesModel` false, so no `apiKeyCommand` runs).
  if (mode === "logs") {
    const only = parsed.flags.get("only");
    const categories = only === undefined ? undefined : parseOnly(only);
    if (categories !== undefined && !categories.ok) {
      return refuse(categories.error, USAGE.logs);
    }
    const tail = parsed.flags.get("tail");
    const count =
      tail === undefined ? LOG_TAIL_DEFAULT : /^[0-9]{1,9}$/.test(tail) ? Number(tail) : undefined;
    if (count === undefined) {
      return refuse(`--tail must be a whole number, got ${JSON.stringify(tail)}`, USAGE.logs);
    }
    const uid = parsed.positional[0];
    const connect = parsed.flags.get("connect");
    let token: string | undefined;
    let tls: TlsOptions | undefined;
    try {
      token = connect !== undefined ? await resolveToken(parsed.flags) : undefined;
      tls =
        connect !== undefined ? await resolveTls(connect, parsed.flags, parsed.bools) : undefined;
    } catch (error) {
      return refuse(
        untrustedText(error instanceof Error ? error.message : String(error)),
        USAGE.logs,
      );
    }
    return logsCommand(
      {
        ...(uid !== undefined ? { uid } : {}),
        tail: count,
        ...(categories?.ok === true ? { only: categories.categories } : {}),
        json: parsed.bools.has("json"),
        summary: parsed.bools.has("summary"),
        // docs/feat/token-usage-log.md: per-round tokens instead of the event stream.
        ...(parsed.bools.has("usage") ? { usage: true } : {}),
        follow: parsed.bools.has("follow"),
        ...(connect !== undefined ? { connect } : {}),
        ...(token !== undefined ? { token } : {}),
        ...(tls !== undefined ? { tls } : {}),
      },
      {
        configDir: config.configDir,
        cwd: config.cwd,
        out,
        err,
        say,
        ...(io.logsSignal !== undefined ? { signal: io.logsSignal } : {}),
        ...(io.logsSleep !== undefined ? { sleep: io.logsSleep } : {}),
        ...(io.logsDial !== undefined ? { dial: io.logsDial } : {}),
        ...(io.logsHostFor !== undefined
          ? { hostFor: io.logsHostFor }
          : {
              hostFor: (entry: KeptEntry) =>
                buildEngineHost(entry.engine, hostOptionsFor(entry)).host,
            }),
      },
    );
  }

  // `-o wide` widens the one table: a view that prints no table would ignore it.
  const output = mode === "ps" ? parsed.flags.get("output") : undefined;
  if (output !== undefined) {
    const other = ["workloads", "sessions", "quiet", "verbose"].some((f) => parsed.bools.has(f));
    if (output !== "wide" || other) {
      return refuse("only -o wide, on ps or ps --daemons (not with -q/-v)", USAGE.ps);
    }
  }

  // `tentacle ps` = one table of what is live, or `--sessions` / `--daemons`
  // (docs/feat/ps-how-to-reach.md). The full workload table, with its filters,
  // is `--workloads` (below).
  if (mode === "ps" && !parsed.bools.has("workloads")) {
    // `--engine`/`--all` filter WORKLOADS: silently ignoring them would lie.
    if (parsed.flags.has("engine") || parsed.bools.has("all")) {
      return refuse("--engine and --all filter workloads: add --workloads", USAGE.ps);
    }
    const only = parsed.bools.has("sessions")
      ? "sessions"
      : parsed.bools.has("daemons")
        ? "daemons"
        : undefined;
    return psSessionsCommand(
      {
        only,
        verbose: parsed.bools.has("verbose"),
        quiet: parsed.bools.has("quiet"),
        wide: output === "wide",
      },
      {
        configDir: config.configDir,
        keptDir: keptDir(config.configDir),
        workloads: {
          // The exec plugin is killed before `ps`'s own bound: it never outlives it.
          hostFor: async (entry) =>
            (
              await buildEngineHostBounded(
                entry.engine,
                hostOptionsFor(entry),
                PS_ENGINE_TIMEOUT_MS - 200,
              )
            ).host,
        },
        out,
        err,
        now: Date.now,
        home: homedir(),
        // The dim lines are `err`'s, like `ps --workloads`.
        dim: (text) => dimIf(text, colour),
      },
    );
  }

  // `tentacle ps --workloads` / `rm <name>` (docs/feat/engine-ps-rm.md): the
  // laptop's kept index, verified against each engine. No TUI, plain output.
  if (mode === "ps" || mode === "rm") {
    const engineFlag = parsed.flags.get("engine");
    let engine: EngineKind | undefined;
    if (engineFlag !== undefined) {
      const choice = chooseEngine({ flag: engineFlag });
      if (!choice.ok) {
        return refuse(choice.error, USAGE[mode]);
      }
      engine = choice.kind;
    }
    const ask = io.ask ?? (canAsk ? askStdin : undefined);
    const deps: KeptDeps = {
      dir: keptDir(config.configDir),
      hostFor: (entry) => buildEngineHost(entry.engine, hostOptionsFor(entry)).host,
      out,
      err,
      say,
      now: Date.now,
      home: homedir(),
      // The dim lines are `err`'s: stderr's colour decision (the same as `info`).
      dim: (text) => dimIf(text, colour),
      ...(ask ? { ask } : {}),
    };
    return mode === "ps"
      ? psCommand(
          {
            engine,
            quiet: parsed.bools.has("quiet"),
            verbose: parsed.bools.has("verbose"),
            all: parsed.bools.has("all"),
          },
          deps,
        )
      : rmCommand(parsed.positional, { engine, force: parsed.bools.has("force") }, deps);
  }

  // Skill discovery problems, once, before any Ink mount (AGENTS §7: no raw
  // write while Ink owns the terminal). Only where THIS config builds the
  // agent: `run`/`attach` sessions use the pod's own skills, discovered (and
  // reported) by the pod daemon.
  if (mode !== "run" && mode !== "attach") {
    // docs/feat/cli-voice.md D6: grey, the subject in the sentence.
    const diagnostic = (subject: string, line: string): void =>
      err(say.info("config.diagnostic", withSubject(subject, line)));
    for (const line of config.skillDiagnostics) {
      diagnostic("Skills", line);
    }
    for (const line of config.projectHooksDiagnostics) {
      diagnostic("Hooks", line);
    }
    const wireProblem = config.projectHooks && projectHooksWireProblem(config.projectHooks);
    if (wireProblem) {
      diagnostic("Hooks", wireProblem);
    }
    const agentTypes = loadUserAgentTypes(config.configDir, config.packageAgentDirs);
    for (const line of config.packageDiagnostics) {
      diagnostic("Packages", line);
    }
    for (const line of agentTypes.diagnostics) {
      diagnostic("Agents", line);
    }
    // A `subagents.types.<t>` no type defines (docs/feat/models-map.md): said, not refused.
    const knownTypes = mergeAgentTypes(BUILTIN_AGENT_TYPES, agentTypes.types).map((t) => t.name);
    for (const line of unknownTypeModelWarnings(config.subagentModels, knownTypes)) {
      diagnostic("Agents", line);
    }
  } else {
    if (config.packages.length > 0) {
      // D11: laptop packages are not shipped to the pod in v1.
      err(
        say.info(
          "config.diagnostic",
          `${config.packages.length} installed package(s) are not loaded in a pod session (the pod uses its own config)`,
        ),
      );
    }
    // The rest of the laptop's setup the pod daemon does not read
    // (docs/feat/pod-laptop-only-notice.md): said once, in fixed words.
    const laptopOnly = podLaptopOnlyNotice(laptopOnlyFlags(config));
    if (laptopOnly !== null) {
      err(say.info("config.diagnostic", laptopOnly));
    }
  }

  // Host the remote-control daemon and run until interrupted.
  if (mode === "daemon") {
    const { flags, bools } = parsed;
    // `--stdio`: run the daemon over stdin/stdout instead of a WebSocket (used
    // inside a pod, driven over the k8s exec channel — F4). stdout IS the RPC
    // channel here, so every log line must go to stderr.
    if (POD_DAEMON_MODES.some((flag) => flag !== "stdio" && bools.has(flag))) {
      // Its data line (the one-shot commands' JSON answer) is DATA: the same
      // sink as every other non-TUI command, so an injected `out` is honoured
      // (a direct `process.stdout.write` escaped it and reached fd 1).
      return runResidentMode(config, parsed, { out, err }, say);
    }
    if (bools.has("stdio")) {
      try {
        // The pod daemon's log (eval Q4, OD1): its own line is the event.
        await startStdioDaemon(
          config,
          (line) => process.stderr.write(say.log("pod.log", line, {}, new Date())),
          { modelProxy: bools.has("model-proxy") },
        );
        return 0;
      } catch (error) {
        process.stderr.write(
          say.log(
            "pod.log",
            "stdio-error",
            { why: error instanceof Error ? error.message : String(error) },
            new Date(),
          ),
        );
        return 1;
      }
    }
    // `daemon --continue|--resume` (docs/feat/remote-access-pair.md OD9): the
    // session to make live is decided BEFORE start, over the laptop view of the
    // store (reads only); only a daemon-owned one is ever taken.
    let reopen: string | undefined;
    const select = launch?.ok === true ? launch.daemon?.select : undefined;
    if (select !== undefined) {
      const root = join(config.configDir, "sessions");
      const key = projectKey(config.cwd);
      const chosen = await resolveDaemonSession(
        select,
        laptopSessionStore(join(root, key)),
        {
          cwd: config.cwd,
          key,
          elsewhere: (uid) => findInOtherProjects(root, key, uid),
          matchElsewhere: (ref) => findRefInOtherProjects(root, key, ref),
        },
        pick ? (choices) => pick(choices, { theme: config.tui?.theme ?? "auto" }) : undefined,
        say,
      );
      for (const line of chosen.lines) {
        err(line);
      }
      if ("exit" in chosen) {
        return chosen.exit;
      }
      reopen = chosen.reopen;
    }
    // The review computer's one-time code (docs/feat/review-pairing-code.md):
    // the flags are HIDDEN, the code comes from a 0600 file only, and every
    // refusal happens BEFORE `startDaemon` — nothing bound, nothing written.
    // `reviewRunner` is late-bound: the daemon's wrong-code closure is passed at
    // start, the runner itself starts once the daemon listens (the lock is held).
    let reviewRunner: ReviewRunner | undefined;
    const review = planReviewStart({
      codeFile: flags.get("pair-code-file"),
      untilFlag: flags.get("pair-until"),
      maxFlag: flags.get("pair-max"),
      storeDir: daemonStoreDir(config),
    });
    if (review.kind === "refuse") {
      err(
        say.error("daemon.start_failed", {
          what: "Couldn't start the daemon",
          why: review.message,
          exit: 1,
        }),
      );
      return 1;
    }
    let token: string | undefined;
    let limits: ServeLimits;
    let a2a: ServeA2AOptions | undefined;
    let mcp: ServeMcpOptions | undefined;
    try {
      limits = parseServeLimits({ flags, bools });
      token = await resolveToken(flags);
      const a2aToken = await resolveA2AToken(flags);
      const a2aAsks = parseA2AAsks(flags.get("a2a-asks"));
      if (a2aToken === undefined) {
        if (flags.has("a2a-asks") || bools.has("a2a-workflows")) {
          throw new Error("--a2a-asks / --a2a-workflows need --a2a-token or --a2a-token-command");
        }
      } else {
        a2a = { token: a2aToken, asks: a2aAsks, workflows: bools.has("a2a-workflows") };
      }
      const mcpToken = await resolveMcpToken(flags);
      const mcpAsks = parseMcpAsks(flags.get("mcp-asks"));
      if (mcpToken === undefined) {
        if (flags.has("mcp-asks")) {
          throw new Error("--mcp-asks needs --mcp-token or --mcp-token-command");
        }
      } else {
        mcp = { token: mcpToken, asks: mcpAsks };
      }
    } catch (error) {
      err(
        say.error("daemon.start_failed", {
          what: "Couldn't start the daemon",
          ...whyOf(error),
          exit: 1,
        }),
      );
      return 1;
    }
    const host = flags.get("host") ?? process.env.TENTACLE_REMOTE_HOST ?? "127.0.0.1";
    const port = Number(flags.get("port") ?? process.env.TENTACLE_REMOTE_PORT ?? "4000");
    const certPath = flags.get("tls-cert");
    const keyPath = flags.get("tls-key");
    const tls =
      certPath && keyPath
        ? { cert: await Bun.file(certPath).text(), key: await Bun.file(keyPath).text() }
        : undefined;
    try {
      const server = await (io.startDaemon ?? startDaemon)(config, {
        ...limits,
        host,
        port,
        // The mobile relay (docs/feat/mobile-relay.md R5a): the flags here, the
        // `relay` section of the config file behind them. `serve` refuses an
        // unusable URL with the reason (before binding).
        relay: {
          ...(flags.get("relay") !== undefined ? { flagUrl: flags.get("relay") } : {}),
          ...(bools.has("no-relay") ? { noRelay: true } : {}),
        },
        ...(token ? { token } : {}),
        ...(a2a ? { a2a } : {}),
        ...(mcp ? { mcp } : {}),
        ...(tls ? { tls } : {}),
        ...(reopen !== undefined ? { reopen } : {}),
        // The daemon's log (eval Q4): `HH:MM:SS <event> k=v`; an audit line is the event (OD1).
        onAudit: (line) => err(say.log("daemon.log", line, {}, new Date())),
        // The review computer's wrong-code budget (docs/feat/review-pairing-code.md):
        // a normal daemon passes nothing, so the handler has no hook at all.
        ...(review.kind === "open"
          ? { onWrongPairingCode: () => reviewRunner?.onWrongCode() }
          : {}),
        onError: (error) =>
          err(say.log("daemon.log", "turn-error", { why: error.message }, new Date())),
        onNotice: (line) => err(say.log("daemon.log", "notice", { text: line }, new Date())),
      });
      // First Ctrl+C (or SIGTERM / SIGHUP): stop, let the session writes land,
      // release the store lock. A second one exits at once. Installed before the
      // listening line, so whoever waits for it can signal at once. A `--pair`
      // window is aborted first (its decline written, its window closed: OD9).
      const pairAbort = new AbortController();
      const shutdown = awaitServeShutdown(process, () => {
        pairAbort.abort();
        return server.stop();
      });
      err(say.log("daemon.log", "listening", { url: server.url }, new Date()));
      if (a2a) {
        const a2aUrl = `${server.url.replace(/^ws/, "http").replace(/\/+$/, "")}/a2a`;
        err(say.log("daemon.log", "a2a", { url: a2aUrl, access: describeA2A(a2a) }, new Date()));
      }
      if (mcp) {
        const httpUrl = hintUrl(server.url.replace(/^ws/, "http").replace(/\/+$/, ""));
        const mcpUrl = `${httpUrl}/mcp`;
        err(say.log("daemon.log", "mcp", { url: mcpUrl, access: describeMcp(mcp) }, new Date()));
        // The one thing to act on: the add command, alone and dim (OD3).
        err(say.command("daemon.log", mcpAddHint(httpUrl)));
      }
      // `serve`'s own config decides its titles; no Ink here, so its log line.
      for (const notice of configNotices(config)) {
        const { event, text } = asLogEvent(notice);
        err(say.log("daemon.log", event, { text }, new Date()));
      }
      // A daemon whose own model is unset fails every turn (docs/fix/connect-model-error-drops-connection.md, (d)).
      const modelNotice = serveModelNotice(config);
      if (modelNotice) {
        err(say.log("daemon.log", "warning", { text: modelNotice }, new Date()));
      }
      // `daemon --pair` (OD9): pair in-process on the LIVE path — this daemon's
      // own record (`requireLive`: never the offline path, whose lock this very
      // daemon holds). The `[y/N]` is on this terminal (no Ink here). The
      // daemon keeps running after any outcome; an `exit`-only net, because the
      // daemon owns its signals (W4).
      if (launch?.ok === true && launch.daemon?.pair === true) {
        void pairCommand({
          configDir: config.configDir,
          projectDir: config.cwd,
          ...(config.relay !== undefined ? { relay: config.relay } : {}),
          qr: terminal.stdout,
          term: () => pairStyleOf(format.json),
          out,
          err,
          say,
          ask: io.ask ?? askStdin,
          requireLive: true,
          signal: pairAbort.signal,
          exitHooks: (cleanup) => {
            const onExit = (): void => cleanup();
            process.once("exit", onExit);
            return () => {
              process.removeListener("exit", onExit);
            };
          },
        }).catch((error: unknown) => {
          err(say.warning("pair.failed", { what: "Couldn't pair", ...whyOf(error) }));
        });
      }
      // The review computer (docs/feat/review-pairing-code.md): one window at a
      // time with the operator's code, re-opened after each acceptance, until the
      // date or N — no human at the computer. A closed/used-up state starts the
      // daemon with NO window (the reviewer's already-paired phone keeps working).
      if (review.kind === "open") {
        reviewRunner = startReviewPairing({
          configDir: config.configDir,
          storeDir: daemonStoreDir(config),
          projectDir: config.cwd,
          code: review.code,
          until: review.until,
          state: review.state,
          signal: pairAbort.signal,
          say,
          err,
          ...(config.relay !== undefined ? { relay: config.relay } : {}),
        });
      } else if (review.kind === "closed") {
        err(
          say.log(
            "daemon.log",
            "review-pairing-closed",
            {
              reason: review.state.closed ?? "used",
              used: `${review.state.accepted.length}/${review.state.max}`,
            },
            new Date(),
          ),
        );
      }
      await shutdown.done;
      shutdown.dispose();
      return 0;
    } catch (error) {
      err(
        say.error("daemon.start_failed", {
          what: "Couldn't start the daemon",
          ...whyOf(error),
          exit: 1,
        }),
      );
      return 1;
    }
  }

  // `run` / `attach` shared setup: the engine (docs/feat/docker-engine-cli.md:
  // `--engine` > TENTACLE_ENGINE > profile > config `engine:` > kubernetes) and
  // its host — kubernetes: cluster auth (kubeconfig current context, or
  // TENTACLE_K8S_SERVER/_TOKEN override); docker: the docker CLI's endpoint
  // precedence; podman: socket discovery — and session resume. Sessions persist
  // as JSON under <configDir>/sessions; the workload is stateless, so resuming
  // seeds its daemon with the saved session (uid + history), same as the TUI.
  // A wrong engine value or an engine-specific flag on the wrong engine is a
  // usage error, before sessions or any engine is touched.
  const selectEngine = (
    m: "run" | "attach",
    flags: Map<string, string>,
    bools: Set<string>,
  ): EngineKind | null => {
    const choice = chooseEngine({
      flag: flags.get("engine"),
      env: process.env.TENTACLE_ENGINE,
      configured: config.engine,
    });
    const problem = choice.ok
      ? engineFlagProblem(choice.kind, {
          namespace: flags.has("namespace"),
          container: flags.has("container"),
          context: flags.has("context"),
          insecureTcp: bools.has("insecure-docker-tcp"),
          noMount: bools.has("no-mount"),
          confirmMount: bools.has("confirm-mount"),
        })
      : choice.error;
    if (!choice.ok || problem) {
      refuse(problem ?? "", USAGE[m]);
      return null;
    }
    return choice.kind;
  };
  const engineHost = (kind: EngineKind, flags: Map<string, string>, bools: Set<string>) => {
    const context = flags.get("context");
    try {
      return buildEngineHost(kind, {
        // OD2: the env step (`TENTACLE_POD_NAMESPACE`) moved INTO
        // `buildEngineHost` (`kubeNamespace`), so a hop's `buildEngineHost(engine, {})`
        // resolves exactly what `run`/`attach` do — one rule, one place.
        ...(kind === "kubernetes" && flags.get("namespace") !== undefined
          ? { namespace: flags.get("namespace") }
          : {}),
        ...(context !== undefined ? { context } : {}),
        allowInsecureTcp: bools.has("insecure-docker-tcp"),
      });
    } catch (error) {
      err(setupFailureLine(kind, error, say));
      return null;
    }
  };
  // Sessions persist as `<uid>.jsonl` logs under <configDir>/sessions/<projectKey(cwd)>/ (store
  // + saver + notice hub, `--resume`/`--continue` resolved pre-mount, only among
  // THIS folder's sessions). `{ exit }` = don't start (reason written). The
  // picker (docs/feat/resume-picker.md) runs only on a terminal, before any
  // runtime or pod starts, so the chosen session seeds it like `--resume <uid>`.
  /**
   * The engine host a hop builds its target on: the ONE builder `run` uses
   * (`buildEngineHost`, no flag overrides — a hop has no `--engine`), with the
   * locators its kept entry records (D5).
   */
  const hopEngineHost = (engine: EngineKind, where?: HopHostWhere): HopEngineHost => {
    // OD3: resolve ONCE here, with its provenance, and pin that namespace into the
    // builder — so the trace the row/miss report and the place that is dialled
    // cannot come from two different reads of a kubeconfig. The choice itself is
    // `hopHostNamespace` (pure, tested): a namespace a PIN already resolved must
    // not be re-resolved, which would answer `explicit` and present OD2's decision
    // as the owner's own namespace (fix round 2, finding 1).
    const namespace = hopHostNamespace(engine, where);
    const built = buildEngineHost(
      engine,
      namespace === undefined ? {} : { namespace: namespace.namespace },
    );
    return {
      host: built.host,
      ...(built.endpoint === undefined ? {} : { endpoint: built.endpoint }),
      locators: keptLocation(engine, built, { context: undefined, insecureTcp: false }),
      ...(namespace === undefined ? {} : { namespace }),
    };
  };

  /**
   * OD1/OD3: a PROPOSAL's k8s namespace, resolved at the turn's end so the owner is
   * asked about the place that will really be dialled (and shown WHY it is that
   * one). An explicit `namespace` on the workload is what the model named; every
   * other fact (`TENTACLE_POD_NAMESPACE`, the context) is the laptop's. A
   * resolution that THROWS is the model's news, not a crash: nothing is asked.
   */
  const pinNamespace = (spec: HopSpec): HopNamespacePin => {
    if (spec.target !== "attach" || spec.workload.engine !== "kubernetes") {
      return { kind: "pinned", spec };
    }
    try {
      const namespace = kubeNamespace(
        spec.workload.namespace === undefined ? {} : { namespace: spec.workload.namespace },
      );
      return {
        kind: "pinned",
        spec: {
          target: "attach",
          workload: { ...spec.workload, namespace: namespace.namespace },
          keep: spec.keep,
        },
        namespace,
      };
    } catch (error) {
      // The REASON only: `hopWakeLine` wraps it in `[move failed: …]` when the
      // line is rendered (`hop-turn.ts`), so the brackets are never doubled.
      return {
        kind: "failed",
        line: error instanceof Error ? error.message : String(error),
      };
    }
  };

  /**
   * D5: what a hop does with the workload it LEAVES (`hop-leave.ts`: the
   * decision is `hopDelete`'s, the delete is `removeVerifiedKept`, and only an
   * entry THIS laptop recorded as a hop's creation is ever touched). Here: the
   * two seams only, because both need the config and the ONE host builder.
   */
  const hopLeave = createHopLeave({
    dir: keptDir(config.configDir),
    locators: (engine) => hopEngineHost(engine).locators,
    hostFor: (entry) => buildEngineHost(entry.engine, hostOptionsFor(entry)).host,
  });

  /**
   * D7(a): does a laptop detached run own this workload (`detached-run-of.ts`)?
   * Asked of the index and this laptop's clock, before anything is dialled: a
   * run's relay and TUIs own its session and lifecycle, so a hop never joins it.
   */
  const hopDetachedRun = (workload: HopWorkload): boolean =>
    detachedRun(workload.name, workload.engine) !== null;

  const openSessions = (
    flags: Map<string, string>,
    bools: Set<string>,
    implicit = false,
    // RA6′: a session the daemon holds. The TUI attaches to it (`--resume`), a
    // pod refuses to be seeded from it (D5) — a pod is never that session's home.
    hosted: "attach" | "refuse" = "refuse",
  ) =>
    openTuiSessions(
      {
        root: join(config.configDir, "sessions"),
        cwd: config.cwd,
        keepSuperseded: config.sessions?.keepSuperseded === true,
      },
      {
        wanted: bools.has("resume") || flags.has("resume") || bools.has("continue"),
        uid: flags.get("resume"),
        latest: bools.has("continue"),
        // Tentacle picked this uid (a kept run's own conversation): its
        // `Resuming <id> · <title>` announcement would only be left on screen
        // after exit (docs/feat/detach-small-fixes.md item 5).
        ...(implicit ? { implicit: true as const } : {}),
      },
      err,
      pick ? (choices) => pick(choices, { theme: config.tui?.theme ?? "auto" }) : undefined,
      // This laptop's config decides titles in every TUI runtime (worker, pod
      // `run`/`attach`): a `titleModel` that does nothing is said once, in the TUI.
      configNotices(config).map(asNotice),
      { hosted, voice: say },
    );
  // `run` and `attach` both end in the same local TUI over the pod runtime. The
  // `permissions` broker MUST be the SAME instance handed to the runtime AND the
  // TUI: the pod daemon streams its `permission_request` to the runtime's
  // `RemoteClient` (which prompts through that broker and answers with
  // `session/resolve_permission`), while the TUI's prompt installs its
  // interactive requester on the broker it is given. Two brokers would silently
  // decouple the two — a second broker's default `allowAll` approves everything
  // and the TUI prompt is never reached. Built with `holdUntilSet`, so a request
  // that arrives before the TUI mounts waits for its prompt instead.
  // `run`: a detached run's TUI (`attach-run.ts`): its `finish` is the quit
  // instead of `dispose`, told whether Ink ran (a TUI that never mounted quit
  // nothing); its `runQuit` and `createSession` go to the TUI.
  // The pod runtime's guard is built before its session notices exist: its report
  // is a box, set when `runEngineTui` has the hub (docs/fix/guard-unavailable-notice.md).
  const podReport: { current?: GuardReport } = {};
  const podGuard = laptopGuard(config, undefined, boxedReport(podReport));
  const runEngineTui = async (
    runtime: Awaited<ReturnType<typeof startEngineRuntime>>,
    permissions: PermissionBroker,
    sessions: TuiSessions,
    run?: Pick<
      Joined,
      "finish" | "runQuit" | "createSession" | "autoAccept" | "wakePending" | "rm"
    >,
    // `run "<prompt>"`: the TUI sends it once, as its first message, raw text.
    initialPrompt?: string,
    // `run --auto-accept`: the TUI's auto-accept state, started ON.
    localAutoAcceptFeed?: AutoAcceptFeed,
    // `run --rm[=true]`: the workload is deleted when the run ends, so `/detach`
    // (which promises to keep it) is REFUSED (docs/feat/tui-detach.md D5).
    removes = false,
  ): Promise<number> => {
    podReport.current = createFailureNotifier(
      (notice) => sessions.notices.notify(notice),
      failureWordsOf(config),
    );
    let inkRan = false;
    // A `/detach` asked for this exit: the teardown RELEASES, and the line says
    // where the session (and the workload) stayed.
    let detachedHere = false;
    const finish = run?.finish;
    const removesWorkload = run?.rm ?? removes;
    // What the open reported, once: told with `autoWake` on or off (buffered until
    // Ink mounts; the count only, never pod text).
    const unflushed = runtime.unflushedExits();
    const awayNotice = unflushedExitsNotice(unflushed);
    if (awayNotice !== null) {
      sessions.notices.notify(infoNotice(awayNotice));
    }
    await runSessionTui(sessions, {
      voice: say,
      start: async (sessionOptions) => {
        try {
          // Setup all succeeded: NOW say `still running · tentacle attach …` (on the
          // main screen, under the alt-screen; it survives a signal exit).
          runtime.announce?.();
          await (io.startTui ?? startTui)(null, {
            model: config.model,
            modelLabel: modelLabel(config),
            // The startup header's first line (docs/feat/tui-mascot.md D5): the
            // release version, not `APP_VERSION` (`+<build id>` is noise here).
            version: APP_RELEASE_VERSION,
            // The palette (`tui.theme`): a LAPTOP-ONLY display setting.
            theme: config.tui?.theme ?? "auto",
            // A chart's glyphs (`tui.chartGlyphs`): LAPTOP-ONLY too — the font is
            // this terminal's.
            chartGlyphs: config.tui?.chartGlyphs ?? "braille",
            // Tokens per second (`tui.tokenRate`): LAPTOP-ONLY display, default `both`.
            tokenRate: config.tui?.tokenRate ?? DEFAULT_TOKEN_RATE,
            // Voice dictation (`voice.*`): a LAPTOP-ONLY input setting. The TUI
            // itself decides whether this terminal can use it at all (F11).
            voice: { ...VOICE_DEFAULTS, ...(config.voice ?? {}) },
            voiceConfigDir: config.configDir,
            cwd: config.cwd,
            contextWindow: config.contextWindow,
            // The status bar's badge: from this laptop's engine host, never the pod.
            ...(runtime.target ? { target: runtime.target } : {}),
            permissions,
            jobs: runtime.jobs,
            autoWakeOnJobExit: config.autoWake,
            subagentsTwoWay: config.subagentsTwoWay,
            // A detached run's TUI: its presence follows `/clear`, its `/quit`
            // closes the session for all (docs/fix/detach-live.md A2/A4).
            createSession: run?.createSession ?? runtime.createSession,
            ...(localAutoAcceptFeed ? { autoAccept: localAutoAcceptFeed } : {}),
            ...(run ? { runQuit: run.runQuit, autoAccept: run.autoAccept } : {}),
            // decision-guard D3: a pod's asks are decided by THIS laptop's
            // requester, so it guards them with the laptop's own guard (built
            // here, never sent to the pod). No audit entry for a pod (R5.1).
            guard: podGuard.guard,
            guardState: podGuard.state,
            // A job's exit its relay handed over, or one the session's open
            // reported no turn has flushed (docs/fix/attach-unflushed-exits.md);
            // ONE boolean (never two wakes). The TUI decides by its `autoWake`.
            // `wakePending` seeds the wake; only the relay's (`wakeHanded`) is
            // retried when it loses the slot — a count-seeded one may be served by
            // another TUI attaching at once (exactly one wake).
            ...(run?.wakePending || unflushed > 0 ? { wakePending: true } : {}),
            ...(run?.wakePending ? { wakeHanded: true } : {}),
            ...(initialPrompt !== undefined ? { initialPrompt } : {}),
            link: runtime.link,
            mcpStatus: runtime.mcpStatus,
            // docs/feat/tui-detach.md D4/D5: leaving a pod/container TUI keeps the
            // workload and the session (today's window close); an `--rm` run is
            // REFUSED, since its exit net would delete what a detach promises to
            // keep. Decided here, where the run's `rm` is known.
            detach: (() => {
              const mode = workloadDetachMode({
                removes: removesWorkload,
                detachedRun: run !== undefined,
              });
              return mode.mode === "refuse"
                ? mode
                : {
                    ...mode,
                    leave: () => {
                      detachedHere = true;
                    },
                  };
            })(),
            // A fact of the runtime this laptop started, never guessed: a
            // spilled result's file lives in the pod (docs/feat/tui-spill-note.md).
            daemonInPod: true,
            ...sessionOptions,
          });
          inkRan = true;
        } catch (error) {
          // The TUI itself failed: the runtime's teardown then prints the one
          // failure line naming the daemon log (docs/feat/run-prompt.md round 4).
          runtime.markFault?.();
          throw error;
        }
      },
      teardown: () =>
        finish
          ? finish(inkRan, detachedHere)
          : detachedHere
            ? // docs/feat/tui-detach.md D4: a `/detach` RELEASES — it never closes
              // the sessions, so the pod's resident keeps the turn and the session.
              runtime.release()
            : runtime.dispose(),
      write: err,
    });
    // docs/feat/tui-detach.md D6: after Ink unmounted, the ONE line saying what
    // kept running and how to come back — the pod form (never the daemon's).
    const target = runtime.target;
    if (detachedHere && target !== undefined) {
      err(say.render(detachedLine({ kind: "workload", ...target })));
    }
    return 0;
  };

  // `run`: run the agent daemon inside a new workload — a Kubernetes pod or a
  // Docker/Podman container (`--engine`) — driven from this local TUI (F4). The
  // image need NOT contain `tentacle` — it is injected over the exec channel at
  // startup (F4.e); it must be a Linux glibc image with `sh` + `head` (musl
  // images cannot run the injected glibc binary). kubernetes: `--namespace`
  // defaults to the kubeconfig context's namespace; a missing namespace fails
  // with a clear error (it is NOT created). `--resume` works because sessions
  // persist on the laptop (the workload is stateless). Without `--rm` the run keeps the
  // workload up on exit (and Ctrl+C) and prints how to re-attach. ONE runtime
  // for every engine (`startEngineRuntime`); no in-process fallback.
  if (mode === "run") {
    const { flags: runFlags, bools: runBools, positional: runPos } = parsed;
    const engine = selectEngine("run", runFlags, runBools);
    if (engine === null) {
      return EXIT.usage;
    }
    const noun = engineNoun(engine);
    // feat/run-network: the container's network, resolved ONCE (flag >
    // TENTACLE_NETWORK > profile/config > the engine's own default), then
    // validated and gated BEFORE sessions, the host, a run dir or a create.
    // A malformed value is a usage error (the shape rule is the config's, so
    // the loader and this flag cannot disagree); a network with kubernetes is a
    // hard error whatever its source (D1) — a pod's network is the cluster's.
    const network = chooseNetwork({
      flag: runFlags.get("network"),
      env: process.env.TENTACLE_NETWORK,
      configured: config.network,
    });
    if (network !== undefined) {
      const networkProblem = networkValueProblem(network);
      if (networkProblem !== null) {
        return refuse(networkProblem, USAGE.run);
      }
      if (networkOnKubernetes(engine, network)) {
        err(
          say.error("usage.network_kubernetes", {
            what: "--network is for --engine docker or podman (a pod's network is the cluster's)",
            why: 'drop it (--network, TENTACLE_NETWORK or "network" in the config), or add --engine docker|podman',
            exit: EXIT.usage,
          }),
        );
        return EXIT.usage;
      }
    }
    const rm = resolveRm({
      bare: runBools.has("rm"),
      value: runFlags.get("rm"),
      configured: config.rm,
    });
    if (!rm.ok) {
      return refuse(rm.error, USAGE.run);
    }
    // `run --detach --prompt` (docs/feat/detached-relay.md): no TUI, its session
    // in a relay. Refused here, before anything exists; `-` is stdin, read once.
    // The positional is the FIRST PROMPT (docs/feat/run-prompt.md); the workload's
    // name is `--name`. The TUI sends the prompt at once; a detached run takes it
    // as its turn. `--prompt -` (stdin) is `--detach`-only.
    const detach = runBools.has("detach");
    const chosen = resolveRunPrompt({
      positional: runPos[0],
      promptFlag: runFlags.get("prompt"),
      detach,
    });
    if (!chosen.ok) {
      return refuse(chosen.error, USAGE.run);
    }
    if (chosen.stdin && !io.readStdin && terminal.stdin) {
      return refuse("--prompt -: stdin is a terminal", USAGE.run);
    }
    const prompt = chosen.stdin
      ? await (io.readStdin ?? (() => Bun.stdin.text()))()
      : chosen.prompt;
    const detachProblem = detachFlagProblem({
      detach,
      prompt,
      resume: runBools.has("resume") || runFlags.has("resume") || runBools.has("continue"),
    });
    if (detachProblem) {
      return refuse(detachProblem, USAGE.run);
    }
    const image = runFlags.get("image") ?? process.env.TENTACLE_POD_IMAGE;
    const binDir = runFlags.get("bin-dir") ?? process.env.TENTACLE_POD_BIN_DIR;
    if (!image) {
      err(
        say.error("usage.image_missing", {
          what: "--image <ref> is required",
          why: "any Linux glibc image with sh+head; tentacle is injected",
          usage: USAGE.run,
          exit: EXIT.usage,
        }),
      );
      return EXIT.usage;
    }
    const name = runFlags.get("name");
    const sessions = await openSessions(runFlags, runBools);
    if ("exit" in sessions) {
      return sessions.exit;
    }
    const built = engineHost(engine, runFlags, runBools);
    if (built === null) {
      return 1;
    }
    const context = runFlags.get("context");
    // docker/podman (slice D, docs/feat/docker-workspace-mount.md): plan the cwd
    // mount and gate a dangerous source HERE — before anything is created and
    // before Ink owns the terminal (the y/N prompt is a plain line).
    const wsPlan: WorkspacePlan =
      engine === "kubernetes"
        ? { kind: "none" } // a pod never mounts a laptop folder
        : planWorkspace(
            laptopWorkspaceInput({
              kind: engine,
              endpoint: built.endpoint,
              noMount: runBools.has("no-mount"),
              cwd: config.cwd,
              configDir: config.configDir,
              binDir: binDir ?? "/usr/local/bin",
              // Every key file: the main one AND each `models` entry's (models-map).
              // `process.platform` decides the vocabulary (W8): a `~/.ssh` mask, a
              // `C:\…` path and a case-folded comparison on Windows.
              hide: hideList(config.mount, keyCommandsOf(config), process.platform),
              keyFileUnknown: keyFileUnknownOwners(config, process.platform),
              platform: process.platform,
            }),
          );
    if (wsPlan.kind === "refuse") {
      err(say.error("run.mount_refused", { ...splitWhat(wsPlan.message), exit: 1 }));
      return 1;
    }
    if (wsPlan.kind === "none" && wsPlan.warning) {
      err(say.warning("run.mount", { what: wsPlan.warning }));
    }
    if (wsPlan.kind === "mount") {
      for (const warning of wsPlan.warnings ?? []) {
        // Pattern text comes from a project file: sanitised like any untrusted text.
        err(say.warning("run.mount", { what: untrustedText(warning) }));
      }
    }
    const ask = io.ask ?? (canAsk ? askStdin : undefined);
    const gate = mountGate(wsPlan, {
      interactive: ask !== undefined,
      confirmed: runBools.has("confirm-mount"),
    });
    if (gate.action === "refuse") {
      err(say.error("run.mount_refused", { ...splitWhat(gate.message), exit: 1 }));
      return 1;
    }
    if (gate.action === "ask" && !(ask && isYes(await ask(gate.prompt)))) {
      // O6: no terminal to ask on stays a failure (1); an asked «no» is a decline (130).
      const exit = ask === undefined ? EXIT.failed : EXIT.interrupted;
      err(say.error("run.not_confirmed", { what: `Not confirmed · no ${noun} was created`, exit }));
      return exit;
    }
    if (gate.action === "proceed") {
      for (const warning of gate.warnings ?? []) {
        err(say.warning("run.mount", { what: warning }));
      }
    }
    // Slice E: a kept workload carries its metadata and goes in the laptop
    // index (`tentacle ps`) at the location it was really created on. So does a
    // detached run, with or without `--rm`: `ps`, `rm` and `attach` reach it while
    // it lives, and with `--rm` its relay removes it, under those labels.
    const created = new Date().toISOString();
    const listed = !rm.rm || detach;
    const keptMeta = listed ? keptMetadata({ engine, model: config.model, created }) : undefined;
    const insecureTcp = runBools.has("insecure-docker-tcp");
    const keptEntryFor = (keptName: string): KeptEntry => ({
      schemaVersion: KEPT_SCHEMA_VERSION,
      name: keptName,
      engine,
      ...keptLocation(engine, built, { context, insecureTcp }),
      ...(binDir ? { binDir } : {}),
      ...(wsPlan.kind === "mount" ? { mount: wsPlan.mount.target } : {}),
      // The launch folder, every engine: where `attach` files the session when nothing is mounted.
      cwd: config.cwd,
      model: config.model,
      ...(config.profile !== undefined ? { profile: config.profile } : {}),
      created,
    });
    // Names whose index entry exists: only those have a run dir for the log (a
    // setup that failed before the record must not leave a run dir behind).
    const recordedNames = new Set<string>();
    const recordKeptEntry = (keptName: string): (() => void) => {
      const file = recordKept(keptDir(config.configDir), keptEntryFor(keptName));
      recordedNames.add(keptName);
      return () => forgetKept(file);
    };
    const workloadDeps = {
      host: built.host,
      image,
      ...(binDir ? { binDir } : {}),
      ...(name ? { name } : {}),
      ...(wsPlan.kind === "mount" ? { workspace: wsPlan.mount } : {}),
      ...(network !== undefined ? { network } : {}),
      ...(listed
        ? {
            resumeHint: (name: string) =>
              attachCommand(engine, name, {
                namespace: built.namespace,
                context,
                insecureTcp,
                binDir,
              }),
          }
        : {}),
      ...(keptMeta ? { labels: keptMeta.labels, annotations: keptMeta.annotations } : {}),
      log: err,
      logTerm: errTerm,
      info,
      voice: say,
      // The pod daemon's stderr never reaches the terminal: a file in the run's
      // state dir (a recorded run has one), else under <configDir>/logs/<name>/.
      daemonLogPath: (workload: string) =>
        listed && recordedNames.has(workload)
          ? join(runDirFor(config.configDir, keptEntryFor(workload)), "daemon.log")
          : join(config.configDir, "logs", workload, "daemon.log"),
    };
    // The relay redials from the kept entry, so a detached run needs one: a
    // failed write, only a warning for `run`, stops it here.
    if (detach && prompt !== undefined) {
      const sessionId = crypto.randomUUID();
      let recorded = null as KeptEntry | null;
      let workload: Awaited<ReturnType<typeof provisionWorkload>>;
      try {
        workload = await (io.provisionWorkload ?? provisionWorkload)(config, {
          ...workloadDeps,
          ...(rm.rm ? { removedAtEnd: true } : {}),
          recordKept: (keptName) => {
            const undo = recordKeptEntry(keptName);
            recorded = keptEntryFor(keptName);
            return undo;
          },
        });
      } catch (error) {
        err(failedLine(noun, error, undefined, say));
        return 1;
      }
      if (recorded === null) {
        err(
          say.error("run.not_recorded", {
            what: "Couldn't start the detached run",
            why: "it needs its kept index entry; nothing started",
            exit: 1,
          }),
        );
        return 1;
      }
      const launched = await launchRelay(
        runDirFor(config.configDir, recorded),
        {
          schemaVersion: RUN_STATE_VERSION,
          mode: "start",
          stem: runStem(recorded),
          sessionId,
          prompt,
          autoAccept: runBools.has("auto-accept") || runFlags.get("auto-accept") === "true",
          rm: rm.rm,
          cwd: config.cwd,
          ...(profileFlag !== undefined ? { profile: profileFlag } : {}),
        },
        {
          write: err,
          noun,
          voice: say,
          name: workload.name,
          attachHint: workloadDeps.resumeHint?.(workload.name) ?? "",
          ...(io.spawnRelay ? { spawnRelay: io.spawnRelay } : {}),
        },
      );
      // D1 (docs/fix/cli-output-streams.md): the workload's NAME is the data of
      // a launched run — on stdout only when it is not a terminal
      // (`name=$(tentacle run --detach …)`); a terminal has the `still running` line.
      if (launched === 0 && !outTty) {
        out(`${workload.name}\n`);
      }
      return launched;
    }
    // ONE broker shared by the engine runtime and the TUI (see `runEngineTui`).
    const permissions = new PermissionBroker(undefined, { holdUntilSet: true });
    let runtime: Awaited<ReturnType<typeof startEngineRuntime>>;
    try {
      runtime = await (io.startEngineRuntime ?? startEngineRuntime)(config, {
        ...workloadDeps,
        ...(keptMeta
          ? {
              recordKept: (keptName: string) => {
                const undo = recordKeptEntry(keptName);
                // The run's latest saved session goes in the entry (laptop-written):
                // a plain `attach` reopens it (docs/fix/attach-plain-resume.md).
                trackKeptSession(
                  sessions.saver,
                  keptDir(config.configDir),
                  keptEntryFor(keptName),
                  (message) => sessions.notices.notify(keptSessionNotice(message)),
                );
                return undo;
              },
            }
          : {}),
        permissions,
        saver: sessions.saver,
        resume: sessions.resume,
        notify: (notice) => sessions.notices.notify(notice),
      });
    } catch (error) {
      err(failedLine(noun, error, undefined, say));
      return 1;
    }
    // `--auto-accept[=true]` without `--detach`: the TUI's own auto-accept, ON
    // from the start (Shift+Tab turns it off); `=false` changes nothing.
    const autoAcceptOn = runBools.has("auto-accept") || runFlags.get("auto-accept") === "true";
    return await runEngineTui(
      runtime,
      permissions,
      sessions,
      undefined,
      prompt,
      autoAcceptOn ? localAutoAccept("on") : undefined,
      // D5: the run's `--rm` decides whether `/detach` is offered at all.
      rm.rm,
    );
  }

  /**
   * The detached run named `name`, if any: `detached-run-of.ts`'s (H6 moved it
   * out of this closure, review M8 — a hop's D7(a) asks the SAME question), over
   * this process's config dir and clock.
   */
  const detachedRun = (name: string, engine: EngineKind | undefined, at?: () => string | null) =>
    detachedRunOf(
      { configDir: config.configDir, dir: keptDir(config.configDir), procOf: laptopProc },
      name,
      engine,
      at,
    );
  /** Why `attach` stops on a detached run (`planAttach`'s refusals). */
  const attachRefusal = (
    name: string,
    plan: AttachPlan,
    run: NonNullable<ReturnType<typeof detachedRun>>,
    noun: string,
  ): string => {
    const shown = untrustedText(name);
    if (plan.kind === "refuse" && plan.why === "tty") {
      return `${shown}: attaching to a detached run needs a terminal (its quit ends the run)`;
    }
    // A live relay owns the session, and no hand-over can happen.
    return relayBlockingMessage(name, { pid: run.holder?.pid ?? 0, owner: run.owner, noun });
  };

  // `attach`: attach the local TUI to an EXISTING pod or container (F4, the
  // `run` flow minus the lifecycle): it is user-owned, so nothing is created —
  // and NOTHING is deleted on exit (closing the TUI detaches; it stays up for
  // reuse). The agent binary is injected only when it lacks a working one (a
  // preflight `--version` probe skips the transfer on re-attach); the same
  // image constraints as `run` apply to the injected binary. See
  // `attachEngineRuntime` and `docs/feat/pod-exec-attach.md`.
  if (mode === "attach") {
    const { flags: attachFlags, bools: attachBools, positional: attachPos } = parsed;
    // Slice A (docs/eval/session-verbs.md D1): ONE verb -- `attach` puts this
    // terminal on a live session wherever it lives. The router only decides
    // WHERE; every target opens through the path it already had.
    const arg = attachPos[0] ?? "";
    // Routed ONCE, before `loadConfig` (only a WORKLOAD reaches this body): the
    // daemon targets were already opened or refused there, never re-dialled.
    const routed = attachRouted ?? (await routeAttachTarget(arg, attachFlags, attachBools));
    if (routed.kind === "error") {
      return refuse(
        routed.message,
        routed.code === EXIT.usage ? USAGE.attach : undefined,
        "attach.refused",
        routed.code,
      );
    }
    if (routed.kind === "url") {
      return openDaemonUrl(routed.url, attachFlags, attachBools, routed.id);
    }
    if (routed.kind === "computer") {
      return openDaemonComputer(routed.name, attachFlags, attachBools, routed.id);
    }
    // A workload (a kept name, a session's place, a user's own pod): the
    // existing attach body below. A `<engine>:<name>` qualifier is a user's own
    // engine choice, so it becomes the same explicit flag `--engine` is.
    if (arg.includes(":") && routed.engine !== undefined && !attachFlags.has("engine")) {
      attachFlags.set("engine", routed.engine);
      attachBools.delete("kubernetes");
    }
    if (routed.id !== undefined && !attachFlags.has("resume")) {
      attachFlags.set("resume", routed.id);
    }
    const name = routed.name;
    // Slice E: with no engine/location flag, a KEPT workload's engine and
    // location come from the laptop index (never from a label). It only picks
    // the host: the attach stays user-owned (no create, no delete). Explicit
    // flags win, so a user's own pod/container still attaches as before; a
    // detached run is reached through them only at the place they name.
    const explicit = ["engine", "namespace", "context", "container"].some((f) =>
      attachFlags.has(f),
    );
    const asked = explicit ? selectEngine("attach", attachFlags, attachBools) : undefined;
    if (asked === null) {
      return EXIT.usage;
    }
    let askedBuilt: ReturnType<typeof engineHost> | undefined;
    const askedHost = (kind: EngineKind): ReturnType<typeof engineHost> => {
      if (askedBuilt === undefined) {
        askedBuilt = engineHost(kind, attachFlags, attachBools);
      }
      return askedBuilt;
    };
    /** Where the flags point (nothing is dialled); `null`: they do not resolve, said once. */
    const askedWhere = (
      kind: EngineKind,
    ): Pick<KeptEntry, "engine" | "endpoint" | "context" | "server" | "namespace"> | null => {
      const built = askedHost(kind);
      return (
        built && {
          engine: kind,
          ...keptLocation(kind, built, {
            context: attachFlags.get("context"),
            insecureTcp: attachBools.has("insecure-docker-tcp"),
          }),
        }
      );
    };
    const askedAt = (kind: EngineKind): string | null => {
      const at = askedWhere(kind);
      return at === null ? null : locationKey(at);
    };
    /**
     * Owner A (docs/fix/detach-live.md round 10): a kept workload's attach talks
     * to the run's model, shown in the status bar, unless this command named
     * one. `false`: the run's profile no longer loads (said).
     */
    let runModelOf: string | null = null;
    const useRunModel = async (entry: KeptEntry): Promise<boolean> => {
      if (runModelOf === entry.created) {
        return true;
      }
      runModelOf = entry.created;
      const plan = runModelPlan(entry, config, {
        profile: profileFlag !== undefined || Boolean(process.env.TENTACLE_PROFILE),
        model: modelFlag !== undefined || Boolean(process.env.TENTACLE_MODEL),
      });
      // The run's recorded id replaces an unknown one; with none, one line (S3-A).
      const knowsModel = (): boolean => {
        if (config.mainProvider === undefined) {
          return true;
        }
        refuse(unknownModelLine(config), undefined, "model.unknown", EXIT.failed);
        return false;
      };
      if (plan.kind === "as-is") {
        return knowsModel();
      }
      try {
        const loaded =
          plan.profile === config.profile
            ? config
            : await loadConfig({
                cwd: config.cwd,
                scaffold: false,
                resolveModel: listModels,
                ...(plan.profile !== undefined ? { profile: plan.profile } : {}),
              });
        config = withRunModel(loaded, plan.model);
        return knowsModel();
      } catch (error) {
        err(
          say.error("config.profile_failed", {
            what: `Couldn't load profile ${untrustedText(plan.profile ?? "(none)")} of ${untrustedText(name)}`,
            why: `${error instanceof Error ? error.message : String(error)} · pass --profile to choose one`,
            exit: 1,
          }),
        );
        return false;
      }
    };
    /**
     * attach-any-folder (docs/fix/attach-any-folder.md): the attach behaves as
     * if launched from the workload's own folder, which only this laptop
     * recorded (`owner.json`, the kept index entry's `mount`) — never a label.
     * Everything derived from the cwd (project config, the sessions filing)
     * is re-derived from it. The folder need not exist any more. `false`: the
     * project config there does not load (said).
     */
    const moveTo = async (folder: string | undefined): Promise<boolean> => {
      if (folder === undefined || folder === config.cwd) {
        return true;
      }
      // The folder need not exist any more (attach-plain-resume round 3): it only
      // keys the laptop session store (`sessions/<projectKey(path)>/`), so the
      // session is filed under the ORIGINAL path string. Never a refusal.
      try {
        config = await loadConfig({
          cwd: folder,
          scaffold: false,
          resolveModel: listModels,
          ...(config.profile !== undefined ? { profile: config.profile } : {}),
          ...(modelFlag !== undefined ? { model: modelFlag } : {}),
        });
      } catch (error) {
        err(
          say.error("config.load_failed", {
            what: "Couldn't load the config",
            ...whyOf(error),
            exit: 1,
          }),
        );
        return false;
      }
      // The reload dropped the run's model: let `useRunModel` apply it again.
      runModelOf = null;
      return true;
    };
    const lookup = explicit ? undefined : resolveKeptAttach(name, keptDir(config.configDir));
    for (const problem of lookup?.problems ?? []) {
      err(`kept index: ${untrustedText(problem)} — left untouched\n`);
    }
    if (lookup?.resolved.kind === "ambiguous") {
      return refuse(
        ambiguousMessage(
          name,
          lookup.resolved.candidates.map((c) => c.entry),
          readKubeconfig(),
        ),
        USAGE.attach,
        "attach.ambiguous",
      );
    }
    // A detached run (docs/feat/detached-handover.md): `attach` opens ITS
    // session as one more client, a stale owner, an ended run and a join alike;
    // its quit ends the run when it is the last client. With no `owner.json`
    // (a user's own pod, Q4) it is today's attach. Nothing is dialled first.
    for (let attempt = 0; ; attempt++) {
      const run = detachedRun(name, asked, asked ? () => askedAt(asked) : undefined);
      if (run === null) {
        break;
      }
      if (run.elsewhere) {
        // R1: NOT S2's text. `kill` would stop the run and, on an `--rm` run,
        // remove a workload in ANOTHER place than the flags name. The run is
        // elsewhere by definition here, so `askedWhere` is not null.
        const at = askedWhere(run.entry.engine);
        const kube = readKubeconfig();
        const places = {
          run: placeText(run.entry, kube),
          asked: at === null ? null : placeText(at, kube),
        };
        const pid = run.holder?.pid ?? 0;
        refuse(
          elsewhereMessage(name, { pid, owner: run.owner }, places),
          undefined,
          "attach.elsewhere",
          EXIT.failed,
        );
        return 1;
      }
      // docs/feat/session-short-id.md: a session-id PREFIX is expanded HERE, at
      // the edge, over the run folder's store plus the record's own session id —
      // before `planAttach` compares it with that id, where a prefix reads as
      // another session and the attach silently goes plain.
      const resumeRef = attachFlags.get("resume");
      if (run.owner.kind === "owner" && resumeRef !== undefined && !isFullSessionId(resumeRef)) {
        const expanded = await expandRefInProject(
          join(config.configDir, "sessions"),
          run.owner.owner.cwd ?? config.cwd,
          resumeRef,
          [run.owner.owner.sessionId],
        );
        if (expanded?.kind === "ambiguous") {
          err(`${expanded.text}\n`);
          return 1;
        }
        if (expanded?.kind === "one") {
          attachFlags.set("resume", expanded.id);
        }
      }
      const plan = planAttach({
        owner: run.owner,
        relayAlive: run.holder !== null,
        entryCreated: run.entry.created,
        ...(attachFlags.has("resume") ? { resumeUid: attachFlags.get("resume") } : {}),
        tty: terminal.stdin && terminal.stdout,
      });
      const runNoun = engineNoun(run.entry.engine);
      if (plan.kind === "refuse") {
        refuse(attachRefusal(name, plan, run, runNoun), undefined, "attach.refused", EXIT.failed);
        return 1;
      }
      if (plan.kind === "run" && !(await moveTo(plan.cwd))) {
        return 1;
      }
      if (!(await useRunModel(run.entry))) {
        return 1;
      }
      if (plan.kind === "plain") {
        break;
      }
      if (run.owner.kind !== "owner") {
        break; // `planAttach` gives `run` only on a record
      }
      const joined = await joinRun({
        name,
        noun: runNoun,
        entry: run.entry,
        keptFile: join(keptDir(config.configDir), keptFileName(run.entry)),
        dir: run.dir,
        plan,
        owner: run.owner.owner,
        cwd: config.cwd,
        write: err,
        info,
        voice: say,
        procOf: laptopProc,
        openSessions: () =>
          openTuiSessions(
            {
              root: join(config.configDir, "sessions"),
              cwd: config.cwd,
              keepSuperseded: config.sessions?.keepSuperseded === true,
            },
            { wanted: true, uid: plan.sessionId, live: true },
            err,
            undefined,
            configNotices(config).map(asNotice),
            { voice: say },
          ),
        readRecord: () =>
          readSessionRecord(
            { root: join(config.configDir, "sessions"), cwd: config.cwd },
            plan.sessionId,
          ),
        host: () => {
          try {
            return buildEngineHost(run.entry.engine, hostOptionsFor(run.entry)).host;
          } catch (error) {
            err(setupFailureLine(run.entry.engine, error, say));
            return null;
          }
        },
        attach: (host, sessions, permissions) => {
          const container = attachFlags.get("container");
          const binDir =
            attachFlags.get("bin-dir") ?? process.env.TENTACLE_POD_BIN_DIR ?? run.entry.binDir;
          return (io.attachEngineRuntime ?? attachEngineRuntime)(config, {
            host,
            name,
            ...(container ? { container } : {}),
            ...(binDir ? { binDir } : {}),
            permissions,
            saver: sessions.saver,
            resume: sessions.resume,
            sessionId: plan.sessionId,
            shared: true,
            log: err,
            logTerm: errTerm,
            info,
            voice: say,
            daemonLogPath: () => join(run.dir, "daemon.log"),
            notify: (notice) => sessions.notices.notify(notice),
          });
        },
        armNet: (host, othersAlive, saved, onKept) =>
          armSharedExitNet(host, name, othersAlive, saved, onKept),
        // No hand-over can happen (no socket, skew, another session): S2's refusal.
        relayRefusal: () => attachRefusal(name, { kind: "refuse", why: "relay" }, run, runNoun),
      });
      if (joined.kind === "exit") {
        return joined.code;
      }
      if (joined.kind === "closing") {
        if (attempt === 0) {
          continue; // planned again, once: an `--rm` run now meets the ordinary "gone"
        }
        refuse(
          `${untrustedText(name)}: the run is still closing; retry in a moment`,
          undefined,
          "attach.closing",
          EXIT.failed,
        );
        return 1;
      }
      // The session's `history` activity draws an attached screen, not the record.
      const sessions = joined.attached ? { ...joined.sessions, resume: null } : joined.sessions;
      return await runEngineTui(joined.runtime, joined.permissions, sessions, joined);
    }
    const keptEntry = lookup?.resolved.kind === "one" ? lookup.resolved.match.entry : undefined;
    // A plain kept container (no owner record): the folder its index entry
    // mounts, else the folder `run` was launched from (every engine records it).
    // None (an older entry, or explicit flags, which skip the index): the
    // launch folder, as before.
    if (keptEntry && !(await moveTo(keptEntry.mount ?? keptEntry.cwd))) {
      return 1;
    }
    if (keptEntry && !(await useRunModel(keptEntry))) {
      return 1;
    }
    const engine = keptEntry
      ? keptEntry.engine
      : (asked ?? selectEngine("attach", attachFlags, attachBools));
    if (engine === null) {
      return EXIT.usage;
    }
    const noun = engineNoun(engine);
    const container = attachFlags.get("container");
    const binDir =
      attachFlags.get("bin-dir") ?? process.env.TENTACLE_POD_BIN_DIR ?? keptEntry?.binDir;
    // docs/fix/attach-plain-resume.md: the conversation its run last saved
    // (the kept entry's `sessionId`, written by this laptop) is reopened from the
    // laptop record, unless `--resume`/`--continue` chose. The user did not ask for
    // THAT uid, so a record that is gone, unreadable or of another folder is a
    // fresh session and one note — never `openSessions`' fatal.
    const reopenUid = plainResumeUid(keptEntry, {
      resume: attachBools.has("resume") || attachFlags.has("resume"),
      continue: attachBools.has("continue"),
    });
    let reopenNote: Notice | undefined;
    let reopen: string | undefined;
    if (reopenUid !== undefined) {
      try {
        const found = await readSessionRecord(
          { root: join(config.configDir, "sessions"), cwd: config.cwd },
          reopenUid,
        );
        reopen = found === null ? undefined : reopenUid;
        if (found === null) {
          reopenNote = infoNotice(
            `The conversation of this container (session ${reopenUid.slice(0, 8)}) is not among the saved sessions of ${untrustedText(config.cwd)}: starting a new one.`,
          );
        }
      } catch (error) {
        reopenNote = warning(
          "Couldn't read the conversation of this container",
          `session ${reopenUid.slice(0, 8)} · ${untrustedText(error instanceof Error ? error.message : String(error))} · starting a new one`,
        );
      }
    }
    const sessions = await openSessions(
      reopen === undefined ? attachFlags : new Map([...attachFlags, ["resume", reopen]]),
      attachBools,
      // Re-opened because the run has it, not because the person named it.
      reopen !== undefined,
    );
    if ("exit" in sessions) {
      return sessions.exit;
    }
    if (reopenNote !== undefined) {
      sessions.notices.notify(reopenNote);
    }
    if (keptEntry) {
      // An attach is a session too (`/clear`, `/resume`): the entry follows the latest.
      trackKeptSession(sessions.saver, keptDir(config.configDir), keptEntry, (message) =>
        sessions.notices.notify(keptSessionNotice(message)),
      );
    }
    let built: ReturnType<typeof engineHost>;
    if (keptEntry) {
      try {
        built = buildEngineHost(engine, hostOptionsFor(keptEntry));
      } catch (error) {
        err(setupFailureLine(engine, error, say));
        built = null;
      }
    } else {
      built = askedHost(engine);
    }
    if (built === null) {
      return 1;
    }
    // ONE broker shared by the engine runtime and the TUI (see `runEngineTui`).
    const permissions = new PermissionBroker(undefined, { holdUntilSet: true });
    let runtime: Awaited<ReturnType<typeof attachEngineRuntime>>;
    try {
      runtime = await (io.attachPlainRuntime ?? attachEngineRuntime)(config, {
        host: built.host,
        name,
        ...(container ? { container } : {}),
        ...(binDir ? { binDir } : {}),
        permissions,
        saver: sessions.saver,
        resume: sessions.resume,
        log: err,
        logTerm: errTerm,
        info,
        voice: say,
        daemonLogPath: (workload: string) =>
          keptEntry
            ? join(runDirFor(config.configDir, keptEntry), "daemon.log")
            : join(config.configDir, "logs", workload, "daemon.log"),
        notify: (notice) => sessions.notices.notify(notice),
      });
    } catch (error) {
      // A name that is neither in `ps` nor on the engine: one plain line.
      err(
        !keptEntry && error instanceof WorkloadNotFoundError
          ? notListedLine(name, error, say)
          : failedLine(noun, error, undefined, say),
      );
      return 1;
    }
    // A session still live on the daemon is attached now, not at the first prompt:
    // its report says what it keeps (the settings notice), and its `history`
    // activity draws the screen. Not there, or any failure: lazy, from the record;
    // the first send reports a link that is really down. The attach is bounded
    // (ATTACH_TIMEOUT_MS): that failure is told, buffered until Ink mounts
    // (docs/feat/session-settings-apply.md S3).
    const live =
      sessions.resume !== null &&
      (await runtime.attachTo(sessions.resume.id, sessions.resume).catch((error: unknown) => {
        const notice = attachFailureNotice(error);
        if (notice !== null) {
          sessions.notices.notify(warning(notice));
        }
        return false;
      }));
    return await runEngineTui(
      runtime,
      permissions,
      live ? { ...sessions, resume: null } : sessions,
    );
  }

  // Plain line-based REPL (scripting / no-TTY fallback). No interactive
  // permission prompt here, so the broker stays headless (approves all).
  if (mode === "plain") {
    // Ink is not mounted here: an ignored hook failure goes to stderr. The
    // REPL is a saved session too (docs/feat/oneshot-session-log.md); closed
    // with no prompt it writes no file. No MCP, as before.
    const plainUsage = new RunUsage();
    const plain = await createOneshotSession({
      config,
      err,
      usage: plainUsage,
    });
    try {
      return await startTerminal(plain);
    } finally {
      const notSaved = await plain.finish();
      if (plain.opened) {
        err(say.command("resume.way_back", `tentacle --resume ${plain.uid}`));
      }
      for (const line of notSaved) {
        err(line);
      }
    }
  }

  // Rich interactive TUI. `--resume [uid]` also enters it (resuming a session).
  const { flags: topFlags, bools: topBools } = parsed;
  if (mode === "tui" || (mode === "empty" && terminal.stdin)) {
    // RA6′ D1: a session the daemon holds is ATTACHED to here (starts the
    // daemon if needed), never refused as `run`/`attach` do (D5).
    const sessions = await openSessions(topFlags, topBools, false, "attach");
    if ("exit" in sessions) {
      return sessions.exit;
    }
    const { saver, resume: resumeRecord } = sessions;

    // RPC path: hold a daemon's request until the TUI's prompt is mounted.
    const permissions = new PermissionBroker(undefined, { holdUntilSet: true });
    // `/move` (docs/feat/session-hop.md H4): the worker TUI is the ONE
    // hop-capable origin in v1 (D8). The facade's `status` sink is fixed at
    // build time; the feed's per-run listener set is not. One mutable
    // indirection, set right below. The factory's deps are hoisted above the
    // runtime start because a hosted `--resume` (RA6′) builds its daemon
    // runtime through the SAME factory, BEFORE any facade exists.
    let hopStatus: (line: string | null) => void = () => {};
    // docs/feat/tui-detach.md D6: the ONE fact the exit line needs beyond the
    // place — whether the daemon this TUI handed the session to runs a relay.
    // A detach that STARTS the daemon says so itself (`relay: false`, D2); one
    // that reuses a running daemon is governed by this project's relay rule
    // (owner Q3), so the config's answer is that daemon's.
    let daemonRelays = relayChoice({ config: config.relay }).kind === "on";
    // `/detach` asked for the exit: the bare way-back command is replaced by the
    // richer line.
    let detachedHere = false;
    // The uid a typed `/quit` asked to END (docs/feat/session-verbs.md D3), and
    // the close in flight, awaited before the transport goes.
    let quitEndedId: string | null = null;
    let quitClosing: Promise<boolean> | null = null;
    // ONE notifier for this TUI's guard: the laptop's own checks, a worker's
    // (posted as fixed fields, never text) and a hopped worker's all say a given
    // failure once (docs/fix/guard-unavailable-notice.md).
    const guardReport = createFailureNotifier(
      (notice) => sessions.notices.notify(notice),
      failureWordsOf(config),
    );
    const hopDeps: Omit<HopTargetDeps, "shared"> = {
      config,
      guardReport,
      // D6: the engine's lines go to the hop's sinks — never a raw write
      // while Ink owns the terminal (AGENTS §7, P8).
      status: (line) => hopStatus(line),
      notify: (notice) => sessions.notices.notify(notice),
      // OD1/OD2: the namespace the build dials is the one the owner SAW — a
      // typed `/move`'s build resolves it once here, a proposal's at its
      // turn's end (`pinNamespace`) — never a fresh read at build time.
      host: (engine, where) => hopEngineHost(engine, where),
      platform: process.platform,
      defaultImage: () => process.env.TENTACLE_POD_IMAGE,
      // D7(a): a workload a laptop detached run owns is not a hop's to join.
      detachedRun: (workload) => hopDetachedRun(workload),
      // RA4: a hop to the daemon starts one when none runs for this folder
      // (owner Q2: detached, it keeps running). The approval is already given:
      // a typed `/remote-control` IS the consent, and a model-proposed hop asked
      // on the single broker with the same fact in its detail.
      ensureDaemon: async (input) => {
        const started = await ensureDaemon(input);
        // A start we asked for decides the relay ourselves (D2/D3): the default
        // is ON, so only a `relay: false` detach turns it off.
        if (started.kind === "started") {
          daemonRelays = input.relay !== false;
        }
        return started;
      },
    };
    // The agent runs in a worker thread, off the render thread, so tool
    // execution never janks the UI (MCP tools and live background-job exits work
    // over the RPC boundary too). There is no in-process path and no fallback
    // (AGENTS §7 "TUI always over RPC — one session path"): a worker that cannot
    // start is an error said here, pre-mount, and an exit 1.
    let runtime: LocalRuntime;
    let startup: HopTargetView;
    // A pre-mount phase on the way to the daemon: progress, `<Phase>…`.
    const remotePhase = (line: string | null): void => {
      if (line !== null) {
        const text = untrustedText(line);
        err(say.progress("remote.phase", `${text.charAt(0).toUpperCase()}${text.slice(1)}…`));
      }
    };
    // S2.2's pre-mount start on the daemon was tried and failed (stays local).
    let freshRemoteTried = false;
    if (sessions.hosted !== undefined) {
      // RA6′ D1: the session is the DAEMON's. Start where it lives — the same
      // target factory a `/remote-control` build uses, attached to the uid —
      // so the TUI runs the one RPC session path, with the `⇄ daemon` badge.
      const opened = await openHosted({
        build: hopBuilder(hopDeps),
        shared: { permissions, saver },
        uid: sessions.hosted,
        // Pre-mount: Ink does not own the terminal yet, so a phase line is a
        // plain one (the resume lines are written the same way).
        status: remotePhase,
        voice: say,
      });
      if (opened.kind === "failed") {
        err(opened.line);
        await saver.drain({ onSlow: (ids) => err(say.render(savingMessage(ids))), voice: say });
        return 1;
      }
      runtime = opened.runtime;
      startup = opened.startup;
    } else {
      // S2.2 (docs/feat/remote-access-pair.md; Step 0: a session with no log
      // cannot be handed over): a FRESH `--remote-control` STARTS on the daemon,
      // through the same factory. A failure stays local, said inside the TUI.
      const onDaemon =
        launch?.ok === true && launch.startup.remoteControl && resumeRecord === null
          ? await openOnDaemon({
              build: hopBuilder(hopDeps),
              shared: { permissions, saver },
              status: remotePhase,
            })
          : undefined;
      if (onDaemon?.kind === "failed") {
        // The startup `/remote-control` is NOT dispatched after this: a hop of a
        // session with no log fails by Step 0's P4 check — one line is enough.
        freshRemoteTried = true;
        sessions.notices.notify(warning(onDaemon.line));
      }
      if (onDaemon?.kind === "opened") {
        runtime = onDaemon.runtime;
        startup = onDaemon.startup;
        err(say.info("remote.on_daemon", "Session on the daemon"));
      } else {
        try {
          runtime = await (io.startWorkerRuntime ?? startWorkerRuntime)(
            config,
            {
              permissions,
              saver,
              resume: resumeRecord,
              // D11: the worker keeps nothing, so a resumed session's artifacts come
              // back from the copy THIS main thread keeps beside its log. Only this
              // runtime reads it: a pod's artifacts are pod-supplied.
              artifactsDir: sessions.store.directory,
            },
            err,
            { voice: say, guardReport },
          );
        } catch (error) {
          // Pre-mount (P2), so stderr is still ours. Nothing was written: the
          // session lock is taken per write, and `openSessions` only loads (P1).
          err(say.render(workerStartFailure(error, logDaemonError(config.configDir, error))));
          await saver.drain({
            onSlow: (ids) => err(say.render(savingMessage(ids))),
            voice: say,
          });
          return 1;
        }
        startup = { place: { kind: "local" }, daemonInPod: false };
      }
    }
    // Where the TUI starts: this laptop, or — a hosted resume — the daemon.
    const place: { current: HopPlace } = { current: startup.place };
    const facade = createHopRuntime({
      initial: runtime,
      startup,
      shared: { permissions, saver },
      // `hopBuilder` (not a lambda): it is the ONE place the facade's
      // `opts` — the owner's approval already answered the mount gate —
      // reaches the factory. Dropping it is invisible to the compiler (H5
      // review round 2, finding 1), and true here before that fix.
      build: hopBuilder(hopDeps),
      load: (uid) => sessions.store.load(uid),
      // RA3′ design 4: the ONE ownership seam, over the laptop view of the
      // store — the flips `session/open{adopt}` and `session/release` pair with,
      // and the sidecar re-read a lost answer is resolved by.
      owner: {
        handToDaemon: (uid, carry) => sessions.store.handToDaemon(uid, carry),
        takeBack: (uid, head) => sessions.store.takeBack(uid, head),
        ownerOf: (uid) => sessions.store.hopOwner(uid),
      },
      status: (line) => hopStatus(line),
      // No `notify`: the TUI owns the hop's outcome line (docs/fix/session-hop-live.md D2).
    });
    const hopView = createHopFeed({
      facade,
      place: () => place.current,
      notify: (notice) => sessions.notices.notify(notice),
      // D5: the ONE place that decides a leave, through the verified delete.
      leave: (before, keep) => hopLeave(before, keep),
      // D9/H5: a proposed move is asked on the SAME broker the TUI installs its
      // prompt on (AGENTS §7, single broker) — a second one would silently
      // auto-approve it daemon-side. The prompt's facts come from the plan the
      // target would use, so the owner reads the real image and mount.
      permissions,
      // OD1/OD3: a PROPOSAL's namespace is resolved at the turn's end and
      // written into the spec the owner is shown (and the build dials), with
      // its provenance — so the prompt answers "why that namespace" itself.
      pinNamespace,
      // RA5 (OD7): the paired-phone count is read HERE, on the laptop, at the
      // moment the outcome line is built. An unreadable registry is `null`: the
      // line then claims neither "live on your phone" nor "no phone yet".
      pairedPhones: () => {
        const registry = readRegistry(config.configDir);
        if (!registry.ok) {
          return null;
        }
        return phonesForProject(
          registry.registry.devices,
          readAdoptions(config.configDir),
          projectKey(config.cwd),
        );
      },
      promptFacts: (spec) =>
        hopPromptFacts({ config, host: (engine) => hopEngineHost(engine) }, spec, place.current),
    });
    hopStatus = hopView.status;
    // Presence (docs/feat/tentacle-ps.md OD2): `ps` sees this terminal only from
    // the file it writes — the session lock is per WRITE, so an open idle session
    // and a closed one look alike. Display only: it gates nothing, and a failed
    // write costs this terminal its row, never the TUI.
    const presence = trackPresence({
      configDir: config.configDir,
      cwd: config.cwd,
      place: presencePlace(place.current),
    });
    const offTarget = facade.onTarget((view) => {
      place.current = view.place;
      presence.update({ place: presencePlace(view.place) });
    });
    // The session's auto-accept, shared by every device on it (docs/feat/
    // session-auto-accept.md D5): a routing feed, because a hop moves the TUI
    // to another runtime whose session has its own link. A pod target is a pod
    // daemon, so its link never shares — the value is carried in memory, which
    // is how auto-accept survives a hop (docs/feat/session-hop-ux).
    const autoAcceptFeed = routingAutoAccept();
    // This laptop's decision guard (docs/feat/decision-guard.md D4/D9): built
    // here, in the main process, from the person's own config only; the TUI
    // reads it at each ask, and it never reaches the worker or a pod.
    const laptop = laptopGuard(config, undefined, guardReport);
    const created = facade.createSession;
    /** The controller the TUI is on now: what a `/clear` seeds the next session from. */
    // A BOX, not a `let`: the controller is only ever set from inside
    // `createSession` (a closure), and TypeScript keeps a `let` narrowed to its
    // initial `null` outside that closure — the D7 line below reads it here.
    const last: { controller: ReturnType<typeof created> | null } = { controller: null };
    /**
     * A stop signal belongs to the TUI while its handler exists: it takes the
     * apps offline first, so the shell-job net must not exit under that wait.
     * PER MOUNT, released as the mount settles (`startTui` removes the handler
     * just before): held past it, nobody would exit on the signal (Ink's
     * `signal-exit` listener never does while the net's own is there) and the
     * quit teardown could not be stopped.
     */
    const owningSignals = (mount: () => Promise<void>): Promise<void> => {
      const release = holdSignalExit();
      return mount().finally(release);
    };
    await runSessionTui(sessions, {
      voice: say,
      start: (sessionOptions) =>
        owningSignals(() =>
          (io.startTui ?? startTui)(null, {
            model: config.model,
            modelLabel: modelLabel(config),
            onStopSignal: () => facade.appsOffline(APPS_EXIT_WAIT_MS),
            // The startup header's first line (docs/feat/tui-mascot.md D5).
            version: APP_RELEASE_VERSION,
            theme: config.tui?.theme ?? "auto",
            chartGlyphs: config.tui?.chartGlyphs ?? "braille",
            cwd: config.cwd,
            contextWindow: config.contextWindow,
            permissions,
            jobs: facade.jobs,
            autoWakeOnJobExit: config.autoWake,
            subagentsTwoWay: config.subagentsTwoWay,
            autoAccept: autoAcceptFeed,
            autoAcceptShared: autoAcceptFeed,
            guard: laptop.guard,
            guardState: laptop.state,
            // The status bar's `(+desktop)` (feat/desktop-auto-accept D7): THIS
            // TUI's daemon is this Mac's own worker, the one host that can hold the
            // desktop toolset (wiring.ts: the toolset is offered only where
            // `options.desktop` is). Whether the helper's probe said `ok` is not on
            // the wire (D6 forbids adding it), so the suffix names the capability
            // the session's auto-accept now has, not the helper's health.
            desktopControl: true,
            ...(config.desktop.autoAllowApps ? { desktopUnasked: true } : {}),
            // Voice dictation (`voice.*`): the LOCAL TUI honours the same settings
            // `run`/`attach` do (Review round 1, HIGH 4: it used to get the
            // defaults, so `voice.enabled: false` did nothing on this path).
            voice: { ...VOICE_DEFAULTS, ...(config.voice ?? {}) },
            voiceConfigDir: config.configDir,
            // Tokens per second (`tui.tokenRate`): LAPTOP-ONLY display, default `both`.
            tokenRate: config.tui?.tokenRate ?? DEFAULT_TOKEN_RATE,
            createSession: () => {
              // A session this call CREATES (a `/clear` fork, a hop target)
              // starts with the switch the person has now: the open carries it
              // as `OpenParams.autoAccept` (D5), read by the SAME client.
              // `guarded` only where the new session can hold it (R5.4): the
              // worker takes it from a laptop that guards; else it starts off.
              seedAutoAcceptOf(
                last.controller,
                seedMode(autoAcceptFeed.current(), laptop.state === "ok"),
              );
              // …and with its MCP/skill switches (docs/feat/session-capabilities.md, owner Q5).
              seedCapabilitiesOf(last.controller);
              const controller = created();
              // The session this TUI is on now (`/clear` forks a new one, and `ps`
              // must follow): named first, then wrapped so a turn reads `running`.
              presence.update({
                sessionId: controller.sessionId,
                place: presencePlace(place.current),
              });
              // The session this TUI is on now: the feed adopts its value and
              // listens for another device's flips. A controller with no shared
              // link (a pod target) leaves the feed on this laptop's value.
              autoAcceptFeed.use(autoAcceptOf(controller));
              last.controller = controller;
              return withPresence(controller, presence);
            },
            link: facade.link,
            mcpStatus: facade.mcpStatus,
            hop: hopView.hop,
            pair: createPairFeed({ config }),
            // `/devices` (docs/feat/devices-web-grants.md D4): this project's
            // running daemon, asked once per command; never started for it.
            webGrants: {
              list: () => listProjectWebGrants(config, Date.now),
              disconnect: async (word) =>
                (await disconnectProjectWebGrant(config, word, Date.now)).text,
            },
            // `--remote-control` / `--pair` (OD5/OD6): the TUI's own commands at
            // mount; a session that started on the daemon needs no hop.
            ...(launch?.ok === true
              ? {
                  initialCommands: startupCommands(
                    launch.startup,
                    startup.place.kind === "daemon" || freshRemoteTried ? "daemon" : "worker",
                  ),
                }
              : {}),
            targetFeed: hopView.targetFeed,
            // docs/feat/tui-detach.md: the local worker TUI hands its session to
            // the project's daemon through the SAME hop `/remote-control` uses,
            // then exits (`onDetached` marks it: the exit line below says where
            // the session lives). No relay is started for it (D2).
            detach: {
              mode: "hop",
              onDetached: () => {
                detachedHere = true;
              },
            },
            // `/quit` ENDS the session, on every target (docs/feat/session-verbs.md
            // D3) — including this TUI after `/remote-control` or a hosted
            // `--resume`, which until now only DETACHED it (docs/feat/tui-detach.md,
            // owner amendment). `forAll` is the person's `y`; without it the close
            // stays `session/close{ifLast}`, so another client's session is never
            // ended blind.
            closeOnQuit: (forAll) => {
              const id = last.controller?.sessionId;
              if (place.current.kind !== "daemon" || id === undefined || id === null) {
                return;
              }
              quitEndedId = id;
              quitClosing = facade.current().quitSession(id, { forAll });
            },
            // Who else is on it (the phone, a `connect`): asked once, so the
            // dialog above never guesses. `attached` counts this client too.
            othersOnSession: async () => {
              const id = last.controller?.sessionId;
              if (place.current.kind !== "daemon" || id === undefined || id === null) {
                return 0;
              }
              const use = await facade.current().ownUse(id);
              return use === null || use.own === null ? 0 : Math.max(0, use.own.attached - 1);
            },
            ...sessionOptions,
          }),
        ),
      teardown: async () => {
        presence.remove();
        offTarget();
        // The close was asked for before Ink unmounted: let it be answered before
        // the transport goes. Bounded, so a wedged daemon cannot hold the exit.
        if (quitClosing !== null) {
          await settledQuitClose(quitClosing);
        }
        await facade.dispose();
      },
      write: err,
    });
    // After a `/quit`: the command that reopens it (archived) or returns to it
    // (close refused, another client is on it) is the same.
    const quitLine = quitExitLine(quitEndedId, colour);
    if (quitLine !== null) {
      err(quitLine);
    }
    // RA6′ D7: quitting at the daemon place only DETACHES (the facade's dispose
    // releases), so say how to come back — with the full uid, which is what
    // `--resume` wants. After Ink unmounts, so a plain line is safe.
    const staying = last.controller?.sessionId;
    if (
      quitLine === null &&
      place.current.kind === "daemon" &&
      staying !== undefined &&
      staying !== null
    ) {
      // D6: a `/detach` gets its own lines — where the session runs, whether a
      // paired phone can follow it, then the command (docs/feat/cli-voice.md: the
      // folder and the pid are not said). A plain quit after `/remote-control`
      // keeps the shorter one: the command alone.
      if (detachedHere) {
        err(say.render(detachedLine({ kind: "daemon", uid: staying, relay: daemonRelays })));
      } else {
        err(say.command("resume.way_back", `tentacle --resume ${staying}`));
      }
    }
    return 0;
  }

  // A one-shot prompt: its words verbatim (`--` lets one start with '-').
  const prompt = args[0] === "--" ? args.slice(1) : args;
  if (prompt.length === 0) {
    // No prompt is a usage error (exit 2): its help is stderr's (D6).
    err(HELP);
    return EXIT.usage;
  }
  // B5 (docs/feat/shell-wait-and-usage.md): what the user waited, MCP connect included.
  const startedAt = Date.now();
  const runUsage = new RunUsage();

  // One-shot, no Ink: an ignored hook failure goes to stderr. The run is a
  // saved session (docs/feat/oneshot-session-log.md): the same stack the TUI
  // drives, in this process. The id first, so a killed run still leaves it.
  const connected: { mcp?: Awaited<ReturnType<typeof connectMcpServers>> } = {};
  let oneshot: Awaited<ReturnType<typeof createOneshotSession>>;
  try {
    oneshot = await createOneshotSession({
      config,
      err,
      usage: runUsage,
      mcp: () => connected.mcp,
    });
  } catch (error) {
    // The session never existed: no "not saved" line, but the spend line still ends the run.
    err(
      `${new AnswerSplit(false).error(error)}${say.info("run.usage", runUsage.line(Date.now() - startedAt))}`,
    );
    return 1;
  }
  err(say.command("resume.way_back", `tentacle --resume ${oneshot.uid}`));
  const mcp = await connectMcpServers(config.mcpServers);
  connected.mcp = mcp;
  for (const [name, message] of Object.entries(mcp.errors)) {
    err(
      say.warning("mcp.connect_failed", {
        what: `Couldn't connect MCP server ${name}`,
        why: message,
      }),
    );
  }
  for (const line of longToolNameWarnings(mcp.tools.map((t) => t.name))) {
    err(say.warning("mcp.tool_name", { what: line }));
  }
  const controller = new AbortController();
  const onSignal = (): void => controller.abort();
  process.on("SIGINT", onSignal);

  // D5: the answer alone on stdout; the trace (and an error) on stderr.
  const split = new AnswerSplit(outTty && errTerm.tty);
  let failed = false;
  try {
    for await (const event of oneshot.send(prompt.join(" "), controller.signal)) {
      runUsage.push(event);
      const chunk = split.push(event);
      if (chunk.out !== "") {
        out(chunk.out);
      }
      if (chunk.err !== "") {
        err(chunk.err);
      }
    }
    return oneshotExit({ aborted: controller.signal.aborted, failed });
  } catch (error) {
    err(split.error(error));
    failed = true;
    return oneshotExit({ aborted: controller.signal.aborted, failed });
  } finally {
    process.off("SIGINT", onSignal);
    // The last save on every exit path; a failure to save never changes the
    // exit code, it is one line (bounded waits: 3 s close, 10 s writes).
    const notSaved = await oneshot.finish();
    // B5: every exit path (success, model error, cancel) ends with the spend.
    // The `[error]` line already ended stderr's line; otherwise the trailer
    // keeps the lines off a mid-line answer or trace.
    const summary = `${notSaved.join("")}${say.info("run.usage", runUsage.line(Date.now() - startedAt))}`;
    err(failed ? summary : split.trailer(summary));
    mcp.dispose();
  }
}

/**
 * `true` only in a compiled binary (`buildBinary`'s `define`); undeclared from
 * source and in tests, hence the `typeof` guard (the version.ts pattern). The
 * binary cannot rely on `import.meta.main`: Bun 1.4.3 makes it `false` in the
 * entry of a Windows binary (docs/fix/windows-binary-runs.md). `main.ts` is in
 * no worker bundle, so this never fires outside the main entry.
 */
declare const __TENTACLE_BINARY_ENTRY__: boolean | undefined;
const binaryEntry = (): boolean =>
  typeof __TENTACLE_BINARY_ENTRY__ === "boolean" && __TENTACLE_BINARY_ENTRY__;

if (import.meta.main || binaryEntry()) {
  process.exit(await main(process.argv));
}
