# eval/decision-model — Qwen4 as a Jev-like decision model

> **Status:** context · review (eval: no Implementation/Execution until promoted)
> **Branch:** none — an `eval` is committed directly to `main` (AGENTS §10)
> Type: eval · Size: M · Blast: contained · Suited: opus
> **Changelog:** none (decision record, no code)

## Context

*— claude-opus-5-5, 2026-12-08*

### The question (owner, 08/12)

What would it take to make **Qwen4-35B-A3B** (already served with llama.cpp on
our GPU box, one RTX 5090, 32 GB) a **decision model** in the style of
TypeSafe's Jev? A decision model does not write text. You give it a question
and a typed answer space (bool / enum / bounded number), and it returns a
probability for each answer.

The decision this serves: is a local decision model worth building, which
tentacle call sites it would serve, and what is the first experiment.

### Background (web, read 2026-12-08)

- **Jev is closed.** It is TypeSafe's "System One" model, "trained to produce
  calibrated judgments instead of generating text"
  ([Modaic](https://modaic.dev/blog/latency-doesnt-lie)). You give it a typed
  question (choice, score, yes/no) about a supplied state and get a probability
  per option. It is served through TypeSafe's API and gateways, e.g. a
  `decisions.create` call with model `typesafe/jev-1.14`
  ([OpenRouter explainer](https://openrouter.ai/blog/insights/what-is-jev/)).
  TypeSafe credits its calibration to a training method it calls RLCD, and has
  not published the details. One preprint found that no model it tested, Jev
  included, gives natively calibrated relevance probabilities
  ([arXiv 2611.11480](https://arxiv.org/pdf/2611.11480)). So "calibrated" is a
  vendor claim, not a given.
- **Backbone: probably a Qwen3.5-35B-A3B fine-tune.** Modaic (24 Nov 2026)
  matches latency shape, tokenizer-vs-latency fit, throughput curves and
  self-identification against controls. It concludes Qwen3.5-35B-A3B is "the
  most plausible backbone". It also says the evidence is an "approximate
  performance fingerprint" and that Qwen3.6-35B-A3B shares the architecture,
  so throughput alone cannot tell the two apart. **Unverified**: nobody outside
  TypeSafe knows.
- **The "parody": the interface is cheap, the calibration is not.** QwenJev
  ([repo](https://github.com/TheSeriousProgrammer/QwenJev)) copies Jev's
  interface on Qwen3-0.6B. Its author says copying the interface is a
  different milestone from matching Jev's calibration or speed. Related
  replicas: NanoJev (Qwen3-0.6B with decision heads, full distributions without
  decoding; [repo](https://github.com/tianyucodings/nanojev)), LitJev (a
  training-free decision layer over any Qwen checkpoint;
  [repo](https://github.com/zhengxuyu/litjev)), Jev-like (Qwen3-0.6B encoder,
  choice-order invariance; [repo](https://github.com/Verbasik/Jev-like)). All
  figures in those READMEs are the authors' own.
- **Qwen-Audio-Jev.** Qwen open-sourced audio decision models around
  29–30 Nov 2026 ([Pandaily](https://pandaily.com/qwen-audio-jev-decision-head-model-code-weights-release),
  [ModelScope](https://x.com/ModelScope2022/status/2127675720348647529)). Base
  is a Qwen3.5-35B-A3B backbone plus a ~636M audio encoder; Tiny is
  Qwen3.5-0.8B. Code is MIT, weights are CC BY-NC-SA 4.0 (non-commercial).
  This is first-party evidence that a Qwen 35B-A3B MoE works as a
  decision-head backbone. It is not a recipe for text decisions.
- **Qwen4-35B-A3B** was released 4 Dec 2026 under Apache-2.0: 35B total /
  ~3B active, hybrid Gated DeltaNet + sparse attention, 1M context
  ([MarkTechPost](https://www.marktechpost.com/2026/12/04/alibaba-qwen4-35b-a3b-open-weight-moe-1m-context/),
  [Raschka gallery](https://sebastianraschka.com/llm-architecture-gallery/models/qwen4-35b-a3b/)).
  We already run it, so inference fits our box. Training tooling for the new
  architecture is **unverified** (see 3).

### (1) No-training baseline: one prefill, read the answer-token logprobs

Shape: render the question plus the answer space as a prompt that ends exactly
where the answer token goes. Ask for **one** generated token and read the
logprob of every option from the same forward pass. Renormalise over the
options. Output: `{option: p}`.

What the current llama.cpp server documents
([tools/server/README.md](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md),
master, read 2026-12-08):

- `/completion` `n_probs`: "the probabilities of top N tokens for each
  generated token". `post_sampling_probs` switches to probabilities after the
  sampling chain. The response has `probs[]`, each item with
  `top_logprobs[] {id, token, logprob, bytes}` (or `top_probs` with `prob`).
- `grammar` / `json_schema` constrain sampling. `logit_bias` adjusts token
  likelihood (`false` bans a token).
- `cache_prompt` (default `true`) reuses the KV cache across requests. The
  README warns it "can cause nondeterministic results".
- `/tokenize` (`with_pieces`) returns the token ids per option string.
- Thinking: `--reasoning-budget N` (server flag: -1 unrestricted, 0 = end
  immediately), `--reasoning on|off|auto`, `--chat-template-kwargs`. A
  per-request `chat_template_kwargs: {"enable_thinking": false}` is cited in
  [PR #26045](https://github.com/ggml-org/llama.cpp/pull/26045). It is **not**
  in the README text read.
- **Not documented**: logprobs of *prompt* tokens (no echo / continuation
  scoring), and `logprobs`/`top_logprobs` on `/v1/chat/completions`. A
  [llamafile issue](https://redirect.github.com/Mozilla-Ocho/llamafile/issues/409)
  says they were once unmapped. So use the raw `/completion` endpoint with a
  prompt we render ourselves.

Answer spaces:

- **bool / small enum**: label the options with single-token labels
  (`A`/`B`/`C`… or ` yes`/` no`, checked with `/tokenize`). Read them all from
  `top_logprobs` with `n_probs` ≥ the number of options, `n_predict: 1`,
  `temperature: 0`. Shuffle the option order across runs to measure position
  bias.
- **multi-token options** (when labels are not acceptable): score each
  option's full sequence by teacher forcing. For option `o = t1..tk`, send
  `prompt + t1..t(i-1)` and read `logprob(ti)`, then sum. With
  `cache_prompt` the shared prefix is computed once, so k options cost about
  Σ|o| one-token decodes. Prefer labels: one pass, no length bias.
- **bounded number**: bucket it (e.g. 0–10, each a single token). The
  distribution over buckets is the answer, and its mean is the point estimate.
- **grammar vs logit_bias**: whether `top_logprobs` reports raw or
  grammar-masked probabilities is **unverified** (test T1). Labels plus
  renormalising over the option set need neither, so they are the default.
- **Thinking**: (a) OFF, the answer token right after the prompt. (b) a short
  budget (64 / 256 tokens): generate the think block, close it, append the
  answer prefix, then do (a) on the result. That costs think-tokens of decode,
  so it adds latency.

**T1 (cheap, falsifiable).** 20 hand-written bool questions with obvious
answers, thinking OFF. Pass: every label appears in `top_logprobs`, the
renormalised p(correct) > 0.9 on ≥ 18/20, the same request twice gives the
same probs within 1e-3 (`cache_prompt: false` vs `true`), and adding a
`grammar` changes the reported probs (or does not, which settles the
open point above). One `curl` per item:

```sh
curl -s "$DECISION_URL/completion" -d '{
  "prompt": "<rendered chat template ending in: Answer (A or B):>",
  "n_predict": 1, "temperature": 0, "n_probs": 10,
  "cache_prompt": false
}' | jq '.completion_probabilities[0].top_logprobs'
```

**T2.** The same 50 items from the experiment set, thinking OFF vs a budget of
64 vs 256. Pass condition for using thinking: Brier improves by ≥ 0.02 at
p95 ≤ 2× OFF. Otherwise thinking stays OFF.

### (2) Calibration: temperature scaling on a held-out set

Raw LLM option probabilities are usually overconfident. Fit **one scalar T**
per decision type (or one global T) on a calibration split by minimising NLL
of `softmax(logits / T)`. A one-dimensional search is enough; no library is
needed. Report on the **test** split only:

- accuracy (argmax vs label), **Brier** (mean squared error of the probability
  vector), **ECE** (10 equal-mass bins), and latency **p50 / p95**
  (client-measured, cold and warm cache reported separately).
- **T3 (cheap).** If the fitted T is ≈ 1 (0.9–1.1), calibration adds nothing.
  If ECE does not drop by ≥ 30% from raw to scaled on the test split, the
  model's ranking is the problem, not its scale, and scaling cannot fix it.
  Then go to (3).

### (3) Fine-tune, only if (1) + (2) fall short

Recipe if needed: LoRA on **soft labels distilled from a strong model** (the
teacher's option distribution, e.g. Opus sampled N times, or its stated
probabilities), with the loss on the **answer token only**: cross-entropy
against the soft target over the option tokens, prompt tokens masked. This is
the cheapest form of the "trained to produce calibrated judgments" idea. Jev's
RLCD is unpublished, so we do not claim to reproduce it.

Does it fit on 32 GB?

- **Inference: yes.** We serve Qwen4-35B-A3B on the box today (quantised GGUF).
- **LoRA of the 35B-A3B: not on 32 GB, per the only source found.** Unsloth's
  Qwen3.5 guide lists bf16 LoRA of 35B-A3B at **~74 GB**. It **advises
  against 4-bit QLoRA** for Qwen3.5, MoE included, citing higher quantisation
  error and bitsandbytes MoE limits
  ([Unsloth Qwen3.5 fine-tune](https://unsloth.ai/docs/de/modelle/qwen3.5/fine-tune)).
  An NVIDIA forum thread reports a fused-expert LoRA format that vLLM would
  not load
  ([thread](https://forums.developer.nvidia.com/t/anyone-have-a-solution-for-lora-training-of-recent-moe-models-like-qwen3-5-35b-a3b-or-gemma-4-26b-a4b-and-successfully-running-in-vllm/366223)).
  **Unverified**: any figure for Qwen4 (new architecture, n-gram embedding),
  and whether llama.cpp can load a LoRA adapter trained on it.
- **Options, cheapest first:**
  (a) a **linear decision head on frozen hidden states**: take the
  last-token embedding (llama-server `--embeddings`) and fit a logistic
  regression per decision type. There is no backprop through the backbone, so
  it fits trivially. It is not general (one head per question type), but it
  answers "is the signal in there".
  (b) LoRA a **smaller dense** student on the same soft labels (Unsloth lists
  9B bf16 LoRA at ~22 GB).
  (c) rent a ≥ 80 GB GPU for a one-off bf16 LoRA of the 35B-A3B, then merge
  and re-quantise to GGUF.
- **T4 (cheap).** Before writing any training code: load Qwen4-35B-A3B in
  the chosen trainer, do one forward/backward step at seq 2k with LoRA r=16
  on attention only, and record peak VRAM. OOM or "architecture not
  supported" settles (c) vs (a)/(b).

### (4) Where tentacle would use it — and where it must not decide

Candidates read in the code (all **advisory or cosmetic**; each falls back to
today's behaviour when the decision model is absent or slow):

| Call site | Today | Decision (answer space) |
|---|---|---|
| Session title — `packages/daemon/src/session-title.ts:70` `shouldGenerate`, `:87` `titleRequest` (64-token generation, `reasoning: "off"`, `priority: "low"`) | Asks for a title once there is a first exchange | *Skip*: "is this exchange specific enough to title?" (bool). Saves a generation; failure is harmless (the title falls back to the first message, `:43`). |
| Turn end — `packages/core/src/context-budget.ts:151` `classifyStop` (`completed` / `empty` / `output_limit`…) | Deterministic stop class, no notion of "done" | *Task finished?* on a `completed` stop: {done, needs_user, stopped_early} (enum). Drives a nudge or a notification wording, never auto-continue without a cap. |
| Subagent model routing — `packages/config/src/models.ts:431` `pickSubagentModel` | Config / the call's requested model | *Tier*: {small, main} (enum) when the config leaves it open. Wrong is costly only in quality, so a confidence threshold applies, else the default. |
| Context pressure — `packages/agent/src/agent.ts:810` (prune at `pruneAtPercent`), `:837` `contextReset` | Percentage thresholds | *Is message X still needed?* (bool, per candidate), to order prune candidates. The stored history is never touched (`:813`), so a wrong answer costs a re-read. |
| Permission prompt — `packages/core/src/permission.ts:511` `autoApproves`; browser `packages/browser/src/classify.ts:121` `classifyAction` | Rule-based kinds / regex reasons | *Risk hint* shown **in the prompt** ("likely destructive: p=0.92") (bounded 0–10 or {low, med, high}). Display only. |

**Where it must NOT decide (security gates).** A model output is **advice,
never the gate**:

- AGENTS §7 "a pod is not trusted": every pod-requested effect on the laptop is
  gated **on the laptop** by an allowlist plus a prompt through the **single
  `PermissionBroker`** (`packages/core/src/permission.ts:428`; invariant
  comment at `packages/cli/src/main.ts:2163-2171`). A decision model that
  returns `allowed: true` would be a second requester, the exact silent
  bypass the single-broker test pins. It may annotate a request; it may
  never answer one.
- `autoApproves` (`permission.ts:511-534`) excludes `hooks_trust`,
  `workflow_approve`, `browser_action`, `question`, `agent_add`,
  `app_publish`, `container_*`, `desktop_action` and pod-proposed hops from
  auto-accept *by design*. A model must not widen that set, not even with
  "p(safe) = 0.99". Its input (a command, a page) can be attacker-written
  (prompt injection: see the DICE / JevOut preprints listed in Sources).
- `classifyAction`'s `hard` verdicts (password/payment fields) stay rules.
- Nothing pod-side: the decision model runs where the model provider runs
  (laptop-configured, AGENTS §7 "model stays on the laptop"). A pod-requested
  decision is pod-supplied input.

### (5) Experiment plan (for later; nothing run yet)

Nothing was run for this doc. No remote host was touched.

1. **Mine ~200 decisions** from our own session logs
   (`<configDir>/sessions/<projectKey>/<uid>.jsonl`) and e2e/bench
   transcripts, about 40 per row of the table above (shell commands from tool
   calls for the risk hint; `completed` turn ends for task-finished; first
   exchanges for title-skip; subagent task prompts for routing; old tool
   results for prune). Strip anything private before it leaves the laptop:
   the set goes to Opus for labels, so paths, hosts and names are redacted at
   mining time. Script and output live in `.tentacle/tmp/decision-model/`
   (AGENTS §6), pasted into this doc on promotion.
2. **Labels.** Opus with thinking, 5 samples per item gives a soft label (the
   vote frequencies). The owner hand-checks 40 items to measure Opus–human
   agreement, which is the ceiling. Stratified split: 100 calibration /
   100 test.
3. **Contestants.** Qwen4-35B-A3B (OFF / think-64 / think-256) vs Qwen3.8 (the
   size we serve today), both via the (1) logprob path on our GPU box, plus Opus
   itself on the test split as the reference.
4. **Commands** (from the repo root; `$DECISION_URL` points at the
   llama-server for the model under test):

   ```sh
   bun .tentacle/tmp/decision-model/mine.ts <configDir>/sessions > .tentacle/tmp/decision-model/items.jsonl
   bun .tentacle/tmp/decision-model/label.ts --teacher opus --samples 5 items.jsonl > labelled.jsonl
   bun .tentacle/tmp/decision-model/split.ts labelled.jsonl --cal 100 --test 100 --seed 1
   DECISION_URL=... bun .tentacle/tmp/decision-model/score.ts --model qwen4 --think 0 cal.jsonl test.jsonl > qwen4-off.json
   DECISION_URL=... bun .tentacle/tmp/decision-model/score.ts --model qwen4 --think 64 cal.jsonl test.jsonl > qwen4-t64.json
   DECISION_URL=... bun .tentacle/tmp/decision-model/score.ts --model qwen3.8 --think 0 cal.jsonl test.jsonl > q38-off.json
   bun .tentacle/tmp/decision-model/report.ts qwen4-off.json qwen4-t64.json q38-off.json
   ```

   `score.ts` does (1) and fits T on `cal` (2). `report.ts` prints accuracy /
   Brier / ECE (raw and scaled) / p50 / p95 per decision type.
5. **Pass bar** (test split, Qwen4, best of OFF/think-64):
   - accuracy vs the Opus argmax ≥ 85% overall and ≥ 80% on each type, or
     within 5 pp of the Opus–human agreement if that is lower;
   - Brier ≤ 0.12, ECE ≤ 0.05 after temperature scaling;
   - p95 ≤ 300 ms warm for a ≤ 2k-token prompt with thinking OFF;
   - not worse than Qwen3.8 on Brier. Otherwise the smaller, already-served
     model wins.
   Pass → promote to `feat/decision-model` (a `DecisionProvider` seam plus
   the title-skip call site first, the cheapest and most harmless one).
   Fail on calibration only → (3)(a) linear head. Fail on accuracy → (3)(b)/(c)
   or drop.

**Repro:** none. This is an eval. The T1 `curl` above is the first evidence
to collect.

## Implementation

*(empty: an eval, filled only if promoted — AGENTS §10)*

## Execution

*(empty)*

## Review

*— claude-opus-5-5, 2026-12-08*

**Verdict: worth one cheap experiment, not a build.** No training first.

- What holds: llama.cpp's `/completion` + `n_probs` gives option
  probabilities from one prefill today, which is all a typed decision needs for
  bool/enum (single-token labels) and bucketed numbers. Temperature scaling is
  a few lines of code. Qwen's own audio Jev release shows the 35B-A3B MoE class
  works as a decision backbone.
- What does not hold or is unverified: (a) Jev's calibration recipe is
  unpublished, so "Jev-like" means the interface plus our own calibration,
  not parity. (b) Fine-tuning the 35B-A3B on our 32 GB card is **not
  supported** by the only source found (74 GB bf16 LoRA; QLoRA advised
  against), and nothing is known for Qwen4's architecture. Plan for a frozen
  head or a smaller student, or rent a GPU. (c) Whether grammar masking
  changes reported probs, and per-request thinking control, are undocumented
  in the README. T1 decides both.
- Risk: the tempting use (auto-approving permissions) is exactly where it
  must not decide (§4). Every candidate site is advisory with a fallback, so
  blast stays `contained` until a call site is wired.
- **First experiment: T1** (20 obvious bool questions, `n_probs` on our box,
  thinking OFF; about an hour), then the 200-item set only if T1 passes.

### Sources

Modaic, "Latency doesn't lie" — https://modaic.dev/blog/latency-doesnt-lie ·
OpenRouter, "What is Jev?" — https://openrouter.ai/blog/insights/what-is-jev/ ·
arXiv 2611.11480 — https://arxiv.org/pdf/2611.11480 ·
DICE (interface attacks) — https://arxiv.org/pdf/2610.14404 ·
JevOut — https://arxiv.org/pdf/2609.30243 ·
QwenJev — https://github.com/TheSeriousProgrammer/QwenJev ·
NanoJev — https://github.com/tianyucodings/nanojev ·
LitJev — https://github.com/zhengxuyu/litjev ·
Jev-like — https://github.com/Verbasik/Jev-like ·
Qwen-Audio-Jev (Pandaily) — https://pandaily.com/qwen-audio-jev-decision-head-model-code-weights-release ·
Qwen4-35B-A3B (MarkTechPost) — https://www.marktechpost.com/2026/12/04/alibaba-qwen4-35b-a3b-open-weight-moe-1m-context/ ·
llama.cpp server README — https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md ·
llama.cpp PR #26045 — https://github.com/ggml-org/llama.cpp/pull/26045 ·
Unsloth Qwen3.5 fine-tune — https://unsloth.ai/docs/de/modelle/qwen3.5/fine-tune ·
NVIDIA forum (MoE LoRA) — https://forums.developer.nvidia.com/t/anyone-have-a-solution-for-lora-training-of-recent-moe-models-like-qwen3-5-35b-a3b-or-gemma-4-26b-a4b-and-successfully-running-in-vllm/366223
