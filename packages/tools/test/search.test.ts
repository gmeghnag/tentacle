/**
 * The pure core of `search`, driven on BOTH engines (docs/feat/explore-search.md,
 * Tests T-S1, T-S2, T-S6-pure, T-S8).
 *
 * The real-run half executes the FALLBACK command for real through `/bin/sh`
 * with a scrubbed `PATH` (no `rg`), and compares its render against the
 * recorded rg transcript (`test/fixtures/search-rg.txt`) — so the suite needs
 * no ripgrep and adds no opt-in skip (AGENTS §6).
 */
import { afterAll, describe, expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requirePosixShell, shellArgv, shellEnv } from "@tentacle/exec/shell";
import { classifyPattern } from "../src/search-dialect.ts";
import {
  MAX_BYTES,
  MAX_LINE,
  RAW_CAP,
  buildSearchPlan,
  classifyGitignore,
  parseSearchOutput,
  renderSearchResult,
  shq,
  validateSearchInput,
} from "../src/search.ts";
import { makeSearchFixture, scrubbedPath } from "./search-fixture.ts";

/** The fixture root — a NON-repo temp dir, so no parent `.gitignore` applies. */
const ROOT = mkdtempSync(join(tmpdir(), "search-pure-"));
const FX = join(ROOT, "fx");
const BIN = scrubbedPath(join(ROOT, "bin"));
/**
 * A genuine OUT-OF-WORKSPACE target for the symlink rows: a SIBLING of the
 * fixture root, so it is outside the workspace on every platform — the fixture's
 * `etc-link` can be `/etc` only where `/etc` exists (docs/feat/windows-shell.md,
 * Review round 2) — and is still removed by `afterAll`.
 */
const OUTSIDE = join(ROOT, "outside");
mkdirSync(OUTSIDE, { recursive: true });
writeFileSync(join(OUTSIDE, "creds.txt"), "root:x:0:0\n");

/**
 * Link `fx/out-link` to that outside dir; `false` where the filesystem refuses
 * symlinks (the fixture documents this) — the rows using it then skip themselves.
 */
function outsideLink(): boolean {
  const link = join(FX, "out-link");
  if (existsSync(link)) {
    return true;
  }
  try {
    symlinkSync(OUTSIDE, link);
    return true;
  } catch {
    return false;
  }
}
makeSearchFixture(FX, { expressibleGitignoreOnly: true, withoutBinary: true });

afterAll(() => {
  rmSync(ROOT, { recursive: true, force: true });
});

/**
 * `sh -c` for the test's OWN fixtures — the same POSIX role the source uses
 * (docs/feat/windows-shell.md D1): `/bin/sh` on POSIX, Git Bash on win32, whose
 * PATH must also carry Git's `find`/`grep`/`sed`, not `System32\find.exe`.
 */
function shRun(
  command: string,
  options: { cwd?: string; env?: Record<string, string> } = {},
): ReturnType<typeof Bun.spawnSync> {
  const shell = requirePosixShell();
  return Bun.spawnSync(shellArgv(shell, command), {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    env: shellEnv(shell, options.env ?? process.env),
  });
}

function runFallback(command: string, cwd = FX) {
  const proc = shRun(command, { cwd, env: { PATH: BIN } });
  const decoder = new TextDecoder("utf-8", { fatal: false });
  return {
    stdout: decoder.decode(new Uint8Array(proc.stdout)),
    stderr: decoder.decode(new Uint8Array(proc.stderr)),
    exitCode: proc.exitCode ?? 124,
  };
}

/** One search, end to end, on the FALLBACK — validated, planned, run, parsed, rendered. */
function searchGrep(
  raw: Record<string, unknown>,
  gitignore = classifyGitignore(readFileSync(join(FX, ".gitignore"), "utf8")),
  cwd = FX,
) {
  const validated = validateSearchInput(raw);
  if (!validated.ok) {
    return { refused: validated.refusal.message };
  }
  const built = buildSearchPlan(validated.input, "grep", { gitignore, binaryFilter: false });
  if (!built.ok) {
    return { refused: built.refusal.message };
  }
  const result = runFallback(built.plan.command, cwd);
  const filesWithMatches =
    validated.input.output_mode === "files" && validated.input.pattern !== undefined;
  const parsed = parseSearchOutput(
    result.stdout,
    result.stderr,
    validated.input.output_mode,
    filesWithMatches,
  );
  const rendered = renderSearchResult(parsed, {
    input: validated.input,
    engine: "grep",
    notes: built.plan.notes,
    ...(built.plan.ignoreNote !== undefined ? { ignoreNote: built.plan.ignoreNote } : {}),
  });
  return { ...rendered, parsed, command: built.plan.command, notes: built.plan.notes };
}

/** The recorded rg transcript, as raw stdout/stderr per query name. */
function recording(): ReadonlyMap<string, { stdout: string; stderr: string }> {
  const text = readFileSync(join(import.meta.dir, "fixtures/search-rg.txt"), "utf8");
  const sections = new Map<string, { stdout: string; stderr: string }>();
  let name: string | undefined;
  let stdout: string[] = [];
  let stderr: string[] = [];
  const flush = (): void => {
    if (name !== undefined) {
      sections.set(name, { stdout: stdout.join("\n"), stderr: stderr.join("\n") });
    }
  };
  for (const line of text.split("\n")) {
    if (line.startsWith("### ")) {
      flush();
      name = line.slice(4);
      stdout = [];
      stderr = [];
      continue;
    }
    if (line.startsWith("#")) {
      continue;
    }
    if (line.startsWith("[stderr] ")) {
      stderr.push(line.slice(9));
      continue;
    }
    if (line !== "") {
      stdout.push(line);
    }
  }
  flush();
  return sections;
}

