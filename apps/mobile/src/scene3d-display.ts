/**
 * The scene3d UI's words and WebView props (docs/feat/scene3d-phone-viewer.md):
 * pure, so the strings and the security decision are asserted in tests, not in
 * a `.tsx` the harness cannot import (AGENTS §7).
 */
import { htmlViewerProps } from "./artifact-viewer.ts";
import { chartLang } from "./chart-hero.ts";
import type { Scene3dPosterState } from "./scene3d-render-service.ts";
import type { Scene3dA11yAction } from "./scene3d-row.ts";

/**
 * The ONE set of props for BOTH the hidden poster renderer and the full-screen
 * viewer: our generated page, offline (`artifactCsp` with no network), scripts
 * on (three.js needs them), WebAssembly on for Rapier's bundled wasm (only this
 * page, docs/feat/scene3d-physics.md OD2), incognito, no file access.
 */
export function scene3dViewerProps(page: string): ReturnType<typeof htmlViewerProps> {
  return htmlViewerProps({ body: page, network: false, scripts: true, wasm: true });
}

const UI = {
  it: {
    kind: "3D",
    tap: "Tocca per ruotare",
    fullScreen: "Schermo intero",
    loading: "Preparo la scena…",
    failed: "Non riesco a mostrare questa scena",
    describe: "Mostra descrizione",
    close: "Chiudi",
    reset: "Reimposta vista",
    hint: "Trascina per ruotare · pizzica per lo zoom",
    newer: "Questa scena richiede una versione più recente dell'app",
    start: "Avvia",
    pause: "Pausa",
    restart: "Ricomincia",
    physicsUnavailable: "Non riesco ad animare questa scena",
    physicsNewer: "Scena mostrata ferma: aggiorna l'app",
    slower: "Più lento",
    faster: "Più veloce",
    labelsOn: "Etichette sì",
    labelsOff: "Etichette no",
    measures: "Misure",
    open: (preset: string) => `Apri: ${preset}`,
    skipped: (n: number) =>
      n === 1
        ? "1 oggetto non mostrato: aggiorna l'app"
        : `${n} oggetti non mostrati: aggiorna l'app`,
  },
  en: {
    kind: "3D",
    tap: "Tap to rotate",
    fullScreen: "Full screen",
    loading: "Preparing the scene…",
    failed: "Can't show this scene",
    describe: "Show description",
    close: "Close",
    reset: "Reset view",
    hint: "Drag to rotate · pinch to zoom",
    newer: "This scene needs a newer version of the app",
    start: "Start",
    pause: "Pause",
    restart: "Restart",
    physicsUnavailable: "Can't animate this scene",
    physicsNewer: "Scene shown still: update the app",
    slower: "Slower",
    faster: "Faster",
    labelsOn: "Labels on",
    labelsOff: "Labels off",
    measures: "Measures",
    open: (preset: string) => `Open: ${preset}`,
    skipped: (n: number) =>
      n === 1 ? "1 object not shown: update the app" : `${n} objects not shown: update the app`,
  },
} as const;

export type Scene3dUiWords = (typeof UI)["it" | "en"];

/** The scene UI's words, in the chart's language rule (it, else en). */
export function scene3dUiWords(locale: string): Scene3dUiWords {
  return UI[chartLang(locale)];
}

/** What the row's poster box shows for the service's state. */
export function scene3dBlockBody(
  state: Scene3dPosterState | undefined,
): { kind: "loading" } | { kind: "failed" } | { kind: "poster"; uri: string } {
  if (state?.status === "done") return { kind: "poster", uri: state.uri };
  if (state?.status === "failed") return { kind: "failed" };
  return { kind: "loading" };
}

/** How long the full screen waits for the page's `ready` before it says it failed. */
export const SCENE3D_FULL_TIMEOUT_MS = 20_000;

export type Scene3dFullStatus = "loading" | "ready" | "failed";

/**
 * The full screen's status after one event: `ready` only from the page's own
 * `ready` (its first frame drawn); any failure is final; a page still silent at
 * the timeout has failed (never a blank screen forever), a drawn one stays.
 */
export function scene3dFullStatus(
  current: Scene3dFullStatus,
  event: "ready" | "failed" | "timeout",
): Scene3dFullStatus {
  if (current === "failed") return "failed";
  if (event === "timeout") return current === "loading" ? "failed" : current;
  return event;
}

/** A VoiceOver action's effect: open full screen on a preset, or show the description. */
export function scene3dA11yEffect(
  actionName: string,
  actions: readonly Scene3dA11yAction[],
  selected: number | null,
): { open: number | null } | { describe: true } | null {
  const a = actions.find((x) => x.name === actionName);
  if (a === undefined) return null;
  if (a.name === "activate") return { open: selected };
  if (a.name === "describe") return { describe: true };
  return "variant" in a ? { open: a.variant } : null;
}

/** The caption above a scene (Row A): `Titolo · 3D`, mono. */
export function scene3dCaption(title: string): string {
  return `${title} · ${UI.it.kind}`;
}
