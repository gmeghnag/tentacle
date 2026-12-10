import type { BubbleAction, PendingBubble } from "../../../mobile/src/compose-queue.ts";
import { toolMeta, toolSummary } from "../../../mobile/src/tool-summary.ts";
import type {
  NoticeRow as NoticeRowT,
  ToolRow as ToolRowT,
} from "../../../mobile/src/transcript-rows.ts";
import { LANE_CLASS } from "../block-lane.ts";
import { S, TONE_WORDS } from "../strings.ts";
import { groupWords } from "../tool-groups.ts";
import type { AskRow } from "../web-asks.ts";
import { DiffBody } from "./DiffBody.tsx";

/** A user message: its text, then one line per attachment (`[image: …]`, `[pdf: …]`). */
export function UserBubble({
  text,
  lines = [],
}: {
  readonly text: string;
  readonly lines?: readonly string[];
}) {
  return (
    <div className={`row ${LANE_CLASS.wide} end`}>
      <div className="bubble">
        {text}
        {lines.map((line, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed, never-reordered list
          <div key={i} className="bubble-attachment">
            {line}
          </div>
        ))}
      </div>
    </div>
  );
}

export function PendingRow({
  bubble,
  onAction,
}: {
  readonly bubble: PendingBubble & { readonly actions: readonly BubbleAction[] };
  readonly onAction: (action: BubbleAction, id: string) => void;
}) {
  return (
    <div className={`row ${LANE_CLASS.wide} end`}>
      <div className="bubble pending">
        <div className="pending-head">
          {bubble.phase === "sending" ? `⇥ ${S.sendingNow}` : `◷ ${S.pending}`}
          {bubble.mine ? "" : ` · ${S.fromOtherDevice}`}
        </div>
        <div>{bubble.text}</div>
        {bubble.actions.length > 0 ? (
          <div className="pending-actions">
            {bubble.actions.map((a) => (
              <button key={a} type="button" onClick={() => onAction(a, bubble.id)}>
                {a === "edit" ? S.edit : a === "send-now" ? S.sendNow : S.cancel}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function ToolRow({ row }: { readonly row: ToolRowT }) {
  return (
    <div className={`row ${LANE_CLASS.wide}`}>
      <ToolDetails row={row} />
    </div>
  );
}

/** «Ran 3 tools · 1 error»: a run of tool rows, closed unless one is live (words, never colour alone). */
export function ToolGroup({ rows }: { readonly rows: readonly ToolRowT[] }) {
  const words = groupWords(rows);
  return (
    <div className={`row ${LANE_CLASS.wide}`}>
      <details className="tool-group" open={words.open}>
        <summary>
          <span className="glyph" aria-hidden="true">
            {words.errors > 0 ? TONE_WORDS.error.glyph : TONE_WORDS.ok.glyph}
          </span>
          <span className="tool-label">{words.summary}</span>
        </summary>
        <div className="tool-group-body">
          {rows.map((row) => (
            <ToolDetails key={row.key} row={row} />
          ))}
        </div>
      </details>
    </div>
  );
}

export function ToolDetails({ row }: { readonly row: ToolRowT }) {
  const meta = toolMeta(row);
  const summary = toolSummary(row);
  const tone = TONE_WORDS[meta.tone];
  return (
    <>
      <details className={`tool tone-${meta.tone}`}>
        <summary>
          <span className="glyph" aria-hidden="true">
            {tone.glyph}
          </span>
          <span className="tool-label">{summary.label}</span>
          {summary.subtitle !== "" ? <span className="tool-sub">{summary.subtitle}</span> : null}
          <span className="tool-word">{tone.word}</span>
          {meta.trailing !== "" ? <span className="tool-trailing">{meta.trailing}</span> : null}
        </summary>
        {row.diff !== undefined ? (
          <DiffBody diff={row.diff} />
        ) : summary.output !== "" ? (
          <pre className="code">{summary.output}</pre>
        ) : null}
      </details>
    </>
  );
}

export function NoticeRow({ row }: { readonly row: NoticeRowT }) {
  return (
    <div className={`row ${LANE_CLASS.prose} notice`}>
      <div>{row.level === "warn" ? `⚠ Warning · ${row.text}` : `ℹ ${row.text}`}</div>
      {row.detail !== undefined ? <div className="notice-detail">{row.detail}</div> : null}
    </div>
  );
}

export function AskWaiting({ ask }: { readonly ask: AskRow }) {
  return (
    <div className={`row ${LANE_CLASS.wide}`}>
      <output className="ask">
        <span className="glyph" aria-hidden="true">
          📱
        </span>
        <span>
          <span className="ask-head">
            {ask.kind === "question" ? S.questionWaiting : S.askWaiting}
          </span>
          <span className="ask-words">{ask.words}</span>
          {ask.asker !== null ? <span className="ask-asker">{ask.asker}</span> : null}
        </span>
      </output>
    </div>
  );
}
