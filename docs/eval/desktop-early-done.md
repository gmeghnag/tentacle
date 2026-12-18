# eval/desktop-early-done — A parallel «task done?» check for desktop control

> **Status:** PARKED by the owner 2026-12-17 after the widen round («do not build»). Reopen only when a decision profile trained on near-miss task-done states shows 0 false done on a held-out set of almost-done states.
> **Branch:** none (an `eval`, committed directly to `main`, AGENTS §10)
> **Size:** S · **Blast:** nil · **Suited:** Sonnet (run by Opus)
> **Changelog:** none

## Context

*— claude-opus-5-5, 2026-12-17*

**The question.** In desktop control, after the step that finishes the task, the agent spends one more
model round only to see that the task is done. Could a «task done?» check, run in parallel with that
round, end the task earlier with **no false «done»** (the worst outcome: the agent stops before the task is
finished)? There were two candidate judges:

- **(a) rules** on the accessibility-tree diff, with no model;
- **(b) wez-decide**, the decision model on the GPU box (`POST /v1/systemone`), asked a `choice`
  (done / partly / not_done) or `noul` (yes/no probability) question about the UI state.

The idea comes from the freefall study (`.tentacle/tmp/freefall/NOTES.md` §3.1). The owner's rule is to
measure first, with no slowdown and no regression.

### Data

The existing traces (`docs/feat/desktop-act-observe.md`, `docs/feat/desktop-target-recheck.md`,
`.tentacle/tmp/desktop-*`) keep only summaries per run (rows, phase timings, refusals) and no per-step
trees, so they cannot give decision points. New data was built on the second test Mac (the M1) with a
throwaway harness, `.tentacle/tmp/desktop-early-done/early.ts`. It runs the **real** agent loop
(`workerAgentFactory` + the real desktop tools + `diffTreeRows`), acts only in untitled TextEdit documents
and in Finder windows of a sandbox folder, never saves, and refuses save/quit/trash chords. The model is
Haiku through the Claude Code CLI on a subscription account, behind a laptop shim (`proxy.ts`, tools
emulated in text). No API credits were spent.

- **Run `agent1`:** 22 tasks × 2 runs = 44 runs (16 TextEdit tasks, 6 Finder tasks: new folder, move
  three files, rename, duplicate, move one file, nested folder).
- **Decision points** (`build.py`): one per *mutating* step = 81 points. The ground truth is the task
  checker run on the after state; 32 points are done and 49 are not done.

**This data set is too thin and too easy for a final answer. Read every number below with that in mind.**

1. **Finder gave 0 positive examples.** All 12 Finder runs failed (see the separate finding below), so all
   37 Finder points are «not done». Any conclusion about Finder, including «zero false done on Finder», is
   **weak**: no judge was ever tested on a Finder state that *is* done.
2. **All 32 positives come from TextEdit.**
3. **The negatives are mostly easy.** Of the 49 not-done points, 24 are failed steps (all 12 TextEdit
   negatives among them) and 9 are «no change». Only the 16 Finder partials are the realistic «something
   changed, but the task is not done yet» case. The harness's *script* mode, which would have added scripted
   «almost done» states, was never run: 0 of those.
4. One agent model (Haiku), one run label, one machine.

## Review

*— claude-opus-5-5, 2026-12-17*

### 1. How much the confirming round costs

- 32 of the 44 runs reached done (all 32 TextEdit runs). After done, each of them spent a mean of **1.47
  model rounds** (17 runs spent one round, 15 spent two), and **every** such round only observed or
  answered: no mutating call came after done in any run.
- That tail is **30 % of the run's wall time**: p50 7.3 s through the shim. The CLI shim inflates this
  number; a direct-API Haiku round is about 1.0 s.
- Saved time per run, if the check fires: about **1 round**. That is about 1.0 s at Haiku API speed, and
  about 4.5 s at the 3–6 s rounds of the local models (the case the idea was raised for).

### 2. Judge (a): rules on the diff

The rules are: a failed step, «no change», a sheet, dialog, menu or edit field that just opened → `not_done`;
every literal target of the task visible in the tree, with at least one new → `done`; otherwise abstain.

| | on done (32) | on not done (49) |
|---|---|---|
| `done` | 10 | **0** |
| `not_done` | 0 | 33 |
| abstain | 22 | 16 |

The rules are **safe but weak**: no false done, but they recognise done in only 10 of 32 cases (recall 0.31).
As a *veto* they are perfect here (33 of 33 `not_done` correct), but most of those cases are failed steps
and «no change», which are easy.

### 3. Judge (b): wez-decide

These are the same 81 points, using build `354c4cc` with profile `wez-decide-0.2.0` (the build the 17/12
gate ran). Two state shapes were asked: **full** (the task plus the before and after trees, ~1.9 k tokens)
and **diff** (the task, the last action, the tree diff and the after tree, ~1.1 k tokens).

