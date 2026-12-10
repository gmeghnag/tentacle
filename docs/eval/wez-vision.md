# eval/wez-vision — vision on the fast engine: port PR #1's vision into wez-engine, or wez's perf into qwengine?

> **Status:** review (verdict below)
> **Type:** eval · **Size:** M (the port, if promoted) · **Blast:** contained to the engine (no tentacle code) · **Suited:** strong model; the engine is built and benched on the local GPU server
> **Changelog:** none (no tentacle code)

## Context

*— claude-opus-5-5, 2026-12-10*

The assistant's daily engine is **wez-engine** (github.com/wezter96/wez-engine), a
text-only Qwen4-35B-A3B NVFP4 engine for the RTX 5090. **qwengine**
(github.com/satellitedown/qwengine) PR #1 adds native Qwen4-VL vision. The night bench
of 2026-12-09/10 (harness-compare EXPERIMENTS.md, 2026-12-10 entry) showed PR #1 is a
drop-in with vision (4/4 images, 256K context fits, tool calls OK) but slower than wez:
−12 % code, −30 % prose, −42 % prefill. The owner wants vision on the fast engine
(TODO «Vision on the fast engine»). **Question:** (a) take qwengine + PR #1 and port
wez's perf work into it, or (b) port PR #1's vision into wez?

The orchestrator recommended (b) on 2026-12-10 before reading the code, naming one
unknown that could flip it: whether wez's RoPE path accepts per-token (3D, M-RoPE)
positions. This eval reads both code bases to settle it.

### Evidence (both repos cloned read-only; nothing built or run)

Pinned: wez `cc4de7a` (HEAD, 25 commits, all dated 2026-12-06, none since); qwengine
PR #1 head `96beb1a` on base `8123f93`.

1. **Shared base, no shared history.** wez starts from one squashed commit, «base:
   pickle-engine 8279d33 baseline» (`674cd9b`). By file content it is qwengine's code:
   of the 371 files common to wez's base and PR #1's base, **307 are identical**.
2. **Size of each port.**

   | | files | lines |
   |---|---|---|
   | wez's perf work (`674cd9b..cc4de7a`) — what (a) ports | 42 | +2 135 / −159 |
   | PR #1 total — what (b) ports | 40 | +10 846 / −96 |
   | …of which new, self-contained files (vision kernels, encoder, image processor, test, `stb_image`) | 10 | +10 231 |
   | …of which edits to existing files | 30 | +615 / −96 |
   | Files BOTH sides edit (the merge surface, either direction) | 11 | PR #1 +313 / −56 · wez +268 / −47 |

   The 11 shared files: `engine/engine.cpp`, `engine/session.h`, `kernels/qsa/indexer.cu`,
   `model/{CMakeLists.txt, forward.cpp, forward.h, runtime.cpp, runtime.h, step_graph.cpp,
   step_kernels.h}`, `text/chat_template.cpp`.
3. **The deciding unknown — M-RoPE — is not a blocker.** PR #1 threads a 3D position
   array (`mrope_pos`, interleaved, `mrope_section=[11,11,10]`) into the attention
   kernels for multimodal prefill, and a device scalar `rope_delta` for decode **and the
   speculative verify graphs** («Optional 3D mRoPE (multimodal prefill) and scalar decode
   rope_delta (post-vision decode)»). Kernel edits: `qsa/qk_norm_rope.cu` (+18),
   `qsa/kv_append.cu` (+29), `qsa/qsa_common.cuh` (+13), `qsa/qsa.h` (+11),
   `qsa/indexer.cu` (+56). wez changed **none** of the first four (they port as they
   are) and changed `indexer.cu` (a real merge). wez's perf commits sit elsewhere:
   DFlash/MTP speculation, the FP8 A8 prefill GEMMs, MoE prefill, the INT8 lm_head,
   sampling, `qsa/attention.cu` — none of them apply RoPE except the DFlash draft.
