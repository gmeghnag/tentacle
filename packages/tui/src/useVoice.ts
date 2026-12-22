import { existsSync } from "node:fs";
/**
 * The voice hook: the reducer plus the world (docs/feat/voice-dictation.md §5).
 *
 * `voice-session.ts` decides; this hook executes — it owns the child process, the
 * stdout line loop, the timers, and the App's insert/notice callbacks. Everything
 * process-shaped is behind `VoiceSpawner`, so a test drives the whole dictation
 * lifecycle with a fake and no microphone (AGENTS §7: logic in pure modules,
 * components only render).
 *
 * The child is spawned LAZILY (on the first dictation) and killed on unmount, so
 * an idle TUI holds no process and no mic (F13). A helper's stderr is piped to a
 * file, never to the terminal (F10).
 */
import { type Notice, info, warning } from "@tentacle/core";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  type AdapterEffect,
  type AdapterInput,
  type AdapterState,
  type VoiceTurn,
  adapterStart,
  conversationActive,
  foldConversation,
} from "./voice-conversation.ts";
import {
  type HelperCommand,
  type HelperMessage,
  hushCommand,
  unlistenCommand,
} from "./voice-protocol.ts";
import {
  VOICE_DEFAULTS,
  type VoiceCommand,
  type VoiceConfig,
  type VoiceEvent,
  type VoiceModel,
  type VoiceUnavailableReason,
  dictationLive,
  errorNotice,
  unavailableNotice,
  voiceAvailability,
  voiceInit,
  voiceStep,
} from "./voice-session.ts";
import {
  type VoiceChild,
  type VoiceSpawner,
  endChild,
  helperPathCandidates,
  makeDefaultSpawner,
  sendCommand,
  spawnVoiceHelper,
  splitLines,
} from "./voice-spawn.ts";
/** What the App hands the hook: the world it lives in, and what to do with text. */
export interface UseVoiceOptions {
  readonly config?: VoiceConfig | undefined;
  readonly spawner?: VoiceSpawner | undefined;
  /** Insert the transcript into the input field at the cursor. */
  readonly insert: (text: string) => void;
  /** One status line, through the App's existing notice channel. */
  readonly notice: (notice: Notice) => void;
  /**
   * The conversation mode's send path (docs/feat/voice-tui-conversation.md): a
   * spoken turn is sent like a typed one (`send`) or steers the running one
   * (`steer`), both carrying the per-turn `voice` profile.
   */
  readonly conversation?:
    | {
        readonly send: (text: string, voice: VoiceTurn) => void;
        readonly steer: (text: string, voice: VoiceTurn) => void;
      }
    | undefined;
  /** Where the helper binary and its log live. */
  readonly execPath?: string | undefined;
  readonly configDir?: string | undefined;
  /** TEST ONLY: pretend this platform/env (the real ones come from `process`). */
  readonly platform?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
}

/** The hook's surface: the phase for the strip/snapshot, and the three intents. */
export interface VoiceHandle {
  readonly model: VoiceModel;
  readonly config: VoiceConfig;
  toggle(): void;
  finish(): void;
  cancel(): void;
  /** Ending the child on unmount is automatic; this is for `/quit`'s path. */
  dispose(): void;
  /** The conversation adapter's state (the bar reads it). */
  readonly conversation: AdapterState;
  /** `/voice`, Ctrl+R twice or the direct key: the mode on, or off. */
  toggleConversation(): void;
  /** Esc while the mode speaks. */
  stopSpeech(): void;
  /** The turn feed and link/ask state into the adapter (no-op while the mode is off). */
  feed(input: AdapterInput): void;
}

/**
 * The PRODUCTION spawner: `makeDefaultSpawner` bound to the one irreducible call.
 *
 * The spawner's logic lives in `voice-spawn.ts` (the process edge), where a test
 * pins the options it builds from the spec without a real child. `Bun.spawn` is
 * read at CALL time, not at module load, so a test can also replace it
 * (`Bun.spawn = record`) and check what THIS object hands it — the property that
 * stayed unpinned through two review rounds (Review round 2, MEDIUM 5: the old
 * `bunSpawnProc` hardcoded the streams, so mutating the spec changed nothing).
 */
export const defaultSpawner: VoiceSpawner = (spec) =>
  makeDefaultSpawner((cmd, options) => Bun.spawn([...cmd], options as never))(spec);

