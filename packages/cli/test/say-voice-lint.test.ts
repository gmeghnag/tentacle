// docs/feat/cli-voice.md D4 — the ratchet: a `[tag] ` string literal is the old
// voice. Each file's count is pinned EXACTLY: above it fails (use say.ts), below
// it fails too (lower the baseline), so the count only goes down.
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

const SRC = join(import.meta.dir, "..", "src");

/** Files still carrying tags (model-facing, or a later task's: eval «Proposed tasks» 3–4). */
const BASELINE: Readonly<Record<string, number>> = {
  "attach-route.ts": 1,
  "attach-run.ts": 21,
  "config-run.ts": 30,
  "daemon-log.ts": 2,
  "daemon-stop.ts": 7,
  "desktop-cmd.ts": 5,
  "devices-cmd.ts": 11,
  "engine-runtime.ts": 16, // the pod/engine log (task 4); the kept exit line is migrated
  "engine-select.ts": 2,
  "explain.ts": 1,
  "hop-turn.ts": 1, // model-facing
  "kept-cmd.ts": 10,
  "launch-flags.ts": 5,
  "logs-cmd.ts": 39,
  "main.ts": 7, // the `[daemon]` log lines only (feat/cli-voice-pod-daemon, eval Q4)
  "oneshot-session.ts": 2,
  "pair-addresses.ts": 1,
  "pair.ts": 21,
  "pod-binary-build.ts": 6,
  "pod-binary.ts": 6,
  "pod-resident.ts": 2,
  "pod-stderr-log.ts": 4,
  "relay.ts": 8,
  "render.ts": 7, // the one-shot trace (task 4)
  "run-usage.ts": 1,
  "serve.ts": 1,
  "setup-status-view.ts": 1,
  "update.ts": 5,
  "usage-report.ts": 3,
  "voice-cmd.ts": 5,
};

const TAG = [
  /["'`]\[[a-z][a-z -]*\] /g, // "[error] …"
  /`\[\$\{/g, // `[${noun}] …`
  /["'`]\\n\[[a-z]/g, // "\n[config error] …"
];

/** The 1-based line of every tag literal in `text`, comments ignored. */
function tagLines(text: string): number[] {
  const code = text
    .replace(/^\s*\/\*[\s\S]*?\*\//gm, (block) => block.replace(/[^\n]/g, " "))
    .split("\n")
    .map((line) => (/^\s*\/\//.test(line) ? "" : line.replace(/\s\/\/\s.*$/, "")));
  const found: number[] = [];
  code.forEach((line, i) => {
    for (const re of TAG) for (const _ of line.matchAll(re)) found.push(i + 1);
  });
  return found;
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return sources(path);
    return e.name.endsWith(".ts") ? [path] : [];
  });
}

/**
 * docs/feat/cli-voice-json.md Design 4: a text voice built outside `main` escapes
 * the `--json` switch. Allowed: `say.ts` (the definition), `main.ts` (the one
 * voice), and a DEFAULT (`?? createVoice(` / `= createVoice(` in a parameter).
 */
function strayVoices(text: string): number[] {
  const found: number[] = [];
  text.split("\n").forEach((line, i) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
    for (const m of line.matchAll(/createVoice\(/g)) {
      const before = line.slice(0, m.index).trimEnd();
      if (!before.endsWith("??") && !before.endsWith("=")) found.push(i + 1);
    }
  });
  return found;
}

describe("say voice ratchet — createVoice (cli-voice-json)", () => {
  test("the scanner: a default passes, a module-level or inline voice does not", () => {
    expect(strayVoices("const a = deps.voice ?? createVoice({ colour: false });")).toEqual([]);
    expect(strayVoices("  say: Voice = createVoice({ colour: false }),")).toEqual([]);
    expect(strayVoices("  createVoice({ colour: false }).render(m);")).toEqual([1]);
    expect(strayVoices("x(\n  createVoice({ colour: false }).warning(a));")).toEqual([2]);
  });

  test("no module outside main.ts/say.ts builds a voice that is not a default", () => {
    const problems: string[] = [];
    for (const path of sources(SRC)) {
      const file = relative(SRC, path);
      if (file === "main.ts" || file === "say.ts") continue;
      const found = strayVoices(readFileSync(path, "utf8"));
      if (found.length > 0) problems.push(`${file}: createVoice( at line ${found.join(", ")}`);
    }
    expect(problems).toEqual([]);
  });
});

describe("say voice ratchet", () => {
  test("the scanner: a tag literal counts, a comment does not", () => {
    expect(tagLines('err(`[x] boom`);\nconst a = "[resume] y";')).toEqual([1, 2]);
    expect(tagLines('err(`[${noun}] z`);\nerr("\\n[pair error] q");')).toEqual([1, 2]);
    expect(tagLines("// see `[resume] `\n/* `[attach] ` */\nf(); // `[pod] `")).toEqual([]);
    expect(tagLines('err("Error · x [y] ");')).toEqual([]);
    // A `/*` inside a string (a glob) must not blind the scan of what follows.
    expect(tagLines('const g = "src/**/*.ts";\nerr(`[x] boom`);\nconst h = "*/";')).toEqual([2]);
  });

  test("no file is above or below its baseline", () => {
    const problems: string[] = [];
    for (const path of sources(SRC)) {
      const file = relative(SRC, path);
      const found = tagLines(readFileSync(path, "utf8"));
      const allowed = BASELINE[file] ?? 0;
      if (found.length > allowed) {
        problems.push(
          `${file}: ${found.length} tag literal(s), baseline ${allowed} — use say.ts (lines ${found.join(", ")})`,
        );
      } else if (found.length < allowed) {
        problems.push(
          `${file}: ${found.length} tag literal(s), baseline ${allowed} — lower the baseline`,
        );
      }
    }
    for (const file of Object.keys(BASELINE)) {
      if (!sources(SRC).some((p) => relative(SRC, p) === file))
        problems.push(`${file}: gone — drop it from the baseline`);
    }
    expect(problems).toEqual([]);
  });
});
