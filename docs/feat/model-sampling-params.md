# feat/model-sampling-params — per-model top_k, min_p and repetition penalties

> **Status:** implementation (APPROVED — orchestrator, delegated by the owner 2026-12-13)
> **Branch:** `feat/model-sampling-params`
> **Size:** S · **Blast:** cross-module · **Suited:** DeepSeek executes + standard Review (no §7 invariant touched: no protocol, persistence or terminal-IO change)
> **Changelog:** `changelog.d/model-sampling-params.added.md`

## Context

*— claude-opus-5-5, 2026-12-13*

The owner (2026-12-13): «Possiamo fare in modo di impostare per i modelli top_k e
presence_penalty da tentacle?» → «Ok».

Evidence: the browser A/B bench (`.tentacle/tmp/browser-bench/REPORT-AB-1312.md`,
gitignored) ran Qwen4 35B-A3B NVFP4 with `temperature: 0.6` as the only sampling
setting. It looped on near-identical `browser_read` calls — 372 of 458 calls on
Wikipedia (selectors growing `p:nth-of-type(536…)`) and 329 on Trenitalia. Qwen's
own recommended settings against endless repetition are `top_k: 20` plus a
`presence_penalty` of 0–2. Today tentacle can set only `temperature`, `topP` and
`reasoningEffort` per model, so no config can apply that advice.