4. **The DFlash draft is not position-corrected by PR #1** (PR #1 touches no `dflash`
   file; qwengine has DFlash too). The draft only PROPOSES tokens and the target model
   verifies them (with `rope_delta`), so after an image the effect is a lower acceptance
   rate — speed, not correctness. Measure it; fix only if it matters.
5. **New risk only (b) has — wez's conversation cache.** wez adds a 16 GiB
   parked-conversation cache (`engine/conversation_cache.{h,cpp}`) that picks a parked
   conversation by the **longest common token prefix** (`best_match` →
   `common_prefix(c.seq, prompt)`, `conversation_cache.cpp:60-69`). Two different images
   produce the same placeholder tokens, so a token-only match can restore the KV of the
   WRONG image — a silent correctness bug. PR #1 solves this for the resident sequence
   only: it records `VisionSpan{offset, count, content_hash}` per image and clips the
   reused prefix at the first image whose FNV-1a hash differs. In wez the same clip must
   also apply to every parked conversation, and each parked entry must keep its vision
   spans **and its `rope_delta`** (decode after a restore uses `seq_pos + rope_delta`;
   restoring the KV without it gives wrong positions — again silent).
6. **Licences:** both Apache-2.0; PR #1 adds `third_party/stb` (public domain / MIT)
   and updates `NOTICE`. Moving code either way is allowed with attribution.

## Implementation

*(empty until promoted — eval)*

## Execution

*(empty until promoted — eval)*

## Review

*— claude-opus-5-5, 2026-12-10*

**Verdict: (b) — port PR #1's vision into wez.** It is the smaller and safer port:

- (b) moves ~615 lines of edits (313 of them in the 11 shared files) plus 10 new files
  copied as they are; (a) moves 2 135 lines of perf work, all in hot kernels, where every
  commit needs its own re-benchmark to prove it kept its gain on the new base.
- The text path of wez (the daily driver) is untouched by (b): with no image, every PR #1
  change is a no-op (`rope_delta = 0`, no vision spans). That is checkable: wez+vision
  with `--no-vision` and with vision but text-only prompts must match today's wez numbers.
- The one blocker named before reading the code (M-RoPE vs wez's kernels) is not one
  (evidence 3).
- (b) carries one extra piece of design work that (a) does not: making the conversation
  cache image-aware (evidence 5). It is small and well-defined, and PR #1's
  `VisionSpan`/hash clip is the pattern to reuse.

**If promoted, the plan must include** (each with a test or a bench line):

1. Copy the 10 new files; apply PR #1's edits to the 19 files wez did not touch; merge
   the 11 shared files by hand.
2. Conversation cache: vision spans + `rope_delta` parked and restored with each
   entry; `best_match` and the restore clip at the first differing image hash. A test:
   two conversations identical except for the image → no cross-reuse; the same image →
   reuse.
3. Gates on the GPU server: (i) text non-regression — the 2026-12-10 bench set on wez
   vs wez+vision (`--no-vision` and vision-on with text-only prompts), within noise;
   (ii) vision — PR #1's 4 images + `tests/test_vision.cu`; (iii) the DFlash acceptance
   rate right after an image, reported (a fix only if it costs a lot).
4. Where the result lives is the owner's call (a fork of wez-engine, upstream PRs to
   wez, or both) — the one open question.

Not done here: no build, no run; numbers above are from `git diff --shortstat` on the
pinned commits.

### Owner decision (2026-12-10)

- **Where it lives: a fork first** — `github.com/gmeghnag/wez-engine` (public, as GitHub
  forks of public repos are), branch `feat/vision`; an upstream PR to wez-engine maybe
  later. The port runs now (phase A: port + build, wez keeps serving); the GPU gates
  (phase B) stop wez and run only in a window the owner approves. Nothing is pushed
  before review.

*— claude-opus-5-5, 2026-12-10 (orchestrator, recording the owner)*
