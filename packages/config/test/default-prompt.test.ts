/**
 * docs/feat/default-toolrules.md T1/T2: the default system prompt carries the
 * two benched tool rules, and a `PROMPT.md` left exactly as an earlier version
 * wrote it counts as no file — the current default applies — while an edited
 * one (or an explicit `systemPromptFile`) is kept verbatim. One case per row of
 * the plan's table (R1–R6).
 *
 * docs/feat/default-prompt-fixes.md adds the edit rules and "Working
 * efficiently" to the default, so there are two former texts: R3, R4 and R6 run
 * for each.
 *
 * All texts are literals HERE, on purpose: importing the former list would
 * make this test green on a build that forgot to record an old default.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SYSTEM_PROMPT, PROMPT_FILENAME } from "../src/defaults.ts";
import { loadConfig, refreshSessionContext } from "../src/load.ts";

/** The first default: what an earlier start wrote into `PROMPT.md`. */
const FORMER = `You are a capable, precise software engineering agent.

Operating principles:
- Prefer reading the relevant files before editing; make the smallest change that fully solves the task.
- Use the provided tools to inspect and modify the workspace; never invent file contents you have not read.
- When editing, match the surrounding style. Explain what you changed, concisely.
- If a request is ambiguous or risky, state your assumption and proceed, or ask one focused question.
- Report outcomes faithfully: if something failed, say so with the error.
`;

/** The second default: the first plus the two tool rules in `<rules>`. */
const TOOLRULES = `${FORMER}
<rules>
- Use shell for file operations like ls, rg, find
- Use fs_read to examine files instead of cat or sed.
</rules>
`;

/** The current default (docs/feat/default-prompt-fixes.md, "Design"). */
const NEXT = `You are a capable, precise software engineering agent.

Operating principles:
- Prefer reading the relevant files before editing; make the smallest change that fully solves the task.
- Use the provided tools to inspect and modify the workspace; never invent file contents you have not read.
- When editing, match the surrounding style. Explain what you changed, concisely.
- If a request is ambiguous or risky, state your assumption and proceed, or ask one focused question.
- Report outcomes faithfully: if something failed, say so with the error.

<rules>
- Use shell for file operations like ls, rg, find
- Use fs_read to examine files instead of cat or sed.
- For a throwaway script, create and run it in one \`shell\` call (heredoc), or send \`fs_write\` and the \`shell\` that runs it in the same reply
- Use fs_multi_edit for targeted changes (a single change is a one-element edits[]). Batch changes to one file in a single fs_multi_edit call.
- Each edits[].old_string must exactly and uniquely match the original file. Keep matches short and non-overlapping; merge nearby changes without including large unchanged regions.
- Use fs_write only for new files or complete rewrites.
</rules>

Working efficiently:
- Be concise in your reasoning and your messages: think as much as the problem needs, not more, and do not narrate.
- Your working directory is the project root: use relative paths and do not search the whole filesystem.
- Once you have found the root cause and a fix, stop exploring: do not widen the scope beyond what was asked.
- Batch related edits, and do not re-read a file you already read unless it changed.
- Verify at the lowest level that covers the change: prefer a unit test of the logic you fixed over UI or integration tests, and run only the relevant tests.
- Read a file whole in one call when it is under about 1000 lines; do not read it in small slices.
- When several tool calls do not depend on each other (reads, searches), make them in the same turn.
- Do not re-summarise what you have already established; reason only about the next step.
`;

/** Every earlier default, by name: an untouched scaffold of any of them upgrades. */
const OLD_DEFAULTS = [
  ["FORMER", FORMER],
  ["TOOLRULES", TOOLRULES],
] as const;

let dir: string;
let configDir: string;
let cwd: string;

const env = (): Record<string, string | undefined> => ({
  HOME: dir,
  TENTACLE_NO_SKILLS: "1",
  TENTACLE_NO_AGENTS_MD: "1",
});

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "default-toolrules-"));
  configDir = join(dir, "cfg");
  cwd = join(dir, "proj");
  await mkdir(cwd, { recursive: true });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A config dir whose `PROMPT.md` already holds `text` (as an earlier start left it). */
async function install(text: string, file: Record<string, unknown> = {}): Promise<void> {
  await mkdir(configDir, { recursive: true });
  await writeFile(join(configDir, PROMPT_FILENAME), text);
  await writeFile(join(configDir, "config.jsonc"), JSON.stringify(file));
}

describe("the default system prompt (docs/feat/default-prompt-fixes.md)", () => {
  test("R1: the constant is the new text, byte for byte", () => {
    expect(DEFAULT_SYSTEM_PROMPT).toBe(NEXT);
  });

  test("R2: a fresh config dir gets it, and its scaffolded PROMPT.md is it", async () => {
    const cfg = await loadConfig({ env: env(), configDir, cwd });
    expect(cfg.systemPrompt).toBe(NEXT);
    expect(await readFile(join(configDir, PROMPT_FILENAME), "utf8")).toBe(NEXT);
  });

  test.each(OLD_DEFAULTS)(
    "R3: an untouched %s PROMPT.md counts as no file — default sent, file untouched",
    async (_name, old) => {
      await install(old);
      const cfg = await loadConfig({ env: env(), configDir, cwd });
      expect(cfg.systemPrompt).toBe(NEXT);
      expect(cfg.sources.systemPrompt).toBe("default");
      expect(await readFile(join(configDir, PROMPT_FILENAME), "utf8")).toBe(old);
    },
  );

  test.each(OLD_DEFAULTS)(
    "R4: a context reset reads the same untouched %s file the same way",
    async (_name, old) => {
      await install(old);
      const cfg = await loadConfig({ env: env(), configDir, cwd });
      expect((await refreshSessionContext(cfg, env())).systemPrompt).toBe(NEXT);
    },
  );

  test("R5 (guard): an edited PROMPT.md is the user's — kept verbatim", async () => {
    const edited = `${TOOLRULES}- Also: no comments in code.\n`;
    await install(edited);
    const cfg = await loadConfig({ env: env(), configDir, cwd });
    expect(cfg.systemPrompt).toBe(edited);
    expect(cfg.sources.systemPrompt).toBe("file");
    expect((await refreshSessionContext(cfg, env())).systemPrompt).toBe(edited);
  });

  test.each(OLD_DEFAULTS)(
    "R6 (guard): an explicit systemPromptFile keeps the %s text, at load and reset",
    async (_name, old) => {
      await install(old, { systemPromptFile: PROMPT_FILENAME });
      const cfg = await loadConfig({ env: env(), configDir, cwd });
      expect(cfg.systemPrompt).toBe(old);
      expect(cfg.sources.systemPrompt).toBe("file");
      expect((await refreshSessionContext(cfg, env())).systemPrompt).toBe(old);
    },
  );
});
