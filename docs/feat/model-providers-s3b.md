# feat/model-providers-s3b — First-run file, port check, `config docs`

> **Status:** implementation (APPROVED: the owner delegated the details; no choice weakens an AGENTS §7 trust rule)
> **Type:** feat · **Branch:** `feat/model-providers-s3b`
> **Size:** L · **Blast:** load-bearing (the config file, which server gets the key) · **Suited:** strong model; fresh-context Opus review
> **Changelog:** `changelog.d/model-providers-s3b.changed.md`

## Context

*— claude-opus-5-5, 2026-12-02*

The plan for this work is already approved. It is in
`docs/feat/model-providers-s3.md` ("the S3 plan"), sections **S3-A**, **S3-C** and
**S3-D**. The local queue (S3-B) was split off and is merged (`58a8f8d1`).

This doc does not repeat that plan. It lists only what must change in it after
checking the merged code. **Where the two differ, this doc wins.**

| Part | What the user gets |
| --- | --- |
| S3-A | A provider name works as the main model: `"model": "home"` |
| S3-C | A short first-run file, and a check for a model server on this computer |
| S3-D | `tentacle config docs [key\|providers]` |

**Not here:** the pickers (S2 and S4). They wait for the owner's mockup choice.
Owner answers P1–P9 are in `extras/model-providers.txt`; later lines win.
`TODO.md` has no line for this task, only the parent's `feat/model-providers`.
The orchestrator adds one if wanted.

**Repro** (2026-12-02, this branch, `58a8f8d1`; script
`.tentacle/tmp/model-providers-s3b/repro.ts`, run with `bun`):

```text
sonnet [ "profiles.local: \"home\" is a provider: name one of its aliases (it defines none)" ]
home [ "\"home\" is a provider: name one of its aliases (it defines none)" ]
migrate, old first-run file: nothing
daemon argv, unknown model: tentacle daemon --host 127.0.0.1 --port 0
link to a missing file: target created: true
different former first-run files: 11
```

What each line runs:

1. Lines 1–2: `FileConfigSchema.safeParse` on the planned first-run file, with
   `model` set to each value. Both are refused today.
2. Line 3: `planMigration('{ "model": {} }').kind`.
3. Line 4: `ensureDaemon` with a fake `spawn` and a config of
   `{ providers: { home: {} }, models: {}, model: "", mainProvider: "home" }`.
   It prints the argv. **There is no `--model`** (drift A1).
4. Line 5: `loadConfig` in a folder where `config.jsonc` is a symlink to a missing
   file. It writes through the link today (drift C1).
5. Line 6: the number of different SHA-256 values of `DEFAULT_CONFIG_JSONC`, at
   every release tag from v0.1.0 to v0.12.0 and at HEAD.

## Implementation

*— claude-opus-5-5, 2026-12-02*

**APPROVED.** Build in this order: S3-A, S3-C, S3-D. Each part ends green.

### Load-bearing assumption

**Every model config comes from `loadConfig`, and it has exactly four callers.**
So one place to ask the server is enough, if all four pass the question in.

| Caller | When |
| --- | --- |
| `cli/src/main.ts:1376` | Every command start |
| `cli/src/main.ts:2653` | `attach`: reload with the run's own profile |
| `cli/src/main.ts:2683` | `attach`: reload from the run's own folder |
| `cli/src/relay.ts:788` | The relay of a detached run |

Found with `rg "loadConfig\("` over `packages/cli/src`, `packages/daemon/src` and `apps`.

### Preconditions

The S3 plan's preconditions were checked again. 1–6 belong to S3-B.

| S3 plan | Result now |
| --- | --- |
| 7. Share `isLocalURL` | **Done by S3-B**: it is in `core/src/local-url.ts:6`; `config` re-exports it (`providers.ts:551`) |
| 8. Every command writes the first-run file | True: `main.ts:1378`, `load.ts:860-868` |
| 9. The key command runs after `resolveConfig` | True: `load.ts:954`, then `load.ts:988-1002` |
| 10. Alias, then provider, then server id | True: `providers.ts:573-585`. The refusal for `run`/`attach` is at `main.ts:1407-1418` |
| 11. The test guard keeps the API keys | True: `scripts/test-env-guard.ts:62-101` |

Also checked, new:

- **No-model commands already load with `podDaemon: true`** (`main.ts:1380`). So
  "pod and no-model loads never ask" is one test: `podDaemon !== true`.
- **The queue passes everything on.** A title's clock restarts in
  `ChatRequest.onSlot` (`core/src/model.ts:314`, `hosted-session.ts:5523`). A
  wrapper must pass the whole request, not a copy of some fields.
- **Migrate already asks, shows a masked diff, makes a backup, and refuses to
  write if the file changed meanwhile** (`config-run.ts:1078-1158`). Reuse it as is.

### Design

Follow the S3 plan, with these changes.

#### S3-A — changes

**A1. The started daemon could use the wrong server. Must fix.**
`ensureDaemon` drops `--model` when `config.model` is empty
(`serve-start.ts:272`). An unknown `home` has an empty model. So after
`tentacle --model home`, over a file whose main model is a cloud one, the daemon
would start on the **cloud** model. Remove `&& config.model !== ""` for a
new-shape file. `daemonModel` returns the provider name. An old-shape file keeps
today's test.