/** Render the RECORDED engine output for the same input, to compare shapes. */
function searchRecorded(name: string, raw: Record<string, unknown>) {
  const section = recording().get(name);
  if (section === undefined) {
    throw new Error(`no recording for ${name}`);
  }
  const validated = validateSearchInput(raw);
  if (!validated.ok) {
    throw new Error("refused");
  }
  const filesWithMatches =
    validated.input.output_mode === "files" && validated.input.pattern !== undefined;
  const parsed = parseSearchOutput(
    section.stdout,
    section.stderr,
    validated.input.output_mode,
    filesWithMatches,
  );
  return renderSearchResult(parsed, { input: validated.input, engine: "rg" }).content;
}

/** The engine annotation is the ONE licensed difference inside the body. */
const withoutEngine = (text: string): string => text.replace(/ {2}\(engine=\w+\)(?=\n|$)/g, "");

describe("T-S1: the fallback and the recorded rg run render the same SHAPE", () => {
  // Every row here is one the design makes agree: same hit lines, same order,
  // same markers. The rows it deliberately makes DIFFER are asserted apart
  // (a refuse, the `engine=` annotation, the dialect rewrite note).
  const rows: { name: string; raw: Record<string, unknown>; notes?: string }[] = [
    { name: "needle", raw: { pattern: "needle" } },
    { name: "regex", raw: { pattern: "needle.*Two" } },
    { name: "digits", raw: { pattern: "\\d+" }, notes: "pattern rewritten for grep: \\d → [0-9]" },
    {
      name: "words",
      raw: { pattern: "\\w+" },
      notes: "pattern rewritten for grep: \\w → [[:alnum:]_]",
    },
    { name: "no-match", raw: { pattern: "zzz" } },
    { name: "files-with-matches", raw: { pattern: "needle", output_mode: "files" } },
    { name: "glob-ts", raw: { glob: "*.ts", output_mode: "files" } },
    { name: "path-file", raw: { pattern: "needle", path: "-dash.ts" } },
    { name: "path-space", raw: { pattern: "needle", path: "a b" } },
    { name: "path-quote", raw: { pattern: "needle", path: "it's" } },
    { name: "path-bracket", raw: { pattern: "needle", path: "app/[id].ts" } },
    { name: "path-hidden", raw: { pattern: "needle", path: ".hidx" } },
    { name: "path-named-prune", raw: { pattern: "needle", path: "node_modules" } },
    { name: "count-cut", raw: { pattern: "needle", max_results: 3 } },
  ];
  for (const row of rows) {
    test(`"${row.name}" renders identically on both engines`, () => {
      const mine = searchGrep(row.raw);
      if ("refused" in mine) {
        throw new Error(`fallback refused: ${mine.refused}`);
      }
      const theirs = searchRecorded(row.name, row.raw);
      // Two licensed differences: the `engine=` annotation, and the rewrite
      // note a translated pattern owes (the rg path needed no rewrite).
      const notesOf = (text: string): string[] =>
        text.split("\n").filter((line) => line.startsWith("[note: "));
      const body = (text: string): string =>
        withoutEngine(text)
          .split("\n")
          .filter((line) => !line.startsWith("[note: "))
          .join("\n");
      expect(body(mine.content)).toBe(body(theirs));
      expect(notesOf(theirs)).toEqual([]);
      // The header names the engine on purpose, on both paths.
      expect(mine.content).toContain("(engine=grep)");
      expect(theirs).toContain("(engine=rg)");
      // A translated pattern says so; the rg path needed no rewrite.
      if (row.notes !== undefined) {
        expect(mine.content).toContain(`[note: ${row.notes}]`);
        expect(mine.notes).toEqual([row.notes]);
      }
    });
  }

  test("vacuity guard: the scrubbed PATH really has no rg", () => {
    const proc = shRun("command -v rg", { env: { PATH: BIN } });
    expect(proc.exitCode).not.toBe(0);
    expect(new TextDecoder().decode(new Uint8Array(proc.stdout)).trim()).toBe("");
  });
});

describe("T-S2: hostile PATTERNS never reach the shell", () => {
  // Each pattern exists LITERALLY in a file; a hit for it proves the quoting
  // held, and no `pwned` file proves no substitution happened.
  const hostile = [
    "it's",
    'say "hi"',
    "$(echo PWNED)",
    "`id`",
    "a;b|$(id)",
    "-n",
    "--version",
    "back\\slash",
  ];
  for (const pattern of hostile) {
    test(`${JSON.stringify(pattern)} matches its own line literally`, () => {
      // Inside the fixture, so the workspace confinement accepts the path.
      const name = `hp-${Math.random().toString(36).slice(2, 8)}`;
      const dir = join(FX, name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "hit.txt"), `${pattern}\n`);
      const result = searchGrep({ pattern, path: name, fixed_strings: true });
      if ("refused" in result) {
        throw new Error(`refused: ${result.refused}`);
      }
      // A leading `-` lands in flag position only if the quoting is broken.
      expect(result.content).toContain("hit.txt:1:");
      expect(result.isError).toBe(false);
    });
  }

  test("no hostile pattern creates a file, and nothing is expanded", () => {
    const name = `pwn-${Math.random().toString(36).slice(2, 8)}`;
    const dir = join(FX, name);
    mkdirSync(dir, { recursive: true });
    Bun.write(join(dir, "a.txt"), "$HOME\n$(touch pwned)\n");
    searchGrep({ pattern: "$(touch pwned)", path: name, fixed_strings: true });
    searchGrep({ pattern: "$HOME", path: name, fixed_strings: true });
    const created = shRun(`ls -a ${shq(dir)}`);
    const listing = new TextDecoder().decode(new Uint8Array(created.stdout));
    expect(listing).not.toContain("pwned");
    expect(listing).toContain("a.txt");
  });
});

