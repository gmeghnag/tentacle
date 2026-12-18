/**
 * The Mac's conversation ADAPTER (docs/feat/voice-tui-conversation.md, §Design):
 * a pure fold `(AdapterState, AdapterInput) → { state, effects }` between the
 * helper's v3 wire, the TUI's turn feed and the shared reducer in `@tentacle/core`
 * (`conversationReducer`). No spawn, no React, no clock: time arrives as `atMs`.
 *
 * What it adds to the reducer (Orchestrator decision 3):
 * - the endpoint fold over the helper's `vad` after an `utter`, which closes the
 *   take with `stop{id}` after `silenceMs` below the speech level;
 * - barge-in bookkeeping: a helper `bargein` stops the speech at once
 *   (`stopSpeech{edge}`), and the reducer's own `bargein{transcriptEmpty}` is fed
 *   just BEFORE the next `final` (or, with no `utter` in 3 s, as empty at `tick`);
 * - the closing of every way playback ends (a `route` change → `stopSpeech{edge}`);
 * - `tts:"off"`: a `speak` never reaches the helper, a local `spoken{seq}` answers.
 */
import {
  type ConversationCommand,
  type ConversationEvent,
  type ConversationModel,
  ENDPOINT_EDGE_DEFAULTS,
  type EndpointState,
  conversationReducer,
  conversationStart,
  foldEndpoint,
  spokenLang,
} from "@tentacle/core";
import {
  type HelperCommand,
  type HelperMessage,
  type ListenLang,
  type VoiceDuplex,
  duplexCommand,
  hushCommand,
  listenCommand,
  speakCommand,
  stopCommand,
  unlistenCommand,
} from "./voice-protocol.ts";

/** A barge-in with no `utter` after it this long resolves as an empty one. */
export const BARGE_RESOLVE_MS = 3000;

/**
 * How long a take may hold the reply back (`held`). A room whose noise never
 * closes the take must not silence every answer.
 */
export const HOLD_SPEECH_MS = 15_000;

/** The settings the adapter reads (defaults are applied by the caller). */
export interface AdapterSettings {
  readonly reasoningOff: boolean;
  readonly bargeIn: boolean;
  readonly tts: "system" | "off";
  readonly idleOffMinutes: number;
  /** `voice.conversationSilenceMs`: the silence that ends a spoken turn. */
  readonly silenceMs: number;
  readonly language: ListenLang;
}

export interface AdapterState {
  readonly model: ConversationModel;
  readonly settings: AdapterSettings;
  /** The id of the open `listen` (`null` while the mode is off). */
  readonly listenId: number | null;
  readonly nextId: number;
  /** The endpoint fold of the take in progress (`null` before an `utter`). */
  readonly endpoint: EndpointState | null;
  /** The last cumulative `vad.ms`, to turn it into a window duration. */
  readonly lastVadMs: number;
  /** `stop`s sent whose transcript (or its failure) has not come back. */
  readonly stopsInFlight: number;
  /** When the open take began (`null`: none, or it held the reply long enough). */
  readonly takeAt: number | null;
  /** `speak`s waiting for the person to finish: a reply never talks over them. */
  readonly held: readonly { readonly seq: number; readonly command: HelperCommand }[];
  /** A helper `bargein` waiting for its transcript (`null`: none). */
  readonly pendingBargeAt: number | null;
  /** The last barge-in flag SENT to the helper (an in-flight race guard). */
  readonly bargeInSent: boolean;
  /** The effective duplex the helper reported (`null`: not yet known). */
  readonly duplex: VoiceDuplex | null;
  /** The last input level, for the bar's meter. */
  readonly dbfs: number | null;
  /** Error codes already noticed in this mode (one notice per code). */
  readonly noticed: readonly string[];
}

export type AdapterInput =
  | { readonly kind: "helper"; readonly message: HelperMessage; readonly atMs: number }
  /** `/voice`, Ctrl+R twice, the direct key, or one press while on. */
  | { readonly kind: "toggle"; readonly atMs: number }
  /** Esc while the mode speaks. */
  | { readonly kind: "stopSpeech" }
  | { readonly kind: "turnStarted"; readonly turnId: string; readonly own: boolean }
  | { readonly kind: "text"; readonly turnId: string; readonly text: string }
  | { readonly kind: "toolStart"; readonly tool: string; readonly atMs: number }
  | { readonly kind: "turnEnded"; readonly turnId: string }
  | {
      readonly kind: "askPending";
      readonly ask: { readonly tool: string; readonly title: string };
      readonly turnId?: string;
    }
  | { readonly kind: "askCleared" }
  | { readonly kind: "link"; readonly up: boolean }
  | { readonly kind: "tick"; readonly atMs: number };

