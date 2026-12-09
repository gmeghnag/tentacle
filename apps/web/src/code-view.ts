/**
 * A fenced code block for the page (docs/feat/web-chat-polish.md §1): the
 * phone's `codeBlockView` (lines, never wrapped, highlighting gated by size and
 * a fixed grammar set) plus ONE of five fixed token classes per span. A
 * highlight.js scope is model-shaped text, so it never becomes a class name
 * itself: an unknown scope is plain. Colours carry no meaning. Pure.
 */
import { codeBlockView } from "../../mobile/src/code-block.ts";

export type TokenClass = "tok-k" | "tok-s" | "tok-c" | "tok-n" | "tok-t";

const BY_HEAD: Readonly<Record<string, TokenClass>> = {
  keyword: "tok-k",
  built_in: "tok-k",
  type: "tok-k",
  string: "tok-s",
  regexp: "tok-s",
  comment: "tok-c",
  quote: "tok-c",
  number: "tok-n",
  literal: "tok-n",
  title: "tok-t",
};

/** `title function_` / `title.class_` → its head (`title`) → a fixed class, or null. */
export function tokenClass(scope: string): TokenClass | null {
  const head = scope.split(/[ .]/)[0] ?? "";
  return Object.hasOwn(BY_HEAD, head) ? (BY_HEAD[head] ?? null) : null;
}

export interface CodeSpan {
  readonly text: string;
  readonly cls: TokenClass | null;
}

export interface CodeViewLine {
  /** 1-based line number (the gutter; never copied). */
  readonly no: number;
  readonly spans: readonly CodeSpan[];
}

export interface CodeView {
  readonly label: string;
  readonly lines: readonly CodeViewLine[];
  /** What Copy writes: the block's raw text, no line numbers. */
  readonly copyText: string;
}

export function codeView(text: string, lang: string | null | undefined): CodeView {
  const view = codeBlockView(text, lang);
  return {
    label: view.label,
    lines: view.lines.map((line, at) => ({
      no: at + 1,
      spans: line.spans.map((s) => ({ text: s.text, cls: tokenClass(s.scope) })),
    })),
    copyText: text,
  };
}