describe("T-S2: hostile PATHS are confined, prefixed and escaped", () => {
  test("a leading-dash path is usable (the `./` prefix is what makes it so)", () => {
    const result = searchGrep({ pattern: "needle", path: "-dash.ts" });
    if ("refused" in result) {
      throw new Error(`refused: ${result.refused}`);
    }
    expect(result.content).toContain("./-dash.ts:1:needle dash");
    expect(result.content).toContain('[search "needle" in ./-dash.ts]');
    // `find -dash.ts` is an error on all three engines; the command never says that.
    expect(result.command).toContain("find -H './-dash.ts'");
  });

  test("a bracket path is not self-pruned by the `-path` guard (it is escaped)", () => {
    const result = searchGrep({ pattern: "needle", path: ".hidx" });
    if ("refused" in result) {
      throw new Error("refused");
    }
    expect(result.content).toContain("./.hidx/f.ts:1:needle");
  });

  test("a HIDDEN metachar root is searched, not self-pruned (the `-path` escape)", () => {
    // Measured on busybox/alpine/debian/BSD: with the operand unescaped, a root
    // whose basename matches the hidden prune (`-name '.*'`) prunes ITSELF and
    // returns nothing. A non-hidden `app/[id]` root is unaffected either way.
    const result = searchGrep({ pattern: "needle", path: ".hid[x]" });
    if ("refused" in result) {
      throw new Error("refused");
    }
    expect(result.content).toContain("./.hid[x]/g.ts:1:needle");
  });

  test("a space and a quote in the path survive", () => {
    for (const path of ["a b", "it's"]) {
      const result = searchGrep({ pattern: "needle", path });
      if ("refused" in result) {
        throw new Error("refused");
      }
      expect(result.content).toContain(
        path === "a b" ? "./a b/sp ace.ts:1:needle" : "./it's/q.txt:1:needle",
      );
    }
  });

  test("an absolute path and a climbing `..` are REFUSED, never rewritten", () => {
    for (const path of ["/etc", "../x", "a/../../y", "/Users/x/.ssh"]) {
      const result = validateSearchInput({ pattern: "x", path });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.refusal.message).toMatch(/inside the workspace|climbs out/);
      }
    }
  });

  test("a literal `~` is not a home directory: it stays inside the workspace", () => {
    // The path is single-quoted, so the shell never expands `~`.
    const result = validateSearchInput({ pattern: "x", path: "~/.ssh" });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.input.path).toBe("./~/.ssh");
    }
  });

  test("a NUL / newline / CR in pattern, path or glob is refused (F8, M1)", () => {
    for (const raw of [
      { pattern: "a\nb" },
      { pattern: "a\rb" },
      { pattern: "a\u0000b" },
      { pattern: "x", path: "a\nb" },
      { pattern: "x", glob: "a\nb" },
    ]) {
      const result = validateSearchInput(raw);
      expect(result.ok).toBe(false);
    }
  });

  test("a missing path is status 3, an error, and says so (F3)", () => {
    const result = searchGrep({ pattern: "needle", path: "nope" });
    if ("refused" in result) {
      throw new Error("refused");
    }
    expect(result.isError).toBe(true);
    expect(result.content).toContain("path not found: ./nope");
    expect(result.content).not.toContain("no matches");
  });

  test("a symlink out of the workspace is REFUSED on the fallback (H1, Q6 a)", () => {
    // `find -H` follows an ARGUMENT symlink on purpose, so the lexical rule alone
    // reads the outside tree prompt-free. The target is a sibling of the fixture
    // root: OUTSIDE the workspace on every platform.
    if (!outsideLink()) {
      return;
    }
    const result = searchGrep({ pattern: "root", path: "out-link" });
    if ("refused" in result) {
      throw new Error("refused");
    }
    expect(result.isError).toBe(true);
    expect(result.content).toContain("resolves outside the workspace");
    expect(result.content).toContain("Q6 a");
    expect(result.content).not.toContain("no matches");
    expect(result.content).not.toMatch(/out-link\/\S+:\d+:/);
  });

  test("a symlink INSIDE the workspace is still searched (the rule is not over-broad)", () => {
    // Any repo has one (a linked vendor dir): refusing every symlink would break it.
    const inner = join(ROOT, "inner");
    mkdirSync(join(inner, "src"), { recursive: true });
    writeFileSync(join(inner, "src/a.ts"), "needle inner\n");
    try {
      symlinkSync("src", join(inner, "parent-link"));
    } catch {
      return;
    }
    const result = searchGrep({ pattern: "needle", path: "parent-link" }, undefined, inner);
    if ("refused" in result) {
      throw new Error("refused");
    }
    expect(result.isError).toBe(false);
    expect(result.content).toContain("./parent-link/a.ts:1:needle inner");
  });

  test("a named prune is exempt: asking for `node_modules` searches it", () => {
    const result = searchGrep({ pattern: "needle", path: "node_modules" });
    if ("refused" in result) {
      throw new Error("refused");
    }
    expect(result.content).toContain("./node_modules/m.ts:1:needle");
  });
});

