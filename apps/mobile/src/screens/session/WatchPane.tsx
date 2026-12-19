/**
 * «Watch a window» on the session screen (docs/feat/desktop-live-view-phone.md).
 * It follows the `watch` slice ALONE: the countdown ticks here every second, and
 * neither the hub nor the transcript may wake for it.
 *
 * The modal is down while a native sheet is wanted or up (a stale RN `Modal`
 * wedges every later formSheet, F6) and while the app is locked or inactive; the
 * model is told, so the stream stops with it and the view stays open.
 */
import { type JSX, memo, useEffect } from "react";
import type { SessionStore } from "../../session-store.ts";
import type { Palette } from "../../theme.ts";
import { useSlice } from "../../use-slice.ts";
import { DesktopViewScreen } from "../DesktopViewScreen.tsx";
import type { PaneActionsRef } from "./actions.ts";

interface WatchPaneProps {
  readonly store: SessionStore;
  readonly palette: Palette;
  readonly actions: PaneActionsRef;
  readonly covered: boolean;
}

export const WatchPane = memo(function WatchPane({
  store,
  palette,
  actions,
  covered,
}: WatchPaneProps): JSX.Element | null {
  const view = useSlice(store, "watch").desktopView;
  const { watch } = actions.current.controller;
  const shown = view !== null && !covered;
  useEffect(() => {
    watch.setShown(shown);
  }, [watch, shown]);
  return <DesktopViewScreen palette={palette} view={view} visible={shown} actions={watch} />;
});
