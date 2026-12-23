import type { SlashCommand } from "../commands.ts";
/**
 * The ONE list of built-in slash commands (docs/feat/app-decomposition.md S2):
 * a new command is a new `commands/<name>.ts` plus one line here. `SLASH_COMMANDS`
 * (the palette/`/help` vocabulary, still exported from `commands.ts`) is DERIVED
 * from this list, so the words a user reads and the code that runs them can
 * never disagree.
 *
 * Dispatch order is this order only for `/help`; the command actually run is
 * always the one the user typed (`dispatchCommand` looks it up by name).
 */
import { command as agents } from "./agents.ts";
import { command as apps } from "./apps.ts";
import { command as artifacts } from "./artifacts.ts";
import { command as attach } from "./attach.ts";
import { command as attachment } from "./attachment.ts";
import { command as browser } from "./browser.ts";
import { command as clear } from "./clear.ts";
import { command as close } from "./close.ts";
import { command as compact } from "./compact.ts";
import { command as contextWindow } from "./context-window.ts";
import type { CommandContext } from "./context.ts";
import { command as copy } from "./copy.ts";
import { command as detach } from "./detach.ts";
import { command as devices } from "./devices.ts";
import { command as exitGone } from "./exit-gone.ts";
import { command as exit } from "./exit.ts";
import { command as help } from "./help.ts";
import { command as mcp } from "./mcp.ts";
import { command as model } from "./model.ts";
import { command as move } from "./move.ts";
import { command as pair } from "./pair.ts";
import { command as previews } from "./previews.ts";
import { command as profile } from "./profile.ts";
import { command as remoteControl } from "./remote-control.ts";
import { command as rename } from "./rename.ts";
import { command as retry } from "./retry.ts";
import { command as save } from "./save.ts";
import { command as schedule } from "./schedule.ts";
import { command as sessions } from "./sessions.ts";
import { command as settings } from "./settings.ts";
import { command as skills } from "./skills.ts";
import { command as tokens } from "./tokens.ts";
import { command as tools } from "./tools.ts";
import { command as voice } from "./voice.ts";
import { command as workflow } from "./workflow.ts";

/** One built-in: the words the palette shows, and the executor that runs it. */
export interface Command {
  readonly name: string;
  readonly description: string;
  /**
   * A tombstone: a word that no longer does its old job and only ANSWERS with a
   * pointer. Registered (so it dispatches and no skill may take the name) but
   * never offered: not in `/help`, not in the palette.
   */
  readonly hidden?: true;
  /**
   * `raw` is the whole typed line (only the commands with arguments read it).
   * Each command's own `run` declares the `Pick<>` of the context it uses; a
   * function taking less is assignable here, and receives the whole context.
   */
  readonly run: (ctx: CommandContext, raw: string) => void;
}

/**
 * Every built-in, in the order `/help` and the palette list them. `/exit` no
 * longer exists (owner decision 2 of session-verbs): `/quit` is the one name.
 */
export const BUILT_INS: readonly Command[] = [
  help,
  clear,
  compact,
  rename,
  sessions,
  close,
  exitGone,
  model,
  profile,
  move,
  remoteControl,
  detach,
  pair,
  devices,
  retry,
  attachment,
  attach,
  copy,
  save,
  tokens,
  contextWindow,
  mcp,
  skills,
  tools,
  browser,
  artifacts,
  schedule,
  apps,
  previews,
  workflow,
  agents,
  settings,
  voice,
  exit,
];

/** Names the built-ins own, spelled as the user types them (`/schedules` is `/schedule`). */
export const ALIASES: Readonly<Record<string, string>> = {
  "/schedules": "/schedule",
  "/workflows": "/workflow",
};

/** `name` resolved through the aliases (what a lookup should find). */
export function canonicalName(name: string): string {
  return ALIASES[name] ?? name;
}

/** The command `name` (an alias resolved), or undefined for an unknown one. */
export function findCommand(name: string): Command | undefined {
  const canonical = canonicalName(name);
  return BUILT_INS.find((c) => c.name === canonical);
}

/** The vocabulary the palette and `/help` show: derived, so it cannot drift. A tombstone is not in it. */
export const SLASH_COMMANDS: readonly SlashCommand[] = BUILT_INS.filter(
  (c) => c.hidden !== true,
).map(({ name, description }) => ({ name, description }));

/** Names no skill may take: every built-in, plus the aliases. */
export const BUILT_IN_NAMES: ReadonlySet<string> = new Set([
  ...BUILT_INS.map((c) => c.name),
  ...Object.keys(ALIASES),
]);
