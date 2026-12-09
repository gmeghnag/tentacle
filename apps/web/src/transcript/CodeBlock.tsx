import { useEffect, useMemo, useState } from "react";
import { codeView } from "../code-view.ts";
import { COPY_IDLE, type CopyEvent, type CopyState, copyButton, copyStep } from "../copy-state.ts";
import { S } from "../strings.ts";

/** The page's clipboard (a test or a preview may pass another). */
export type WriteText = (text: string) => Promise<void>;

const clipboard: WriteText = (text) =>
  typeof navigator !== "undefined" && navigator.clipboard !== undefined
    ? navigator.clipboard.writeText(text)
    : Promise.reject(new Error("no clipboard"));

/** A fenced code block: label + Copy head, a line-number gutter (never copied), spans as text. */
export function CodeBlock({
  text,
  lang,
  writeText = clipboard,
  initial = COPY_IDLE,
}: {
  readonly text: string;
  readonly lang: string | null;
  readonly writeText?: WriteText;
  /** The button's first state (the screenshot preview shows one block «Copied»). */
  readonly initial?: CopyState;
}) {
  const view = useMemo(() => codeView(text, lang), [text, lang]);
  const [copy, setCopy] = useState(initial);
  const step = (event: CopyEvent): void => setCopy((s) => copyStep(s, event));
  useEffect(() => {
    if (copy.kind !== "copied" && copy.kind !== "failed") return;
    // The window's end re-renders the button back to «Copy» (`tick` → idle).
    const id = setTimeout(
      () => setCopy((s) => copyStep(s, { kind: "tick", now: Date.now() })),
      Math.max(0, copy.until - Date.now()),
    );
    return () => clearTimeout(id);
  }, [copy]);
  const button = copyButton(copy, Date.now());
  const press = (): void => {
    step({ kind: "press" });
    writeText(view.copyText).then(
      () => step({ kind: "ok", now: Date.now() }),
      () => step({ kind: "fail", now: Date.now() }),
    );
  };
  return (
    <div className="codeblock">
      <div className="code-head">
        <span className="code-label">{view.label}</span>
        <button
          type="button"
          className="copy"
          aria-label={S.copyLabel}
          aria-live="polite"
          onClick={press}
        >
          <span aria-hidden="true">{button.glyph}</span> {button.word}
        </button>
      </div>
      <pre className="code-body">
        <code>
          {view.lines.map((line) => (
            <span key={line.no} className="code-line">
              <span className="ln" aria-hidden="true">
                {line.no}
              </span>
              {line.spans.map((s, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: spans of one line are never reordered
                <span key={i} className={s.cls ?? undefined}>
                  {s.text}
                </span>
              ))}
              {"\n"}
            </span>
          ))}
        </code>
      </pre>
    </div>
  );
}
