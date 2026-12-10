# feat/agents-journey-tests — Core user journeys, journey tests and live use in the rules

> **Status:** implementation (APPROVED)
> **Branch:** `feat/agents-journey-tests`
> **Type:** feat · **Size:** S · **Blast:** contained (Markdown rules only; no code, protocol or persisted format) · **Suited:** a weaker model executes; mandatory fresh-context Review because it changes AGENTS.md rules (§10 carve-out (c))
> **Changelog:** none (internal rules; no user-visible change)

## Context

*— claude-sonnet-5-5, 2026-12-10*

Owner OK 10/12 after the web-asks-wait-phone miss. Two locally-correct rules collided: the forward-compat refusal for an attached client that cannot answer a **blocking** update (AGENTS.md:313, the `blocking` class: "must be declared, must have a fallback"), and the web client that by design declares none. Every slice was reviewed alone against its own diff (AGENTS.md:498, Review is scoped to the task). No test ever ran the core journey **web → ask → phone approves → tool runs**; the blank-page bug hid it until the first real use on the owner's device.

Missing in the rules today: §8 (AGENTS.md:394) asks for a verified plan but not for the user journey it serves; §9 has no cross-client test; §10 Review (AGENTS.md:498) checks the slice, not its interaction with cross-cutting rules (forward-compat fallbacks, permission routing — the single broker, §7 AGENTS.md:186 — auto-accept); nothing requires a real use before "done".

**Repro (feature missing):** `grep -n -i "journey" AGENTS.md docs/AGENTS-core.md docs/EXECUTOR-BRIEF.md docs/REVIEWER-BRIEF.md` → no match on current branch (2026-12-10). The TODO.md item `feat/agents-journey-tests` is not present in this worktree's TODO.md (`grep -n journey TODO.md` empty); the orchestrator indexes it at merge.

## Implementation

*— claude-sonnet-5-5, 2026-12-10 — **APPROVED** (owner delegated details 10/12; no choice below weakens a §7 trust rule)*

### Load-bearing assumption

The rules are enforced by agents reading them: AGENTS.md is the source of truth, `docs/AGENTS-core.md` is the digest every executor/reviewer reads first (it states "AGENTS.md wins on conflict", AGENTS-core.md:3), and the two briefs point at the core (EXECUTOR-BRIEF.md "Before anything else, read", REVIEWER-BRIEF.md same). So the change lands only if all four files carry it, consistently. No code or test file parses these Markdown files (grep of `scripts packages apps` for AGENTS-core/BRIEF refs found only AGENTS.md mentions in config code, unrelated), so editing them cannot break the gate.

### Preconditions

- Substantive AGENTS.md rule changes are a `feat` with Review (AGENTS.md §10 carve-out (c)); this branch is that.
- Biome does not lint Markdown (§6): lint baseline unaffected.
- The §7 trust rules are untouched; the new rules only add requirements (a plan section, a test, a review check, a live check). Nothing weakens permission routing or the pod-untrusted rule.

### Design

#### Orchestrator decisions

