/**
 * The phone's step rail in the browser (docs/feat/web-v2-rail.md). Components
 * only render the view-models of `step-view.ts`; geometry is `rail-vars.ts`,
 * keyframes `motion-css.ts`, and the animate/steady decision is the phone's
 * (`runningDotLook`, `thinkingLook`, `thoughtLook`).
 */
import { type CSSProperties, type ReactNode, useState } from "react";
import { STEP_BLINK_LOOP_MS, runningDotLook, thoughtLook } from "../../../mobile/src/step-blink.ts";
import { DOT_ORDER, thinkingLook } from "../../../mobile/src/thinking-motion.ts";
import type { ThreadPos } from "../../../mobile/src/tool-steps.ts";
import { liveElapsed } from "../../../mobile/src/tool-summary.ts";
import type { Row } from "../../../mobile/src/transcript-rows.ts";
import { LANE_CLASS } from "../block-lane.ts";
import { phaseDelay } from "../motion-css.ts";
import type { NodeKind } from "../rail-segments.ts";
import { groupChevron, railVars } from "../rail-vars.ts";
import { type Rail, type RailItem, thinkingView } from "../step-view.ts";
import { DiffBody } from "./DiffBody.tsx";

type StepItem = Extract<RailItem, { kind: "step" }>;

const vars = (subline: boolean, node: NodeKind = "dot"): CSSProperties =>
  railVars(subline, node) as CSSProperties;

/** One shared blink phase: the delay is taken from the wall clock when the dot mounts. */
function useBlinkDelay(): number {
  const [delay] = useState(() => phaseDelay(Date.now(), STEP_BLINK_LOOP_MS));
  return delay;
}

function Threads({ thread }: { readonly thread: ThreadPos }) {
  return (
    <>
      {thread.up ? <span className="wv-up" aria-hidden="true" /> : null}
      {thread.down ? <span className="wv-down" aria-hidden="true" /> : null}
    </>
  );
}

function Dot({ dot, reduce }: { readonly dot: StepItem["view"]["dot"]; readonly reduce: boolean }) {
  const delay = useBlinkDelay();
  const blink = dot === "running" && runningDotLook(reduce).blink;
  return (
    <span
      className={`wv-node wv-node-${dot}${blink ? " wv-blink" : ""}`}
      {...(blink ? { "data-animate": "blink", style: { animationDelay: `${delay}ms` } } : {})}
      aria-hidden="true"
    />
  );
}

export function StepRow({
  item,
  now,
  reduce,
  onToggle,
}: {
  readonly item: StepItem;
  readonly now: number;
  readonly reduce: boolean;
  readonly onToggle: (key: string) => void;
}) {
  const { view, row } = item;
  const stacked = view.subline !== null;
  const clock = view.live && row.at !== undefined ? liveElapsed(Math.max(0, now - row.at)) : "";
  const shimmer = view.shimmer && !reduce;
  const body = item.open && view.tappable;
  return (
    <div
      className={`row ${LANE_CLASS.wide} wv-step`}
      style={vars(stacked)}
      data-dot={view.dot}
      {...(stacked ? { "data-stack": "true" } : {})}
    >
      <Threads thread={item.thread} />
      <Dot dot={view.dot} reduce={reduce} />
      {stacked ? <span className="wv-branch" aria-hidden="true" /> : null}
      <button
        type="button"
        className="wv-step-btn"
        aria-expanded={view.tappable ? item.open : undefined}
        aria-label={view.a11yLabel}
        disabled={!view.tappable}
        onClick={() => onToggle(row.key)}
      >
        <span className="wv-line">
          <span
            className={`wv-intent${shimmer ? " wv-shimmer" : ""}`}
            {...(shimmer ? { "data-animate": "shimmer" } : {})}
          >
            {view.name.server !== undefined ? (
              <span className="wv-server">{view.name.server} · </span>
            ) : null}
            {view.name.tool}
          </span>
          {view.note !== "" ? <span className="wv-sub">{view.note}</span> : null}
          {view.subtitle !== "" ? <span className="wv-sub wv-mono">{view.subtitle}</span> : null}
          {view.subtitleTail !== undefined ? (
            <span className="wv-tail wv-mono">{view.subtitleTail}</span>
          ) : null}
          <span className={`wv-word${view.trailingRed ? " wv-red" : ""}`}>
            {item.word}
            {clock !== "" ? ` ${clock}` : ""}
          </span>
        </span>
        {stacked ? (
          <span className="wv-line wv-subline">
            <span className="wv-cmd wv-mono">{view.subline}</span>
            {view.exitSuffix !== null ? (
              <span className="wv-exit wv-mono">{view.exitSuffix}</span>
            ) : null}
          </span>
        ) : null}
      </button>
      {body ? <StepBody item={item} /> : null}
    </div>
  );
}