Decision served: add five per-model sampling keys — `topK`, `minP`,
`presencePenalty`, `frequencyPenalty`, `repetitionPenalty` — wired exactly like
`temperature`/`topP`. Then rerun the loop tasks with `topK: 20, presencePenalty:
1.5` (a follow-up bench, not part of this branch's gate).

Constraints: no protocol change, no persisted-format change. Leave the owner's
assistant daemon and their Chrome alone.

**Repro** (2026-12-13, `.tentacle/tmp/model-sampling-params/repro.ts`, run with `bun repro.ts`):

```ts
import { ModelConfigSchema } from "../../worktrees/model-sampling-params/packages/config/src/schema.ts";

for (const input of [{ topK: 20, presencePenalty: 1.5 }, { temperature: 3 }]) {
  const r = ModelConfigSchema.safeParse(input);
  console.log(
    JSON.stringify(input),
    "→",
    r.success ? `ok ${JSON.stringify(r.data)}` : `error: ${r.error.issues.map((i) => i.message).join("; ")}`,
  );
}
```

```
{"topK":20,"presencePenalty":1.5} → error: Unrecognized key(s) in object: 'topK', 'presencePenalty'
{"temperature":3} → error: Number must be less than or equal to 2
```

The model schema is strict, so a config that sets `topK` today fails to load. It
is not ignored silently, but the capability is missing.

## Implementation

*— claude-opus-5-5, 2026-12-13*

### Load-bearing assumption

`temperature`/`topP` already travel one path, end to end, as **provider
construction defaults**: schema → resolved config → `ProviderOptions` →
provider config → `buildPayload`'s `req.x ?? defaults.x`. Each new key can
follow the same path without touching the wire or the disk. Proof, hop by hop:

- Schema: `packages/config/src/schema.ts:96-98` (`model`, and `models.*` through
  `ModelEntrySchema = ModelConfigSchema.omit(...)` at `:141`), and `:382-384`
  (`providers.*.models.*`, `ProviderModelSchema` at `:374`).
- Resolve: `packages/config/src/resolve.ts:208-211` (type), `:752-753` (read),
  `:1008-1009` (the `mainModel` that `models` inherits from), `:1082-1083` (the
  resolved config). `packages/config/src/load.ts:283-286` (`TentacleConfig`) and
  `:1404-1405` (copied out).
- Inheritance and entry switch: `packages/config/src/models.ts:27-29`
  (`MainModel`), `:48-50` (`ResolvedModel`), `:95-96` + `:113-114` (an old-shape
  entry inherits the main value), `:264-265` + `:297-298` + `:311-312`
  (`withMainEntry` DROPS the main values and takes the entry's).
- New-shape providers: `packages/config/src/providers.ts:438-439` (alias → model,
  "the MODEL's only, never inherited from the provider") and `:573-574` (main
  entry).
- CLI → provider: `packages/cli/src/model-provider.ts:97-98`, `:170-171`,
  `:191-192` (`createModelProviders`: entries + `forId`), `:476-477`, `:498-499`
  (single provider).
- Provider options: `packages/providers/src/select-provider.ts:31-34` and
  `:82-83`. One `config` object is passed to whichever provider class is picked.
- Wire: `packages/providers/src/openai-provider.ts:92-95` (config) and
  `:788`, `:801-803`, `:821-824` (`buildPayload`).
  `packages/providers/src/anthropic-provider.ts:86-89`, `:624`, `:724-731`.
- Not on the wire: the pod's `model/stream` request schema carries only
  `temperature` (`packages/protocol/src/model.ts:93`), and `ChatRequest.topP`
  (`packages/core/src/model.ts:319`) is not on it. A pod session reaches the
  laptop's provider (§7 "Model stays on the laptop"), and that provider applies
  its own config defaults. So a laptop-configured default reaches pod sessions
  too, with no protocol change.

### Preconditions

- An invalid sampling value is a load-time config error (repro above: `temperature: 3`
  refused). New keys get the same treatment through zod bounds.
- The S5a one-retry pattern (`anthropic-provider.ts:244-275`,
  `openai-provider.ts:507-540`, `sampling-fields.ts`) latches a field only when
  the 400 body NAMES it. An unnamed 400 drops every sampling field for the retry
  but latches none.
- `KEY_DOCS` (`packages/config/src/key-docs.ts:302-321`, `:523-538`, `:767-780`)
  feeds `docs/guide/configuration.md` (`:93-137`), which is regenerated by `bun run
  docs:config` (`scripts/config-docs.ts`). Drift is pinned by
  `packages/config/test/readme-config-table.test.ts` and `key-docs.test.ts`.
- Start-up config notices have ONE pure seam: `configNotices`
  (`packages/cli/src/config-notices.ts:74-110`). The TUI shows them as rows and a
  daemon writes them to its log (`asLogEvent`). That is how a notice is shown
  once without a raw terminal write (§7 "Never write raw to the terminal while Ink owns it").

### Design

**Keys and bounds** (the same five in all three schema places):

| key | wire (OpenAI-compatible) | zod |
|---|---|---|
| `topK` | `top_k` | `z.number().int().min(1)` |
| `minP` | `min_p` | `z.number().min(0).max(1)` |
| `presencePenalty` | `presence_penalty` | `z.number().min(-2).max(2)` |
| `frequencyPenalty` | `frequency_penalty` | `z.number().min(-2).max(2)` |
| `repetitionPenalty` | `repetition_penalty` | `z.number().positive()` |

Unset → omitted from the body (the server's default applies). Inheritance and
the entry switch work exactly like `topP`: an old-shape `models.*` entry inherits
the main value, a new-shape alias inherits nothing, and `withMainEntry` drops the
main values.

**Request-level wins.** Add the five fields as optional members of `ChatRequest`
(`core/src/model.ts`, next to `topP`), and use `req.x ?? defaults.x` in
`buildPayload`, like `topP`. Nothing sets them yet. They are in-process only and
NOT added to `WireChatRequestSchema`, so there is no protocol change. A later
session-override slice can use them.

#### Orchestrator decisions

1. **The Anthropic notice is a config notice, not a provider-construction warning.**
   Recommended and chosen. The brief said "at provider construction". But a
   provider has no notice channel, and a `console.warn` there would write raw to
   the terminal while Ink owns it, which is a §7 violation. `configNotices` already
   shows a start-up line exactly once, in the TUI or the daemon log. Add a pure
   `ignoredSamplingNotice(config)` in `cli/src/config-notices.ts`. It looks at the
   main model (when `provider === "anthropic"`) and every `models` entry with
   `provider: "anthropic"`. When any of them sets `minP` / `presencePenalty` /
   `frequencyPenalty` / `repetitionPenalty`, it returns ONE
   `warning("Some sampling settings are not sent", "<entry or main model>: <keys> —
   an Anthropic model takes only topK")`. It returns `undefined` otherwise.
   Nothing is printed per request.
2. **OpenAI-compatible: the non-standard fields get the S5a one-retry**, like
   `top_p`. The real OpenAI API rejects unknown body fields with a 400. A user who
   points one config at both a local server and api.openai.com must get a retry,
   not a failed turn. Add ONE flag `extra` to `SamplingDrop` / `NamedSamplingFields`
   (`sampling-fields.ts`). It covers `top_k`, `min_p` and `repetition_penalty` on
   OpenAI, and `top_k` on Anthropic. A body is "named" when it matches
   `/\b(top_k|min_p|repetition_penalty)\b/`. Update `NO_SAMPLING_DROP`,
   `DROP_ALL_SAMPLING` and `NO_NAMED_SAMPLING`. `presence_penalty` and
   `frequency_penalty` are standard OpenAI fields: no retry flag, always sent
   when set. One flag rather than three: the three are refused together, by the
   same kind of server. Per-field latching (the S5a rationale) is still kept
   between top_p, effort and this group.
3. **Anthropic `top_k` follows the same retry** under `extra`. `countTokens`
   strips it with the other generation fields (`anthropic-provider.ts:177-184`
   destructure: add `top_k: _k`).
4. **Shape of the config plumbing:** add a small exported helper in
   `packages/config/src/models.ts`, `SAMPLING_EXTRA_KEYS` plus
   `pickSamplingExtra(src)` → `{topK?, minP?, ...}` (only the defined values).
   Use it at the config and CLI copy sites instead of 5 × 12 spread lines. Leave
   the existing `temperature`/`topP` lines untouched (no churn). `withMainEntry`
   destructures the five keys out explicitly. `providers` does not depend on
   `config`, so `select-provider.ts` spreads the five keys itself.

### Files

In dependency order:

1. `packages/core/src/model.ts`: five optional `ChatRequest` fields (doc comment: in-process, not on the wire).
2. `packages/config/src/schema.ts`: five keys in `ModelConfigSchema` (`:96` area) and `ProviderModelSchema` (`:382` area).
3. `packages/config/src/models.ts`: `SAMPLING_EXTRA_KEYS`, `pickSamplingExtra`. Add the fields to `MainModel`, `ResolvedModel` and `MainModelFields`. Inherit them in the entry resolver (`:95`). Drop them in `withMainEntry` (`:297`) and take the entry's (`:311`).
4. `packages/config/src/resolve.ts` (`:208`, `:752`, `:1008`, `:1082`), `load.ts` (`:283`, `:1405`), `providers.ts` (`:438`, `:573`): carry the five.
5. `packages/config/src/key-docs.ts`: 15 entries (`model.*`, `models.*.*`, `providers.*.models.*.*`), modelled on the `topP` ones. The `model.*` details name the wire field, say "OpenAI-compatible servers; an Anthropic model takes only `topK`", and give Qwen's anti-loop example (`topK: 20`, `presencePenalty: 1.5`). Then run `bun run docs:config` to regenerate `docs/guide/configuration.md`.
6. `packages/providers/src/sampling-fields.ts`: the `extra` flag.
7. `packages/providers/src/select-provider.ts`: options and config spread.
8. `packages/providers/src/openai-provider.ts`: config fields; the `buildPayload` `defaults` Pick and the five body fields (non-standard three gated by `!dropSampling.extra`); `sendsExtra` in the retry block (`:507-540`) and `namesSamplingFields` (`:772-777`).
9. `packages/providers/src/anthropic-provider.ts`: `topK` config field; `buildPayload` `top_k` gated by `!dropSampling.extra`; retry block (`:244-275`) and `namesSamplingFields` (`:756-761`); `countTokens` strip. The penalties are never read here.
10. `packages/cli/src/model-provider.ts`: the three create sites and two `Pick` lists.
11. `packages/cli/src/config-notices.ts`: `ignoredSamplingNotice` + wire into `configNotices`. Extend its config `Pick` with what it needs: `provider`, the five keys, `models`.
12. `changelog.d/model-sampling-params.added.md`: `- **Per-model top_k, min_p and repetition penalties.** …`

### Failure modes

- **Out-of-range or non-integer value** (`topK: 0`, `topK: 2.5`, `minP: 1.5`,
  `presencePenalty: -3`, `repetitionPenalty: 0`) → config load error naming the
  key, like `temperature: 3`. There is no clamping.
- **Server rejects a non-standard field** (OpenAI proper, a strict proxy) → one
  retry without `top_k`/`min_p`/`repetition_penalty`. The flag latches only if the
  body named one of them. An unnamed 400 retries without all sampling fields and
  latches none (S5a behaviour, unchanged). If the retry also fails, the 400
  surfaces as today, never a silent loop.
- **Server ignores a field silently** (some compat servers accept and drop
  unknown keys) → out of our control. The key-docs details say "honoured by
  llama.cpp, vLLM, SGLang; other servers may ignore it".
- **Anthropic + penalties** → never on the wire, plus ONE start-up warning. This
  is not a silent drop.
- **Entry switch** (`--model <entry>`, `/model`) → `withMainEntry` drops the main
  model's five values. A penalty tuned for a local Qwen never reaches another
  endpoint. Pinned by a test.
- **Pod session** → the laptop provider applies the defaults. The pod cannot set
  or read them: they are not in the wire schema.
- **Version skew** → none. No wire or on-disk change. An older build reading a
  config with the new keys refuses it (strict schema), which is the existing
  behaviour for any unknown key.

### Tests

Red first. Each one fails on current `main` (schema rejects the keys; payload lacks the fields).

- `packages/config/test/model-sampling.test.ts` (extend):
  - All five keys parse at their bounds on `model`, `models.*` and `providers.*.models.*`.
  - Each out-of-range or non-integer case above is refused.
  - An old-shape entry inherits the main values; a new-shape alias inherits none.
  - `withMainEntry` takes the entry's values and drops the main ones. Assert that the main model's `presencePenalty` is absent after switching to an entry without one.
- `packages/providers/test/model-sampling.test.ts` (extend, same fake-fetch pattern as `:59-217`):
  - **OpenAI:** each of the five lands with its wire name; unset → none of the five keys in the body; the request's value wins over the default.
  - **OpenAI 400:** a 400 naming `top_k` costs ONE retry without `top_k`/`min_p`/`repetition_penalty`, keeps `presence_penalty`/`frequency_penalty`/`top_p`, and is remembered (the second request omits them with no 400).
  - **Anthropic:** `top_k` is carried; the four others are NEVER in the body even when configured.
  - **Anthropic 400:** a 400 naming `top_k` drops only it (latched).
  - **Anthropic `countTokens`:** the body has no `top_k`.
- `packages/providers/test/select-provider.test.ts`: the five options reach the built provider (one assertion through a captured body).
- `packages/cli/test/` (new `sampling-notice.test.ts`):
  - Anthropic main model with `presencePenalty` → exactly one warning naming the key.
  - Two Anthropic entries → still ONE notice naming both.
  - OpenAI entries with penalties, or Anthropic with only `topK` → no notice.
- Non-vacuity by mutation (§9):
  - Drop the `withMainEntry` destructure → the switch test goes red.
  - Remove the `!dropSampling.extra` gate → the remembered-retry test goes red.
- `key-docs.test.ts` / `readme-config-table.test.ts` go green after `bun run docs:config`.
- No journey test: a single principal (the laptop's provider), and no cross-client flow (§8).

#### Owner questions

None. No choice here weakens an AGENTS §7 rule: the keys stay laptop-side, nothing
pod-originated changes, and nothing new is written raw to the terminal.

## Execution

*— deepseek-v4.1-flash, 2026-12-13*

**Load-bearing check (re-run first).** `.tentacle/tmp/model-sampling-params/repro.ts`:

```
{"topK":20,"presencePenalty":1.5} → error: Unrecognized key(s) in object: 'topK', 'presencePenalty'
{"temperature":3} → error: Number must be less than or equal to 2
```

Holds: the schema is strict (the capability is missing), and an invalid value is
a load-time error. Every hop in the assumption was checked against source before
editing (schema → `resolve.ts`/`load.ts`/`providers.ts` → `model-provider.ts` →
`select-provider.ts` → `buildPayload`); all matched the plan.

**As built**, in the plan's order:

1. `packages/core/src/model.ts` — five optional `ChatRequest` fields, documented
   in-process only (not in `WireChatRequestSchema`).
2. `packages/config/src/schema.ts` — the five in `ModelConfigSchema` and
   `ProviderModelSchema` with the plan's bounds.
3. `packages/config/src/models.ts` — `SamplingExtra`, `SAMPLING_EXTRA_KEYS`,
   `pickSamplingExtra`; `ResolvedModel`/`MainModelFields` extend it;
   `resolveModelEntry` inherits them (old shape) and `withMainEntry` drops the
   main values and takes the entry's.
4. `resolve.ts`, `load.ts`, `providers.ts` carry the five (`pickSamplingExtra`
   where the module can import it; `providers.ts` spreads explicitly to avoid a
   `models.ts` ↔ `providers.ts` cycle).
5. `key-docs.ts` — 15 entries; `bun run docs:config` regenerated
   `docs/guide/configuration.md`.
6. `sampling-fields.ts` — `extra` on `SamplingDrop`/`NamedSamplingFields` and in
   the three constants.
7. `select-provider.ts` — options + config spread.
8. `openai-provider.ts` — config fields; `buildPayload` defaults Pick and the
   five body fields (`top_k`/`min_p`/`repetition_penalty` gated by
   `!dropSampling.extra`); `sendsExtra`/`willSample`/drop/latch in the retry;
   `namesSamplingFields` names the group.
9. `anthropic-provider.ts` — `topK` config field; `top_k` in `buildPayload`
   (gated), retry and `namesSamplingFields`; `countTokens` strips `top_k`.
10. `cli/src/model-provider.ts` — two `Pick` lists + `pickSamplingExtra` at the
    three construction sites.
11. `cli/src/config-notices.ts` — `ignoredSamplingNotice`, wired into
    `configNotices` after the no-model line (ONE typed warning).
12. `changelog.d/model-sampling-params.added.md`.

**Drift from Implementation (one).** The `withMainEntry` test uses a new-shape
alias as the switched-to entry, not an old-shape entry with its own connection:
`resolveModelEntry` inherits sampling from the main model for ANY old-shape
entry regardless of its connection (existing semantic, pinned by the S5a test),
so an old-shape entry without the key cannot prove the drop. A new-shape alias
inherits nothing, which is exactly the failure mode (a penalty tuned for one
model must not reach another). The drop itself was mutation-checked (below).

**Tests** (all green):

- `packages/config/test/model-sampling.test.ts` — bounds on all three levels,
  out-of-range/non-integer refusal, old-shape inheritance, new-shape alias
  inherits nothing, `withMainEntry` drop.
- `packages/providers/test/model-sampling.test.ts` — OpenAI five wire names,
  unset absent, request wins, 400 naming `top_k` → one retry without the group
  (keeping `top_p`/penalties) then latched; Anthropic `top_k` only, 400 latches
  `top_k`, `countTokens` no `top_k`.
- `packages/providers/test/select-provider.test.ts` — the five options reach the
  built provider's body.
- `packages/cli/test/sampling-notice.test.ts` — one warning for an Anthropic
  main model, one notice naming two Anthropic entries, none for OpenAI
  penalties or Anthropic `topK` only.

Narrow runs: 41 tests (four touched files) green; then the whole
`packages/config/test` + `packages/providers/test` dirs (1050 tests) green; the
adjacent config/cli pinning files (`key-docs`, `readme-config-table`,
`model-main-entry`, `models`, `resolve`, `load`, `providers`, `config-keys`,
`config-migrate`, `no-model-notice`) 227 tests green.

**Mutation checks (plan's targets, pasted):**

- Drop `...pickSamplingExtra(entry)` from `withMainEntry` →
  `(fail) … withMainEntry takes the entry's values and drops the main model's`
  (10 pass, 1 fail). Restored.
- Remove `&& !dropSampling.extra` from the `top_k` gate →
  `(fail) … OpenAI: a 400 naming top_k costs ONE retry without the group, latching it`
  (18 pass, 1 fail). Restored.

**Gate.** Not run here by design: the orchestrator's script runs the full
typecheck/lint/test after this agent. `bunx biome check` on all changed files is
clean (0 errors, 0 warnings). No protocol change, no `protocol.d/` note.

**Unverified.** The real Qwen anti-loop bench (`topK: 20, presencePenalty: 1.5`)
is a follow-up, outside this branch's gate.

### Fix round 1

*— claude-opus-5-5, 2026-12-13*

1. **HIGH — gate red (`explain.test.ts` pins).** Bumped all four `model`
   pins to 22 and the `models` pin to 21 in
   `packages/cli/test/explain.test.ts:23-30,65-68,305` (comments updated;
   `models` sits nested under `model`, so 16→21 was hidden behind the first
   failing assertion). RED before: `bun test packages/cli/test/explain.test.ts`
   → `3 fail` (`:25`, `:67`, `:305`). Green after: `44 pass, 0 fail`.
2. **MEDIUM — CLI config → provider hop untested.** Extended the three
   S5a tests in `packages/cli/test/models-providers.test.ts` (configuredModelProvider,
   `forEntry`, `forId`) with all five keys, plus the unset-absent asserts in
   `forId`. No production edit; the test file was shown non-vacuous by
   mutation of each copy site in `packages/cli/src/model-provider.ts`
   (`:178`, `:203`, `:514`), one at a time, each reverted (tree byte-identical,
   `git status` only the two test files):

   - Drop `...pickSamplingExtra(entry)` → `(fail) forEntry passes the entry's …` (23 pass, 1 fail).
   - Disable the `forId` copy → `(fail) forId passes the main model's values …` (23 pass, 1 fail).
   - Disable the `configuredModelProvider` copy → `(fail) configuredModelProvider: an alias start …` (23 pass, 1 fail).

Combined narrow run: `68 pass, 0 fail` (the two files). `bunx biome check` on
both: clean. Gate not run here by design (the orchestrator's script runs it).

## Review

*— claude-opus-5-5, 2026-12-13* (fresh context; same model as the planner,
different from the executor)

**Verdict: REQUEST-CHANGES.**

1. **HIGH: the gate is red.** `bun run test`: 27439 pass, 24 skip, **3 fail**,
   all in `packages/cli/test/explain.test.ts:25,67,305`. They pin `model` at
   `17 sub-keys`, and the five new schema keys make it 22. Fix: bump the pins
   to 22 and update the comment at `:23`.
2. **MEDIUM: the config → provider hop in the CLI is untested.** The three
   `pickSamplingExtra` copy sites (`packages/cli/src/model-provider.ts:178,203,514`)
   have no test. Delete any one of them and the main model, the `forId` entry or
   the single provider silently sends none of the five keys, and every test still
   passes. The `topP` precedent is `packages/cli/test/models-providers.test.ts:381`
   ("forEntry passes the entry's temperature/topP/reasoningEffort"). Extend that
   test, and its main-model sibling (`:365`), to the five keys.

**Gate.** `bun run lint` clean. `bun run typecheck` clean. Touched files: 86/86
pass (6 files). Full suite: see 1.

**Mutation (reverted, tree byte-identical, `git status` empty).** Each mutation
turned a test red:
- Drop `presencePenalty` from the `withMainEntry` destructure → red.
- Remove the OpenAI `!dropSampling.extra` gate on `top_k` → red.
- Disable the notice wiring in `configNotices` → red.
- Remove the Anthropic `countTokens` `top_k` strip → red.

**Premises.** Checked by grep: every site that carries `topP` now also carries
the five keys. That covers schema ×2, resolve, load, models (inherit, drop, take),
providers ×2, select-provider, both `buildPayload`s and the CLI create sites. No
other provider-construction path exists. TRUE.

**Attacks tried.**
- (a) Privacy scan of the added lines: no IP, user, host or key path.
- (b) Retry interplay. An unnamed 400 drops `extra` for the retry and latches
  nothing. A `wantOff`-only 400 leaves `extra` as it was. A body naming `top_k`
  latches only the group. All hold.
- (c) §7. No wire schema touched (`ChatRequest` fields are in-process only).
  Nothing is persisted. The notice goes through `configNotices`, with no raw
  terminal write. Holds.
- (d) Anthropic + penalties: never in the body, and one notice. Holds.

**Executor.** It followed the plan closely. It did not run the full gate, and
that missed finding 1.

### Round 2

*— claude-opus-5-5, 2026-12-13*

**Verdict: APPROVE.**

1. **Fixed.** `explain.test.ts` now expects 22 sub-keys for `model` and 21 for
   `models`; both counts are correct. These tests were red on round-1 code and
   are green now.
2. **Fixed.** Three tests in `models-providers.test.ts` now cover the five keys:
   the configured provider, `forEntry` and `forId` (including the bare case,
   where the keys stay absent). Mutation check: I removed each of the three
   `pickSamplingExtra` copy sites in `cli/src/model-provider.ts`. Each removal
   turned exactly one of those tests red, a different test for each site. I
   reverted and `git status` is empty.

**Gate.** `bun run test` gives 27442 pass, 24 skip, 0 fail (24 skips, the same
as in round 1). `bun run lint` and `bun run typecheck` are clean. The fix diff
changes test files and this doc only, with no source change, so no regressions.