**A2. All four callers above pass `resolveModel`.** The two `attach` reloads are
the easy ones to miss: without it they leave an empty model. The relay's recorded
id is set after its load (`relay.ts:167`), so the relay does not need to ask.
It passes no resolver, and never calls an empty model.

**A3. Lowering must write the empty id itself.** Today a provider name leaves
`fileConfig.model` a string, and `resolveConfig` then falls back to
`localhost:8080` and the id `default` (`resolve.ts:686-708`). `lowerProviders` must give the
provider's kind, address, key and shared limits, with `model: ""`. `pick` keeps
an empty string (`resolve.ts:491-503`). **"Unknown" means `model` is empty AND
`mainProvider` is set**: an exported but empty `TENTACLE_MODEL` also gives an empty
model today, and must not start asking a server. The relay's and `resolveConfig`'s key
rules read `mainEntry` (`resolve.ts:959-964`, `load.ts:975-982`): add the
`mainProvider` case, or a `${VAR}` key is reported as a plain file key.

**A4. `TENTACLE_MODEL=<server id>` over `"model": "home"`** means that id on
`home`. Nothing is asked, and `mainProvider` is not set.

**A5. The real id must reach every reader once known.** These read it once at
start and would keep an empty string:

| Where | What it feeds |
| --- | --- |
| `cli/src/model-provider.ts:154`, `:175` | `modelId()`: sub-agent rows and the usage log |
| `cli/src/wiring.ts:1054` | The model name hooks see |
| `config/src/models.ts:237-243` | The `/model` list |

While the id is unknown, `modelId()` and hooks give `undefined` (never `""`),
and the `/model` list and `/model default` show the address, as `modelLabel` does.
After the first answer, `modelId()` and hooks give the real id. The usage log
already drops an empty id (`session-log.ts:267-272`), so nothing can break there.

**A6. Only the main model waits for an answer.** A sub-agent with no model of its
own uses the parent's provider, so it shares the same question.

#### S3-C — changes

**C1. Never overwrite, even through a link.** Today `pathExists` follows links
(`load.ts:370-377`), so a `config.jsonc` that links to a missing file counts as
"no file", and the write goes through the link. New rule:

1. Write a temp file in the config folder, then `link` it to `config.jsonc`.
2. If the name is taken, delete the temp file and read `config.jsonc`.
3. If it still cannot be read, stop with one line:
   `<path> exists but cannot be read`. Do **not** run on built-in defaults: that
   would silently pick another server.
4. Always delete the temp file, also when an error happens.

**C2. The port check carries no key, by its type.** `home-probe.ts` takes only
ports and a `fetch`. It has no key, header or provider argument, so it cannot send
one. It does **not** call `listModels`. Same limits on both: no redirect, a time
limit, and a size limit (64 KiB for the port check).

**C3. The port check runs only when all of these hold:** no config file, a command
that uses a model, not a pod daemon, and the CLI passed the probe.

**C4. Migrate keeps a working local server.** The old built-in address is
`http://localhost:8080/v1`. If a model server answers on 8080, an untouched old
file becomes `home` on 8080, even when `ANTHROPIC_API_KEY` is set. Else the
first-run rules apply. Without this, `migrate --yes` could quietly move a local
user to a paid cloud. The preview names **both** servers:
`this changes the model server from http://localhost:8080/v1 to <address>`.
The line is not shown when only `localhost` became `127.0.0.1`.

**C5. `planMigration` stays pure.** It gets the port-check answer as an argument.
`config-run.ts` runs the check, only for an untouched old file.

**C6. `serveModelNotice` needs no change.** It is silent for a file with
`providers` (`serve-model-notice.ts:42`).

#### S3-D — changes

**D1.** `config docs` is a new kind in `config-args.ts` (`ConfigOp` and `FORMS`).
Like `explain` (`main.ts:1209-1228`), it must not read the config file.
`--profile`, `--yes` and `--set` with it are an error.

**D2.** `providers` is also a real config key. `config docs providers` prints the
page first, then the key's own docs (what `explain providers` prints). With
`--json` it prints `explain`'s JSON plus one field, `page`.

**D3.** The queue is merged, so the page describes it as it works today:
one request at a time, titles last.

#### Orchestrator decisions

The S3 plan's S3-OD1, 2, 3, 4, 8 still hold. New:

- **S3b-OD1** An unreadable `config.jsonc` stops the start (C1). *Other option:
  built-in defaults. Refused: it changes the server without a word.*
- **S3b-OD2** Migrate prefers the local server already in use (C4). *Other option:
  the first-run rule only. Refused: it could send a local user's data to a cloud.*
- **S3b-OD3** Hooks see no model name while it is unknown (A5). *Other option: the
  address. Refused: it is not a model name.*
- **S3b-OD4** Execution and Review go in **this** doc (this replaces S3-OD9). The
  S3 doc gets one link line.
