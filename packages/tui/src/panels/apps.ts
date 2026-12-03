/**
 * `/apps` (docs/feat/session-apps-publish.md D10): the session's published
 * pages as a flat list; `s` stops the one under the cursor. Every decision is
 * `apps-view.ts`'s. The stop is the daemon's (`session/app_unpublish`): the row
 * leaves when its `apps` frame says so, never on a local echo.
 */
import { info } from "@tentacle/core";
import type { AppRow } from "@tentacle/protocol";
import {
  type AppsConfirm,
  appStateOf,
  appsKey,
  appsMove,
  appsPress,
  appsView,
  clampCursor,
} from "../apps-view.ts";
import type { LayerStep } from "../keys/contract.ts";
import { NOTHING, consumed } from "../keys/contract.ts";
import type { KeySnapshot } from "../keys/snapshot.ts";
import type { PanelView, TreeAction } from "../tree-panel.ts";
import type { PanelAt, PanelKind } from "./registry.ts";
import type { AppsPanel, OpenPanel } from "./types.ts";

export const appsKind: PanelKind<AppsPanel> = {
  kind: "apps",
  layer: "sessions",
  view: (panel: AppsPanel, at: PanelAt): PanelView =>
    appsView(panel.data, panel.cursor, at.width, at.maxBody, panel.confirm),
  apply: (panel: AppsPanel, action: TreeAction): AppsPanel =>
    action === "up" || action === "down"
      ? { ...panel, cursor: appsMove(panel.cursor, action, panel.data?.length ?? 0) }
      : panel,
  click: (panel: AppsPanel, view: PanelView, bodyIndex: number): AppsPanel => {
    // An app is TWO rows: its summary (`head`) is the one the cursor may land on.
    if (view.rows[bodyIndex]?.kind !== "head") return panel;
    const index = view.start + Math.floor(bodyIndex / 2);
    // A click elsewhere drops the question, as any other key does.
    return index < (panel.data?.length ?? 0)
      ? { ...panel, cursor: index, confirm: undefined }
      : panel;
  },
  key: (panel: AppsPanel, snap: KeySnapshot): LayerStep => {
    const { confirm } = panel;
    const action = appsKey(snap.char, snap.key, confirm !== undefined);
    if (action === "none") return NOTHING;
    if (action === "close") return consumed({ kind: "closePanel" });
    if (action === "up" || action === "down") return consumed({ kind: "applyPanel", action });
    const answered = { kind: "setAppsConfirm" } as const;
    if (confirm !== undefined) {
      if (action !== "yes") return consumed(answered);
      const kind = confirm.action === "republish" ? "republishApp" : "unpublishApp";
      return consumed(answered, { kind, app: confirm.app });
    }
    if (action !== "stop" && action !== "republish" && action !== "unsync") return NOTHING;
    const row = panel.data?.[clampCursor(panel.cursor, panel.data.length)];
    if (row === undefined)
      return consumed({ kind: "pushNotice", text: info("No app on that row.") });
    const press = appsPress(row, action);
    if (press.kind === "notice") return consumed({ kind: "pushNotice", text: press.text });
    if (press.kind === "unsync") return consumed({ kind: "stopAppSync", app: press.app });
    return press.kind === "unpublish"
      ? consumed({ kind: "unpublishApp", app: press.app })
      : consumed({ kind: "setAppsConfirm", confirm: press.confirm });
  },
};

/** An open `/apps` panel follows the daemon's report; the cursor stays in range. */
export const withAppsData = (
  panel: OpenPanel | null,
  rows: readonly AppRow[] | undefined,
): OpenPanel | null =>
  panel?.kind === "apps"
    ? {
        ...panel,
        data: rows,
        cursor: clampCursor(panel.cursor, rows?.length ?? 0),
        // The question holds only while its app is still there, and still offline.
        confirm: rows?.some(
          (row) => row.app === panel.confirm?.app && appStateOf(row.state) === "offline",
        )
          ? panel.confirm
          : undefined,
      }
    : panel;

/** Ask, or drop the question (`confirm` absent), on the open `/apps` panel. */
export const withAppsConfirm = (
  panel: OpenPanel | null,
  confirm: AppsConfirm | undefined,
): OpenPanel | null => (panel?.kind === "apps" ? { ...panel, confirm } : panel);
