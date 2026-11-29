/**
 * docs/feat/default-toolrules.md T1/T2: the default system prompt carries the
 * two benched tool rules, and a `PROMPT.md` left exactly as an earlier version
 * wrote it counts as no file — the current default applies — while an edited
 * one (or an explicit `systemPromptFile`) is kept verbatim. One case per row of
 * the plan's table (R1–R6).
 *
 * Both texts are literals HERE, on purpose: importing the former list would
 * make this test green on a build that forgot to record the old default.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SYSTEM_PROMPT, PROMPT_FILENAME } from "../src/defaults.ts";
import { loadConfig, refreshSessionContext } from "../src/load.ts";

/** The default before this task: what an earlier start wrote into `PROMPT.md`. */
const FORMER = `You are a capable, precise software engineering agent.

Operating principles:
- Prefer reading the relevant files before editing; make the smallest change that fully solves the task.
- Use the provided tools to inspect and modify the workspace; never invent file contents you have not read.
- When editing, match the surrounding style. Explain what you changed, concisely.
- If a request is ambiguous or risky, state your assumption and proceed, or ask one focused question.
- Report outcomes faithfully: if something failed, say so with the error.
`;

/** The default as benched (Context, "Benched bytes"): the former text plus `<rules>`. */
const BENCHED = `${FORMER}
<rules>
- Use shell for file operations like ls, rg, find
- Use fs_read to examine files instead of cat or sed.
</rules>
`;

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

describe("the default system prompt (docs/feat/default-toolrules.md)", () => {
  test("R1: the constant is the benched text, byte for byte", () => {
    expect(DEFAULT_SYSTEM_PROMPT).toBe(BENCHED);
  });

  test("R2: a fresh config dir gets it, and its scaffolded PROMPT.md is it", async () => {
    const cfg = await loadConfig({ env: env(), configDir, cwd });
    expect(cfg.systemPrompt).toBe(BENCHED);
    expect(await readFile(join(configDir, PROMPT_FILENAME), "utf8")).toBe(BENCHED);
  });

  test("R3: an untouched old PROMPT.md counts as no file — default sent, file untouched", async () => {
    await install(FORMER);
    const cfg = await loadConfig({ env: env(), configDir, cwd });
    expect(cfg.systemPrompt).toBe(BENCHED);
    expect(cfg.sources.systemPrompt).toBe("default");
    expect(await readFile(join(configDir, PROMPT_FILENAME), "utf8")).toBe(FORMER);
  });

  test("R4: a context reset reads the same old file the same way", async () => {
    await install(FORMER);
    const cfg = await loadConfig({ env: env(), configDir, cwd });
    expect((await refreshSessionContext(cfg, env())).systemPrompt).toBe(BENCHED);
  });

  test("R5 (guard): an edited PROMPT.md is the user's — kept verbatim", async () => {
    const edited = `${FORMER}- Also: no comments in code.\n`;
    await install(edited);
    const cfg = await loadConfig({ env: env(), configDir, cwd });
    expect(cfg.systemPrompt).toBe(edited);
    expect(cfg.sources.systemPrompt).toBe("file");
    expect((await refreshSessionContext(cfg, env())).systemPrompt).toBe(edited);
  });

  test("R6 (guard): an explicit systemPromptFile keeps the old text, at load and reset", async () => {
    await install(FORMER, { systemPromptFile: PROMPT_FILENAME });
    const cfg = await loadConfig({ env: env(), configDir, cwd });
    expect(cfg.systemPrompt).toBe(FORMER);
    expect(cfg.sources.systemPrompt).toBe("file");
    expect((await refreshSessionContext(cfg, env())).systemPrompt).toBe(FORMER);
  });
});