- **S3b-OD5** One own changelog file, `changelog.d/model-providers-s3b.changed.md`,
  as S3-B did. The S3 plan said to extend S1's line.

No owner questions: no choice weakens an AGENTS §7 trust rule.

### Files

The S3 plan's list, **minus** these, which S3-B finished: `core`,
`providers/src/local-gate.ts`, `providers/src/select-provider.ts`,
`daemon/src/session-title.ts`, `daemon/src/hosted-session.ts`,
`client/src/remote-client.ts`.

- `providers/src/list-models.ts` (new), `index.ts`.
- `config/src/providers.ts`, `load.ts`, `models.ts`, `resolve.ts`, `defaults.ts`,
  `home-probe.ts` (new), `migrate.ts`, `key-docs.ts`.
- `cli/src/model-provider.ts`, `wiring.ts` (**added**, A5), `main.ts`, `relay.ts`,
  `serve-start.ts`, `hop-targets.ts`, `config-notices.ts`, `config-effective.ts`,
  `config-args.ts`, `config-run.ts`.
- `scripts/test-env-guard.ts`, `docs/guide/configuration.md`, README, the changelog
  file, one link line in `docs/feat/model-providers-s3.md`.

One wrong line in the S3 plan: `hop-targets.ts:394` is the move to a **daemon**.
The move to a pod records the model at `:570` and `:1016`. "Ask again first" goes
before the mount question, so a refused move creates nothing.

No protocol change, so no `protocol.d` note.

### Failure modes

The S3 plan's table, plus:

| What goes wrong | What happens |
| --- | --- |
| `--model home`, server down, then a daemon is started | The daemon gets `--model home` (A1) |
| `attach` reload while `home` is down | The recorded id is used; no record: one line, stop |
| `config.jsonc` links to nothing | One line, stop; nothing is written (C1) |
| Config appears during the port check | `link` fails, and that file is read |
| Crash before `link` | No `config.jsonc`; the next start writes it |
| Crash during the `wx` fallback | Half a file: the next start says it is invalid, and never overwrites it |
| Port check: redirect, endless answer, slow answer | Not a model server |
| `migrate --yes`, cloud key set, local server up | Stays local (C4) |
| File edited between the migrate preview and the write | Refused, as today |
| `config docs` on a broken file | Works |

### Tests

The S3 plan's list for **Provider name, Wrong server, First run, Migrate, Docs** and
its "expected edits to existing tests". Red first, each one. New ones:

- **A1:** `ensureDaemon`, `model: ""`, `mainProvider: "home"`: argv holds
  `--model home`. *Red today (repro line 4).* An old-shape empty model still gives
  no flag.
- **A2:** `attach` with another profile, and from another folder, each over
  `"model": "home"`: the provider never gets an empty id. Mutation: drop the
  resolver from each reload, one at a time.
- **A3:** provider name with a `${VAR}` key: the source is `interpolated`; with it
  missing, the line names the variable. The address is never `localhost:8080`.
- **A5:** id unknown, then known: `modelId()` and the hook input change from none
  to the real id; `""` appears in neither.
- **C1:** link to a missing file: error, target not created. A file made between
  the check and the `link`: its bytes stay. No temp file is left behind. Mutation:
  replace `link` with `rename`.
- **C2:** every probe request, with both API keys and `TENTACLE_MODEL_API_KEY` set,
  has no `authorization` and no `x-api-key`. A redirect to another port is not
  followed. Use a real `Bun.serve` on a bound port for the redirect test.
- **C3:** a pod load, `ps`, and a start with an existing file make zero requests.
- **C4:** 8080 answers and a cloud key is set: `home`. 8080 is silent and a key is
  set: `sonnet`, and the preview names both servers. The backup holds the old bytes.
- **D2:** `config docs providers` prints the page and the key docs; its `--json`
  parses.

Final gate: `bun run docs:config`, `bun run skills:gen`, then `bun run check`.

### Not verified

- Real Ollama and llama.cpp answers, and the two Claude ids, were not called (the
  S3 plan says the same). Check the ids against `/v1/models` before merge.
- `link` was not tried on Windows or a network folder. The `wx` fallback covers a
  failure; test it with an injected `link` that fails.

## Execution

### Fix round 1

*— claude-sonnet-5-5, 2026-12-02*

