/**
 * The composer's keys (docs/feat/web-app-chat.md §7), one pure decision:
 * Enter sends (idle) or queues (a turn runs), Shift+Enter is a newline, Esc
 * stops a running turn. A key pressed while an IME composes never acts — Enter
 * there confirms the composition, never a half-written word — and a blank
 * Enter does nothing (it is never a stop).
 */
export type KeyAction = "send" | "queue" | "newline" | "stop" | "none";

export interface KeyInput {
  readonly key: string;
  readonly shift: boolean;
  /** `KeyboardEvent.isComposing`. */
  readonly isComposing: boolean;
  /** A turn runs (this page's or another device's). */
  readonly running: boolean;
  readonly text: string;
}

export function keyAction(input: KeyInput): KeyAction {
  if (input.isComposing) {
    return "none";
  }
  if (input.key === "Escape") {
    return input.running ? "stop" : "none";
  }
  if (input.key !== "Enter") {
    return "none";
  }
  if (input.shift) {
    return "newline";
  }
  if (input.text.trim() === "") {
    return "none";
  }
  return input.running ? "queue" : "send";
}