describe("T-S8: the dialect classifier is a table", () => {
  const table: { pattern: string; kind: "ere" | "translated" | "refused"; text?: string }[] = [
    { pattern: "\\d+", kind: "translated", text: "[0-9]+" },
    { pattern: "\\D", kind: "translated", text: "[^0-9]" },
    { pattern: "\\w+", kind: "translated", text: "[[:alnum:]_]+" },
    { pattern: "\\W", kind: "translated", text: "[^[:alnum:]_]" },
    { pattern: "\\s", kind: "translated", text: "[[:space:]]" },
    { pattern: "\\S", kind: "translated", text: "[^[:space:]]" },
    { pattern: "[[:word:]]+", kind: "translated", text: "[[:alnum:]]+" },
    // NOT refused: measured working on BSD, busybox, GNU and rg.
    { pattern: "\\bfoo\\b", kind: "ere" },
    { pattern: "needle.*Two", kind: "ere" },
    { pattern: "\\$1", kind: "ere" },
    // Refused, each for a DIFFERENT measured reason.
    { pattern: "(?i)abc", kind: "refused" },
    { pattern: "(?:ab)", kind: "refused" },
    { pattern: "\\p{L}", kind: "refused" },
    { pattern: "a{2}", kind: "refused" },
    { pattern: "a{2,3}", kind: "refused" },
    { pattern: "\\x41", kind: "refused" },
    { pattern: "a.*?b", kind: "refused" },
    { pattern: "a+?", kind: "refused" },
    { pattern: "[\\d]", kind: "refused" },
  ];
  for (const row of table) {
    test(`${JSON.stringify(row.pattern)} is ${row.kind}`, () => {
      const classification = classifyPattern(row.pattern, false);
      expect(classification.kind).toBe(row.kind);
      if (classification.kind === "translated" && row.text !== undefined) {
        expect(classification.text).toBe(row.text);
      }
      if (classification.kind === "refused") {
        // Actionable: it names a way forward, not just "no".
        expect(classification.reason).toMatch(/fixed_strings|POSIX class/);
      }
    });
  }

  test("fixed_strings skips the table entirely (`-F` is literal everywhere)", () => {
    expect(classifyPattern("\\d+(?i)", true).kind).toBe("ere");
  });

  test("an escaped paren is not group syntax", () => {
    expect(classifyPattern("\\(?", false).kind).toBe("ere");
  });

  test("a translated pattern really matches what rg matches (the `\\d` fix)", () => {
    const result = searchGrep({ pattern: "\\d+" });
    if ("refused" in result) {
      throw new Error("refused");
    }
    // rg found `src/a.ts` lines 1 and 2; BSD grep's un-translated `\d+` would
    // match every line holding a `d`, GNU/busybox nothing.
    expect(result.content).toContain("./src/a.ts:2:const x = 2;");
    expect(result.content).not.toContain("src/debug.log");
  });

  test("a refused pattern is a refusal with the engine named, never `no matches`", () => {
    const result = searchGrep({ pattern: "(?i)needle" });
    if (!("refused" in result)) {
      throw new Error("expected a refusal");
    }
    expect(result.refused).toContain("POSIX-grep engine");
    expect(result.refused).not.toContain("no matches");
  });
});