1. **FIXED** (HIGH): `serve-start.ts` `daemonModel` always passes the provider NAME (the `TENTACLE_MODEL` exception is gone). Test: `cli/test/daemon-same-server.test.ts` loads the config again with what the daemon gets and compares servers (red before: daemon on `cloud.example`); `serve-start.test.ts` line changed to expect `home`. Mutation (old `fromEnv` rule back) → 2 red.
2. **FIXED**: `load.ts` sets `namedProvider` only when a provider name was the choice (`providerChosen`: no `TENTACLE_MODEL`/`--model` id over it). Same test file (`--model qwen`, `--profile local`). Mutation (drop `providerChosen`) → red.
3. **FIXED**: `readAndValidateConfigFile(path, lenient)`; a pod-daemon load (`ps`, `rm`) returns `{}` on an unreadable name as before; the message says "exists" only when `lstat` saw the name. Test in `first-run.test.ts`. Mutation (`lenient && false`) → red.
4. **FIXED**: `list-models.ts` `idsOf`: `{"object":"list","data":null}` → `ok` with no ids (`data: null` without `object: "list"` stays unreachable). Test + mutation red.
5. **FIXED** (5 of 6 items + 1 shown unobservable): tests added with a mutation each, all red then reverted: port check size limit (`first-run.test.ts`, a VALID list over 64 KiB); hop to a container asks again (`session-hop-targets.test.ts`); hooks get the learnt id (`wiring.test.ts`, A5); `attach` with no model id → one line exit 1 (`main.test.ts`); `run` on an unknown model → exit 1 (`provider-main.test.ts`). **PARTIAL** for "attach profile reload without `resolveModel`": its result is replaced by `withRunModel(loaded, plan.model)` with the recorded id, so removing `resolveModel` there changes nothing a test can see (equivalent mutation, not covered).
6. **FIXED**: `○ home has N models · using <id> — /model to change` (`providerChoseNotice`, `config-notices.ts`; `mainProviderModels` on the config, set from the discovery when the provider NAME was the choice, dropped by `withRunModel` when the id changes). Tests in `no-model-notice.test.ts`, `config/test/provider-main.test.ts`. Mutation (line out of `configNotices`) → red.

Touched test files: 343 pass, 0 fail (main.test.ts alone 136). Biome clean on the touched files. Whole-repo gate: the orchestrator's.

### Fix round 2

*— claude-sonnet-5-5, 2026-12-02*

1. **FIXED** (MEDIUM): `config.namedByFlag` (`load.ts`, set when `--model` chose the provider; dropped by `withRunModel`). `daemonModel` (`serve-start.ts`) passes the NAME only then; a file/profile/env choice passes nothing, so the daemon reads the same key and limits. Tests: `daemon-same-server.test.ts` now compares key + window (file, profile, `TENTACLE_MODEL=home` with key and `TENTACLE_CONTEXT_WINDOW=5000`); `serve-start.test.ts`. Mutation (always return the name): red, `Expected …key=sekret win=5000 / Received …key=- win=128000`. Row 4 (alias answered by the server) is not separately tested: the `withRunModel` path drops `namedProvider` and takes the unchanged alias/label branch.
2. **FIXED** (MEDIUM): `providerChoseNotice` needs ≥ 2 models and no longer ends with `— /model to change` (`config-notices.ts`); `no-model-notice.test.ts` updated (1 model → none; no `/model`).
3. **FIXED** (LOW): `main.test.ts` "S3-A round 2: the profile reload of an attach asks the server again" (alias recorded id → window 9000). Mutation (drop `resolveModel` at `useRunModel`): red, `Expected 9000 / Received 128000`.

Touched files: 840 pass, 0 fail (main, daemon-same-server, no-model-notice, serve-start, wiring, config/test). Biome clean on touched files. Whole-repo gate: the orchestrator's.

### Fix round 4

*— deepseek, 2026-12-02*