function StepBody({ item }: { readonly item: StepItem }) {
  const { view, row } = item;
  if (row.diff !== undefined) return <DiffBody diff={row.diff} />;
  if (item.fileFallback !== null) {
    return item.fileFallback === "" ? null : (
      <pre className="code wv-body">{item.fileFallback}</pre>
    );
  }
  return (
    <div className="wv-body">
      {view.command.length > 0 ? <pre className="code">{view.command.join("\n")}</pre> : null}
      {view.output !== null ? (
        <pre className="code">
          {view.output.hidden > 0 ? `… ${view.output.hidden} earlier lines\n` : ""}
          {view.output.text}
        </pre>
      ) : null}
    </div>
  );
}

export function GroupHeader({
  text,
  expanded,
  onToggle,
}: {
  readonly text: string;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}) {
  const turn = groupChevron(expanded);
  return (
    <div className={`row ${LANE_CLASS.wide} wv-head-row`} style={vars(false)}>
      <button type="button" className="wv-head" aria-expanded={expanded} onClick={onToggle}>
        <span
          className="wv-chev"
          aria-hidden="true"
          style={{ transform: `rotate(${turn.deg}deg)` }}
          data-open={expanded}
        >
          ❯
        </span>
        <span className="wv-head-text">{text}</span>
      </button>
    </div>
  );
}

/** The live ∴ glyph: three dots, each on its own breath unless Reduce Motion (then solid accent). */
function Therefore({ reduce }: { readonly reduce: boolean }) {
  const animate = thinkingLook(reduce).animate;
  return (
    <span className="wv-therefore" aria-hidden="true">
      {DOT_ORDER.map((pos, i) => (
        <i
          key={pos}
          className={`wv-tdot wv-tdot-${pos}${animate ? ` wv-breathe-${i}` : ""}`}
          {...(animate ? { "data-animate": "breathe" } : {})}
        />
      ))}
    </span>
  );
}

export function ThoughtRow({ item }: { readonly item: Extract<RailItem, { kind: "thought" }> }) {
  return (
    <div
      className={`row ${LANE_CLASS.wide} wv-step wv-thought`}
      style={vars(false)}
      aria-label={item.a11yLabel}
    >
      <Threads thread={item.thread} />
      <span className={`wv-node wv-ring-${thoughtLook(false).ring}`} aria-hidden="true" />
      <div className="wv-step-btn wv-static">
        <span className="wv-line">
          <span className="wv-intent wv-italic">{item.label}</span>
        </span>
      </div>
    </div>
  );
}

export function ThinkingRow({
  since,
  up,
  now,
  reduce,
}: {
  readonly since: number | undefined;
  readonly up: boolean;
  readonly now: number;
  readonly reduce: boolean;
}) {
  const look = thinkingLook(reduce);
  const v = thinkingView(since, now);
  return (
    <div className={`row ${LANE_CLASS.wide} wv-step wv-thinking`} style={vars(false, "therefore")}>
      <Threads thread={{ up, down: false }} />
      <Therefore reduce={reduce} />
      <output className="wv-step-btn wv-static">
        <span className="wv-line">
          <span
            className={`wv-intent${look.animate ? " wv-shimmer" : ""}`}
            {...(look.animate ? { "data-animate": "shimmer" } : {})}
          >
            {v.word}
          </span>
          {v.seconds !== "" ? <span className="wv-clock">{v.seconds}</span> : null}
        </span>
      </output>
    </div>
  );
}

export function ContextRow({ item }: { readonly item: Extract<RailItem, { kind: "context" }> }) {
  const row = item.row;
  return (
    <div className={`row ${LANE_CLASS.wide} wv-step wv-context`} style={vars(false)}>
      <Threads thread={item.thread} />
      <span className="wv-node wv-node-ok" aria-hidden="true" />
      <div className="wv-step-btn wv-static">
        <span className="wv-line">
          <span className="wv-intent">
            {row.event === "compact" ? "⇣ Context compacted" : "↻ Context reset"}
            {row.figures !== undefined ? ` · ${row.figures}` : ""}
          </span>
        </span>
      </div>
    </div>
  );
}

/** The transcript body: the phone's projection drawn as the rail; other rows go to `renderRow`. */
export function RailTranscript({
  rail,
  now,
  reduce,
  onToggleGroup,
  onToggleStep,
  renderRow,
}: {
  readonly rail: Rail;
  readonly now: number;
  readonly reduce: boolean;
  readonly onToggleGroup: (groupKey: string) => void;
  readonly onToggleStep: (key: string) => void;
  readonly renderRow: (row: Row) => ReactNode;
}) {
  return (
    <>
      {rail.items.map((item) => {
        switch (item.kind) {
          case "row":
            return renderRow(item.row);
          case "groupHeader":
            return (
              <GroupHeader
                key={item.key}
                text={item.text}
                expanded={item.expanded}
                onToggle={() => onToggleGroup(item.groupKey)}
              />
            );
          case "step":
            return (
              <StepRow
                key={item.key}
                item={item}
                now={now}
                reduce={reduce}
                onToggle={onToggleStep}
              />
            );
          case "thought":
            return <ThoughtRow key={item.key} item={item} />;
          case "context":
            return <ContextRow key={item.key} item={item} />;
        }
      })}
      {rail.tail !== null ? (
        <ThinkingRow since={rail.tail.since} up={rail.tail.up} now={now} reduce={reduce} />
      ) : null}
    </>
  );
}