export type AdapterEffect =
  | { readonly kind: "helper"; readonly command: HelperCommand }
  | { readonly kind: "send"; readonly text: string; readonly voice: VoiceTurn }
  | { readonly kind: "steer"; readonly text: string; readonly voice: VoiceTurn }
  | { readonly kind: "fieldInsert"; readonly text: string }
  | { readonly kind: "notice"; readonly text: string; readonly level: "info" | "warning" };

export interface VoiceTurn {
  readonly reasoning: "off" | "keep";
}

export function adapterStart(settings: AdapterSettings): AdapterState {
  return {
    model: conversationStart({
      reasoningOff: settings.reasoningOff,
      bargeIn: settings.bargeIn,
      lang: settings.language === "auto" ? null : settings.language,
      idleOffMinutes: settings.idleOffMinutes,
    }),
    settings,
    listenId: null,
    nextId: 1,
    endpoint: null,
    lastVadMs: 0,
    stopsInFlight: 0,
    takeAt: null,
    held: [],
    pendingBargeAt: null,
    bargeInSent: settings.bargeIn,
    duplex: null,
    dbfs: null,
    noticed: [],
  };
}

/** Is the mode on (not `off`)? The caller routes helper lines for the listen id here. */
export function conversationActive(state: AdapterState): boolean {
  return state.model.state !== "off";
}

/** Is the person in the middle of a take (announced, and not yet closed)? */
function takeOpen(s: AdapterState): boolean {
  return s.endpoint !== null && !s.endpoint.stopped;
}

interface Run {
  state: AdapterState;
  readonly effects: AdapterEffect[];
  readonly queue: ConversationEvent[];
}

/** Hard errors of the helper: the mode cannot continue (the V1 notice text applies). */
const FATAL_CODES = new Set([
  "mic_denied",
  "no_input",
  "models_missing",
  "model_load_failed",
  "route_lost",
  "bad_request",
]);

export function foldConversation(
  state: AdapterState,
  input: AdapterInput,
  /** Notice text for a fatal helper error (the V1 `errorNotice`, injected: it needs the config). */
  fatalNotice: (code: string, message: string) => string = (_c, m) => m,
): { readonly state: AdapterState; readonly effects: readonly AdapterEffect[] } {
  const run: Run = { state, effects: [], queue: [] };
  switch (input.kind) {
    case "toggle":
      run.queue.push({ type: "toggle", atMs: input.atMs });
      break;
    case "stopSpeech":
      run.queue.push({ type: "stopSpeech", source: "user" });
      break;
    case "turnStarted":
      run.queue.push({ type: "turnStarted", turnId: input.turnId, own: input.own });
      break;
    case "text":
      run.queue.push({ type: "textDelta", turnId: input.turnId, text: input.text });
      break;
    case "toolStart":
      run.queue.push({ type: "toolCall", tool: input.tool, atMs: input.atMs });
      break;
    case "turnEnded":
      run.queue.push({ type: "turnEnded", turnId: input.turnId });
      break;
    case "askPending":
      run.queue.push({
        type: "askPending",
        ask: input.ask,
        ...(input.turnId === undefined ? {} : { turnId: input.turnId }),
      });
      break;
    case "askCleared":
      run.queue.push({ type: "askCleared" });
      break;
    case "link":
      run.queue.push({ type: input.up ? "linkUp" : "linkDown" });
      break;
    case "tick": {
      const pending = run.state.pendingBargeAt;
      // While its take is open the transcript is still to come: it decides.
      if (pending !== null && !takeOpen(run.state) && input.atMs - pending >= BARGE_RESOLVE_MS) {
        run.state = { ...run.state, pendingBargeAt: null };
        run.queue.push({ type: "bargein", atMs: pending, transcriptEmpty: true });
      }
      const { takeAt } = run.state;
      if (takeAt !== null && input.atMs - takeAt >= HOLD_SPEECH_MS) {
        run.state = { ...run.state, takeAt: null };
      }
      run.queue.push({ type: "tick", atMs: input.atMs });
      break;
    }
    case "helper":
      onHelper(run, input.message, input.atMs, fatalNotice);
      break;
  }
  drain(run);
  return { state: run.state, effects: run.effects };
}