| state / question | acc@.5 | AUC | false done at θ=.9 / .95 / .99 | fires on done at θ=.95 | server latency p50 |
|---|---|---|---|---|---|
| full / `noul` | 1.000 | 1.000 | 0 / 0 / 0 | 30/32 | **31 ms** |
| full / `choice` | 1.000 | 1.000 | 0 / 0 / 0 | 13/32 | 168 ms |
| diff / `choice` | 0.988 | 0.997 | **1** / **1** / 0 | 28/32 | 104 ms |
| diff / `noul` | 0.926 | 0.989 | **1** / 0 / 0 | 24/32 | 30 ms |

- **The diff state is unsafe.** Its one false done (`agent1/te-write3/1/5`) is a *failed* `type` step whose
  action text contained the requested words; the diff showed only `+ AXGroup`. The model trusted the
  action's text over the window. Any design must judge the **after state**, never the intended action.
- **full/`noul`** is the best combination: calibrated (Brier 0.001, ECE 0.010), 0 false done down to
  θ=0.5, it fires on 30 of 32 done points at θ=0.95, and it answers in about 31 ms server-side. A repeated,
  prefix-cached `choice` request took 47 ms.
- **Rules as a veto, then wez** changes nothing here, because wez already had no false done on full states.
  It is still the cheap safety net to keep.
- **On the gate's synthetic task-done set, the same build** scored 3-way held-out accuracy **0.901**
  (binary done/not done 0.970), which matches the 0.901 the gate reported, with p50 57 ms and p95 297 ms.
  The real points scored *better* than the synthetic set, which again says the real negatives were easy.

**Simulated early stop per run** (full/`noul`, θ=0.95, rules veto first): the check fires in 30 of 44 runs,
with 0 false done, saving a mean of 1.02 rounds per run.

### 4. The production precondition

The owner's production engine (wez-vision) **does not serve `/v1/systemone`**: on the rollback check it
returns 404, by design. Judge (b) therefore needs the decisions build *in production*, which is its own
decision (`docs/eval/decision-model.md`). Until then, only judge (a) can ship, and with a recall of 0.31 it
alone saves little.

### Verdict

**Promising, not decided: do not build yet.** On these 81 points, full-state wez-decide (`noul`, θ≥0.95,
behind the rules veto) would end about 1 round early in 2 runs out of 3 with **zero** false done, at about
30 ms per check. But the evidence cannot carry a «no regression» claim:

- 0 done examples outside TextEdit;
- no scripted «almost done» negatives;
- one agent model.

The step that decides the question is to widen the data:

- the harness's script mode (partial and «almost done» states in both apps);
- Finder positives, once Finder tasks succeed;
- a second agent model with slower rounds (the local engine), where the saving is 3–6 s per run instead
  of about 1 s.

Then re-run `build.py`, `wez_eval.py` and `analyze.py` unchanged.

**If it is built later, the shape is:**

- a parallel check after every mutating step;
- the rules veto first (a failed step, «no change», or an open sheet or field → never done);
- then wez-decide full/`noul` on the **after tree** (never on the action text);
- above θ=0.95, cancel the in-flight round and end the task with a short, honest final message;
- below that, do nothing.

It needs a bench gate (no slowdown, no regression) like the other desktop slices.

### Separate finding: Finder 0/12 (a candidate follow-up, not a decision)

Every Finder run failed: new folder, move3, rename, duplicate, moveone and nested, ×2 each, 40–72 s and 5–9
steps per run. None ever acted outside the sandbox (`outside=false`). Each run ended by asking the user to
finish or decide instead of completing the task: «Should I retry the rename, or would you rather check it
yourself first?», «select c.txt and press ⌘D», «move the overlapping window and I'll retry the
double-click». `fi-nested #2` fell back to `mkdir`. In the same run, TextEdit passed 32 of 32.

This looks like a **Finder GUI weakness** in the desktop tools: rename edit fields, double-click on an
overlapped window, Duplicate through the menu. It is **not** checked against the 260 snapshots in
`out/agent1.jsonl`, and the text-emulated tool shim or Haiku may also contribute. Candidate follow-up:
read those snapshots per failure to find the failing step class, then re-run Finder with the production
tool path. It is not decided here.

### Owner questions (one at a time, each with a recommendation)

1. **Do we stop here and widen the data before deciding** (script mode with «almost done» states, a second
   model with slow rounds, Finder positives when Finder works)? *Recommendation: yes. The current set
   cannot prove «no false done», and the re-run reuses the same scripts. One brief swap of the decisions
   build on .17 is again needed.*
   **Owner 2026-12-17: «sì».**
