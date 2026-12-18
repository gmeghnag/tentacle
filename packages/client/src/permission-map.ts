/**
 * Client-side permission helpers: the reply / answer text as it may go on the
 * wire, and what a failed answer means. Which option an answer selects is the
 * router's `optionFor` (docs/feat/generic-ask-wire.md).
 */
import type { AnswerLostCause } from "@tentacle/core";
import { MAX_ASK_REPLY_CHARS, MAX_PERMISSION_REPLY_CHARS } from "@tentacle/protocol";
import { DomainErrorCode, RpcError } from "@tentacle/transport";
import { SessionLostError } from "./session-lost.ts";

// biome-ignore lint/suspicious/noControlCharactersInRegex: dropping them is the point
const CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

/**
 * A reply as it may go on the wire (docs/feat/permission-reply.md), shared by
 * every frontend: CRLF/CR → LF, control characters dropped but `\n` and `\t`,
 * trimmed, clamped to `maxChars` (never above `MAX_PERMISSION_REPLY_CHARS`: a
 * pod may advertise anything). Nothing left → null (a plain No).
 */
export function normalizePermissionReply(text: string, maxChars: number): string | null {
  return normalizeText(text, maxChars, MAX_PERMISSION_REPLY_CHARS);
}

/**
 * The words of ANY ask's reply option as they may go on the wire
 * (docs/feat/generic-ask-questions.md OD3): the same cleaning, clamped to the
 * ask's own `maxChars` and never above the wire's `MAX_ASK_REPLY_CHARS` — a
 * refusal's reply (the daemon advertises 2000) or a question's answer (4000).
 * Nothing left → null (nothing to send).
 */
export function normalizeAskReply(text: string, maxChars: number): string | null {
  return normalizeText(text, maxChars, MAX_ASK_REPLY_CHARS);
}

function normalizeText(text: string, maxChars: number, cap: number): string | null {
  const limit = Math.max(0, Math.min(Math.floor(maxChars), cap));
  const clean = text.replace(/\r\n?/g, "\n").replace(CONTROLS, "").trim().slice(0, limit).trimEnd();
  return clean === "" ? null : clean;
}

/**
 * Why a sent reply's `session/resolve_permission` failed, as the person is
 * told (`onAnswerLost`): no longer pending → `settled` (another answer won);
 * the session recreated mid-send → `session-lost` (it may have arrived);
 * anything else → `failed`.
 */
export function answerLostCause(error: unknown): AnswerLostCause {
  if (error instanceof SessionLostError) {
    return "session-lost";
  }
  if (error instanceof RpcError && error.code === DomainErrorCode.PermissionNotPending) {
    return "settled";
  }
  return "failed";
}

/**
 * What a failed keyed `session/resolve_permission` means to a decision made
 * outside the prompt — an iPhone notification's Approve / Deny / Reply
 * (docs/feat/mobile-notifications.md Design 5, F2). Same three cases as
 * {@link answerLostCause}, said in that path's vocabulary: another answer won
 * (`not-pending`, nothing to do), the session was recreated mid-send
 * (`session-lost`: it MAY have arrived), or it was not delivered (`failed`).
 * Pure, so the mapping is pinned without a live link.
 */
export function notificationAnswerOutcome(
  error: unknown,
): "not-pending" | "session-lost" | "failed" {
  const cause = answerLostCause(error);
  if (cause === "settled") {
    return "not-pending";
  }
  return cause === "session-lost" ? "session-lost" : "failed";
}