function onHelper(
  run: Run,
  message: HelperMessage,
  atMs: number,
  fatalNotice: (code: string, message: string) => string,
): void {
  const s = run.state;
  if (!conversationActive(s)) return;
  // A message with an id belongs to one take: a dictation's id is never ours.
  if ("id" in message && message.id !== undefined && message.id !== s.listenId) return;

  switch (message.t) {
    case "listening":
      run.state = { ...s, duplex: message.duplex ?? s.duplex };
      return;
    case "level":
      run.state = { ...s, dbfs: message.dbfs };
      return;
    case "utter":
      run.state = {
        ...s,
        endpoint: foldEndpoint.init(),
        lastVadMs: 0,
        // A pause inside a take announces again: the take is the same one.
        takeAt: takeOpen(s) ? s.takeAt : atMs,
      };
      run.queue.push({ type: "utter", atMs });
      return;
    case "vad": {
      if (s.endpoint === null || s.listenId === null) return;
      // A `stop` sets the helper's clock back to the finished take's length: that
      // one window has no duration here, it is never a long silence.
      const window = Math.max(0, message.ms - s.lastVadMs);
      const step = foldEndpoint.step(
        s.endpoint,
        { kind: "window", ms: window, speech: message.p >= 0.5 },
        {
          ...ENDPOINT_EDGE_DEFAULTS.mac,
          floorMs: s.settings.silenceMs,
          // The setting is the one wait: a longer one is not cut by the hard stop.
          hardStopMs: Math.max(ENDPOINT_EDGE_DEFAULTS.mac.hardStopMs, s.settings.silenceMs),
        },
      );
      run.state = { ...s, endpoint: step.state, lastVadMs: message.ms };
      if (step.action === "stop") {
        run.state = { ...run.state, stopsInFlight: s.stopsInFlight + 1 };
        run.effects.push({ kind: "helper", command: stopCommand(s.listenId) });
      }
      return;
    }
    case "final": {
      const empty = message.text.trim() === "";
      // The reducer's `bargein{transcriptEmpty}` goes BEFORE the send it decides.
      if (s.pendingBargeAt !== null) {
        run.queue.push({ type: "bargein", atMs: s.pendingBargeAt, transcriptEmpty: empty });
      }
      // The helper announces new speech from its audio queue while it still
      // finishes this transcript: `stop`, `utter`, `final`. That take is the rest
      // of the sentence and keeps its own end; wiping it here would leave the
      // words in the helper, to be sent in front of the NEXT command.
      const newer = s.stopsInFlight > 0 && takeOpen(s);
      run.state = {
        ...s,
        ...(newer ? {} : { endpoint: null, lastVadMs: 0 }),
        stopsInFlight: Math.max(0, s.stopsInFlight - 1),
        pendingBargeAt: null,
      };
      run.queue.push({ type: "final", text: message.text, lang: message.lang ?? null });
      return;
    }
    case "speaking":
      run.queue.push({ type: "speaking", seq: message.seq });
      return;
    case "spoken":
      run.queue.push({ type: "spoken", seq: message.seq });
      return;
    case "bargein":
      // The helper already hushed itself: stop the rest of the reply at once.
      run.queue.push({ type: "stopSpeech", source: "edge" });
      // Only a barge-in the model still wants counts toward F1 (decision 3).
      if (s.bargeInSent && s.model.bargeIn) run.state = { ...s, pendingBargeAt: atMs };
      return;
    case "route":
      run.state = { ...s, duplex: message.duplex ?? s.duplex };
      // A pulled AirPod drops the playback with hush semantics (helper side).
      if (message.reason === "config_change")
        run.queue.push({ type: "stopSpeech", source: "edge" });
      return;
    case "error":
      onError(run, message.code, message.message, atMs, fatalNotice);
      return;
    default:
      return;
  }
}

