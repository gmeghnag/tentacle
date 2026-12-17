/**
 * The conversation mode's three feed effects (docs/feat/voice-tui-conversation.md
 * C4), kept out of `App.tsx`: App's effect list is frozen by the
 * app-decomposition slices (its count and order are pinned, and the idle hop
 * effect must stay at its index), so the new subscriptions live in this hook,
 * called at the point where the earlier ones sat. The order React sees is
 * unchanged — a custom hook's effects run inline at its call site.
 *
 * Execution only: what to do with an ask, the link and a press verdict is the
 * pure adapter's (`voice-conversation.ts`) and the press fold's
 * (`voice-press.ts`); `voice.feed` is a no-op while the mode is off.
 */
import { useStdin } from "ink";
import { type MutableRefObject, useEffect, useRef } from "react";
import type { LinkFeed } from "./link-status.ts";
import type { VoiceHandle } from "./useVoice.ts";
import { PRESS_START, type PressState, countPresses } from "./voice-press.ts";

export interface UseVoiceWiringOptions {
  /** The voice handle (its `feed` is the adapter's input, a no-op while off). */
  readonly voice: VoiceHandle;
  /** The daemon connection, when this TUI has one. */
  readonly link?: LinkFeed | undefined;
  /** The pending permission request's tool, if any. */
  readonly askTool?: string | undefined;
  /** The pending permission request's title, if any. */
  readonly askTitle?: string | undefined;
  /** The configured dictation key (`ctrl+r`), whose presses are counted. */
  readonly key: string;
}

export interface VoiceWiring {
  /** The press fold's window state (mutated by the key layer's verdicts). */
  readonly pressStateRef: MutableRefObject<PressState>;
  /** How many presses the LAST raw chunk carried (before Ink collapses it). */
  readonly chunkPressesRef: MutableRefObject<number>;
}

export function useVoiceWiring(options: UseVoiceWiringOptions): VoiceWiring {
  const { voice, link, askTool, askTitle } = options;
  const voiceFeed = voice.feed;

  // The ask the mode speaks (decision on approvals): a pending permission request
  // is fed to the adapter, and its clearing too.
  useEffect(() => {
    if (askTool === undefined || askTitle === undefined) {
      voiceFeed({ kind: "askCleared" });
    } else {
      voiceFeed({ kind: "askPending", ask: { tool: askTool, title: askTitle } });
    }
  }, [askTool, askTitle, voiceFeed]);

  // The link the mode's reply shows (the daemon connection), up or down.
  useEffect(() => {
    if (!link) {
      return;
    }
    return link.onLinkStatus((status) => {
      voiceFeed({ kind: "link", up: status.state === "up" });
    });
  }, [link, voiceFeed]);

  // The press fold's inputs: how many presses the LAST raw chunk carried (counted
  // by a listener that runs before Ink's own, since Ink hands the key layer one
  // key).
  const pressStateRef = useRef<PressState>(PRESS_START);
  const chunkPressesRef = useRef(0);
  const { internal_eventEmitter: stdinEmitter } = useStdin();
  const keyLetter = /^ctrl\+([a-z])$/.exec(options.key)?.[1];
  useEffect(() => {
    if (keyLetter === undefined) return;
    const count = (chunk: unknown): void => {
      chunkPressesRef.current = countPresses(String(chunk), keyLetter);
    };
    stdinEmitter.prependListener("input", count);
    return () => {
      stdinEmitter.removeListener("input", count);
    };
  }, [stdinEmitter, keyLetter]);

  return { pressStateRef, chunkPressesRef };
}
