# feat/cli-voice-json — Machine-readable messages: one JSON object per message on stderr

> **Status:** implementation (APPROVED — details delegated by the owner, see «Orchestrator decisions»)
> **Branch:** `feat/cli-voice-json`
> Type: feat · Size: M · Blast: cross-module · Suited: sonnet executes; standard Review (fresh context preferred: the stderr contract is script-visible)
> **Changelog:** `changelog.d/cli-voice-json.added.md`

## Context

*— claude-opus-5-5, 2026-12-09*

The owner decided (eval `docs/eval/output-surfaces-audit.md` «### Owner decisions», «Machine-readable
output», 2026-12-09, «sì aggiungi json»): `say.ts` gets a second renderer, one JSON object per message
on stderr, switched by `--json` (a global flag) or an env switch, with the fields
`level`, `code`, `what`, `why`, `errno?`, `next`, `exit`. The `code` is a STABLE id
(«the words may change, the code may not»). The owner rule «always drop superfluous information»
applies to `what`/`why` too. Human text is unchanged when the switch is off.

`feat/cli-voice` (merged, `a255e03b`) built the seam for exactly this: `say.ts` separates data
(`msg.*` → `Message` with `level` + `code`) from rendering (`Voice`), "so a second renderer (JSON,
`feat/cli-voice-json`) never touches a call site" (`packages/cli/src/say.ts:3-7`). The code registry
already exists (`SAY_CODES`, `say.ts:17-74`) and is tested unique + `<area>.<snake_case>`
(`packages/cli/test/say.test.ts:144-148`). What is missing:

1. no JSON renderer (`createVoice` renders text only, `say.ts:164-213`);
2. no switch: there is no global `--json`, and no `TENTACLE_OUTPUT` anywhere in the tree (grep);
   today `--json` is a data flag of only `explain`, `config`, `logs` (`flags.ts:282,291,341`);
3. the codes are not documented for script authors (no page under `docs/guide/` names them);
4. many stderr lines still bypass `say.ts` (the ratchet baseline, `say-voice-lint.test.ts:11-40`:
   `logs-cmd.ts` 39, `config-run.ts` 30, …) until `feat/cli-voice-subcommands` /
   `feat/cli-voice-pod-daemon` migrate them; in JSON mode they must not break the stream.

**Repro** (feat: the capability is missing). Script `.tentacle/tmp/cli-voice-json/repro.ts`:

```ts
import { main } from "../../worktrees/cli-voice-json/packages/cli/src/main.ts";

for (const argv of [["--json", "rm"], ["rm", "--json"], ["rm"]]) {
  let e = "";
  const code = await main(["bun", "tentacle", ...argv], {
    out: () => {},
    err: (t: string) => {
      e += t;
    },
    colour: false,
  });
  console.log(JSON.stringify(argv), "exit", code, JSON.stringify(e));
}
```

Run with `HOME=<that dir> bun repro.ts`. **Not run by the planner** (the sandbox refused `bun` on
it); expected on `main`: every case is text (`Error · …`), and `--json` is either refused as an unknown
flag or ignored — never a JSON line. The executor runs it first and pastes the output here.

## Implementation

*— claude-opus-5-5, 2026-12-09*

### Load-bearing assumption

**Every message said through `say.ts` is data before it is text, so a second renderer covers it
without touching a call site.** Proven: `Message` carries `level` + `code` + parts
(`say.ts:102-114`); every `Voice` method goes `render(msg.X(...))` (`say.ts:203-212`); call sites
only write the returned string (`main.ts:926-934`, `err(say.error(...))`). The ONE thing the
renderer cannot reach is a voice built with a hard-coded text format, not handed down from `main`:
`connect-keys.ts:38`, `connect-device.ts:61` (module-level `PLAIN`), `launch-flags.ts:114`,
`local-runtime.ts:2043`, `connect.ts:282` (`deps.colour`). Those are threaded (Design 3).

### Preconditions

