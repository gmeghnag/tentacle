/**
 * `/model` and `/profile` (docs/feat/model-providers-s2.md D5,
 * docs/feat/model-providers-s4.md D6): ONE picker panel with a «Model | Profile»
 * control. Every decision is `model-picker.ts`'s / `profile-picker.ts`'s; this
 * descriptor only turns one into the router's `LayerStep`. On the Model tab
 * letters are the filter; on the Profile tab they are consumed as no-ops —
 * never the composer's. Tab switches tabs (a session without profiles keeps
 * Tab as a consumed no-op), each tab keeping its own state.
 */
import type { LayerStep } from "../keys/contract.ts";
import { NOTHING, consumed } from "../keys/contract.ts";
import type { KeySnapshot } from "../keys/snapshot.ts";
import {
  type ModelPickerState,
  itemAtLine,
  modelPickerBusy,
  modelPickerChoice,
  modelPickerKey,
  modelPickerNext,
  modelPickerView,
  modelTabTitle,
} from "../model-picker.ts";
import { splitMouseReports } from "../mouse.ts";
import {
  type PickerTab,
  type ProfileTabState,
  pickerTabs,
  profileBusy,
  profileCursorNext,
  profilePickerChoice,
  profilePickerKey,
  profilePickerView,
} from "../profile-picker.ts";
import type { PanelView, TreeAction } from "../tree-panel.ts";
import type { PanelAt, PanelKind } from "./registry.ts";
import type { ModelPanel, OpenPanel } from "./types.ts";

/** The panel with its picker state replaced (`setModelPanel`); another kind is untouched. */
export const withModelState = (
  panel: OpenPanel | null,
  state: ModelPickerState,
): OpenPanel | null => (panel?.kind === "model" ? { ...panel, state } : panel);

/** The picker on the other tab (`setPickerTab`); only a panel that HAS a Profile tab moves. */
export const withPickerTab = (panel: OpenPanel | null, tab: PickerTab): OpenPanel | null =>
  panel?.kind === "model" && panel.profiles !== undefined ? { ...panel, tab } : panel;

/** A fresh Profile answer keeps a cursor the user already moved (S2-OD2's rule). */
const mergedProfiles = (
  open: ProfileTabState | undefined,
  loaded: ProfileTabState | undefined,
): ProfileTabState | undefined => {
  if (loaded === undefined) {
    return open;
  }
  if (open === undefined || open.result === null) {
    return loaded;
  }
  return loaded.result === null ? open : { ...loaded, cursor: open.cursor };
};

/**
 * A load landing on an open panel. The picker's second answer (S2-OD2: the
 * servers' lists) only refreshes its data: the tab, the cursors and the filter
 * the user already moved are kept. Every other kind is replaced, as before.
 */
export const withLoaded = (panel: OpenPanel | null, loaded: OpenPanel): OpenPanel => {
  if (panel?.kind !== "model" || loaded.kind !== "model") {
    return loaded;
  }
  const profiles = mergedProfiles(panel.profiles, loaded.profiles);
  return {
    ...panel,
    data: loaded.data ?? panel.data,
    ...(profiles !== undefined ? { profiles } : {}),
  };
};

const tabbed = (panel: ModelPanel, view: PanelView, title: string): PanelView =>
  panel.profiles === undefined ? view : { ...view, title, tabs: pickerTabs(panel.tab) };

export const modelKind: PanelKind<ModelPanel> = {
  kind: "model",
  layer: "sessions",
  view: (panel: ModelPanel, at: PanelAt): PanelView => {
    if (panel.tab === "profile" && panel.profiles !== undefined) {
      return tabbed(
        panel,
        profilePickerView(panel.profiles, at.width, at.maxBody),
        "for this session",
      );
    }
    return tabbed(
      panel,
      modelPickerView(panel.data, panel.state, at.width, at.maxBody),
      modelTabTitle(panel.state.filter),
    );
  },
  apply: (panel: ModelPanel, action: TreeAction, _width: number): ModelPanel => {
    if (action !== "up" && action !== "down") {
      return panel;
    }
    if (panel.tab === "profile" && panel.profiles !== undefined) {
      return { ...panel, profiles: profileCursorNext(panel.profiles, action) };
    }
    return { ...panel, state: modelPickerNext(panel.data, panel.state, { kind: action }) };
  },
  click: (panel: ModelPanel, view: PanelView, bodyIndex: number, _width: number): ModelPanel => {
    if (panel.tab === "profile" && panel.profiles !== undefined) {
      const count = panel.profiles.result?.profiles.length ?? 0;
      const index = view.start + bodyIndex;
      return index < count ? { ...panel, profiles: { ...panel.profiles, cursor: index } } : panel;
    }
    const index = itemAtLine(panel.data, panel.state.filter, view.start + bodyIndex);
    return index === undefined ? panel : { ...panel, state: { ...panel.state, cursor: index } };
  },
  key: (panel: ModelPanel, snap: KeySnapshot): LayerStep => {
    // A mouse report is never this picker's KEY (owner 2026-12-09: a click or a
    // drag was typed into the filter as `[<0;101;54M…`). It passes on to the
    // mouse layer, which clicks a row (`click` above) or swallows it.
    if (splitMouseReports(snap.char).reports.length > 0) {
      return NOTHING;
    }
    if (panel.tab === "profile" && panel.profiles !== undefined) {
      return profileKey(panel.profiles, snap);
    }
    const action = modelPickerKey(snap.char, snap.key);
    switch (action.kind) {
      case "none":
        return NOTHING;
      case "close":
        return consumed({ kind: "closePanel" });
      case "tab":
        // No Profile tab in this session: taken so it never reaches the composer.
        return panel.profiles === undefined
          ? consumed()
          : consumed({ kind: "setPickerTab", tab: "profile" });
      case "choose": {
        const choice = modelPickerChoice(panel.data, panel.state);
        if (choice === undefined) {
          return consumed();
        }
        if (choice.current) {
          return consumed({ kind: "closePanel" });
        }
        const busy = modelPickerBusy(snap.running(), snap.compacting());
        if (busy !== undefined) {
          return consumed({ kind: "pushNotice", text: busy });
        }
        return consumed({ kind: "setModel", pick: choice.pick });
      }
      default:
        return consumed({
          kind: "setModelPanel",
          state: modelPickerNext(panel.data, panel.state, action),
        });
    }
  },
};

/** The Profile tab's keys: every key is consumed (S4-OD10, no filter). */
function profileKey(state: ProfileTabState, snap: KeySnapshot): LayerStep {
  const action = profilePickerKey(snap.key);
  switch (action.kind) {
    case "close":
      return consumed({ kind: "closePanel" });
    case "tab":
      return consumed({ kind: "setPickerTab", tab: "model" });
    case "up":
    case "down":
      return consumed({ kind: "applyPanel", action: action.kind });
    case "choose": {
      const choice = profilePickerChoice(state);
      if (choice === undefined) {
        return consumed();
      }
      // S4-OD11: the active one closes, nothing sent.
      if (choice.current) {
        return consumed({ kind: "closePanel" });
      }
      const busy = profileBusy(snap.running(), snap.compacting());
      if (busy !== undefined) {
        return consumed({ kind: "pushNotice", text: busy });
      }
      return consumed({ kind: "setProfile", name: choice.name, label: choice.label });
    }
    default:
      // A chord or a bare control key goes on (Ctrl+C), as on the Model tab;
      // a letter is consumed — never the composer's.
      return snap.key.ctrl || snap.key.meta || snap.char === "" ? NOTHING : consumed();
  }
}
