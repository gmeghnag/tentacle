/**
 * A `scene3d` tool row on the phone (docs/feat/scene3d-phone-viewer.md): the
 * decisions `ui/scene3d/*` and the transcript branch need, pure and React-free
 * (AGENTS §7). The diagram row's rules (`diagram-row.ts`): a running, failed or
 * denied call, one reopened whose output is not the tool's summary line, and
 * args that do not re-validate here (a pod can forge `rawInput`) keep the
 * generic tool row. A scene of a NEWER spec version shows its caption and an
 * "update the app" line, never a half-drawn scene.
 */
import {
  type SceneChip,
  type SceneMotionDropped,
  type ScenePhysicsDropped,
  type SceneSpec,
  canonicalSceneJson,
  sceneA11y,
  sceneChips,
  summarizeScene,
  validateScene,
  variantIndex,
} from "@tentacle/core";
import { chartLang } from "./chart-hero.ts";
import { type ChartScheme, chartScheme } from "./chart-row.ts";
import { scene3dPosterKey } from "./scene3d-cache.ts";
import { scene3dCaption, scene3dUiWords } from "./scene3d-display.ts";
import type { Scene3dPosterJob } from "./scene3d-render-service.ts";
import type { Palette } from "./theme.ts";

/** The tool's name (`packages/tools/src/scene3d.ts`). The app never imports `tools`. */
export const SCENE3D_TOOL = "scene3d";

/** The tool's result line starts so (`summarizeScene`'s `Scene "<title>": …`). */
export const SCENE3D_RESULT_PREFIX = 'Scene "';

/** The poster's aspect (Row A: 4:3). */
export const SCENE3D_POSTER_ASPECT = 4 / 3;

// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting them is the point
const CONTROLS = /[\u0000-\u001f\u007f-\u009f]/g;
const HEX = /^#[0-9a-fA-F]{6}$/;

export interface Scene3dToolRow {
  readonly name: string;
  readonly args: string;
  readonly status: string;
  readonly output?: string;
}

export interface Scene3dRowOptions {
  readonly palette: Palette;
  /** The poster's width in points. */
  readonly width: number;
  readonly pixelRatio: number;
  readonly locale: string;
  /** The preset the row shows (null = base), kept in memory by the row. */
  readonly selected: number | null;
}

export type Scene3dA11yAction =
  | { readonly name: "activate"; readonly label: string }
  | { readonly name: `preset-${string}`; readonly label: string; readonly variant: number | null }
  | { readonly name: "describe"; readonly label: string };

export type Scene3dRowView =
  | { readonly kind: "newer"; readonly caption: string; readonly message: string }
  | {
      readonly kind: "scene";
      readonly title: string;
      readonly caption: string;
      readonly spec: SceneSpec;
      readonly canonical: string;
      readonly selected: number | null;
      readonly locale: "it" | "en";
      readonly chips: SceneChip[];
      readonly scheme: ChartScheme;
      readonly background: string;
      /** One element for VoiceOver: what the scene is (also «Mostra descrizione»). */
      readonly a11yLabel: string;
      readonly a11yActions: Scene3dA11yAction[];
      readonly skippedNote: string | null;
      /** The client dropped the physics block: drawn static, with a notice (OD8). */
      readonly physicsDropped: ScenePhysicsDropped | null;
      /** The client dropped the motion block: drawn static at t = 0, with the notice. */
      readonly motionDropped: SceneMotionDropped | null;
      readonly poster: Scene3dPosterJob;
    };

/** The name/status/output half of the decision (the args' validity is the other). */
function drawsAsScene(tool: Scene3dToolRow): boolean {
  if (tool.name !== SCENE3D_TOOL) return false;
  if (tool.status === "running" || tool.status === "queued") return false;
  if (tool.status === "error" || tool.status === "denied") return false;
  return tool.output?.startsWith(SCENE3D_RESULT_PREFIX) === true;
}

const clean = (title: string): string => title.replace(CONTROLS, " ").trim();

