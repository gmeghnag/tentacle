# fix/config-unknown-keys-forward-compat — an older build ignores (and reports) config keys it does not know

> **Status:** implementation (APPROVED)
> **Branch:** `fix/config-unknown-keys-forward-compat`
> **Size:** M · **Blast:** cross-module · **Suited:** Sonnet exec, fresh-context review (every start-up's config load; config + cli)
> **Changelog:** `changelog.d/config-unknown-keys-forward-compat.changed.md`

## Context

*— claude-opus-5-5, 2026-12-07*

Owner report 2026-12-07: a 0.13.0 binary started in a project folder refused to
start with «[config error] Invalid ~/.config/tentacle/config.jsonc:
Unrecognized key(s) in object: 'liveVideo'». `desktop.liveVideo` was added on
`main` on 2026-12-04 (964f6c10) and first shipped in v0.14.0; the config had
been written for the newer build. Owner: «non poteva semplicemente ignorare?».

Cause: the config schema is `.strict()` on every object
(`packages/config/src/schema.ts:1-7`, header: typo protection), and the loader
turns the first issue into a fatal `ConfigError`
(`packages/config/src/load.ts:100-114`). So any key a NEWER build added makes an
OLDER build refuse the whole file.

Wanted (owner-approved shape): (1) an unknown key that looks like a TYPO of a
key valid at that path stays an error, now with «did you mean …?»; (2) any other
unknown key is ignored (stripped before use) and reported — a start-up notice
(TUI and daemon log) and in `tentacle config list` / `explain`; (3) decide how an
unknown key under a security-relevant block is surfaced. Known keys keep full
validation.

**Repro** (2026-12-07, current `main` = this branch's base, `.tentacle/tmp/config-unknown-keys-forward-compat/repro.ts`):

```ts
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../worktrees/config-unknown-keys-forward-compat/packages/config/src/index.ts";

const env = { HOME: await mkdtemp(join(tmpdir(), "ck-home-")), TENTACLE_MODEL: "m", TENTACLE_BASE_URL: "http://127.0.0.1:1/v1" };
for (const body of [
  { beta: { futureToggle: true } },
  { desktop: { liveVidoe: true } },
]) {
  const dir = await mkdtemp(join(tmpdir(), "ck-"));
  await writeFile(join(dir, "config.jsonc"), JSON.stringify(body), "utf8");
  try {
    await loadConfig({ env, configDir: dir, cwd: "/launch", scaffold: false });
    console.log(JSON.stringify(body), "→ loaded");
  } catch (error) {
    console.log(JSON.stringify(body), "→", (error as Error).message.replace(dir, "<dir>"));
  }
}
```

Output (`bun repro.ts`, run from that folder; the executor moves the import to the
main checkout's path if run elsewhere):

```
{"beta":{"futureToggle":true}} → Invalid <dir>/config.jsonc: Unrecognized key(s) in object: 'futureToggle'
{"desktop":{"liveVidoe":true}} → Invalid <dir>/config.jsonc: Unrecognized key(s) in object: 'liveVidoe'
```

Both refused, identically: the forward-compat key (line 1) must load; the typo
(line 2) must stay an error but name `liveVideo`.

## Implementation

*— claude-opus-5-5, 2026-12-07*

**APPROVED** (owner delegated the details; decisions below under
*Orchestrator decisions*; none weakens an AGENTS §7 trust rule — the config file
is the user's own laptop file, never pod-supplied).

### Load-bearing assumption

**Every unknown key in `config.jsonc` surfaces from `FileConfigSchema.safeParse`
as a top-level `unrecognized_keys` issue whose `path` is the object holding it —
including inside `optional`, records, arrays, `preprocess`, a `z.union` object
branch and a discriminated union — and alongside any other issue.** If true, the
fix needs NO schema change: keep `.strict()`, classify those issues, delete the
non-typo keys from a copy of the raw value at `issue.path`, and parse again.

Proved empirically (2026-12-07, `.tentacle/tmp/config-unknown-keys-forward-compat/probe.ts`,
`FileConfigSchema.safeParse` on zod 3.23.8, `packages/config/package.json:14`):

```
nestedObject        {desktop:{futureX}}           → unrecognized_keys path ["desktop"]            keys ["futureX"]
unionModelObject    {model:{baseURL,model,futureY}} → unrecognized_keys path ["model"]            keys ["futureY"]
discUnionMcp        {mcpServers:{fs:{…,futureZ}}} → unrecognized_keys path ["mcpServers","fs"]  keys ["futureZ"]
arrayHooks          {hooks:[{…,futureH}]}         → unrecognized_keys path ["hooks",0]           keys ["futureH"] (+ the fixture's own enum issue)
preprocessProviders {providers:{p:{…,futureP}}}   → unrecognized_keys path ["providers","p"]     keys ["futureP"] (+ root superRefine issue)
profileNested       {profiles:{a:{desktop:{futureQ}}}} → path ["profiles","a","desktop"]
topLevel            {futureTop:{…}}               → path []                                      keys ["futureTop"]
mixedWithTypeErr    {desktop:{futureX}, rm:"yes"} → unrecognized_keys ["desktop"] AND invalid_type ["rm"]
typo                {desktop:{liveVidoe}}         → unrecognized_keys path ["desktop"]           keys ["liveVidoe"]
```

One exception, by design: when a `z.union` fails for ANOTHER reason too, zod
returns `invalid_union` with the branch issues nested in `unionErrors`; an
unknown key there is NOT stripped (it may be valid in another branch). The file
is invalid anyway; the error stays, as today.

### Preconditions

- The one loader parse site: `readAndValidateConfigFile`
  (`packages/config/src/load.ts:100-114`), used by `readFileConfig`
  (`load.ts:86`, `connect`'s three calls `packages/cli/src/connect.ts:159,187,215`)
  and `loadConfig` (`load.ts:870`). It already special-cases the removed `cwd`
  key from `unrecognized_keys` (`load.ts:107-111`; pinned by
  `packages/config/test/load.test.ts:150-160`, root AND `profiles.p.cwd`).
- `config set`/`unset`/`migrate` validate the whole result with
  `validateFileConfig` (`packages/config/src/config-edit.ts:208-222`), the other
  `FileConfigSchema.safeParse` site. A path `config set` names is resolved
  first and an unknown one refused with suggestions
  (`packages/cli/src/config-run.ts:206,223`), so `config set` can never write a
  new unknown key by PATH — only inside an object VALUE.
- Schema introspection helpers exist and walk exactly these wrappers:
  `unwrap`/`shapeOf`/`optionsOf`/`valueSchemaOf`/`elementOf`
  (`packages/config/src/config-keys.ts:30-80`); `editDistance` (Levenshtein,
  `config-keys.ts:322-339`, private) and `nearestKeys` (`config-keys.ts:371`,
  whole-path, loose sibling distance 3 — too loose to decide "typo vs new key",
  so it is NOT reused for the decision, only `editDistance`).
- Start-up notices from the config already have ONE pure source,
  `configNotices` (`packages/cli/src/config-notices.ts:10-15`, the `oldShape`
  flag pattern from `load.ts:1051`), rendered by the TUI as notices
  (`packages/cli/src/main.ts:2100`, `:2819` — never a raw write while Ink owns
  the terminal, AGENTS §7) and by `serve` as `[daemon]` log lines
  (`main.ts:1891`). Adding a line there reaches worker / `run` / `attach` TUIs
  and the daemon log with no new plumbing.
- `tentacle config list` reads the file raw, never validates
  (`config-run.ts:957-1010`) and already prints an unknown key as a plain line
  (`packages/config/test/config-value.test.ts:202`); its `err` channel carries
  `[error]` lines (`config-run.ts:1009`).
- `explain` is pure by design — no config file read (`packages/cli/src/explain.ts:1-16`);
  an unknown key answers `unknown config key` + `nearestKeys` (`explain.ts:171-179`).
- Project hooks files and package manifests are strict too
  (`packages/config/src/hooks-scan.ts:21`, `packages/config/src/packages.ts:32,88`)
  but never fail a start: a broken file is a diagnostic and is skipped
  (`hooks-scan.ts:7-8`).
- Tests that assert strictness on `FileConfigSchema` DIRECTLY
  (`desktop-config.test.ts:49`, `tui-theme.test.ts:32`, `voice-config.test.ts:49`,
  `profile.test.ts:148`, `schedules.test.ts:35`, `context-awareness.test.ts:36`)
  stay green: the schema does not change.

### Design

**Orchestrator decisions** (recommended option taken for each):

- **D1 — mechanism: strip-and-reparse, schema unchanged.** Keep `.strict()`
  (typo detection is zod's); a new tolerant parse classifies the
  `unrecognized_keys` issues and re-parses a copy without the ignored ones.
  Rejected: switching the schema to `.strip()` + a separate unknown-key walker
  (a second walker to keep in sync with unions/records/arrays; loses zod's
  exact paths).
- **D2 — what stays an ERROR** (each with a message that says why):
  a. **typo** of a sibling key at that object: case-insensitive equal, or
     `editDistance ≤ 2` when the shorter of the two is ≥ 5 characters, else
     `≤ 1` (so `rm`/`tm` is not a "typo", `modle`/`model`,
     `builtins`/`builtin`, `liveVidoe`/`liveVideo` are). Message:
     `desktop.liveVidoe: unknown key — did you mean liveVideo?`. Conservative
     on purpose: a future key that happens to be this close to an existing one
     errors in an old build, i.e. the old behaviour, never worse.
  b. **removed** keys: `cwd` at the root and under `profiles.*` (keeps the
     existing hint, `load.ts:107-111`).
  c. **misplaced** keys: under `profiles.*`, a key that exists only at the
     ROOT (`providers`, `profiles`, `$schema`) — a user's mistake, not a newer
     version.
  Siblings come from the schema at the issue's path (`objectKeysAt`, below);
  a path the walker cannot resolve ⇒ error (fail closed).
- **D3 — everything else is IGNORED and REPORTED**: removed from the value
  before any use (zod's output never contains it), and listed as
  `IgnoredConfigKey { path: string; security: boolean }` (path dotted, an array
  index as `hooks[0].futureH`).
- **D4 — security-relevant blocks: ignore, with an explicit WARNING notice
  (not strict).** Keeping them strict would NOT fix the reported case
  (`desktop.liveVideo` is under `desktop`) and would keep blocking start-up for
  every new desktop/tools/mcp key. An old build can only enforce what it knows:
  refusing to start does not make it enforce the newer restriction either, it
  only removes the tool. So the honest answer is to start and SAY, distinctly,
  that a security setting is not applied. A key is `security: true` when its
  first segment (after an optional `profiles.<name>.`) is in ONE exported
  constant `SECURITY_CONFIG_SECTIONS` = `desktop`, `tools`, `mount`, `apps`,
  `mcpServers`, `hooks`, `harnesses`, `relay`, `packages`, `providers`,
  `model`, `models` (owner's «permissions/desktop/tools/sandbox/keys»: this
  schema has no `permissions`/`sandbox` blocks; `mount` is the sandbox-like
  hide list, `providers`/`model`/`models` hold keys). Not a §7 weakening: the
  file is the user's own laptop file.
- **D5 — notices.** `configNotices` gains up to two lines (one each, never one
  per key):
  - `○ Ignored config keys this version does not know: beta.futureToggle, … (written for a newer tentacle?)`
  - `⚠ Ignored SECURITY config keys this version does not know: desktop.neverCaptureRegex — NOT applied; update tentacle if they restrict something`
  Up to 5 paths, then `+N more`. Reaches the TUI notices and the `[daemon]` log
  through the existing call sites (no new write path).
- **D6 — `tentacle config list`** prints the same two lines on `err` as
  `[notice] …` (computed from the raw file with the same pure classifier; the
  file is never changed). **`explain <unknown key>`** stays pure: when there is
  no suggestion it adds one hint line, `not known to this version — a config
  file that has it is ignored at start (tentacle config list shows which)`.
- **D7 — `config set`/`unset`/`migrate`** validate with the tolerant parse too
  (else an old binary cannot edit a newer file at all), but an edit that ADDS
  an ignored key (inside an object value) is refused: `validateFileConfig`
  takes the before-document's ignored paths and fails on any new one.
- **D8 — project hooks files and package manifests stay STRICT** (explicitly):
  they never block a start (a diagnostic + the file skipped), and they carry
  executable hooks — ignoring an unknown field of a hook (e.g. a newer narrowing
  matcher) would run it more broadly than written.
- **D9 — `connect`** (`readFileConfig`): the ignored keys are stripped the
  same way; no start-up notice there in this task (it reads only display keys,
  `load.ts:70-75`; the daemon it attaches to logs its own). Named debt.

Shape (pure, one place):

- `config-keys.ts`: export `objectKeysAt(path: readonly (string|number)[]): readonly string[] | undefined`
  — walk `FileConfigSchema` with the existing helpers (object → shape key;
  record → value schema; array + numeric segment → element; union /
  discriminated union → merged shape keys of its object branches; wrappers
  unwrapped) and return the keys of the object at `path`; and
  `typoOf(key, siblings): string | undefined` using the existing `editDistance`.
- new `packages/config/src/unknown-keys.ts`:
  `parseConfigTolerant(raw): { ok: true; config: FileConfig; ignored: readonly IgnoredConfigKey[] } | { ok: false; issues: readonly ZodIssue[] }`
  — `safeParse`; for each top-level `unrecognized_keys` issue × key: D2 ⇒ keep
  (message rewritten with the reason/suggestion), else D3 ⇒ record + delete from
  a `structuredClone` of `raw`; if anything was deleted, parse again (bounded:
  at most 4 rounds; a round that deletes nothing ends the loop). Plus
  `ignoredKeyNotices(ignored): string[]` (D5 text) and `SECURITY_CONFIG_SECTIONS`.
- `load.ts`: `readAndValidateConfigFile` returns `{ config, ignored }`; on
  failure throws `ConfigError` with the first remaining issue (typo message
  included; the `cwd` hint preserved); `TentacleConfig` gains
  `ignoredConfigKeys?: readonly IgnoredConfigKey[]` (absent when empty, like
  `oldShape`).

### Files

1. `packages/config/src/config-keys.ts` — `objectKeysAt`, `typoOf`.
2. `packages/config/src/unknown-keys.ts` (new) — tolerant parse, classifier,
   notices, `SECURITY_CONFIG_SECTIONS`; export from `packages/config/src/index.ts`.
3. `packages/config/src/load.ts` — use it; `ignoredConfigKeys` on `TentacleConfig`.
4. `packages/config/src/config-edit.ts` — `validateFileConfig` tolerant + D7.
5. `packages/cli/src/config-notices.ts` — append `ignoredKeyNotices`.
6. `packages/cli/src/config-run.ts` — `config list` `[notice]` lines (D6);
   pass the before-document's ignored paths to `validateFileConfig` (D7).
7. `packages/cli/src/explain.ts` — the hint line (D6).
8. `changelog.d/config-unknown-keys-forward-compat.changed.md` — one bullet:
   `- **An older tentacle starts with a config written for a newer one.** …`.
9. `packages/config/src/schema.ts:1-7` — header comment only: strict = typo
   detection; unknown non-typo keys are ignored by the loader (see `unknown-keys.ts`).

No protocol, daemon, persistence or TUI component change.

### Failure modes

- **Typo AND unknown key in one file** → the unknown one is stripped, the typo
  remains ⇒ error naming the typo. Converges: fix the typo, restart.
- **Unknown key + a known key with a wrong type** → re-parse still fails on the
  wrong type ⇒ error names it (known keys keep full validation).
- **Unknown key inside a failed union** (`invalid_union`) → not stripped, error
  as today (by design; the file is invalid for another reason).
- **Whole unknown subtree** (`futureTop: {…}`) → one ignored path, its children
  not listed.
- **Value-level unknowns are NOT keys**: an unknown enum value / a new value
  type for a known key (e.g. `tools.execution: "future"`) is still an error —
  out of scope (a value is validated, never ignored).
- **Root `superRefine` issues** (model shape, refs, tool names) run on the
  stripped copy, so a rule never sees an ignored key.
- **Security key ignored** → starts, `⚠` line in TUI + daemon log; never silent.
- **`-p` / JSON one-shot** never calls `configNotices` (`config-notices.ts:1-3`):
  stdout must stay clean; the ignored keys still show in `config list`. Named
  debt, like `connect` (D9).
- **Walker cannot resolve the path** (a future zod wrapper) → treated as
  error (fail closed: today's behaviour).
- **Empty / missing file** → unchanged (`{}`, `load.ts:101-103`).
- **Config edit adds an unknown nested key** (`config set model '{…,"futureY":1}'`)
  → refused (D7); an edit elsewhere in a file that already has one → allowed,
  the key kept in the text.

### Tests

Red on current `main` first (§9), each on the property's assertion (not an
import error — add the new exports as stubs first if needed); confirm
non-vacuity by mutation (make `typoOf` always `undefined` ⇒ the typo tests go
red; make the classifier never strip ⇒ the load tests go red).

`packages/config/test/unknown-keys.test.ts` (new) + `load.test.ts`:

1. **Old binary vs new key (RED today):** `loadConfig` of
   `{ beta: { compactShell: true, futureToggle: true } }` loads;
   `cfg.beta` equals `{ compactShell: true }` (value stripped);
   `cfg.ignoredConfigKeys` equals `[{ path: "beta.futureToggle", security: false }]`.
2. **Typo still errors with the suggestion (RED today: no suggestion):**
   `{ desktop: { liveVidoe: true } }` → `ConfigError` matching
   `/desktop\.liveVidoe.*did you mean liveVideo/`; also `modle` → `model` and
   `skills.builtins` → `builtin` (update `load.test.ts:113` and
   `skills-builtin.test.ts:200` to assert the suggestion).
3. **Known key, wrong type still errors (guard, green both):**
   `{ desktop: { liveVideo: "yes" } }` → `ConfigError`; and
   `{ desktop: { futureX: 1 }, rm: "yes" }` → error names `rm`.
4. **Security block (RED today):** `{ desktop: { neverCaptureRegex: [".*"] } }`
   loads, `ignoredConfigKeys` = `[{ path: "desktop.neverCaptureRegex", security: true }]`;
   `ignoredKeyNotices` returns a line starting `⚠` naming the path and `NOT applied`;
   same under `profiles.p.desktop.*` and `mcpServers.fs.futureZ` (discriminated
   union) and `model.futureY` (union object branch).
5. **D2 b/c stay errors:** existing `cwd` hint test unchanged and green;
   `profiles.p.providers` → error.
6. **Array path:** `hooks[0].futureH` ignored with that path, the hook kept.
7. **Unit:** `typoOf` boundaries (`rm`/`tm` no, case-only yes, plural yes,
   distance 3 no); `objectKeysAt` for root, record, array, union, unknown path
   → `undefined`; notices: `+N more` past 5, no line when empty.
8. **`configNotices`** (`packages/cli/test/…config-notices…`): both lines appear
   with `ignoredConfigKeys`, none without.
9. **`config list`** (`config-run` tests): `[notice] …` on `err`, exit 0.
10. **D7:** `validateFileConfig` accepts a document already holding
    `beta.futureToggle`; refuses one where the edit added `model.futureY`.
11. **`explain desktop.futureX`** → the hint line.

Gate: full `bun run check` (typecheck, lint baseline clean, full parallel test
with only the 5 opt-in skips).

## Execution

*— claude-sonnet-5-5, 2026-12-07*

**Load-bearing check re-run:** probe output identical to the table above (all nine
shapes surface as top-level `unrecognized_keys`); repro on the base reproduced
both refusals. After the change the repro prints `loaded` for `beta.futureToggle`
and `desktop.liveVidoe: unknown key — did you mean liveVideo?` for the typo.

**As built:** `config-keys.ts` (`objectKeysAt`, `typoOf`), new `unknown-keys.ts`
(`parseConfigTolerant`, `ignoredKeysOf`, `ignoredKeyNotices`,
`SECURITY_CONFIG_SECTIONS`, exported from `index.ts`), `load.ts`
(`readAndValidateConfigFile` returns `{config, ignored}`; `TentacleConfig.ignoredConfigKeys`),
`config-edit.ts` (`validateFileConfig(value, alreadyIgnored?)`), `migrate.ts`,
cli `config-notices.ts` / `config-run.ts` (`config list` `[notice]` lines) /
`explain.ts` (hint), `schema.ts` header, changelog fragment (`.changed.md`).

**Drift (all small, from the code):**
- D2a typo rule: `rm`/`tm` is distance 1, so "else ≤ 1" contradicted the plan's own
  example. As built: shorter key ≥ 5 chars ⇒ ≤ 2; 3–4 ⇒ ≤ 1; shorter ⇒ case-only.
- D7: the before-document's ignored paths are computed INSIDE `planConfigEdit` /
  `planConfigEdits` (they hold the parsed before-value), not passed from
  `config-run.ts`; `config-run.ts` is unchanged for edits.
- `planMigration` calls `validateFileConfig(value, [])`: a file with an ignored key
  is not migrated (keeps `migrate.test.ts` "broken file is refused" true).
- The strip copy is a prototype-preserving deep clone, not `structuredClone`: the
  JSONC parser assigns `"__proto__"` and `schema.ts` refuses it by name; a JSON
  round-trip / `structuredClone` erased that (`models-load.test.ts` went red).
- The `cwd` hint now lives in the issue message (`unknown-keys.ts`), no longer
  appended by the loader.
- Failed tolerant parses also carry `ignored`, so an edit that fixes one error in a
  file that already has newer keys is not refused.

**Tests:** new `packages/config/test/unknown-keys.test.ts` (17); additions in
`cli/test/config-run.test.ts`, `explain.test.ts`, `config-migrate.test.ts`;
`skills-builtin.test.ts` asserts the suggestion. Narrow runs: 718 pass, 0 fail
(`cli` config-run/explain/config-migrate + all `packages/config/test`).

**Mutations (new file, 17 tests):** `typoOf` always `undefined` ⇒ 3 red (typo
suggestion ×2, `typoOf` boundaries); classifier never strips (`judge` always keeps)
⇒ 7 red (load of a newer key, subtree, security, array path, mixed-error, both D7
tests) — equivalent to the base behaviour. Both reverted. Red-on-base evidence
for the load property is the repro's «Both refused».

**Not run (gate's job):** whole-repo typecheck, full suite, whole-repo lint (biome
on `packages` + `changelog.d` is clean).

### Fix round 1

*— claude-sonnet-5-5, 2026-12-07*

Review #1 (MEDIUM, `hooks[N]` tolerant): FIXED. `judge` (`unknown-keys.ts`) keeps
any unknown key inside `hooks[N]` (root or `profiles.<p>.hooks[N]`) as an error
(`isHookEntry`), with a message naming why. The old test that pinned
`hooks[0].futureH` as ignored (no other object array exists in the schema) was
replaced by "an unknown field of a hook stays an error (root and profile)".
Mutation: `isHookEntry` branch disabled ⇒ that test red (16 pass / 1 fail);
reverted. Narrow run: config tests + cli config-run/explain 706 pass, 0 fail;
biome clean on the 2 files.

## Review

**Verdict: REQUEST-CHANGES**

1. **MEDIUM — config `hooks[i]` entries are tolerant, against D8's own rationale**
   (`packages/config/src/unknown-keys.ts:194-203`, `SECURITY_CONFIG_SECTIONS` `:31-44`).
   D8 keeps project hook files strict because "ignoring an unknown field of a hook
   (e.g. a newer narrowing matcher) would run it more broadly than written". The
   same hook in `config.jsonc` is now stripped: repro
   `.tentacle/tmp/config-unknown-keys-forward-compat/hook.ts`,
   `parseConfigTolerant({hooks:[{event:"tool_call",matcher:"fs_write",command:"echo hi",onlyPaths:["src/**"]}]})`
   → `ok:true`, hook kept WITHOUT `onlyPaths`, only a `⚠` notice. An executable
   shell command runs on events the user narrowed it away from. Fix: an unknown
   key under `hooks[N]` (root or profile) stays an error (or the whole hook is
   dropped and reported), with a test.

**Gate (scoped, per brief):** touched files 163 pass / 0 fail; `bun run lint`
clean; `bun run typecheck` clean. Full `bun run test` not run here.

**Mutations (all reverted, tree byte-identical, `git status` clean):** `typoOf`
never matching → typo tests + `skills-builtin` red; never stripping → load /
subtree / security / array / `config list` tests red; D7 `added` forced empty →
"an edit that ADDS an ignored key is refused" red. Non-vacuous.

**Premises checked:** `load.ts` single parse site (TRUE, only
`unknown-keys.ts:181,211` call `FileConfigSchema.safeParse`); `cwd` hint kept
(TRUE, `judge`); `migrate` refuses files with ignored keys (`migrate.ts:658`, TRUE by `[]`).

**Attacks tried:** preprocess'd `providers` path mismatch → `strip` false →
error (fails closed, OK); `__proto__` evidence kept by `cloneKeepingPrototypes`
(OK); D7 array index shift (inserting a hook before one with an ignored key
re-indexes it and refuses the edit — spurious refusal, low, fails closed);
top-level unknown future security block (e.g. `permissions`) gets the plain `○`
notice, not `⚠` (low, by D4's first-segment rule); privacy scan of the diff —
no IP, user/host name or key path.

**Executor:** followed the plan's shape and file list; tests pin the stated
properties. Reviewer is claude-opus-5-5 (same family as the planner; different
from the executor).

*— claude-opus-5-5, 2026-12-07*

### Round 2

**Verdict: APPROVE** (finding 1 fixed).

- Finding 1 (hooks) — FIXED: `isHookEntry` (`packages/config/src/unknown-keys.ts:102-105`)
  keeps any unknown key under `hooks[N]` (root and `profiles.<p>.hooks[N]`) an
  error with a reason. Mutations: profile offset forced to 0 → the new test
  goes red; `isHookEntry` → `false` → red. Both reverted, `git status` clean.
- Regression check on `cc028e2d` (`packages/cli/test/main.test.ts:683`): the
  removed `keep:` key is now ignored with a `○` notice instead of refused, so
  `keep: false` (the old "delete on exit") now KEEPS the workload. That is the
  safe direction (nothing deleted unexpectedly) and it is visible. Low: it
  could join `cwd` as a REMOVED key with a `use rm:` hint.
- Gate (scoped): unknown-keys, load, cli main, config-run 226 pass / 0 fail;
  `bun run lint` clean; `bun run typecheck` clean. Full suite not run here.

*— claude-opus-5-5, 2026-12-07*