/**
 * Attach the hook. It keeps the reducer's model in a ref (the event loop is
 * outside React's render) and mirrors it into state so the strip repaints.
 */
export function useVoice(options: UseVoiceOptions): VoiceHandle {
  const config = options.config ?? VOICE_DEFAULTS;
  const availability = voiceAvailability({
    platform: options.platform ?? process.platform,
    env: options.env ?? process.env,
    enabled: config.enabled,
  });

  const [model, setModel] = useState<VoiceModel>(() =>
    !availability.available
      ? voiceInit(config, {
          available: false,
          reason: availability.reason as VoiceUnavailableReason,
        })
      : voiceInit(config),
  );
  const modelRef = useRef(model);
  modelRef.current = model;

  const childRef = useRef<VoiceChild | null>(null);
  const readerRef = useRef<AbortController | null>(null);
  // `dispatch` is assigned below, after `runCommands` — which needs it to report
  // a spawn that threw (NEW-2). A ref, not a dependency, because the two would
  // otherwise depend on each other (`pushNoticeRef` is the same pattern).
  const dispatchRef = useRef<(event: VoiceEvent) => void>(() => {});

  /** Apply one command list to the world (the ONLY effectful place). */
  const runCommands = useCallback(
    (commands: readonly VoiceCommand[]) => {
      for (const command of commands) {
        if (command.kind === "insert") {
          options.insert(command.text);
          continue;
        }
        if (command.kind === "notice") {
          options.notice(command.text);
          continue;
        }
        if (command.kind === "kill") {
          const child = childRef.current;
          childRef.current = null;
          readerRef.current?.abort();
          readerRef.current = null;
          if (child !== null) void endChild(child);
          continue;
        }
        if (command.kind === "send") {
          const child = childRef.current;
          if (child !== null) sendCommand(child, command.command as HelperCommand);
          continue;
        }
        // spawn
        if (childRef.current !== null) continue;
        const configDir = options.configDir ?? "";
        // The FIRST candidate that EXISTS (Review round 1, MEDIUM 8): spawning
        // `candidates[0]` blindly meant the `<configDir>/voice/bin` fallback
        // was never reached, so a helper installed there never ran.
        const candidates = helperPathCandidates({
          execPath: options.execPath ?? process.execPath,
          configDir,
          config: config,
        });
        const helperPath =
          candidates.find((path) => existsSync(path)) ?? candidates[0] ?? "tentacle-voice";
        const args = [
          ...(config.engine === "parakeet" && config.modelsDir !== undefined
            ? ["--models-dir", config.modelsDir]
            : []),
          // `voice.input` / `voice.voiceProcessing` are the helper's own flags
          // (Review round 1, MEDIUM 8: they were hardcoded there, so both
          // settings did nothing).
          ...(config.input === "builtin" ? ["--input", "builtin"] : []),
          ...(config.voiceProcessing ? [] : ["--no-voice-processing"]),
          // The conversation settings the helper owns (protocol v3).
          ...(config.ttsVoice === undefined ? [] : ["--tts-voice", config.ttsVoice]),
          ...(config.ttsRate === 1 ? [] : ["--tts-rate", String(config.ttsRate)]),
          ...(config.bargeInThreshold === undefined
            ? []
            : ["--bargein-floor", String(config.bargeInThreshold)]),
          ...(config.earcon ? [] : ["--earcon", "off"]),
        ];
        let child: VoiceChild;
        try {
          child = spawnVoiceHelper({
            spawner: options.spawner ?? defaultSpawner,
            helperPath,
            args,
            logPath: configDir === "" ? "" : `${configDir}/voice/helper.log`,
            env: { TENTACLE_VOICE_ENGINE: config.engine },
          });
        } catch (error) {
          // A missing binary — or an unopenable log, which now fails here too
          // (Review round 2, NEW-2) — is a notice, not a crash (F3). It goes
          // through the REDUCER, so the strip leaves `● starting` instead of
          // sitting there with no child and no mic.
          dispatchRef.current({
            kind: "spawnFailed",
            message: `voice helper could not start (${helperPath}): ${
              error instanceof Error ? error.message : String(error)
            } — install it with: curl -fsSL tentacle.so/install | sh`,
          });
          continue;
        }
        childRef.current = child;
        startReading(child);
      }
    },
    // `startReading` is stable (defined below with refs only); the option
    // callbacks are the App's stable handlers.
    [config, options.configDir, options.execPath, options.insert, options.notice, options.spawner],
  );

  /** Feed one event through the reducer and apply what it decided. */
  const dispatch = useCallback(
    (event: VoiceEvent) => {
      const step = voiceStep(modelRef.current, event);
      modelRef.current = step.model;
      setModel(step.model);
      runCommands(step.commands);
    },
    [runCommands],
  );
  dispatchRef.current = dispatch;

  // --- the conversation mode (docs/feat/voice-tui-conversation.md): the pure
  // adapter decides, this block executes its effects. The V1 reducer keeps the
  // child's lifecycle; while the mode is on, helper lines of the listen id go to
  // the adapter and the V1 reducer sees only `ready`, exit and spawn events.
  const [conversation, setConversation] = useState<AdapterState>(() =>
    adapterStart(adapterSettings(config)),
  );
  const conversationRef = useRef(conversation);
  const pendingOnRef = useRef(false);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const feed = useCallback(
    (input: AdapterInput) => {
      const before = conversationRef.current;
      if (!conversationActive(before) && input.kind !== "toggle") return;
      const step = foldConversation(before, input, (code, message) =>
        errorNotice(code, message, config),
      );
      conversationRef.current = step.state;
      setConversation(step.state);
      for (const effect of step.effects) runEffect(effect);
    },
    // `runEffect` reads refs only.
    [config],
  );
  const feedRef = useRef(feed);
  feedRef.current = feed;

  function runEffect(effect: AdapterEffect): void {
    const opts = optionsRef.current;
    if (effect.kind === "helper") {
      const child = childRef.current;
      if (child !== null) sendCommand(child, effect.command);
    } else if (effect.kind === "send") {
      opts.conversation?.send(effect.text, effect.voice);
    } else if (effect.kind === "steer") {
      opts.conversation?.steer(effect.text, effect.voice);
    } else if (effect.kind === "fieldInsert") {
      opts.insert(effect.text);
    } else {
      opts.notice(effect.level === "warning" ? warning(effect.text) : info(effect.text));
    }
  }

  const toggleConversation = useCallback(() => {
    // Unavailable here (disabled, SSH, not a Mac): always say why, never spawn. An
    // explicit `/voice` is owed an answer every time, unlike the dictation key's one.
    const unavailable = modelRef.current.unavailable;
    if (unavailable !== null) {
      optionsRef.current.notice(info(unavailableNotice(unavailable)));
      return;
    }
    if (conversationActive(conversationRef.current)) {
      pendingOnRef.current = false;
      feedRef.current({ kind: "toggle", atMs: Date.now() });
      return;
    }
    if (modelRef.current.ready && childRef.current !== null) {
      // A live dictation is cancelled first, whatever key asked: the mode's
      // `listen` takes over the helper's one session, and a dictation left
      // behind is an orphan whose next stop the helper rejects (bad_request).
      if (dictationLive(modelRef.current.phase)) dispatch({ kind: "key", key: "cancel" });
      feedRef.current({ kind: "toggle", atMs: Date.now() });
      return;
    }
    // No ready child yet: spawn it, and turn the mode on at its `ready`.
    pendingOnRef.current = true;
    if (childRef.current === null) runCommands([{ kind: "spawn" }]);
  }, [runCommands, dispatch]);
  const stopSpeech = useCallback(() => feedRef.current({ kind: "stopSpeech" }), []);

  // One second tick, only while the mode is on: the idle-off and the barge-in resolve.
  const conversationOn = conversationActive(conversation);
  useEffect(() => {
    if (!conversationOn) return;
    const timer = setInterval(() => feedRef.current({ kind: "tick", atMs: Date.now() }), 1000);
    return () => clearInterval(timer);
  }, [conversationOn]);

  /** The stdout loop: one JSON line at a time, until the reader ends. */
  const startReading = useCallback(
    (child: VoiceChild) => {
      const stdout = child.stdout;
      if (stdout === null) return;
      const controller = new AbortController();
      readerRef.current = controller;
      void (async () => {
        const reader = stdout.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done || controller.signal.aborted) break;
            const split = splitLines(buffer, decoder.decode(value, { stream: true }));
            buffer = split.rest;
            for (const line of split.lines) {
              // Parsed here (not in the reducer) so a protocol error is an event,
              // and a blank line is simply skipped.
              const { parseHelperLine } = await import("./voice-protocol.ts");
              const parsed = parseHelperLine(line);
              if (parsed === null) continue;
              if (!parsed.ok) {
                dispatch({
                  kind: "protocolError",
                  code: parsed.error.code,
                  message: parsed.error.message,
                });
                continue;
              }
              const message = parsed.message as HelperMessage;
              if (message.t !== "ready" && conversationActive(conversationRef.current)) {
                feedRef.current({ kind: "helper", message, atMs: Date.now() });
                continue;
              }
              dispatch({ kind: "helper", message });
              if (message.t === "ready" && pendingOnRef.current) {
                pendingOnRef.current = false;
                feedRef.current({ kind: "toggle", atMs: Date.now() });
              }
            }
          }
        } catch {
          // A killed child's stream throws; the exit event reports it.
        } finally {
          reader.releaseLock?.();
        }
      })();
      void child.exited.then((code) => {
        // Only OUR child may clear the ref (Review round 1, MEDIUM 9): a killed
        // child's exit lands after a retry's spawn, and nulling the ref blindly
        // orphaned the NEW child, which then held the mic untracked.
        if (childRef.current === child) childRef.current = null;
        pendingOnRef.current = false;
        // A crash while the mode is on: the mode goes off (the turn is untouched,
        // F13) — the helper effects of that toggle are dropped, there is no child.
        if (conversationActive(conversationRef.current)) {
          feedRef.current({ kind: "toggle", atMs: Date.now() });
        }
        dispatch({ kind: "exit", code, signal: null, stderrTail: "" });
      });
    },
    [dispatch],
  );

  /** Release the mic cleanly: hush and unlisten BEFORE the kill (the mic dot goes off). */
  const releaseConversation = useCallback((child: VoiceChild) => {
    const id = conversationRef.current.listenId;
    if (!conversationActive(conversationRef.current)) return;
    sendCommand(child, hushCommand());
    if (id !== null) sendCommand(child, unlistenCommand(id));
  }, []);

  // Unmount: end the child (stdin EOF, then SIGTERM) — no orphan holds the mic.
  useEffect(
    () => () => {
      const child = childRef.current;
      childRef.current = null;
      if (child !== null) releaseConversation(child);
      readerRef.current?.abort();
      readerRef.current = null;
      if (child !== null) void endChild(child);
    },
    [releaseConversation],
  );

  // The wall clock the reducer's two timers read (`clock`): a hung `stop` and a
  // ten-minute idle child (Review round 1, HIGH 3). One interval, only while a
  // dictation is live or a child is held, so an idle TUI wakes for nothing.
  // Not while the conversation mode is on: it owns the child then, and the V1
  // idle-exit rule (which reads dictation activity) would kill it mid-conversation.
  const ticking = (model.phase !== "idle" || model.childAlive) && !conversationOn;
  useEffect(() => {
    if (!ticking) return;
    const timer = setInterval(() => dispatch({ kind: "clock", now: Date.now() }), 1000);
    return () => clearInterval(timer);
  }, [ticking, dispatch]);

  const toggle = useCallback(() => dispatch({ kind: "key", key: "toggle" }), [dispatch]);
  const finish = useCallback(() => dispatch({ kind: "key", key: "finish" }), [dispatch]);
  const cancel = useCallback(() => dispatch({ kind: "key", key: "cancel" }), [dispatch]);
  const dispose = useCallback(() => {
    const child = childRef.current;
    childRef.current = null;
    if (child !== null) releaseConversation(child);
    readerRef.current?.abort();
    readerRef.current = null;
    if (child !== null) void endChild(child);
  }, [releaseConversation]);

  return {
    model,
    config,
    toggle,
    finish,
    cancel,
    dispose,
    conversation,
    toggleConversation,
    stopSpeech,
    feed,
  };
}

/** The adapter's settings from the resolved voice config. */
export function adapterSettings(config: VoiceConfig) {
  return {
    reasoningOff: config.reasoningOff,
    bargeIn: config.bargeIn,
    tts: config.tts,
    idleOffMinutes: config.conversationIdleMinutes,
    silenceMs: config.conversationSilenceMs,
    language: config.language,
  } as const;
}
