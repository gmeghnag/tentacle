/** `/voice` — the voice conversation mode on or off (docs/feat/voice-tui-conversation.md). */
import type { CommandContext } from "./context.ts";

type Ctx = Pick<CommandContext, "toggleVoiceConversation">;

export const command = {
  name: "/voice",
  description: "talk with the assistant by voice (on/off)",
  run: (ctx: Ctx): void => {
    ctx.toggleVoiceConversation();
  },
};