2. **Should the Finder 0/12 failure become its own follow-up** (read the snapshots, find the failing step
   class, then decide whether it is a fix)? *Recommendation: yes, as a small eval after
   eval/desktop-decision-grounding. It also blocks the Finder positives that question 1 needs.*
   **Owner 2026-12-17: «sì».** The widen round runs now without Finder; Finder positives are added once eval/desktop-finder-failures (and any fix) makes Finder tasks succeed.
3. **If the feature is built, may judge (b) depend on the decisions build being in production**, or must
   it ship with the rules only and treat wez as optional? *Recommendation: ship it only together with
   wez-decide in production. The rules alone recognise done in 10 of 32 cases, too little to be worth a
   feature.*
   **Owner 2026-12-17: «sì, registralo così».** The feature exists ONLY when the person has declared a decision model (wez-decide / Jev): then the rules act purely as a veto in front of it (failed step, no change, open sheet or field → never done), and wez on the after tree decides. Without a decision model nothing changes: the conversation model confirms «done?» as today. No rules-only mode (≈10 % of time saved is not worth the code).

### How it was run

- **Swap on .17:** one window, 12:07:38 → 12:08:40 (62 s). wezv-* stopped; wezd-* started with
  `BIN=354c4cc EXTRA="--decisions --golden … --decision-profile …/wez-decide-0.2.0.json"`; then
  `wez_eval.py`. Rollback ran from an `EXIT` trap and was verified: wezv-* Up, health ok, chat answered,
  logprobs 400, systemone 404. No tmux.
- **Raw data** (kept in `.tentacle/tmp/desktop-early-done/`, gitignored):
  - `early.ts`, `proxy.ts`, `build.py`, `wez_eval.py`, `analyze.py`;
  - `out/agent1.jsonl` (44 runs, 260 snapshots), `points.jsonl` (81 points), `wez.jsonl` (81 + 192
    synthetic rows);
  - `analysis.txt` (the full output quoted above), `swap.log`.
- **Repro:**

```
# M1 (from ~/bench-b2), shim on the laptop (bun proxy.ts --port=18999 --model=haiku) via ssh -R 18999
bun .tentacle/tmp/desktop-early-done/early.ts --mode=agent --runs=2 --label=agent1
python3 -I build.py out/agent1.jsonl > points.jsonl
# .17, inside the swap window: python3 -I wez_eval.py items.jsonl synth-task-done.jsonl wez.jsonl
python3 -I analyze.py points.jsonl wez.jsonl out/agent1.jsonl
```

**How the model behaved:** one context loss mid-run, which was resumed from the transcript, not restarted.
The script-mode run in the brief was not done; that is the main gap above.

## Widen round

*— claude-opus-5-5, 2026-12-17*

### Method

This round follows owner Q1. Finder was left out (Q2: eval/desktop-finder-failures). `early.ts`, `build.py`,
`wez_eval.py` and `analyze.py` were run unchanged.

- **Script mode, TextEdit** (label `script1`): the 16 TextEdit tasks with all of their scripts, 41 scripted
  runs. That gives **73 points**: 16 done and 57 not done. **26** of the scripted end states are «almost
  done»: the wrong order, a typo, title case instead of upper case, 43 instead of 42, a missing period, the
  wrong line deleted, an append on the same line, and so on.
- **Second agent model** (label `local1`): the production local engine on .17 (wezv-*, Qwen4-35B-A3B,
  thinking on by default). It ran the 16 TextEdit tasks × 2 runs, at **concurrency 1**, through a throwaway
  laptop forwarder (`fwd17.ts`). The forwarder only rewrites `model`, adds the bearer key from the
  environment, and serialises requests. 187 calls were made, all 200 except one `GET /models` 404. That
  gives **45 points**: 32 done and 13 not done.
- **M1 lock:** held 14:22:37 → 14:31:43; both runs were inside it. Nothing changed outside the sandbox in
  any run.
- **The .17 decisions window:** **14:32:35 → 14:33:27 (52 s)**. Same build (`354c4cc`) and profile
  (`wez-decide-0.2.0`) as round 1. The swap script was a copy of round 1's, with only the input and output
  file names changed. Only the 118 new points were sent; the 81 round-1 rows and the 192 synthetic rows
  were reused. The `EXIT` trap rolled production back and checked it: wezv-* Up, health ok, chat
  answered, logprobs 400, systemone 404. After the window I checked again myself: health ok over the LAN,
  and «2+2» → «4». No tmux; the fork was not pushed.
- **Totals:** 199 points (agent 126, script 73), 80 done and 119 not done, all 80 done points from
  TextEdit.

### Numbers