- `main` is the only process entry (`main.ts:3740`) and reads argv in ONE place
  (`main.ts:962`, `extractSessionFlags(argv.slice(2))`), so a pre-scan before it sees every word.
- Every styled stderr line follows `errTerm` (`main.ts:914-923`); asks need `errTerm.tty`
  (`main.ts:940`); `NOT_A_TERMINAL` exists (`streams.ts:29-33`).
- Lead flags before the command already have a precedent and a shape: `extractSessionFlags` scans
  `--model`/`--profile` up to the first non-flag word (`flags.ts:848-868`).
- `--` ends options; the one-shot prompt after it is the user's words (`flags.ts:436`, `main.ts:3650`).
- A command has its OWN data `--json` iff its `ARGS` spec declares the bool: `explain`, `config`,
  `logs` (`flags.ts:282,291,341`). `config migrate` refuses `--json` (`config-args.ts:151`), so a
  global switch must NEVER be injected into a command's data flag.
- Text fields are cleaned of C0/C1 controls (`say.ts:142-157`, D5); `JSON.stringify` escapes C0
  but NOT C1 (U+0080–U+009F), the same reason `log-events.ts:16-18` escapes C1 for `logs --json`.
- §7 «never write raw to the terminal while Ink owns it»: `say.ts` is a string builder; writing
  stays with the existing sinks (eval «Risks», last bullet). This task adds no writer.
- The test env guard strips `TENTACLE_*` (AGENTS §6), so an owner's `TENTACLE_OUTPUT` never leaks
  into the suite.

### Orchestrator decisions

The owner delegated the details. Each pick is the recommended option; none weakens a §7 trust rule
(D4 removes the confirm prompts in JSON mode, which only makes the CLI refuse more, never less).