function onError(
  run: Run,
  code: string,
  message: string,
  atMs: number,
  fatalNotice: (code: string, message: string) => string,
): void {
  const s = run.state;
  if (code === "tts_failed" || code === "voice_missing") {
    // The helper still answers `spoken{seq}`; the person hears about it once.
    if (s.noticed.includes(code)) return;
    run.state = { ...s, noticed: [...s.noticed, code] };
    run.effects.push({
      kind: "notice",
      level: "warning",
      text:
        code === "voice_missing"
          ? "the chosen voice is not installed: using the default voice"
          : "the voice could not speak that: the text is on screen",
    });
    return;
  }
  if (code === "stt_failed") {
    run.state = { ...s, stopsInFlight: Math.max(0, s.stopsInFlight - 1) };
    run.queue.push({ type: "recognitionFailed", atMs });
    return;
  }
  if (FATAL_CODES.has(code)) {
    run.effects.push({ kind: "notice", level: "warning", text: fatalNotice(code, message) });
    // Mode off: hush + unlisten through the reducer, so the ordering is the core's.
    run.queue.push({ type: "toggle" });
    return;
  }
  run.effects.push({ kind: "notice", level: "warning", text: message });
}

/** Run queued events through the reducer and map its commands to effects. */
function drain(run: Run): void {
  let guard = 0;
  while (run.queue.length > 0 && guard++ < 200) {
    const event = run.queue.shift();
    if (event === undefined) break;
    const step = conversationReducer(run.state.model, event);
    run.state = { ...run.state, model: step.model };
    for (const command of step.commands) mapCommand(run, command);
  }
  releaseHeld(run);
}

/**
 * Built-in speakers are half-duplex: the helper mutes the mic while it plays. A
 * reply to the first half of a sentence that starts while the person says the
 * second one would cut it, so it waits for the take to close.
 */
function holdsSpeech(s: AdapterState): boolean {
  return takeOpen(s) && s.takeAt !== null && s.model.state !== "paused";
}

/** Speak what waited, in order; what was stopped meanwhile is no longer in flight. */
function releaseHeld(run: Run): void {
  const s = run.state;
  if (s.held.length === 0 || holdsSpeech(s)) return;
  run.state = { ...s, held: [] };
  for (const { seq, command } of s.held) {
    if (s.model.speech.inFlight.includes(seq)) run.effects.push({ kind: "helper", command });
  }
}

function mapCommand(run: Run, command: ConversationCommand): void {
  const s = run.state;
  switch (command.cmd) {
    case "prompt":
      run.effects.push({ kind: "send", text: command.text, voice: command.voice });
      return;
    case "enqueue":
      run.effects.push({ kind: "steer", text: command.text, voice: command.voice });
      return;
    case "fieldInsert":
      run.effects.push({ kind: "fieldInsert", text: command.text });
      return;
    case "notice":
      run.effects.push({ kind: "notice", text: command.text, level: "info" });
      return;
    case "speak": {
      if (s.settings.tts === "off") {
        // Nothing reaches the helper: answer the seq locally so the mode never sticks.
        run.queue.push({ type: "spoken", seq: command.seq });
        return;
      }
      const lang = spokenLang({ utterance: s.model.lang, setting: s.model.langSetting });
      const speak = speakCommand(command.seq, command.text, lang);
      if (holdsSpeech(s)) {
        run.state = { ...s, held: [...s.held, { seq: command.seq, command: speak }] };
        return;
      }
      releaseHeld(run);
      run.effects.push({ kind: "helper", command: speak });
      return;
    }
    case "bargeIn":
      run.state = { ...s, bargeInSent: command.enabled };
      run.effects.push({
        kind: "helper",
        command: duplexCommand(command.enabled ? "auto" : "half"),
      });
      return;
    case "hush":
      run.effects.push({ kind: "helper", command: hushCommand() });
      return;
    case "listen": {
      const id = s.nextId;
      run.state = {
        ...s,
        listenId: id,
        nextId: id + 1,
        endpoint: null,
        lastVadMs: 0,
        stopsInFlight: 0,
        takeAt: null,
        held: [],
        pendingBargeAt: null,
        noticed: [],
      };
      run.effects.push({ kind: "helper", command: listenCommand(id, s.settings.language) });
      return;
    }
    case "unlisten":
      if (s.listenId !== null) {
        run.effects.push({ kind: "helper", command: unlistenCommand(s.listenId) });
      }
      run.state = { ...run.state, listenId: null, endpoint: null, held: [], pendingBargeAt: null };
      return;
  }
}