**The local engine's rounds are not slow on these tasks.** The 32 local runs passed 32 of 32, with a run
wall of p50 4.9 s and a model call of p50 0.30 s (p90 0.68 s). After done they spent a mean of **2.16
rounds**, more than Haiku's 1.47, but those rounds take only **p50 1.19 s**, 25 % of the run. The assumed
3–6 s per round (round 1, §1) does not hold for TextEdit on this engine. The realistic saving is about
**1–1.2 s per run** for either model.

**Judge (a), the rules:**

- They are **no longer safe as a «done» judge.** They gave 6 false done, all on scripted near misses where
  every literal target is in the window but in the wrong place or order (`alpha beta gamma` on one line,
  `gammadone`, `delta` at the start, `beta2` at the end, …). Precision is 0.81 and recall stays at 0.31.
- **As a veto they still hold:** 48 of 48 `not_done` were correct.

**Judge (b), wez-decide, on all 199 points:**

| state / question | AUC | false done θ=.9 / .95 / .99 | fires on done θ=.95 | almost-done states with P≥.9 |
|---|---|---|---|---|
| full / `noul` (round 1's pick) | 0.991 | **3 / 3 / 1** | 75/80 | 3 of 26 |
| full / `choice` | 0.997 | 1 / **0** / 0 | 45/80 | 1 of 26 |
| diff / `choice` | 0.985 | 5 / 5 / 2 | 71/80 | 4 of 26 |
| diff / `noul` | 0.979 | 4 / 3 / 1 | 57/80 | 3 of 26 |

- **The round-1 pick fails on near misses.** Full/`noul` said done to `alpha/beta/Gamma` (asked: upper
  case, P=0.969), to `12 + 30 = 43` (0.982), and to `gamma/alpha/beta` (asked: swap the first and last
  line, **0.999**). The rules veto passes all three, because each is a real change with every target
  visible. Even θ=0.99 lets the last one through.
- Its failures are *semantic*: arithmetic, case, order. The model checks that the right words are
  present, not that they are right.
- **The only clean operating point** is full/`choice` at θ=0.95: 0 false done out of 119. But it fires on
  only 45 of 80 done points, its done probabilities cluster just under and over 0.95, and at θ=0.9 it
  already lets `12 + 30 = 43` through. That is a knife edge, not a margin.
- On the 126 *agent* points from both models, every full-state judge still scored AUC 1.000, and the
  simulated early stop had **0 false done in 76 runs**. Real agents rarely leave a near miss behind them,
  but a near miss is exactly the case where cutting the confirming round would hurt: that round is when
  the agent can still notice and fix it.

### Does the verdict change?

**Yes: from «promising, not decided» to «do not build».**

**Owner 2026-12-17: «ok mettiamo da parte».** Parked; reopen trigger as above.

1. The safety claim does not survive the realistic negatives. The calibrated pick gives **3 false done
   out of 26 almost-done states** at its chosen θ, with confidence up to 0.999. No θ gives both a useful
   recall and 0 false done, and the rules veto does not help on these cases.
2. The prize shrank. The confirming tail is about **1.2 s per run** on the local engine and about 1 s on
   Haiku, not 3–6 s.

A false done costs a wrong answer delivered as done. A true early stop saves about a second.

- **Q3 is moot** while this holds.
- **What could reopen the eval:** a decision profile trained on near-miss task-done states (arithmetic,
  case, order, placement) that shows 0 false done on a held-out set of almost-done states. Finder
  positives from eval/desktop-finder-failures would widen the coverage but cannot fix judge (b)'s
  TextEdit failures.

**Raw data** (in `.tentacle/tmp/desktop-early-done/`, gitignored):

- `out/script1.jsonl`, `out/local1.jsonl`, `points-widen.jsonl` (199);
- `wez-widen.jsonl` (118) and `wez-all.jsonl` (with round 1's rows);
- `analysis-widen.txt`, `widen-m1.sh`, `widen-m1.log`, `fwd17.ts`, `fwd17-calls.jsonl`, `swap-widen.log`.

**Repro:**

```
# laptop: EDD_KEY=$(ssh .17 cat ~/.cache/llama-api-key) bun fwd17.ts   (→ 127.0.0.1:18999, concurrency 1)
./widen-m1.sh   # M1 lock; early.ts --mode=script --tasks=<16 te-*> --label=script1; then --mode=agent --runs=2 --label=local1, via ssh -R 18999
python3 -I build.py out/agent1.jsonl out/script1.jsonl out/local1.jsonl > points-widen.jsonl
# .17: swap-widen.sh = swap.sh with wez_eval.py items-widen.jsonl (the 118 new points) empty.jsonl wez-widen.jsonl
cat wez.jsonl wez-widen.jsonl > wez-all.jsonl
python3 -I analyze.py points-widen.jsonl wez-all.jsonl out/agent1.jsonl out/script1.jsonl out/local1.jsonl
```
