/**
 * `/model` (docs/feat/model-providers-s2.md D5): the picker panel. Every
 * decision is `model-picker.ts`'s; this descriptor only turns one into the
 * router's `LayerStep`. Letters are the filter, so the panel consumes them
 * (never the composer's); Tab is reserved for S4's «Model | Profile» control.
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
} from "../model-picker.ts";
import type { PanelView, TreeAction } from "../tree-panel.ts";
import type { PanelAt, PanelKind } from "./registry.ts";
import type { ModelPanel, OpenPanel } from "./types.ts";

/** The panel with its picker state replaced (`setModelPanel`); another kind is untouched. */
export const withModelState = (
  panel: OpenPanel | null,
  state: ModelPickerState,
): OpenPanel | null => (panel?.kind === "model" ? { ...panel, state } : panel);

/**
 * A load landing on an open panel. The picker's second answer (S2-OD2: the
 * servers' lists) only refreshes its data: the cursor and the filter the user
 * already moved are kept. Every other kind is replaced, as before.
 */
export const withLoaded = (panel: OpenPanel | null, loaded: OpenPanel): OpenPanel =>
  panel?.kind === "model" && loaded.kind === "model" ? { ...panel, data: loaded.data } : loaded;

export const modelKind: PanelKind<ModelPanel> = {
  kind: "model",
  layer: "sessions",
  view: (panel: ModelPanel, at: PanelAt): PanelView =>
    modelPickerView(panel.data, panel.state, at.width, at.maxBody),
  apply: (panel: ModelPanel, action: TreeAction, _width: number): ModelPanel =>
    action === "up" || action === "down"
      ? { ...panel, state: modelPickerNext(panel.data, panel.state, { kind: action }) }
      : panel,
  click: (panel: ModelPanel, view: PanelView, bodyIndex: number, _width: number): ModelPanel => {
    const index = itemAtLine(panel.data, panel.state.filter, view.start + bodyIndex);
    return index === undefined ? panel : { ...panel, state: { ...panel.state, cursor: index } };
  },
  key: (panel: ModelPanel, snap: KeySnapshot): LayerStep => {
    const action = modelPickerKey(snap.char, snap.key);
    switch (action.kind) {
      case "none":
        return NOTHING;
      case "close":
        return consumed({ kind: "closePanel" });
      case "tab":
        // Reserved (S2-OD1): taken so it never reaches the composer; S4 binds it.
        return consumed();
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