- **D1 — the switch.** JSON mode is on when ANY of: (a) a lead `--json` (before the command word,
  mixed with `--model`/`--profile` in any order; stripped from argv); (b) `TENTACLE_OUTPUT=json`;
  (c) a command's OWN `--json` (`explain`, `config`, `logs`: kept for the command, which still
  prints its data as JSON on stdout as today; the messages switch too). A lead `--json` or the env
  switch never turns on a command's data JSON (`config migrate` would refuse it, `config-args.ts:151`):
  messages and data are two contracts. A trailing `--json` on any other command stays an unknown
  flag (today's refusal, now in the voice the lead/env chose). A one-shot prompt's words are never
  edited: only the lead position counts there, and nothing after `--`.
  `TENTACLE_OUTPUT`: unset, empty or `text` → text; `json` → JSON; anything else → text plus one
  `Warning · Unknown TENTACLE_OUTPUT <value>` / `⎿ text or json` (code `output.unknown_format`), and
  the command runs on. Exact lowercase match.
- **D2 — the object.** One line per message, keys in this order, every key always present except
  `errno`:
  `{"level","code","what","why","errno"?,"next","exit"}`.
  - `level` = the `Message` level verbatim: `error | warning | info | command | progress | log`
    (+ `text`, D5).
  - `what`: error/warning → `what`; info/progress → the text; command → `null`; log → the event.
  - `why`: the cleaned lines joined with `\n`, or `null`. `errno` only when there is one.
  - `next`: the command, or `null`; a `command` message puts its command HERE.
  - `exit`: the error's `exit` (1|2|130); `null` for every other level.
  - `log` alone adds `at` (`Date#toISOString()`, UTC) and `fields` (object) after `exit`: the
    daemon log's time and `k=v` are its content, not decoration.
  - `usage` (the synopsis) is NOT in the object: `code` + `exit: 2` are what a script acts on;
    the synopsis is for a human (owner rule: drop the superfluous).
  - Every string goes through the same cleaning as the text (`field`/`lines`), so C1 never reaches
    the stream.
- **D3 — one code per situation, not per call site.** A code names what a script reacts to.
  Several sites share a code only when the reaction is identical: `usage.invalid` covers every argv
  refusal (fix the command line; exit 2 after `fix/exit-codes`). Every other new message gets its own
  code. Codes are append-only: a rename is a breaking change for scripts (changelog `changed`).
- **D4 — JSON mode is never a terminal.** `errTerm` = `NOT_A_TERMINAL` in JSON mode: no colour, no
  spinner frames (`\r`), and `canAsk` false, so a confirm takes its non-interactive path (`--yes`
  or a refusal), exactly as with a piped stderr today. A y/N question cannot be one JSON object.
- **D5 — lines that bypass `say.ts` are wrapped, not mixed.** In JSON mode `main`'s `err` sink is
  wrapped: each line that is already a voice object (parses as an object whose `code` ∈
  `SAY_CODES`) passes as is; any other line becomes
  `{"level":"text","code":"cli.text","what":<cleaned line>,"why":null,"next":null,"exit":null}`.
  No buffering: a write without a final `\n` is wrapped on its own (no flush to lose at
  `process.exit`). So every stderr line in JSON mode is one JSON object; the `cli.text` count shrinks
  as the subcommand / pod-daemon tasks migrate. Writes that skip `err` (`process.stderr.write`,
  e.g. `main.ts:3248`) are voice output already, or not this task's (pod-daemon task).
- **D6 — the guide.** `docs/guide/scripting.md` (new, linked from the README guide table,
  `README.md:105-114`): the switch, the object, the exit codes, and a table of EVERY code with one
  line saying what happened. A test keeps the table and `SAY_CODES` equal (both directions).

### Design

1. **`say.ts` (pure).** `createVoice(opts: { colour: boolean; format?: "text" | "json" })`. The
   `json` branch renders `JSON.stringify(toJson(m)) + "\n"`; `toJson(m: Message)` is exported (the
   D2 object; one pure function, tested directly). `colour` is ignored by JSON. `SAY_CODES` gains
   `output.unknown_format` and `cli.text`. No call site changes for the text path.
2. **`output-format.ts` (new, pure).**
   - `outputFormat(args, env): { json: boolean; rest: string[]; warning?: Message }` — D1: strips
     lead `--json` (skipping `--model X` / `--profile X` / `--model=X` lead pairs, stopping at the
     first other word or `--`), reads `TENTACLE_OUTPUT`, and checks a command's own `--json` with
     `cliMode(rest)` + `ARGS[mode].bools.json` (one source of truth: the spec), looking only before `--`.
   - `jsonLines(text: string): string` — D5: per line, pass a voice object or wrap it as `cli.text`.
3. **`main.ts`.** At the top of `main` (before `errTerm`, `main.ts:917`): `outputFormat(argv.slice(2),
   process.env)`; in JSON mode `err` = `(t) => rawErr(jsonLines(t))`, `errTerm` = `NOT_A_TERMINAL`,
   `say = createVoice({ colour, format: "json" })`; `extractSessionFlags(rest)` replaces
   `extractSessionFlags(argv.slice(2))` (`main.ts:962`); the env warning, if any, is said first.
   The hard-coded voices are handed `say` from their caller instead (the pattern
   `opts.voice ?? createVoice(...)` already used by `tui-sessions.ts:97`): `connect-keys.ts:38`,
   `connect-device.ts:61`, `launch-flags.ts:114`, `local-runtime.ts:2043`, and `connect.ts:282`
   (`deps.format` beside `deps.colour`). The executor finds each caller with `rg`; a default stays
   text (tests, non-`main` callers).
4. **Lint ratchet.** `say-voice-lint.test.ts` gains: a `createVoice(` call in `cli/src` is allowed
   only in `main.ts` and as a default (`?? createVoice(` / `= createVoice(`), so no new module-level
   text voice escapes the switch.

### Files

In dependency order (no protocol, daemon, client or tui change):

1. `packages/cli/src/say.ts` — `format`, `toJson`, two codes.
2. `packages/cli/src/output-format.ts` — new: `outputFormat`, `jsonLines`.
3. `packages/cli/src/connect-keys.ts`, `connect-device.ts`, `launch-flags.ts`, `local-runtime.ts`,
   `connect.ts` — take the voice from the caller.
4. `packages/cli/src/main.ts` — the switch, the wrapped sink, `NOT_A_TERMINAL`, voice hand-down;
   the `HELP` text (`main.ts:432` region) gains one line for `--json` / `TENTACLE_OUTPUT`.
5. Tests: `packages/cli/test/say.test.ts`, `output-format.test.ts` (new), `say-voice-lint.test.ts`,
   `main.test.ts` (a few dispatch cases), `say-codes-guide.test.ts` (new, or inside `say.test.ts`).
6. `docs/guide/scripting.md` (new), `README.md` guide-table row, `changelog.d/cli-voice-json.added.md`.

### Failure modes

- **Text off = unchanged.** No switch → the text path is byte-identical: every existing `say.test.ts`
  case stays green untouched (the proof), plus one `main` case without the switch compared to today.
- **A message that skips the switch** (a hard-coded voice missed, a default hit in production) →
  it renders text, then D5 wraps it as `cli.text`: the code is lost, the stream stays valid. Pinned
  by the lint ratchet (Design 4), not silent.
- **A raw line that looks like a voice object** (a pod's stderr echoing `{"level":…,"code":"run.kept"}`)
  passes D5 as is. A pod can forge `Error · …` in text mode today, so this is not new; the exit code
  stays the laptop's truth. Written in the guide («trust `exit`, not a line»).
- **`exit` vs the real exit code.** The field is the value declared at the site (`say.ts:76`);
  `fix/exit-codes` aligns the sites. Tested on the cases `main.test.ts` drives here: `exit` equals
  `main`'s return.
- **Multi-line `why`** → one object, `\n` inside the string; never two lines on stderr.
- **Controls** — C0 and C1 in any field are stripped before `JSON.stringify` (D2): no escape and no
  forged line reaches the stream.
- **Partial writes** — wrapped one by one (D5); a two-part write becomes two `cli.text` objects:
  degraded, never invalid, never lost.
- **`--json` in a prompt** — `tentacle fix the --json flag` (unquoted) is a prompt-mode argv: only the
  lead counts, so its words are not edited (behaviour as today).
- **`--json --json`, `--json` plus env** — idempotent.
- **Unknown `TENTACLE_OUTPUT`** — a warning, text mode, the command runs (D1): never silent, never fatal.
- **The TUI with `--json`** — Ink owns stdout as before; the lines before mount and after unmount
  are JSON; no new write while Ink owns the terminal (§7: the sink is wrapped, not added).
- **Children** (`daemon`, relay, pod) do not inherit a flag; they inherit `TENTACLE_OUTPUT` only if
  the user set it. Their own lines are the pod-daemon task's; through `err` they arrive as `cli.text`.

### Tests

Red first on the property (not an import error): write each test against the new exports with a stub
that returns text, see it fail on the assertion, then implement.

- `say.test.ts` — `toJson` per level (the six levels + key order + `errno` only when present +
  `exit: null` off error + `command` in `next` + `usage` absent + `log` `at`/`fields`); C0/C1 in
  `what`/`why`/`errno` stripped (assert no U+001B, no U+0080–U+009F in the line); a multi-line `why`
  is ONE line of output; JSON voice ignores `colour`. **Mutation:** drop the C1 cleaning in the JSON
  branch → the control test fails.
- `output-format.test.ts` — lead `--json` stripped; `--model x --json run` stripped, `--model` kept;
  `logs --json` → json AND `rest` keeps `--json`; `run --json` → not json (stays for parseArgs to
  refuse); `-- --json` and a prompt word `--json` untouched; env `json`/`text`/``/`xml` (warning).
  `jsonLines`: voice object passes; plain line, partial line, a line with `{` but an unknown code
  → `cli.text`; every output line `JSON.parse`s.
- `main.test.ts` — `--json` + a usage refusal → stderr is exactly one JSON line,
  `code: "usage.invalid"`, `exit` equals `main`'s return; `TENTACLE_OUTPUT=json` via the injected env
  path (or `process.env` saved/restored in the test) gives the same; with no switch the stderr is
  today's text, byte for byte; `--json` with an ask-gated command (e.g. `rm`) never calls `io.ask`
  (D4: pass a spy `ask`, assert it was not called — if `io.ask` overrides `canAsk` by design, assert
  on the real-terminal path instead and say so in Execution).
- `say-voice-lint.test.ts` — the `createVoice(` ratchet (Design 4); **mutation:** re-add a
  module-level `createVoice({ colour: false })` → red.
- Guide test — every `SAY_CODES` entry is a row of the codes table in `docs/guide/scripting.md` and
  every row is a code (both directions); **mutation:** add a code without a row → red.

## Execution

*— claude-sonnet-5-5, 2026-12-09*

**Repro (on the branch before any edit; capability missing):**

```
["--json","rm"] exit 1 "Error · unknown option --json\nusage: tentacle [-i] …\n"
["rm","--json"] exit 1 "Error · unknown option --json\nusage: tentacle rm […] <name>...\n"
["rm"] exit 1 "Error · missing argument\nusage: tentacle rm […] <name>...\n"
```

Load-bearing check (every `Message` is data; hard-coded voices are the only escape): re-confirmed by
`rg "createVoice\("`: `launch-flags.ts`, `local-runtime.ts`, `connect.ts:282`, `connect-keys.ts`,
`connect-device.ts` as the plan says; the others are already defaults.

**As built, in order:**

1. `say.ts`: `toJson` (D2), `createVoice({ format })`, codes `output.unknown_format`, `cli.text`.
2. `output-format.ts` (new): `outputFormat` (D1), `jsonLines` (D5).
3. Voice hand-down: `connect-keys.ts` (`fileKeyStore`/`defaultKeyStores`/`storeKey` take a `voice`,
   default text), `connect-device.ts` (`deps.voice`, `deps.format`), `launch-flags.ts`
   (`resolveDaemonSession(..., voice)`), `local-runtime.ts` (`startWorkerRuntime` `opts.voice`),
   `connect.ts` (`deps.format`).
4. `main.ts`: `outputFormat` at the top, wrapped `err`, `NOT_A_TERMINAL` and `colour=false` in JSON mode,
   `say` JSON, env warning said first, `extractSessionFlags(format.rest)`, `keyStoresOf(configDir)`
   (the key stores get `say`), HELP line.
5. Tests: `say.test.ts` (+JSON block, registry pin +2), `output-format.test.ts`, `main-json.test.ts`,
   `say-voice-lint.test.ts` (createVoice ratchet), `say-codes-guide.test.ts`.
6. `docs/guide/scripting.md`, README row, `changelog.d/cli-voice-json.added.md`.

**Drift from the plan:**

- Red-before-green was NOT shown per test: the implementation was written before the tests. Non-vacuity
  is by mutation instead (below).
- The `main` cases are in a new `main-json.test.ts` (the existing `main.test.ts` is huge), not inside it.
- D4 «`--json` never calls `io.ask`»: not tested. Under `io.err` (every `main` test) `errTerm` is already
  `NOT_A_TERMINAL`, so the assertion would be vacuous; the real-terminal path needs a pty. The code path
  is `errTerm = io.err || format.json ? NOT_A_TERMINAL : termOf(stderr)`. Unverified: run
  `tentacle --json run --image x` on a terminal and check no y/N prompt appears.
- A trailing `--json` on `rm` is NOT the switch (D1); with no lead/env it is today's text refusal
  (pinned in `main-json.test.ts`).

**Mutations (each reverted):**

- `CONTROLS` without `\x7f-\x9f` → `say — D5 field hygiene > controls … C1 too` and
  `say — JSON > C0 and C1 controls never reach the line` FAIL (2 fail / 24 pass).
- A module-level `createVoice({ colour: false })` in `connect-keys.ts` → ratchet FAIL
  (`connect-keys.ts: createVoice( at line 36`).
- A code `zz.mutant` added to `SAY_CODES` without a guide row → `docs/guide/scripting.md > every code has
  a row` FAIL.

**Gate:** narrow run (main, say*, connect*, launch*, output-format, main-json): 390 pass / 0 fail;
biome on `packages/cli/src` + touched tests clean. Full `bun run check` is the script's.

### Fix round 1

*— claude-sonnet-5-5, 2026-12-09*

- **#1 pair styled in JSON mode.** `pair-layout.ts` `pairStyleFor(json, term)` (JSON → `PLAIN_STYLE`);
  `main.ts` `pairStyleOf(json)`, both call sites pass `format.json` (`runDeviceCommands` gets `io.json`).
  `output-format.ts` `jsonLines` now strips whole CSI sequences (`CSI` regex) before the controls.
  The old test pinned the residue (`a[31mbc`); it now expects `abc`.
- **#2 plain REPL raw stderr.** `main.ts` plain block: the session's `err`, the `resume.way_back` line and
  the `notSaved` lines all go through the wrapped `err`. No seam drives the REPL, so the test is a source
  pin (`main-json.test.ts`: no `process.stderr.write` in the plain block).
- **Red first:** pair-layout (`pairStyleFor` missing), output-format (2 fail: residue), main-json (1 fail).
- **Mutations (each reverted):** drop `CSI` strip → 2 fail; `pairStyleFor` ignoring `json` → 1 fail;
  restore the raw `err:` write → 1 fail.
- Not done: the vacuous «JSON ignores colour» test (review note, no severity).
- **Gate:** `main`, `main-json`, `output-format`, `pair-layout`: 176 pass / 0 fail; biome clean on the 6
  files. `tsc -p packages/cli` shows errors in `main.ts` (`RoutingAutoAccept.current`, implicit any) in
  code I did not touch; the whole-repo typecheck is the script's.

## Review

**Verdict: REQUEST-CHANGES.** Two MEDIUM gaps in the D4/D5 contract («every stderr line is one JSON
object, stderr is never a terminal»). Neither one touches a §7 trust rule.

1. **MEDIUM — `pair` still reads stderr's real terminal in JSON mode.** `main.ts:289-291`
   `pairStyleOf()` calls `termOf(process.stderr)` directly, and it reaches `runDeviceCommands`
   (`main.ts:331`, `main.ts:2093`). So `tentacle --json pair` with stderr on a TTY styles its lines
   (`pair-layout.ts:108` `\x1b[1m\x1b[36m…`). `jsonLines` (`output-format.ts:429,456`) strips only
   the ESC byte, so the CSI text is left in the field. Repro (`.tentacle/tmp/cli-voice-json/ansi.ts`):
   `jsonLines("\x1b[1m\x1b[36mABCD-1234\x1b[0m pair code\n")` →
   `{"level":"text","code":"cli.text","what":"[1m[36mABCD-1234[0m pair code",…}`.
   Fix: give `pairStyleOf` the JSON switch (use `PLAIN_STYLE` in JSON mode). Also make `jsonLines`
   strip whole SGR/CSI sequences, not single control bytes.
2. **MEDIUM — the plain REPL writes raw text past the wrapped sink.** `main.ts:3257` (the one-shot
   session's `err`) and `main.ts:3268` (`notSaved` lines) call `process.stderr.write` directly.
   `notSaved` comes from `saver.drain` with no voice (`oneshot-session.ts:176`), so the default text
   voice renders it. With `--json` in plain mode (non-TTY scripting), a hook failure or a
   `Couldn't save …` warning comes out as plain text lines in the middle of the JSON stream, and
   `JSON.parse` fails on them. D5 says these writes «are voice output already». That holds for
   `:3265` and not for `:3257`/`:3268`. Fix: send both through `err`, and/or pass `voice: say`
   into the one-shot session's drain.

**Gate (narrow; the full `bun run check` is the script's):** the touched test files — `say`,
`say-voice-lint`, `say-codes-guide`, `output-format`, `main-json`, `queue-unqueue-app` — gave
57 pass / 0 fail. `bun run lint` is clean (3484 files). `bun run typecheck` is clean.

**Mutation:** I dropped `ownJson(rest)` from `outputFormat` and `output-format.test.ts` went red
(1 fail). I reverted it and `git status` is clean. Execution's 3 mutations (C1, ratchet, guide row)
are credible from the test code. One test is vacuous: `main-json` «JSON ignores colour» also passes
if `colour` ignores `format.json`, because the JSON voice drops colour anyway.

**Attacks tried:** (a) other hard-coded voices: every remaining `createVoice(` is a default, and the
production callers in `main` pass `voice: say` (`:2290,2334,2643,3054,3361,3406,3414,3515`). This
holds. (b) Paths that bypass `errTerm`: found #1. (c) Raw `process.stderr.write`: found #2. The
`startStdioDaemon` writes at `:1951` are the pod-daemon task's, as the plan says. (d) Asks:
`canAsk` = `terminal.stdin && errTerm.tty` (`main.ts:953`). That is false in JSON mode, so no
production ask happens. D4 has no test (the drift is disclosed). (e) Privacy scan of the diff: no
IPs, user names, hosts or key paths. Clean.

**What holds:** the text path is byte-identical (pinned). The lead-only strip leaves prompts and
anything after `--` alone. A command's data `--json` is never injected. `toJson` key order, C1
cleaning, and the lint ratchet are correct.

**Executor:** disclosed its drift honestly (no red-first, D4 untested). D5's premise was checked
too loosely.

*— claude-opus-5-5, 2026-12-09 (fresh context; the executor was a different model, deepseek)*

### Round 2

**Verdict: APPROVE.** Both round-1 findings are fixed (commit `669c087c`), and each fix is caught by
a test when broken.

- **#1 fixed.** `pairStyleFor` (`pair-layout.ts:17`) returns `PLAIN_STYLE` in JSON mode. Both
  `term:` sites pass the switch (`main.ts:331`, `main.ts:2094`), and the confirm prompt
  (`pair.ts:841`) uses the same `term`. `jsonLines` now strips whole CSI sequences before the
  control bytes (`output-format.ts:74,101`).
- **#2 fixed.** In the plain REPL, the session's `err`, the `resume.way_back` line and the
  `notSaved` lines all go through `err` (`main.ts:3258-3270`). Text mode is unchanged: without
  `io.err`, `err` is `rawErr`, which is `process.stderr.write`. In JSON mode the `notSaved` lines are
  still rendered in the text voice, so they arrive as `cli.text`. They are valid JSON, but their
  code is lost (already listed under Failure modes).
- **Mutations (all reverted; `git status` clean):** (a) `pairStyleFor` ignoring `json` → the
  pair-layout test FAILS. (b) Dropping the CSI strip → 2 `output-format` tests FAIL. (c) Putting
  `process.stderr.write(line)` back in the plain block → the `main-json` source-pin test FAILS.
- **Gaps (low, not blocking):** nothing pins the call-site wiring `pairStyleOf(format.json)`; a
  hard-coded `false` there would pass. The plain-REPL test reads the source text of `main.ts`
  (26 lines after the marker), which is brittle, though it does go red on the regression.
- **Gate (narrow):** `pair-layout`, `output-format`, `main-json`, `pair`, `say` → 98 pass / 0 fail.
  `bun run lint` is clean (3484 files). `bun run typecheck` is clean.

*— claude-opus-5-5, 2026-12-09 (fresh context; the executor was a different model, deepseek)*
