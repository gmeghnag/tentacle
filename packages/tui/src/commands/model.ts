/**
 * `/model` — open the picker, or switch this session's model by a typed word
 * (docs/feat/model-switch.md, docs/feat/model-providers-s2.md D5).
 */
import { type ModelPick, resolveTyped } from "@tentacle/client";
import { info, warning } from "@tentacle/core";
import { modelSwitchFailedNotice, parseModelArg, switchedNotice } from "../model-switch.ts";
import { type OpenPanel, modelPanel } from "../panel.ts";
import {
  PROFILE_TAB_START,
  type PickerTab,
  type ProfileTabState,
  profileTabError,
  profileTabLoaded,
} from "../profile-picker.ts";
import type { CommandContext } from "./context.ts";

type Ctx = Pick<
  CommandContext,
  | "pushNotice"
  | "pushReply"
  | "sessionRef"
  | "shownModel"
  | "modelSwitched"
  | "contextTokens"
  | "openPanel"
>;

/** What a switch needs from the screen: the picker's Enter and the typed word share it. */
export type SwitchCtx = Pick<
  CommandContext,
  "pushNotice" | "sessionRef" | "shownModel" | "modelSwitched" | "contextTokens"
>;

/**
 * Send one pick; the label, the ctx window and a notice follow a landed switch.
 * `landed` runs only then (the picker closes); a refusal leaves everything.
 */
export function switchModel(ctx: SwitchCtx, pick: ModelPick, landed?: () => void): void {
  const session = ctx.sessionRef.current;
  if (!session?.setModel) {
    ctx.pushNotice(info(`Model: ${ctx.shownModel}`, "switching isn't available in this session"));
    return;
  }
  const old = ctx.shownModel;
  void session.setModel(pick).then(
    (next) => {
      ctx.modelSwitched({ session, label: next.model, contextWindow: next.contextWindow });
      // A view that moved on meanwhile counts another conversation.
      const tokens = ctx.sessionRef.current === session ? ctx.contextTokens() : null;
      ctx.pushNotice(switchedNotice(old, next, tokens));
      landed?.();
    },
    (error: unknown) => ctx.pushNotice(modelSwitchFailedNotice(error)),
  );
}

type PickerSession = NonNullable<CommandContext["sessionRef"]["current"]>;

/** The Profile tab's state from one `session/profiles` call; never rejects. */
function profileTabLoad(
  session: PickerSession,
  wait: boolean,
): Promise<ProfileTabState | undefined> {
  if (session.profiles === undefined) {
    return Promise.resolve(undefined);
  }
  return session.profiles(wait ? { wait: true } : {}).then(profileTabLoaded, (error: unknown) => ({
    ...PROFILE_TAB_START,
    error: profileTabError(error),
  }));
}

/**
 * The picker's second answer (S2-OD2), both tabs: the servers' lists and the
 * profiles with their models filled. Opened on Model, a failed model list
 * closes the picker as before; opened on Profile, the Model tab only stays
 * on `asking…` (the profile list is what was asked for).
 */
export function modelPickerLoad(session: PickerSession, tab: PickerTab): Promise<OpenPanel> {
  const models =
    session.models === undefined
      ? Promise.resolve(null)
      : session.models({ wait: true }).catch((error: unknown) => {
          if (tab === "model") {
            throw error;
          }
          return null;
        });
  return Promise.all([models, profileTabLoad(session, true)]).then(([data, profiles]) =>
    modelPanel(data, tab, profiles),
  );
}

export const command = {
  name: "/model",
  description: "pick or switch the model (/model, /model <name|id>, /model default)",
  run: (ctx: Ctx, raw: string): void => {
    const session = ctx.sessionRef.current;
    const models = session?.models?.bind(session);
    if (!session?.setModel || models === undefined) {
      ctx.pushNotice(info(`Model: ${ctx.shownModel}`, "switching isn't available in this session"));
      return;
    }
    const parsed = parseModelArg(raw);
    if ("usage" in parsed) {
      ctx.pushNotice(parsed.usage);
      return;
    }
    if ("list" in parsed) {
      // S2-OD2: the cached answer opens the picker at once, the servers' fill it.
      // A session with profiles gets the «Model | Profile» control (S4 D6).
      void models().then(
        (first) =>
          ctx.openPanel(
            modelPanel(first, "model", session.profiles ? PROFILE_TAB_START : undefined),
            () => modelPickerLoad(session, "model"),
            (error: unknown) => modelSwitchFailedNotice(error, "list"),
          ),
        (error: unknown) => ctx.pushNotice(modelSwitchFailedNotice(error, "list")),
      );
      return;
    }
    if (parsed.name === null) {
      switchModel(ctx, null);
      return;
    }
    const word = parsed.name;
    // S2-OD9: an alias, else the one server that lists the id. A failed list
    // sends the word as before, so the daemon's own words come back.
    void models({ wait: true }).then(
      (result) => {
        const typed = resolveTyped(result, word);
        if (typed.kind === "ambiguous") {
          ctx.pushNotice(
            warning(
              "Model not switched",
              `${word} is on ${typed.providers.join(" and ")} — use /model to pick`,
            ),
          );
          return;
        }
        switchModel(ctx, typed.kind === "pick" ? typed.pick : word);
      },
      () => switchModel(ctx, word),
    );
  },
};