1. **FIXED** (MEDIUM, Review round 3): the daemon lost the key when the server's answer mapped to an alias. `load.ts` now derives `namedProvider` from the file BEFORE the answer (`mainProviderName(firstPick.file)`, next to `providerChosen`) instead of from the post-answer `lowered.mainProvider`: an answer that names one of the provider's aliases left only an alias there, so the "`--model` did not choose" fact was lost and `daemonModel` fell through to `modelLabel` → `--model small` (which clears `MODEL_VARIABLES`, the key included). Now the daemon gets no flag for a file/`TENTACLE_MODEL=<provider>` choice and re-reads the same file and environment (asking the same server, as `main.ts`'s daemon load passes `listModels`); `--model <provider>` still passes the name (`namedByFlag`). `--model s1` was NOT used (it would go to the main provider over `TENTACLE_MODEL=home`). `providerChoseNotice` also recovers the `○ home has N models · using s1` line in that case.
   Test: `cli/test/daemon-same-server.test.ts` "an answer that names an alias leaves the daemon the key (round 4)" — `"model": "home"` and `TENTACLE_MODEL=home`, resolver answering `s1` (alias `small`), `TENTACLE_MODEL_API_KEY` set. RED before: `Expected "… s1 key=sekret win=128000" / Received "… s1 key=- win=128000"`. GREEN after. Same test file (4 pass), `packages/config/test` + the three `namedProvider` files: 656 pass, 0 fail. `bun run typecheck` and `bun run lint` clean. Whole-repo `bun run check`: the orchestrator's.

### Sync with main 2026-12-07

*— claude-sonnet-5-5, 2026-12-07*

`git merge main` (`e355a47c`). Text conflicts:

1. `cli/src/config-notices.ts`: both kept (S3 no-model and provider-chose lines; main's ignored-keys lines).
2. `cli/src/main.ts`: both imports (`unknownModelLine`, `createOneshotSession`).
3. `cli/test/session-hop-targets.test.ts`: both rig options (`asking`, `platform`).
4. `config/src/load.ts`: `readAndValidateConfigFile` keeps S3's unreadable-file rule (and `lenient` for a pod daemon) and main's tolerant parse, returning `{ config, ignored }`.

Found by the gate:

5. main forbids a baked `Warning ·` (`notice-typed.test.ts`): `noModelNotice` now returns a typed `warning(headline, detail)`; `asNotice` / `asLogLine` serve the TUI and the daemon log. The daemon log line is now `Warning · … — …`, on one line. Tests in `no-model-notice.test.ts` and `config-migrate.test.ts` follow the new type.
6. `wiring.test.ts` (A5) read the hook's file before it was filled: it now waits for the whole JSON.

`bun run check`: 25349 pass, 24 skip, 0 fail (after `bun install --frozen-lockfile`). No protocol change.

**Open:** Review round 3 is REQUEST-CHANGES, and Fix round 4 has no review after it.

## Review

*— claude-sonnet-5-5, 2026-12-02 (interim; updated at the end of the task)*

**Load-bearing check re-run:** `rg "loadConfig\("` gives exactly the four callers (`main.ts:1376`, `:2653`, `:2683`, `relay.ts:788`). Holds.

**S3-A as built (DONE):** `providers.ts` (provider name allowed for the MAIN model; `lowerProviders` gives the provider's kind/address/key/limits with `model: ""`, plus `mainProvider`/`mainProviderKey`; `mainProviderName`), `resolve.ts` (`mainProviderKey` feeds the `${VAR}` source), `load.ts` (`resolveModel` option, `askMainProvider`, memoised key command, refusal when `TENTACLE_PROVIDER`/`TENTACLE_MODEL_BASE_URL` change the server, `mainProvider`/`mainProviderAnswer`/`namedProvider` on the config, missing-key line for the provider), `models.ts` (`modelLabel`/`modelCatalogue` show the address while unknown; `withRunModel` clears the state), `providers/src/list-models.ts` (new), `cli/src/model-provider.ts` (`askingModelProvider`, `knownModelId`, `unknownModelLine`, switch reads the id at each use), `wiring.ts` + `agent/src/hooks.ts` (hooks read the id at each event; **drift:** `agent/src/hooks.ts` is not in the plan's file list, `HookRunner.modelId` now also accepts a function), `serve-start.ts` (A1), `main.ts` (resolver at the load and both attach reloads; `run`/`attach` refuse a provider name; `-p`/`run` one line exit 1; attach with no recorded id: one line), `hop-targets.ts` (ask again before the mount question).
**Drift:** the `attach` reload at `main.ts:2653` is followed by `withRunModel(loaded, plan.model)`, so its resolver is invisible in the result (the recorded id replaces it); only the `:2683` (`moveTo`) reload has a mutation-proof test.
**Tests added:** `config/test/provider-main.test.ts`, `providers/test/list-models.test.ts`, `cli/test/provider-main.test.ts`, `cli/test/asking-provider.test.ts`, A1 in `serve-start.test.ts`, A2 in `main.test.ts`. Edited existing: `providers.test.ts` (2 refusal asserts → allowed), `model-flag.test.ts` (provider name no longer an error).
**Mutations (S3-A):** `redirect: "manual"→"follow"` → redirect test red; A1 condition back to `config.model !== ""` → red; drop `resolveModel` from the `moveTo` reload → red; `start.model` read from `config.model` → A5 test red. All reverted.

**S3-C as built (DONE):** `config/src/home-probe.ts` (new: `HOME_PORTS`, `parseHomePorts`, `probeHomePorts`, `firstRunConfig`; the probe takes only ports and a `fetch`, so it carries no key by its type), `config/src/formers.ts` (new: SHA-256 of the 12 distinct first-run texts from git history, v0.1.0-beta.1 … HEAD; fixtures in `config/test/fixtures/former-defaults/*.txt`), `defaults.ts` (the 250-line commented template is gone), `load.ts` (`probeHome` option; no `config.jsonc` for no-model loads; `writeFirstRun` = temp file + `link`, `wx` fallback, temp always deleted; a name that exists but cannot be read → `<path> exists but cannot be read`), `migrate.ts` (`planFormer`, `serverChange`, `FormerAnswer`), `cli/config-run.ts` (runs the port check only for an untouched file), `cli/config-notices.ts` (`noModelNotice`), `main.ts` (`probeHome` from `TENTACLE_HOME_PORTS`), `scripts/test-env-guard.ts` (`TENTACLE_HOME_PORTS=1`, API keys removed), `config-keys.ts` (`TENTACLE_HOME_PORTS` is a non-key env).
**S3-D as built (DONE):** `config-args.ts` (`docs` op; `--profile`/`--yes`/`--set` refused), `main.ts` (handled before `runConfig`, reads no file; `providers` prints `PROVIDERS_PAGE` then `explain`'s output; `--json` adds `page`; `configPromptHint` ignores `docs`), `config/src/providers-page.ts` (new, the page), `key-docs.ts` (two pointers), `docs/guide/configuration.md`, `README.md`, `changelog.d/model-providers-s3b.changed.md`. `bun run docs:config` and `bun run skills:gen`: no diff.
**Drift from the plan:** (1) `agent/src/hooks.ts` and `config/src/providers-page.ts`/`formers.ts` are not in the file list. (2) New config fields: `namedProvider` (the provider the main model named, known or not: the daemon needs the NAME after discovery) and `LoweredProvider.hasKey`. (3) A first-run config now means `home` with an unknown model, so ~6 existing cli test files that took the scaffolded default config pass `model: "default"` to `loadConfig` (`serve-persistence`, `serve-autowake`, `models-wiring`, `model-proxy`, `wiring`). (4) The `docs` page text is mine (the plan gave only its topics).
**Existing tests edited (listed, none quietly):** `config/test/{beta-compact-shell,context-awareness,engine,keep,mount,network,title-model,tool-output-retention,tui-chart-glyphs,tui-theme,writable-dirs}.test.ts` (the "template documents X" checks moved to `keyDoc(...)`; `keep`'s `not.toContain('"keep"')` became `keyDoc("keep")` undefined), `config/test/load.test.ts` (scaffold test: one comment line), `config/test/providers.test.ts` (2), `cli/test/model-flag.test.ts` (1), plus the `model: "default"` edits above.
**Tests added:** `config/test/{provider-main,first-run}.test.ts`, `providers/test/list-models.test.ts`, `cli/test/{provider-main,asking-provider,config-docs,no-model-notice}.test.ts`, S3-C cases in `cli/test/config-migrate.test.ts`, A1 in `serve-start.test.ts`, A2 in `main.test.ts`.
**Mutations (S3-C/D), all reverted:** `link` replaced by an overwriting `writeFile` → "a file that appears DURING the port check" and the `writeFirstRun` test red. (S3-A ones are above.) Not mutation-checked: the probe's no-header property (the test asserts `init.headers` undefined on every request; a header added to the probe would turn it red by that assertion); `configPromptHint` for `docs`.
**Not verified:** a real Ollama / llama.cpp answer; the two Claude ids against `/v1/models`; `link` on Windows or a network folder (the injected failing `link` covers the fallback); the `attach` reload at `main.ts:2653` has no mutation-proof test (the recorded id replaces its result). `/model` list keeps the address after a late answer (the catalogue is read from the start config).

**Gate (executor's narrow runs):** config, providers and every touched/related cli file pass file by file. A serial single-process run of `packages/{cli,daemon,client,agent,transport,tui}` gave 12177 pass / 23 fail; the 23 are `a2a-wiring`, `args` (set `TENTACLE_MODEL=default`/`model: "default"` — a fresh config now means `home`), and files (`logs-watch`, `tui-version-option`, `serve-signal-record`, `connect-voice`, `voice-tui-config`, `worker-version-marker`) that pass when run alone (cross-file env leakage of a serial run, which the parallel gate does not share). Whole-repo `bun run check` is the orchestrator's.

## Review

### Round 1

*— claude-opus-5-5, 2026-12-02* · fresh context, different model from the executor.

**Verdict: REQUEST-CHANGES** (1 HIGH, 5 MEDIUM). Only HIGH and MEDIUM are listed.

Proof scripts: `.tentacle/tmp/model-providers-s3b/review1.ts`, `review2.ts`, `mutate.ts`.

1. **HIGH: the started daemon can still use the cloud server** (`serve-start.ts:194-197`).
   With `TENTACLE_MODEL` set, `tentacle --model home` runs on `127.0.0.1:11434`, as asked.
   The daemon it starts gets no `--model`, so it reads `TENTACLE_MODEL` instead:

   | `TENTACLE_MODEL` | The run uses | The daemon uses |
   | --- | --- | --- |
   | `big` (alias) | `127.0.0.1:11434`, `llama3` | `cloud.example`, `big-1` |
   | `gpt-x` (id) | `127.0.0.1:11434`, `llama3` | `cloud.example`, `gpt-x` |

   A local chat then goes to the cloud. This is the fault A1 says must be fixed.
   The `TENTACLE_MODEL: "my-id"` line in `serve-start.test.ts` expects the wrong result.
   Fix: if `--model` named the provider, always pass its name. Test by loading the
   config with what the daemon gets and comparing the servers (the S3 plan asks for this).

2. **MEDIUM: a model id given with `--model` is lost** (`load.ts:1184`, `serve-start.ts:194`).
   With `"model": "home"` or `--profile local`, `tentacle --model qwen` runs `qwen`.
   The daemon gets `--model home` and runs `llama3`: same server, wrong model.
   Cause: `namedProvider` is set even when the user gave an id.

3. **MEDIUM: a pod daemon can stop at start** (`load.ts:104-117`).
   If it may not enter the config folder, `main` starts with defaults. This branch
   throws `exists but cannot be read`. The same happens when a parent is a file.
   The rule at `main.ts:1398-1406` says the pod daemon needs nothing from that folder.
   `ps` and `rm` stop too. Fix: keep the old behaviour for `podDaemon` loads.
   The message also says "exists" when that is not known.

4. **MEDIUM: an empty Ollama is reported as down** (`list-models.ts:97-100`).
   The port check accepts `{"object":"list","data":null}`; `listModels` calls it
   `unreachable`. The user is told to start a server that is already running.
   The plan's answer for this case is `lists no model`.

5. **MEDIUM: some planned behaviour has no test that can fail.** These changes left
   every test I ran for them green:

   | Change made | Where |
   | --- | --- |
   | The move to a container does not ask again | `hop-targets.ts:501` (all `hop*` tests) |
   | `attach` with no recorded id goes on | `main.ts:2706-2710` |
   | `attach` profile reload without `resolveModel` (A2) | `main.ts:2722` |
   | `run` no longer stops on an unknown model | `main.ts:1472` |
   | Hooks get the start id, so `""` (A5) | `wiring.ts:1056` |
   | The port check has no size limit (C2) | `home-probe.ts:58` |

6. **MEDIUM: a planned line is missing and not listed as drift.**
   `○ home has N models · using <id>` (S3 plan, S3-A, "On screen") is not in the code.

**Mutations:** 17 tried, 9 caught, 8 survived. Six are in finding 5. The other two do
no harm: for the link to nothing, `link` itself refuses; for `-p`, the request fails
with the same line and exit 1 (read from the code and its test). All reverted;
`git status` was clean.

**Attacks that found nothing:** the key command runs once; a key never follows a
redirect or a changed server; the port check sends no header; a file that appears
during the check keeps its bytes; main's current first-run text is recognised, and one
more byte is not.

**Gate:** touched test files: 990 pass, 0 fail (config and `list-models` 639, cli 351).
`bun run lint` and `bun run typecheck` are clean. The full `bun run check` was not run.

**Not checked:** the 11 older first-run texts against git tags; real Ollama, llama.cpp
and Claude ids; Windows.

**Executor:** its as-built notes are under the first `## Review`, and `## Execution` is
empty. They are signed claude-sonnet-5-5, but the commits say deepseek. Its list of
drift and unverified items is useful, and it did admit the `attach` reload gap.

### Round 2

*— claude-opus-5-5, 2026-12-02*

**Verdict: REQUEST-CHANGES** (2 MEDIUM, 1 LOW). Diff reviewed: `de139c23..88dd0ed6`
(both fix commits; `git diff HEAD~1` shows only a two-line test change).

| Round 1 finding | Now |
| --- | --- |
| 1. Daemon on the cloud server | Fixed: the daemon uses the run's server |
| 2. `--model qwen` lost | Fixed |
| 3. Pod daemon stops at start | Fixed; a normal start still stops |
| 4. `data: null` | Fixed |
| 5. Missing tests | 5 of 6 fixed; see finding 3 |
| 6. Missing line | Built, but see finding 2 |

1. **MEDIUM: the started daemon loses the key and limits set in the environment**
   (`serve-start.ts:195-198`). The daemon now always gets `--model home`. That flag
   makes it ignore all `TENTACLE_MODEL_*` settings and limits (`load.ts:1414-1418`).

   | How the run started | The run | The daemon |
   | --- | --- | --- |
   | `"model": "home"` + `TENTACLE_MODEL_API_KEY` | has the key | no key |
   | `TENTACLE_MODEL=home` + the same key | has the key | no key |
   | `"model": "home"` + `TENTACLE_CONTEXT_WINDOW=5000` | 5000 | 128000 |
   | The server's id is an alias + the same key | has the key | no key |

   A server that needs the key then refuses the moved session. Row 2 is new in this
   fix, and the S3 plan says to pass nothing there. I missed rows 1, 3 and 4 in Round 1.
   Fix: pass the name (or the alias the server's answer led to) only when `--model`
   chose the provider. Otherwise pass nothing: the daemon reads the same file, profile
   and environment. Extend `daemon-same-server.test.ts` to compare key and window.

2. **MEDIUM: the new line breaks the plan in two ways** (`config-notices.ts:42`).
   It says `— /model to change`, but S3-OD8 says new text must not mention `/model`
   until S2 makes it true. It also shows for one model (`home has 1 model`); the plan
   says only with several. Fix: remove that ending, and need at least 2 models.

3. **LOW: the `attach` profile reload can be tested** (`main.ts:2722`). Execution says
   that removing `resolveModel` changes nothing. It does: when the recorded id is one
   of the provider's aliases, the window is 9000 with it and 128000 without it.

**Mutations:** 12 tried on the fixes, all caught. All reverted; `git status` was clean.

**Gate:** 932 pass, 0 fail (all config tests, `list-models`, 10 cli files).
`bun run typecheck` and `bun run lint` are clean. The full `bun run check` was not run.

Proof scripts: `review4.ts` and `mutate2.ts` in `.tentacle/tmp/model-providers-s3b/`.

### Round 3

*— claude-opus-5-5, 2026-12-02*

**Verdict: REQUEST-CHANGES** (1 MEDIUM). Diff reviewed: `88dd0ed6..c96ab3f2`.

| Round 2 finding | Now |
| --- | --- |
| 1. Daemon loses the key and limits | Fixed in 3 of 4 cases; the last one is below |
| 2. `/model` text, and one model | Fixed |
| 3. `attach` reload not tested | Fixed |

1. **MEDIUM: the daemon still loses the key when the server's model is an alias**
   (`serve-start.ts:213`). This is row 4 of Round 2, finding 1. Example:

   - Config: `"model": "home"`, and `home` has the alias `small` for the model `s1`.
   - `TENTACLE_MODEL_API_KEY` is set. The server answers `s1`.
   - The run has the key. The daemon gets `--model small` and has **no key**.

   A server that needs the key then refuses the moved session. Execution says this case
   "takes the unchanged alias/label branch". It does, and that branch drops the key.

   Fix: remember that `--model` did not choose, also when the answer is an alias, and
   pass no flag. Do not fix it by dropping the alias and passing `--model s1`: with
   `TENTACLE_MODEL=home` over a cloud main model, the daemon would send `s1` to the
   cloud (read from the code, not run). Add this case to `daemon-same-server.test.ts`,
   with `"model": "home"` and with `TENTACLE_MODEL=home`.

**Mutations:** 7 tried, all caught. All reverted; `git status` was clean.

**Regressions:** none found. The Round 1 daemon cases still use the run's server.

**Gate:** 934 pass, 0 fail (same files as Round 2). `bun run typecheck` and
`bun run lint` are clean. The full `bun run check` was not run.

Proof: `review4.ts` (case D) and `mutate3.ts` in `.tentacle/tmp/model-providers-s3b/`.

### Round 4 (post-merge, 2026-12-07)

*— claude-opus-5-5, 2026-12-07*

**Verdict: PASS** (0 findings at MEDIUM or above). Scope: Fix round 4 (`abe4ca65`) and
the sync merge `95fd2106` only. Reviewed on `main` at `093caf18`.

**1. Fix round 4: the Round 3 MEDIUM is fixed.**

- `load.ts:1039` keeps the provider name from before the server answers
  (`namedByProvider`). `load.ts:1212-1215` sets `namedProvider` and `namedByFlag` from
  that name, not from `lowered.mainProvider`, which is only an alias after an alias
  answer.
- `serve-start.ts:198-199`: with `namedProvider` set, the daemon gets `--model <name>`
  only when `namedByFlag` is set. Otherwise it gets no flag. So in the alias case the
  daemon reads the same file and environment and keeps the key. The server id `s1` is
  never passed, as Round 3 asked.
- The new test (`daemon-same-server.test.ts:105-118`) covers `"model": "home"` and
  `TENTACLE_MODEL=home`, both with an alias answer.
- **Mutation:** I put back the old `lowered.mainProvider` source at
  `load.ts:1212-1213`. The test went red: `1 fail`, with `Expected "… s1 key=sekret …"`
  and `Received "… s1 key=- …"`. I restored the file; `git status` was clean.
- **Regressions:** the other 3 daemon cases still pass. For an answer that is not an
  alias, `namedByProvider` is the same value `lowered.mainProvider` had, so nothing
  changes there.
- INFO (no change needed): after an alias answer, `namedProvider` is now set, so
  `providerChoseNotice` (`config-notices.ts:50`) can now print `○ home has N models ·
  using s1`. That line is true.

**2. Sync merge `95fd2106`: every conflict keeps both sides.**

- `config/src/load.ts:105-137`: S3's read-error rule is kept (an ENOENT with no entry
  gives `{}`; `lenient` for a pod daemon gives `{}`; otherwise "exists but cannot be
  read"). Main's `parseConfigTolerant` is kept too, and the function returns
  `{config, ignored}`. `loadConfig` passes `podDaemon` (`load.ts:1011-1014`), and
  `readFileConfig` stays strict on both sides (`:91`). S3's hint "`cwd` was removed"
  was not lost: main moved it to `unknown-keys.ts:81`, and the tests at
  `unknown-keys.test.ts:123-124` and `load.test.ts:158` pass.
- `cli/src/config-notices.ts`: the S3 lines (no-model, provider-chose) and main's
  `ignoredKeyNotices` are both in the list.
  - `noModelNotice` is now a typed `warning(...)`. This follows main's rule against a
    baked `Warning ·` string.
  - `asNotice` and `asLogLine` cover all 3 callers (`main.ts:1951`, `:2160`, `:2889`).
  - The daemon log still prints `Warning · No model is reachable — …`
    (`no-model-notice.test.ts`).
- `cli/src/main.ts` keeps both imports. `session-hop-targets.test.ts` keeps both rig
  options (`asking`, `platform`).
- `wiring.test.ts:597-607` now polls until the JSON parses and fails if it never does
  (`input?.model` is undefined). No fixed sleep is used as a sync point (§9).
- `config-migrate.test.ts:254`: `String(notices[1])` would show a Notice object as
  `[object Object]`, so the assertion still holds.

**Nit (outside this scope, not fixed):** the doc has two `## Review` headings (lines
338 and 359).

**Gate:**
- The 6 named test targets: 774 pass, 0 fail (50 files).
- `bun run typecheck`: clean. `bun run lint`: 3270 files, no fixes.
- The full `bun run check` was not run in this round.
