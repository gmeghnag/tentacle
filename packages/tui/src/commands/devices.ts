/**
 * `/devices` (docs/feat/devices-web-grants.md) — the browsers holding a grant
 * on this project's daemon, and `disconnect <id>`. The host does the asking
 * (`webGrants`); every word is the client's pure view.
 *
 * NOT session-mutating (it never starts a turn), so it is allowed mid-turn.
 */
import {
  DEVICES_USAGE,
  parseDevicesArgs,
  webGrantErrorLine,
  webGrantsLines,
} from "@tentacle/client";
import { info } from "@tentacle/core";
import type { CommandContext } from "./context.ts";

type Ctx = Pick<CommandContext, "pushNotice" | "webGrants" | "pairedPhones">;

/** On `connect` the browsers are the other computer's (D4). */
export const DEVICES_ELSEWHERE =
  "browsers are listed where the daemon runs — run `tentacle devices` on that computer";

export const command = {
  name: "/devices",
  description: "connected browsers: list them, or `disconnect <id>` one",
  run: (ctx: Ctx, raw: string): void => {
    const say = (text: string): void => {
      for (const line of text.split("\n")) ctx.pushNotice(info(line));
    };
    const access = ctx.webGrants;
    if (access === undefined) {
      say(DEVICES_ELSEWHERE);
      return;
    }
    const args = parseDevicesArgs(raw);
    if (args.kind === "usage") {
      say(DEVICES_USAGE);
      return;
    }
    const failed = (error: unknown): void => say(webGrantErrorLine(error));
    if (args.kind === "disconnect") {
      void access.disconnect(args.word).then(say, failed);
      return;
    }
    void access.list().then((answer) => {
      const phones = ctx.pairedPhones();
      if (phones !== null) {
        say(`${phones} paired phone${phones === 1 ? "" : "s"} for this project`);
      }
      for (const line of webGrantsLines(answer)) say(line);
    }, failed);
  },
};