1. **Where the journey test lives.** Recommended (CHOSEN): a normal test in the package that owns the daemon seam, run by the ordinary `bun run test` gate — no new gate command. Real `startDaemon`/`SessionHost`, each client as a fake at its real boundary (a fake `DuplexChannel` speaking the real protocol, declaring that client's real `initialize` capabilities). Alternative (a separate `bun run journeys` script): rejected, a second gate gets skipped.
2. **When it is written.** Recommended (CHOSEN): in the plan's Tests section, shown RED (the journey fails on the integration, or the feature is absent) **before the feature is merged**, i.e. before the slice that completes the journey; for a multi-slice feature the journey test is written in the first slice and stays red/pending-marked in the plan until the last slice turns it green, but each merged slice must run the journey as far as it already reaches. Alternative (write it at the end): rejected, that is exactly how the miss happened.
3. **Scope.** Recommended (CHOSEN): only a feature spanning more than one client/principal (web, phone, TUI, daemon, pod) needs it; single-client work is unchanged. One journey test per core journey, not per slice.
4. **Live use.** Recommended (CHOSEN): one real end-to-end use on the real target (owner device / deployed site), recorded in Execution (what was done, date, who); if the task cannot reach the target, Execution says so and the task stays `execution`, not `done`, until the owner or orchestrator records it. Changes to rule files, docs and pure-internal code are exempt ("user-facing" only).

#### Text to add (concise, existing style)

**AGENTS.md §8 — Writing it** (new bullet):
- **Core user journey.** A feature that spans more than one client/principal (web, phone, TUI, daemon, pod) names its CORE USER JOURNEY(S) in the plan (one sentence each: *who does what on which client → what the other principal sees → the effect*) and adds ONE end-to-end journey test of each to the gate (§9): the real daemon + each client as a fake at its real boundary (its real `initialize` capabilities, its real channel), written RED before the feature is merged and kept running across every slice merged so far. Name which cross-cutting rules the journey crosses (forward-compat fallback, permission routing/single broker, auto-accept, persistence ownership) — each is a place two correct rules can collide.

**AGENTS.md §9** (new bullet): **Journey tests.** A slice's unit tests prove the slice; a journey test proves the product. It drives the user's whole path across clients (e.g. web asks → phone approves → tool runs), asserts the user-visible end state, and fails if any cross-cutting rule (blocking-update fallback, permission routing, auto-accept) breaks it. Use the existing fakes/seams; never a fixed sleep.

**AGENTS.md §10 Review** (extend item 4): the reviewer also (a) checks the journey test exists and runs the journey across the slices merged so far (not only this slice), red on the pre-feature code and non-vacuous by mutation (§9); (b) checks the change against the existing cross-cutting rules it can interact with — forward-compat fallbacks (§7 protocol), permission routing (single broker), auto-accept — not only the diff.

**AGENTS.md §10 Lifecycle** (new bullet): **Live use before done.** A user-facing feature is not `done` until ONE real end-to-end use of its core journey on the real target (the owner's device / the deployed site) is recorded in Execution (date, what was done, result). Not reachable by the agent ⇒ say so; the task stays in `execution` and the orchestrator asks the owner.

**docs/AGENTS-core.md**: mirror in §8 (journey bullet), §9 (journey-test bullet), §10 (review check + live use). One line each, pointing at the full section.

**docs/EXECUTOR-BRIEF.md**: under "While working" a bullet: the plan's journey test is written and shown RED first; run it with each slice; under "Before you declare done": journey test green, and for a user-facing feature the live use recorded in Execution (or the stated reason it could not be).

**docs/REVIEWER-BRIEF.md**: under "Verify": a bullet — journey test exists and runs the journey across the slices merged so far (mutation: break a cross-cutting rule in the journey, it must fail); check interactions with forward-compat fallbacks, permission routing, auto-accept; check Execution records the live use. Add "journey / live use" to the findings the verdict covers.

**docs/TASK-TEMPLATE.md**: add one line each in Implementation sub-section **Tests** ("core journey test(s), per AGENTS §8") and Execution ("live use on the real target"). (Not requested by the owner but it is where agents copy structure from; additive, one-line.)

### Files

Dependency order (all Markdown, no code): `AGENTS.md` → `docs/AGENTS-core.md` → `docs/EXECUTOR-BRIEF.md` → `docs/REVIEWER-BRIEF.md` → `docs/TASK-TEMPLATE.md`. No changelog fragment (internal rules). No `protocol.d/` note.

### Failure modes

- **Core drifts from AGENTS.md** (digest says less/more): the acceptance grep below checks all four files carry "journey"; core states AGENTS.md wins.
- **Rule too heavy → skipped or gamed** (a trivial single-client change dragged into a journey test): scoped to >1 client/principal (decision 3); one test per journey, not per slice.
- **Journey test fakes drift from the real client** (the miss itself: web declares no blocking capability): the rule requires the fake to use the client's REAL `initialize` capabilities and channel; Review checks this.
- **Live use impossible for an autonomous agent**: handled by decision 4 — stays `execution`, escalated, never silently marked done.
- **Wording conflicts with existing text** (§10 "Review … in-context for contained"): journey check is added to item 4 for every Review, the mandatory-fresh-context rule is unchanged.

### Tests

Docs-only: "red before green" is a grep-guard acceptance check, recorded in Execution.
- RED now (pre-edit): `grep -c -i "journey" AGENTS.md docs/AGENTS-core.md docs/EXECUTOR-BRIEF.md docs/REVIEWER-BRIEF.md docs/TASK-TEMPLATE.md` → 0 for each.
- GREEN after: each ≥1; plus `grep -n -i "live use" AGENTS.md docs/AGENTS-core.md docs/EXECUTOR-BRIEF.md docs/REVIEWER-BRIEF.md` ≥1 each; plus `grep -n "cross-cutting" AGENTS.md docs/AGENTS-core.md docs/REVIEWER-BRIEF.md` ≥1 each.
- `bun run lint` unchanged (clean); `bun run test` unaffected (nothing parses these files) — run the full gate once before done.
- Non-vacuity: revert one file's edit, confirm its grep returns to 0, restore.

## Execution

*— claude-sonnet-5-5, 2026-12-10*

- Load-bearing check re-run: `rg` of `scripts packages apps` for AGENTS-core/BRIEF/TASK-TEMPLATE → no matches, so nothing parses these files. Holds.
- RED (pre-edit): `grep -c -i "journey"` was 0 for the briefs and TASK-TEMPLATE; AGENTS.md and AGENTS-core.md had 1 unrelated hit each ("No narrative of the journey"), so the GREEN check uses "journey test" instead (drift from the plan's bare "journey" grep, no other drift).
- Edits, in the plan's order: AGENTS.md §8 (core user journey bullet), §9 (journey tests bullet), §10 Review item 4 (a)/(b), §10 "Live use before done"; docs/AGENTS-core.md §8/§9/§10; docs/EXECUTOR-BRIEF.md (while working + before done); docs/REVIEWER-BRIEF.md (Verify); docs/TASK-TEMPLATE.md (Tests + Execution lines).
- GREEN: "journey test" counts AGENTS.md 2, core 3, executor 2, reviewer 1, template 1; "live use" ≥1 in all five; "cross-cutting" AGENTS.md 5, core 3, reviewer 2.
- Non-vacuity: `git show HEAD:docs/REVIEWER-BRIEF.md | grep -c -i "journey\|live use\|cross-cutting"` → 0 (the pre-edit file fails the grep; the edit alone makes it pass).
- Gate: not run (Markdown only, per the owner's budget the script runs it). No changelog fragment (internal rules), no `protocol.d/` note. Live use: exempt (rule files).

## Review

*— claude-opus-5-5, 2026-12-10*

**Verdict: APPROVE.** Markdown-only diff (6 files); no HIGH/MEDIUM findings.

- Gate: `bun run lint` clean (3585 files); `bun run typecheck` clean. Tests not run (nothing parses these files; the plan's assumption holds).
- Privacy: no IPs, user/host names or key paths in the added lines (grep 0).
- Premises: AGENTS.md:186 single broker, :313 blocking, :394 §8, :498 Review item all TRUE on main.
- Consistency: the four rule files carry the same journey / live use / cross-cutting text; "AGENTS.md wins" stays; the fresh-context rule is unchanged; §7 is untouched.
- Attacks: (1) rule too heavy: scoped to more than one client; (2) live use unreachable: the task stays `execution`, no silent done; (3) core drift: wording mirrors AGENTS.md. Nothing found.
- Nit: Execution says the gate was not run; the reviewer ran lint and typecheck.
- Executor (same model family as the plan author, so shared blind spots are possible) stayed in scope.
