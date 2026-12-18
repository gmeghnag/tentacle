/**
 * Every word the page shows (docs/feat/web-app-chat.md §6): English only, and
 * meaning never carried by hue alone (the owner is colour-blind) — each tool
 * tone has a glyph AND a word, each link state a word.
 */
import type { LinkStatus } from "@tentacle/client";
import type { WasmPqRefusal } from "@tentacle/transport/pq-wasm";
import type { WebPqRefusal } from "@tentacle/transport/pq-webcrypto";
import type { ToolTone } from "../../mobile/src/tool-summary.ts";
import type { EndedWhy, PqRefusals } from "./page.ts";

export const S = {
  landingTitle: "Continue in tentacle from this browser",
  landingHow: "On your phone open tentacle → Settings → Connect a browser, and scan this code.",
  landingFooter: "No key stays on this computer when you close the tab.",
  preparing: "Preparing a code…",
  qrLabel: "QR code to scan with the tentacle app on your phone",
  compareWaiting: "Waiting for confirmation…",
  linkExpired: "This code expired before it was confirmed.",
  linkRefused: "The phone did not connect this browser.",
  startAgain: "Start again",
  detecting: "Checking this browser…",
  unsupportedTitle: "This browser cannot be used yet",
  unsupportedBase:
    "This browser cannot run the post-quantum cryptography tentacle needs. Use an up-to-date Chrome, Edge or Firefox.",
  connecting: "Connecting to your computer…",
  askWaiting: "Waiting for approval on your phone",
  questionWaiting: "Waiting for your answer on the phone",
  askChoices: "It can be answered with",
  askRisk: "RISK",
  askRiskPhone: "Confirm it on your phone: it needs a deliberate hold there",
  askOtherDevice: "This needs another device",
  attachLabel: "Attach",
  attachTitle: "Attach photos or PDFs",
  attachReadOnly: "Read-only access — attachments need Chat access",
  attachUploading: "Uploading",
  removeChip: "Remove",
  composerPlaceholder: "Message tentacle",
  composerLabel: "Message",
  send: "Send",
  queue: "Queue",
  stop: "Stop",
  pending: "Pending · next step",
  sendingNow: "Sending now",
  edit: "Edit",
  sendNow: "Send now",
  cancel: "Cancel",
  fromOtherDevice: "from another device",
  othersReturned: "Back with another device (take it there):",
  thinking: "Thinking",
  running: "Working…",
  sessionClosed: "This session was closed on the computer.",
  untitled: "Session",
  newMessages: "New messages",
  jumpToLatest: "Jump to latest",
  agentsTitle: "Agents in this session",
  disconnect: "Disconnect this browser",
  disconnectFootnote: "Closing the tab erases the keys.",
  copyLabel: "Copy this code",
} as const;

const REFUSAL: Readonly<Record<WebPqRefusal, string>> = {
  "no-webcrypto": "This page has no WebCrypto (is it served over https?).",
  "no-ml-kem": "ML-KEM (post-quantum key exchange) is missing.",
  "no-ml-dsa": "ML-DSA (post-quantum signatures) is missing.",
  "context-ignored": "ML-DSA ignores the signature context, so it cannot be trusted.",
  "key-extractable": "The browser would let the private key be exported, so it cannot be trusted.",
};

const WASM_REFUSAL: Readonly<Record<WasmPqRefusal, string>> = {
  "no-wasm": "WebAssembly is turned off in this browser (for example by Lockdown Mode).",
  "wasm-blocked": "The page's security policy blocked the WebAssembly fallback.",
  "wasm-imports": "The WebAssembly fallback asked for more than it may have, so it was refused.",
  "wasm-failed": "The WebAssembly fallback failed its self-test.",
  "wasm-kat": "The WebAssembly fallback gave a wrong known answer, so it cannot be trusted.",
};

/** The WebAssembly reason (the last path tried), then the built-in one. */
export function unsupportedReason(refusal: PqRefusals): string {
  return `${WASM_REFUSAL[refusal.wasm]} Built-in: ${REFUSAL[refusal.native]}`;
}

const ENDED_BODY: Readonly<Record<EndedWhy, string>> = {
  "expired-or-revoked": "This browser's access expired or was disconnected from the phone.",
  "session-gone": "This session is no longer available on the computer.",
  "relay-unreachable": "This computer is reachable only through a relay this page cannot use.",
  "version-mismatch":
    "This page and tentacle on the computer do not match. Update tentacle on the computer.",
  disconnected: "The connection to the computer ended.",
  left: "This browser's keys are gone.",
};

export function endedLines(why: EndedWhy): {
  readonly title: string;
  readonly body: string;
  readonly hint: string;
} {
  if (why === "left") {
    return {
      title: "Browser disconnected",
      body: ENDED_BODY.left,
      hint: "Scan a new code to continue.",
    };
  }
  return {
    title: "Access ended",
    body: ENDED_BODY[why],
    hint: "Scan the code again to continue.",
  };
}

export function linkWords(status: LinkStatus): string {
  switch (status.state) {
    case "up":
      return "Connected";
    case "reconnecting":
      return "Reconnecting…";
    case "stopped":
      return "Disconnected";
  }
}

/** A tool row's status: a glyph (shape) and a word — never colour alone. */
export const TONE_WORDS: Readonly<
  Record<ToolTone, { readonly glyph: string; readonly word: string }>
> = {
  ok: { glyph: "✓", word: "done" },
  error: { glyph: "✕", word: "failed" },
  running: { glyph: "◌", word: "running" },
  pending: { glyph: "…", word: "waiting" },
};

export function compareLine(sas: string): string {
  return `Check the code on your phone: ${sas}`;
}
