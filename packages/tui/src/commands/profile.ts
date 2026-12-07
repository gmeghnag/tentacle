/**
 * `/profile` — open the «Model | Profile» picker on Profile, or switch this
 * session's profile by name (docs/feat/model-providers-s4.md D6, P9). Every
 * word and row is `profile-picker.ts`'s.
 */
import { info } from "@tentacle/core";
import { modelPanel } from "../panel.ts";
import {
  type PickerTab,
  profileByWord,
  profileFailedNotice,
  profileMigrateNotice,
  profileRestartNotice,
  profileSwitchedNotice,
  profileTabLoaded,
} from "../profile-picker.ts";
import type { CommandContext } from "./context.ts";
import { modelPickerLoad } from "./model.ts";

type Ctx = Pick<
  CommandContext,
  "pushNotice" | "sessionRef" | "shownModel" | "modelSwitched" | "contextTokens" | "openPanel"
>;

export type ProfileSwitchCtx = Pick<CommandContext, "pushNotice" | "sessionRef" | "modelSwitched">;

/**
 * Send one profile; the model label and window, the grey line and the restart
 * warning follow a landed switch. `landed` runs only then (the picker closes);
 * a refusal leaves everything.
 */
export function switchProfile(
  ctx: ProfileSwitchCtx,
  name: string | null,
  label: string,
  landed?: () => void,
): void {
  const session = ctx.sessionRef.current;
  if (!session?.setProfile) {
    ctx.pushNotice(info("Profile", "switching isn't available in this session"));
    return;
  }
  void session.setProfile(name).then(
    (next) => {
      ctx.modelSwitched({ session, label: next.model, contextWindow: next.contextWindow });
      ctx.pushNotice(profileSwitchedNotice(label, next));
      const restart = profileRestartNotice(label, next.restart);
      if (restart !== undefined) {
        ctx.pushNotice(restart);
      }
      landed?.();
    },
    (error: unknown) => ctx.pushNotice(profileFailedNotice(error)),
  );
}

export const command = {
  name: "/profile",
  description: "pick or switch this session's profile (/profile, /profile <name>)",
  run: (ctx: Ctx, raw: string): void => {
    const session = ctx.sessionRef.current;
    const profiles = session?.profiles?.bind(session);
    if (!session?.setProfile || profiles === undefined) {
      ctx.pushNotice(info("Profile", "switching isn't available in this session"));
      return;
    }
    // `raw` is the whole line: `/profile` then the word, if any.
    const word = raw.trim().split(/\s+/)[1] ?? "";
    void profiles().then(
      (first) => {
        if (first.migrate === true) {
          ctx.pushNotice(profileMigrateNotice());
          return;
        }
        if (word === "") {
          const tab: PickerTab = "profile";
          ctx.openPanel(
            modelPanel(null, tab, profileTabLoaded(first)),
            () => modelPickerLoad(session, tab),
            (error: unknown) => profileFailedNotice(error, "list"),
          );
          return;
        }
        const found = profileByWord(first, word);
        if (found.kind === "unknown") {
          ctx.pushNotice(found.notice);
          return;
        }
        if (found.choice.current) {
          ctx.pushNotice(info(`Profile: ${found.choice.label}`, "already in use in this session"));
          return;
        }
        switchProfile(ctx, found.choice.name, found.choice.label);
      },
      (error: unknown) => ctx.pushNotice(profileFailedNotice(error, "list")),
    );
  },
};
