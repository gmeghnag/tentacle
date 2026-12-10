/**
 * A `chart` tool row drawn inline (docs/feat/web-inline-visuals.md OD2): the
 * phone's layout (`chartRowView`) as an `<svg>` at the column's width, under the
 * title alone (owner rule: the chart takes the row's place with only its title).
 * A dumb renderer — the phone's pure modules decide every mark; colours are
 * attributes (no inline style), series also differ by glyph and dash, never by
 * hue alone. Out (debt): scrub, tap-to-full-screen, the appear animation.
 */
import { useId, useMemo, useState } from "react";
import { tableView } from "../../../mobile/src/chart-interact.ts";
import type { DotShape } from "../../../mobile/src/chart-layout-kit.ts";
import type { LayoutDot, LayoutPath } from "../../../mobile/src/chart-layout.ts";
import {
  type ChartRowView,
  chartRowSpec,
  chartRowView,
  paintColor,
  textColor,
} from "../../../mobile/src/chart-row.ts";
import { darkPalette, lightPalette } from "../../../mobile/src/theme.ts";
import type { ToolRow as ToolRowT } from "../../../mobile/src/transcript-rows.ts";
import { LANE_CLASS, VISUAL_LANE } from "../block-lane.ts";
import { visualWords } from "../visual-web.ts";
import { Table } from "./Table.tsx";
import { useColumnWidth } from "./use-column-width.ts";

const HALO_WIDTH = 3;

function Glyph({
  shape,
  x,
  y,
  r,
  fill,
  outline,
}: {
  readonly shape: DotShape;
  readonly x: number;
  readonly y: number;
  readonly r: number;
  readonly fill: string;
  readonly outline?: string;
}) {
  const paint = outline === undefined ? { fill } : { fill, stroke: outline, strokeWidth: 1.5 };
  if (shape === "square") {
    return <rect x={x - r} y={y - r} width={2 * r} height={2 * r} rx={r * 0.25} {...paint} />;
  }
  if (shape === "triangle") {
    const half = r * 0.95;
    return (
      <path
        d={`M${x},${y - r}L${x + half},${y + r * 0.75}L${x - half},${y + r * 0.75}Z`}
        {...paint}
      />
    );
  }
  return <circle cx={x} cy={y} r={r} {...paint} />;
}