/**
 * Validations already done, by the call's args: a row re-renders on every
 * transcript update and the args are up to 64 KiB. Bounded; oldest first.
 */
type Checked = { r: ReturnType<typeof validateScene>; raw: unknown; canonical: string | null };
const checked = new Map<string, Checked>();
const CHECKED_MAX = 16;

function check(args: string): Checked | null {
  const hit = checked.get(args);
  if (hit !== undefined) return hit;
  let raw: unknown;
  try {
    raw = JSON.parse(args);
  } catch {
    return null;
  }
  const r = validateScene(raw, { mode: "client" });
  const out = { r, raw, canonical: r.ok ? canonicalSceneJson(r.spec) : null };
  checked.set(args, out);
  if (checked.size > CHECKED_MAX) {
    const oldest = checked.keys().next().value;
    if (oldest !== undefined) checked.delete(oldest);
  }
  return out;
}

/**
 * The page colour a scene is drawn on: the palette's, through a HEX guard (it
 * reaches the WebView's page), else black/white for the scheme.
 */
export function scene3dBackground(palette: Palette, scheme: ChartScheme): string {
  return HEX.test(palette.page)
    ? palette.page.toLowerCase()
    : scheme === "dark"
      ? "#000000"
      : "#ffffff";
}

/** Everything the scene row draws, or null (the generic tool row). */
export function scene3dRowView(
  tool: Scene3dToolRow,
  options: Scene3dRowOptions,
): Scene3dRowView | null {
  if (!drawsAsScene(tool)) return null;
  return scene3dSceneView(tool.args, options);
}

/**
 * The scene's view from its JSON alone — no tool status, no result line (the
 * artifact viewer has only the bytes: docs/feat/scene3d-gallery.md). Null when
 * the text is not JSON or does not re-validate here (a pod can forge it).
 */
export function scene3dSceneView(args: string, options: Scene3dRowOptions): Scene3dRowView | null {
  const c = check(args);
  if (c === null) return null;
  const { r, raw } = c;
  const words = scene3dUiWords(options.locale);
  if (!r.ok) {
    if (r.reason !== "newer") return null;
    const title = (raw as { title?: unknown }).title;
    const caption =
      typeof title === "string" && clean(title) !== "" ? clean(title).slice(0, 80) : "";
    return { kind: "newer", caption: scene3dCaption(caption || "—"), message: words.newer };
  }
  const spec = r.spec;
  const title = clean(spec.title);
  const locale = chartLang(options.locale);
  const selected = variantIndex(spec, options.selected);
  const scheme = chartScheme(options.palette);
  const background = scene3dBackground(options.palette, scheme);
  const ratio =
    Number.isFinite(options.pixelRatio) && options.pixelRatio > 0 ? options.pixelRatio : 1;
  const width = Math.max(16, Math.min(2048, Math.round(options.width * Math.min(ratio, 3))));
  const height = Math.max(16, Math.round(width / SCENE3D_POSTER_ASPECT));
  const canonical = c.canonical ?? canonicalSceneJson(spec);
  const chips = sceneChips(spec, selected, locale);
  const a11yLabel = sceneA11y(spec, summarizeScene(spec), locale).replace(CONTROLS, " ");
  return {
    kind: "scene",
    title,
    caption: scene3dCaption(title),
    spec,
    canonical,
    selected,
    locale,
    chips,
    scheme,
    background,
    a11yLabel,
    a11yActions: [
      { name: "activate", label: words.fullScreen },
      ...chips.map((c) => ({
        name: `preset-${c.variant ?? "base"}` as const,
        label: words.open(c.label),
        variant: c.variant,
      })),
      { name: "describe", label: words.describe },
    ],
    skippedNote: r.skipped > 0 ? words.skipped(r.skipped) : null,
    physicsDropped: r.physicsDropped ?? null,
    motionDropped: r.motionDropped ?? null,
    poster: {
      key: scene3dPosterKey({ canonical, scheme, background, variant: selected, width, height }),
      canonical,
      variant: selected,
      width,
      height,
      background,
    },
  };
}