describe("T-S6 (pure): the bounds", () => {
  function render(parsed: ReturnType<typeof parseSearchOutput>, raw: Record<string, unknown>) {
    const validated = validateSearchInput(raw);
    if (!validated.ok) {
      throw new Error("refused");
    }
    return renderSearchResult(parsed, { input: validated.input, engine: "grep" }).content;
  }

  function rendered(parsed: ReturnType<typeof parseSearchOutput>, raw: Record<string, unknown>) {
    const validated = validateSearchInput(raw);
    if (!validated.ok) {
      throw new Error("refused");
    }
    return renderSearchResult(parsed, { input: validated.input, engine: "grep" });
  }

  function parsedOf(hits: { path: string; line: number; text: string }[]) {
    return parseSearchOutput(
      hits.map((hit) => `${hit.path}:${hit.line}:${hit.text}`).join("\n"),
      "TENTACLE_RC=0",
      "content",
      false,
    );
  }

  test("max_results keeps N lines, says so, and digests the files it cut", () => {
    const hits = Array.from({ length: 500 }, (_, index) => ({
      path: `./d${Math.floor(index / 10)}/f.ts`,
      line: index + 1,
      text: "x",
    }));
    const content = render(parsedOf(hits), { pattern: "x", max_results: 3 });
    const lines = content.split("\n");
    expect(lines.filter((line) => line.includes(":x")).length).toBe(3);
    expect(content).toContain("[search truncated: first 3 matches — narrow the pattern or path]");
    expect(content).toMatch(/\[more matches in: .+ \d+/);
  });

  test("one 40000-char line is capped at MAX_LINE with an ellipsis", () => {
    const content = render(parsedOf([{ path: "./a.ts", line: 1, text: "y".repeat(40000) }]), {
      pattern: "y",
    });
    const hit = content.split("\n").find((line) => line.startsWith("./a.ts:1:"));
    expect(hit).toBeDefined();
    const text = (hit ?? "").slice("./a.ts:1:".length);
    expect(text.length).toBe(MAX_LINE);
    expect(text.endsWith("…")).toBe(true);
  });

  test("the byte bound keeps WHOLE lines and emits the byte marker", () => {
    const hits = Array.from({ length: 200 }, (_, index) => ({
      path: "./a.ts",
      line: index + 1,
      text: "z".repeat(200),
    }));
    const content = render(parsedOf(hits), { pattern: "z" });
    expect(content).toContain(
      `[search truncated: ${MAX_BYTES} bytes — narrow the pattern or path]`,
    );
    const body = Buffer.byteLength(content, "utf8");
    // Every hit line is whole (no half line, no cut character).
    for (const line of content.split("\n").filter((line) => line.startsWith("./a.ts:"))) {
      expect(line.endsWith("z")).toBe(true);
    }
    expect(body).toBeLessThan(MAX_BYTES + 2000);
  });

  test("a raw stream at the CAP gets the INCOMPLETE marker, not `first N` (M3)", () => {
    const line = `./a.ts:1:${"q".repeat(100)}`;
    const filler = `${line}\n`.repeat(RAW_CAP / (line.length + 1) + 1);
    const content = render(parseSearchOutput(filler, "TENTACLE_RC=0", "content", false), {
      pattern: "q",
    });
    expect(content).toContain(
      "[search truncated at 256 KiB — results are INCOMPLETE, not the first N]",
    );
    // The COUNT marker ("first N matches") is a different, honest marker; it
    // must not be printed for a cut byte stream.
    expect(content).not.toContain("matches — narrow");
  });

  test("a raw stream under the CAP gets `first N`, a DIFFERENT marker", () => {
    const content = render(parsedOf([{ path: "./a.ts", line: 1, text: "q" }]), {
      pattern: "q",
      max_results: 1,
    });
    expect(content).not.toContain("INCOMPLETE");
  });

  test("no hits renders the explicit sentence, not an empty body", () => {
    const content = render(parseSearchOutput("", "TENTACLE_RC=1", "content", false), {
      pattern: "zzz",
    });
    expect(content).toContain("no matches");
  });

  test("a binary match becomes one note, not a hit line (F6)", () => {
    const parsed = parseSearchOutput(
      "binary file ./bin.dat matches\n./a.ts:1:ok",
      "TENTACLE_RC=0",
      "content",
      false,
    );
    const content = render(parsed, { pattern: "needle" });
    expect(content).toContain("[binary files matched (1) — not shown]");
    expect(content).not.toContain("bin.dat");
  });

  test("a NUL-bearing line is dropped, never rendered", () => {
    const parsed = parseSearchOutput(
      "./bin.dat:1:a\u0000needle",
      "TENTACLE_RC=0",
      "content",
      false,
    );
    expect(parsed.hits).toEqual([]);
    expect(parsed.binaryMatches).toBe(1);
  });

  test("a tab survives, other C0 characters do not (M7b, F9)", () => {
    const parsed = parseSearchOutput(
      "./a.ts:1:\tif (x) {\u0007",
      "TENTACLE_RC=0",
      "content",
      false,
    );
    expect(parsed.hits[0]?.text).toBe("\tif (x) {");
  });

  test("a NON-ASCII raw stream at the byte CAP gets the INCOMPLETE marker (H3)", () => {
    // `head -c RAW_CAP` counts BYTES; `raw.length` counts UTF-16 units, so a
    // 3-byte character made the cap invisible (measured: bytes=262146,
    // utf16=87394, rawCapped=false, 1 of 41 matches, "complete").
    const filler = `./a.ts:1:${"あ".repeat(120000)}\n${"./a.ts:2:x\n".repeat(40)}`;
    expect(Buffer.byteLength(filler, "utf8")).toBeGreaterThan(RAW_CAP);
    const parsed = parseSearchOutput(filler, "TENTACLE_RC=0", "content", false);
    expect(parsed.rawCapped).toBe(true);
    const content = render(parsed, { pattern: "x" });
    expect(content).toContain(
      "[search truncated at 256 KiB — results are INCOMPLETE, not the first N]",
    );
  });

  test("an ESC in a .gitignore rule is stripped, not painted into the transcript (H2)", () => {
    // A pod controls `.gitignore`; the note must not carry `ESC[2J`.
    const gitignore = classifyGitignore(
      "*.log\n\u001b[2J\u001b[31mFAKE PROMPT> rm -rf /\u001b[0m\n",
    );
    const input = validateSearchInput({ pattern: "needle" });
    if (!input.ok) {
      throw new Error("refused");
    }
    const built = buildSearchPlan(input.input, "grep", { gitignore, binaryFilter: false });
    if (!built.ok || built.plan.ignoreNote === undefined) {
      throw new Error("no note");
    }
    const parsed = parseSearchOutput("./a.txt:1:needle here", "TENTACLE_RC=0", "content", false);
    const rendered = renderSearchResult(parsed, {
      input: input.input,
      engine: "grep",
      notes: built.plan.notes,
      ignoreNote: built.plan.ignoreNote,
    });
    expect(rendered.content).toContain(".gitignore rules");
    expect(rendered.content).not.toContain("\u001b");
  });

  test("an ESC and a 200 KiB line in engine stderr are stripped and bounded (H2)", () => {
    // `parseError` is the raw first stderr line: measured uncapped (200 170
    // bytes) and unstripped, and a pod names its own directories.
    const stderr = `grep: ./x not balanced \u001b[2J\u001b[31mFAKE PROMPT> ${"y".repeat(200000)}\nTENTACLE_RC=2\n`;
    const parsed = parseSearchOutput("", stderr, "content", false);
    const content = render(parsed, { pattern: "x" });
    expect(content).toContain("pattern rejected by the engine");
    expect(content).not.toContain("\u001b");
    expect(Buffer.byteLength(content, "utf8")).toBeLessThan(MAX_BYTES);
  });

  test("engine noise is RENDERED, not swallowed (M2)", () => {
    // An unreadable subtree and a missing `find` are facts, not "no matches".
    const parsed = parseSearchOutput(
      "",
      "find: ./locked: Permission denied\nTENTACLE_RC=1\n",
      "content",
      false,
    );
    const content = render(parsed, { pattern: "needle" });
    expect(content).toContain("Permission denied");
    expect(content).not.toContain("no matches");
  });

  test("noise carrying an ESC is stripped and bounded too (M2 + H2)", () => {
    const parsed = parseSearchOutput(
      "",
      `find: ./e\u001b[2J\u001b[31mFAKE PROMPT> : Permission denied ${"z".repeat(30000)}\nTENTACLE_RC=1\n`,
      "content",
      false,
    );
    const content = render(parsed, { pattern: "needle" });
    expect(content).not.toContain("\u001b");
    expect(Buffer.byteLength(content, "utf8")).toBeLessThan(MAX_BYTES);
  });

  test("a status that is neither 0, 1, 3 nor a kill is an ERROR, not `no matches` (M2 b)", () => {
    // `find` missing on PATH -> `/bin/sh: find: command not found` + rc 127.
    const parsed = parseSearchOutput(
      "",
      "/bin/sh: find: command not found\nTENTACLE_RC=127\n",
      "content",
      false,
    );
    const content = render(parsed, { pattern: "needle" });
    expect(content).toContain("command not found");
    expect(content).not.toContain("no matches");
    expect(rendered(parsed, { pattern: "needle" }).isError).toBe(true);
  });
});

describe("the parser reads the engines' own words", () => {
  const cases: { stderr: string; expect: Partial<ReturnType<typeof parseSearchOutput>> }[] = [
    { stderr: "TENTACLE_RC=0\n", expect: { status: 0 } },
    { stderr: "TENTACLE_RC=1\n", expect: { status: 1 } },
    { stderr: "TENTACLE_MISSING\n", expect: { missingPath: true } },
    { stderr: "grep: bad regex 'foo(': Unmatched\nTENTACLE_RC=1", expect: { status: 1 } },
    { stderr: "grep: parentheses not balanced\n", expect: {} },
    { stderr: "grep: brackets ([ ]) not balanced\n", expect: {} },
    { stderr: "rg: regex parse error:\n", expect: {} },
    { stderr: "grep: warning: ? at start of expression\n", expect: {} },
    // M2 (c): the two shapes a GNU/BSD grep rejects that were falling through to
    // `no matches` while rg rejected the same pattern loudly (measured).
    { stderr: "grep: invalid character class\n", expect: {} },
    { stderr: "grep: invalid character range\n", expect: {} },
  ];
  for (const row of cases) {
    test(`stderr ${JSON.stringify(row.stderr)}`, () => {
      const parsed = parseSearchOutput("", row.stderr, "content", false);
      if (row.expect.status !== undefined) {
        expect(parsed.status).toBe(row.expect.status);
      }
      if (row.expect.missingPath) {
        expect(parsed.missingPath).toBe(true);
      }
      if (
        row.stderr.includes("bad regex") ||
        row.stderr.includes("not balanced") ||
        row.stderr.includes("regex parse") ||
        row.stderr.includes("warning:") ||
        row.stderr.includes("invalid character")
      ) {
        expect(parsed.parseError).toBeDefined();
        const rendered = renderSearchResult(parsed, {
          input: {
            path: ".",
            output_mode: "content",
            fixed_strings: false,
            ignore_case: false,
            max_results: 100,
            pattern: "x",
          },
          engine: "grep",
        });
        expect(rendered.isError).toBe(true);
        expect(rendered.content).toContain("fixed_strings: true");
      }
    });
  }

  test("the SIGPIPE chatter is noise, not a parse error", () => {
    const parsed = parseSearchOutput(
      "./a.ts:1:x",
      "find: 'grep' terminated by signal 13\nTENTACLE_RC=0",
      "content",
      false,
    );
    expect(parsed.parseError).toBeUndefined();
    expect(parsed.status).toBe(0);
  });
});

describe("classifyGitignore", () => {
  test("top-level literal names prune, everything else is counted (Design 3b)", () => {
    const classified = classifyGitignore(
      [
        "node_modules/",
        "dist",
        "coverage",
        "*.log",
        "pkg/a/",
        "!.env.example",
        "# a comment",
        "",
      ].join("\n"),
    );
    expect(classified.prunes).toEqual(["node_modules", "dist", "coverage"]);
    expect(classified.unexpressible).toEqual(["*.log", "pkg/a/", "!.env.example"]);
  });

  test("the note is printed on the FALLBACK only, and says `may differ` (M2)", () => {
    const gitignore = classifyGitignore("*.log\npkg/a/\n");
    const input = validateSearchInput({ pattern: "needle" });
    if (!input.ok) {
      throw new Error("refused");
    }
    const fallback = buildSearchPlan(input.input, "grep", { gitignore, binaryFilter: false });
    const rg = buildSearchPlan(input.input, "rg", { gitignore, binaryFilter: true });
    if (!fallback.ok || !rg.ok) {
      throw new Error("no plan");
    }
    expect(fallback.plan.ignoreNote).toContain("2 .gitignore rules (*.log, pkg/a/)");
    expect(fallback.plan.ignoreNote).toContain("may differ");
    expect(rg.plan.ignoreNote).toBeUndefined();
  });
});

describe("the plan's shape", () => {
  test("both commands carry the pre-check, the status line and the raw cap (H3, M3)", () => {
    const input = validateSearchInput({ pattern: "needle" });
    if (!input.ok) {
      throw new Error("refused");
    }
    for (const engine of ["rg", "grep"] as const) {
      const plan = buildSearchPlan(input.input, engine, { binaryFilter: false });
      if (!plan.ok) {
        throw new Error("no plan");
      }
      expect(plan.plan.command).toContain("[ ! -f '.' ] && [ ! -d '.' ] && [ ! -L '.' ]");
      expect(plan.plan.command).toContain("TENTACLE_MISSING");
      expect(plan.plan.command).toContain("exit 3");
      expect(plan.plan.command).toContain(`printf 'TENTACLE_RC=%s\\n' "$?" >&2`);
      expect(plan.plan.command).toContain(`| head -c ${RAW_CAP}`);
      // The pattern is never in flag position: it always follows `-e`.
      expect(plan.plan.command).toContain("-e 'needle'");
      // H1: the pre-check also settles confinement by REALPATH (Q6 a), which the
      // pure module cannot do — the shell is the only place that can.
      expect(plan.plan.command).toContain("pwd -P");
      expect(plan.plan.command).toContain("TENTACLE_OUTSIDE");
      expect(plan.plan.command).toContain("exit 4");
    }
  });

  test("the fixture is where the test left it (guard against an empty tree)", () => {
    expect(statSync(join(FX, "src/a.ts")).size).toBeGreaterThan(0);
    copyFileSync(join(FX, "src/a.ts"), join(ROOT, "copy.ts"));
  });
});

/**
 * Round 2 (docs/feat/explore-search.md, `## Review (Opus)`): O1 — the
 * environment rg INHERITS; O2 — a content line that reads like the binary
 * notice; O3/O4 — `glob`, the second pattern dialect the model supplies.
 */
/**
 * Whether the REAL rg can be run here. Ask the POSIX role, not `Bun.which`: on
 * win32 `Bun.which` resolves something the resolved Git Bash cannot execute
 * (measured natively, docs/feat/windows-shell.md Review round 2), which made the
 * two rows below fail on a host where rg is simply absent.
 */
const RG =
  Bun.which("rg") !== undefined && shRun("command -v rg").exitCode === 0 ? "rg" : undefined;

/** A plan run for real with an EXTRA environment (O1 needs `RIPGREP_CONFIG_PATH`). */
function searchReal(
  engine: "rg" | "grep",
  raw: Record<string, unknown>,
  cwd: string,
  env: Record<string, string> = {},
) {
  const validated = validateSearchInput(raw);
  if (!validated.ok) {
    return { refused: validated.refusal.message };
  }
  const built = buildSearchPlan(validated.input, engine, { binaryFilter: true });
  if (!built.ok) {
    return { refused: built.refusal.message };
  }
  const proc = shRun(built.plan.command, {
    cwd,
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", ...env },
  });
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const stdout = decoder.decode(new Uint8Array(proc.stdout));
  const stderr = decoder.decode(new Uint8Array(proc.stderr));
  const filesWithMatches =
    validated.input.output_mode === "files" && validated.input.pattern !== undefined;
  const parsed = parseSearchOutput(stdout, stderr, validated.input.output_mode, filesWithMatches);
  return {
    ...renderSearchResult(parsed, { input: validated.input, engine, notes: built.plan.notes }),
    parsed,
    command: built.plan.command,
    stdout,
  };
}

describe("T-S9 (O1): rg ignores the user's ripgrep config and follows nothing", () => {
  test("all THREE rg verbs carry --no-config and --no-follow", () => {
    const raws: Record<string, unknown>[] = [
      { pattern: "needle" },
      { pattern: "needle", output_mode: "files" },
      { glob: "*.ts", output_mode: "files" },
    ];
    for (const raw of raws) {
      const validated = validateSearchInput(raw);
      if (!validated.ok) {
        throw new Error("refused");
      }
      const built = buildSearchPlan(validated.input, "rg", { binaryFilter: true });
      if (!built.ok) {
        throw new Error("no plan");
      }
      // The fixed flag list, and never after `--` (nothing in the input may
      // land in flag position).
      const command = built.plan.command;
      expect(command).toContain("--no-config");
      expect(command).toContain("--no-follow");
      // Before the LAST `--`, the one that ends rg's flag list (the confinement
      // check earlier in the command has its own `cd --`).
      expect(command.indexOf("--no-config")).toBeLessThan(command.lastIndexOf(" -- "));
    }
  });

  test("a user ripgreprc with `--follow` cannot reach outside the workspace (Q6 a)", () => {
    if (RG === undefined) {
      // rg is not installed here: the string test above is the part that cannot
      // be skipped (AGENTS §6 — no new opt-in skip).
      return;
    }
    const root = mkdtempSync(join(ROOT, "rgconf-"));
    const outside = join(root, "outside");
    const ws = join(root, "ws");
    mkdirSync(outside, { recursive: true });
    mkdirSync(join(ws, "src"), { recursive: true });
    writeFileSync(join(outside, "creds.txt"), "AKIA_SECRET_KEY\n");
    writeFileSync(join(ws, "src/a.ts"), "const needle = 1;\n");
    writeFileSync(join(root, "rgrc"), "--follow\n");
    try {
      symlinkSync(outside, join(ws, "link"));
    } catch {
      return;
    }
    const env = { RIPGREP_CONFIG_PATH: join(root, "rgrc") };
    // Vacuity guard: THIS rg really honours that config — without the fixed
    // flags the escape happens, so the assertion below is not vacuous.
    const plain = shRun("rg --no-heading --line-number -e AKIA -- .", {
      cwd: ws,
      env: { PATH: process.env.PATH ?? "", ...env },
    });
    expect(new TextDecoder().decode(new Uint8Array(plain.stdout))).toContain("link/creds.txt");

    const result = searchReal("rg", { pattern: "AKIA" }, ws, env);
    if ("refused" in result) {
      throw new Error("refused");
    }
    // The header echoes the model's own pattern, so assert on the HIT (the raw
    // stdout and the secret), not on the word.
    expect(result.stdout).not.toContain("creds.txt");
    expect(result.content).not.toContain("AKIA_SECRET_KEY");
    expect(result.content).toContain("no matches");
  });

  test("a symlink OUT of the workspace is refused on the rg engine too (H1's missing half)", () => {
    if (RG === undefined || !outsideLink()) {
      return;
    }
    const result = searchReal("rg", { pattern: "root", path: "out-link" }, FX);
    if ("refused" in result) {
      throw new Error("refused");
    }
    expect(result.isError).toBe(true);
    expect(result.content).toContain("resolves outside the workspace");
    expect(result.content).not.toContain("no matches");
    expect(result.content).not.toMatch(/out-link\/\S+:\d+:/);
  });
});

describe("T-S10 (O2): a content line that reads like the binary notice is a HIT", () => {
  const phrase = "const x = 1; // Binary file foo matches";

  test("the parser keeps it, in both engines' output shape (O2)", () => {
    const validated = validateSearchInput({ pattern: "const", path: "src" });
    if (!validated.ok) {
      throw new Error("refused");
    }
    // rg and grep print the same `path:line:text` here, so one input proves both.
    for (const engine of ["rg", "grep"] as const) {
      const parsed = parseSearchOutput(`./src/a.ts:1:${phrase}`, "TENTACLE_RC=0", "content", false);
      expect(parsed.binaryMatches).toBe(0);
      expect(parsed.hits).toEqual([{ path: "./src/a.ts", line: 1, text: phrase }]);
      const rendered = renderSearchResult(parsed, { input: validated.input, engine });
      expect(rendered.content).toContain(phrase);
      expect(rendered.content).not.toContain("[binary files matched");
    }
  });

  test("the REAL fallback prints that line as a hit, not as a binary note", () => {
    const root = mkdtempSync(join(ROOT, "o2-"));
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src/a.ts"), `${phrase}\nconst y = 2;\n`);
    const result = searchGrep({ pattern: "const", path: "src" }, classifyGitignore(""), root);
    if ("refused" in result) {
      throw new Error("refused");
    }
    expect(result.content).toContain(`./src/a.ts:1:${phrase}`);
    expect(result.content).not.toContain("[binary files matched");
  });

  test("the engines' own binary NOTICE line is still one note, never a hit", () => {
    // busybox/BSD lowercase, GNU capitalised — the anchored forms (O2). In
    // `files` mode the parser accepts any bare line as a path, so this also
    // pins that the notice is checked after the parse.
    for (const line of ["binary file ./bin.dat matches", "Binary file ./bin.dat matches"]) {
      for (const files of [false, true]) {
        const parsed = files
          ? parseSearchOutput(line, "TENTACLE_RC=0", "files", false)
          : parseSearchOutput(line, "TENTACLE_RC=0", "content", false);
        expect(parsed.hits).toEqual([]);
        expect(parsed.binaryMatches).toBe(1);
      }
    }
  });
});

describe("T-S11 (O3): `glob` is translate-or-refuse, like `pattern`", () => {
  test("brace alternation is REFUSED: rg matches it, `find -name` does not (measured)", () => {
    const refused = validateSearchInput({ pattern: "needle", glob: "*.{ts,tsx}" });
    expect(refused.ok).toBe(false);
    if (refused.ok) {
      throw new Error("accepted a brace glob");
    }
    expect(refused.refusal.message).toContain("brace");
    expect(refused.refusal.message).toContain("one search per extension");
  });

  test("a single-pattern glob is still accepted, on both engines", () => {
    for (const raw of [{ glob: "*.ts" }, { glob: "[[]id[]].ts" }, { glob: "a*.ts" }]) {
      expect(validateSearchInput({ pattern: "needle", ...raw }).ok).toBe(true);
      expect("refused" in searchGrep({ pattern: "needle", ...raw })).toBe(false);
    }
  });

  test("the fallback no longer answers `no matches` for it (the O3 symptom)", () => {
    const result = searchGrep({ pattern: "needle", glob: "*.{ts,tsx}" });
    if (!("refused" in result)) {
      throw new Error("accepted a brace glob");
    }
    expect(result.refused).toContain("brace");
  });
});

describe("T-S12 (O4): a glob the ENGINE rejects is a user error, not a broken engine", () => {
  const stderr =
    "rg: error parsing glob '*[': unclosed character class; missing ']'\nTENTACLE_RC=2\n";

  test("`error parsing glob` is a glob refusal — not a regex error, not noise", () => {
    const parsed = parseSearchOutput("", stderr, "content", false);
    expect(parsed.globError).toContain("error parsing glob");
    expect(parsed.parseError).toBeUndefined();
    expect(parsed.noise).toEqual([]);
  });

  test("it renders as an input error naming the glob, with advice", () => {
    // `*[` is NOT caught by O3's brace refusal, so it really reaches rg.
    const validated = validateSearchInput({ pattern: "needle", glob: "*[" });
    if (!validated.ok) {
      throw new Error("refused");
    }
    const rendered = renderSearchResult(parseSearchOutput("", stderr, "content", false), {
      input: validated.input,
      engine: "rg",
    });
    expect(rendered.isError).toBe(true);
    expect(rendered.content).toContain("glob rejected by the engine");
    expect(rendered.content).not.toContain("failed (engine status");
  });
});