function Plot({ view, uid }: { readonly view: ChartRowView; readonly uid: string }) {
  const { layout, scheme, tokens } = view;
  const color = (p: LayoutPath | LayoutDot) => paintColor(p.paint, scheme, tokens);
  const gradientId = (p: LayoutPath) => `${uid}-g${p.role}${p.series}`;
  return (
    <svg
      className="vis-svg"
      role="img"
      aria-label={layout.summary}
      width={layout.width}
      height={layout.height}
      viewBox={`0 0 ${layout.width} ${layout.height}`}
    >
      <defs>
        {layout.paths.map((p, i, paths) =>
          p.gradient === undefined ||
          paths.findIndex((q) => gradientId(q) === gradientId(p)) !== i ? null : (
            <linearGradient key={gradientId(p)} id={gradientId(p)} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor={color(p)} stopOpacity={p.gradient.from} />
              <stop offset="1" stopColor={color(p)} stopOpacity={p.gradient.to} />
            </linearGradient>
          ),
        )}
      </defs>
      {layout.guides.map((g) => (
        <line
          key={`guide-${g.y}`}
          x1={g.x1}
          y1={g.y}
          x2={g.x2}
          y2={g.y}
          stroke={g.style === "dotted" ? tokens.guide : tokens.guideStrong}
          strokeWidth={1}
          strokeDasharray={g.style === "dotted" ? "1 3" : undefined}
          strokeLinecap="round"
        />
      ))}
      {layout.paths.map((p) =>
        p.strokeWidth !== undefined ? (
          <path
            key={`${p.role}${p.series}:${p.index ?? ""}:${p.d}`}
            d={p.d}
            fill="none"
            stroke={color(p)}
            strokeWidth={p.strokeWidth}
            strokeDasharray={p.dash}
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity={p.opacity}
          />
        ) : (
          <path
            key={`${p.role}${p.series}:${p.index ?? ""}:${p.d}`}
            d={p.d}
            fill={p.gradient === undefined ? color(p) : `url(#${gradientId(p)})`}
            opacity={p.opacity}
          />
        ),
      )}
      {layout.dots.map((d, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: dots are positional
        <g key={i}>
          {d.halo === undefined ? null : (
            <circle cx={d.x} cy={d.y} r={d.halo.r} fill={color(d)} opacity={d.halo.opacity} />
          )}
          {d.ring === undefined ? null : (
            <circle cx={d.x} cy={d.y} r={d.r + d.ring} fill={tokens.surface} />
          )}
          <Glyph
            shape={d.shape ?? "circle"}
            x={d.x}
            y={d.y}
            r={d.r}
            fill={d.hollow === true ? tokens.surface : color(d)}
            {...(d.hollow === true ? { outline: color(d) } : {})}
          />
        </g>
      ))}
      {layout.texts.map((t) => {
        const key = `${t.role}:${t.x}:${t.y}:${t.text}`;
        const base = {
          x: t.x,
          y: t.y,
          fontSize: t.size,
          fontWeight: t.strong === true ? 600 : 400,
          textAnchor: t.anchor,
        } as const;
        const fill = textColor(t, scheme, tokens);
        if (t.halo !== true) {
          return (
            <text key={key} {...base} fill={fill}>
              {t.text}
            </text>
          );
        }
        return (
          <g key={key}>
            <text
              {...base}
              fill={tokens.surface}
              stroke={tokens.surface}
              strokeWidth={HALO_WIDTH}
              strokeLinejoin="round"
              strokeLinecap="round"
            >
              {t.text}
            </text>
            <text {...base} fill={fill}>
              {t.text}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function Legend({ view }: { readonly view: ChartRowView }) {
  const { layout, scheme, tokens } = view;
  if (layout.legend === null) return null;
  return (
    <ul className="vis-legend">
      {layout.legend.map((item) => (
        <li key={item.series}>
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
            <Glyph
              shape={item.shape}
              x={7}
              y={7}
              r={5}
              fill={paintColor(item.paint, scheme, tokens)}
            />
          </svg>
          <span>{item.label}</span>
          {item.value === "" ? null : <span className="vis-legend-value">{item.value}</span>}
        </li>
      ))}
    </ul>
  );
}

function Hero({ view }: { readonly view: ChartRowView }) {
  const { hero } = view.layout;
  return (
    <>
      <div className="vis-hero">
        <span className="vis-hero-num">
          {hero.unitBefore && hero.unit !== "" ? `${hero.unit}${hero.num}` : hero.num}
        </span>
        {!hero.unitBefore && hero.unit !== "" ? (
          <span className="vis-hero-unit">{` ${hero.unit}`}</span>
        ) : null}
        {hero.delta === undefined ? null : <span className="vis-pill">{hero.delta.text}</span>}
        {hero.chip === undefined ? null : <span className="vis-pill">{hero.chip}</span>}
      </div>
      {hero.context === "" ? null : <div className="vis-context">{hero.context}</div>}
    </>
  );
}

/** A chart tool row: the caption alone until the column is measured, then the chart. */
export function ChartRow({
  row,
  dark,
  locale,
  columnWidth,
}: {
  readonly row: ToolRowT;
  readonly dark: boolean;
  readonly locale: string;
  /** The column width before the first measure (tests; 0 = unmeasured). */
  readonly columnWidth?: number;
}) {
  const uid = useId().replace(/[^A-Za-z0-9_-]/g, "");
  const { ref, width } = useColumnWidth(columnWidth ?? 0);
  const [mode, setMode] = useState<"chart" | "table">("chart");
  const palette = dark ? darkPalette : lightPalette;
  const view = chartRowView(row, { width, fontScale: 1, locale, palette });
  const words = visualWords(locale);
  const table = useMemo(
    () => (view === null ? null : tableView(view.spec, view.layout.table, locale)),
    [view, locale],
  );
  return (
    <div className={`row ${LANE_CLASS[VISUAL_LANE]} vis-row vis-chart`} ref={ref}>
      <div className="vis-caption">{view?.title ?? chartRowSpec(row)?.title ?? ""}</div>
      {view === null || table === null ? null : (
        <>
          {view.subtitle === undefined ? null : <div className="vis-context">{view.subtitle}</div>}
          <Hero view={view} />
          <div className="vis-tabs" role="tablist">
            {(["chart", "table"] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={mode === m}
                className="vis-tab"
                onClick={() => setMode(m)}
              >
                {m === "chart" ? words.chart : words.table}
              </button>
            ))}
          </div>
          {mode === "chart" ? (
            <>
              <Legend view={view} />
              <Plot view={view} uid={uid} />
            </>
          ) : (
            <Table header={table.header} rows={table.rows} />
          )}
        </>
      )}
    </div>
  );
}
