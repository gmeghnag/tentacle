# feat/desktop-helper-signing — Sign the macOS helpers with Developer ID in CI

> **Status:** review (round 2 fixes in)
> **Branch:** `feat/desktop-helper-signing`
> **Size:** S · **Blast:** cross-module (release pipeline) · **Suited:** strong model + fresh-context Review
> **Changelog:** `changelog.d/desktop-helper-signing.changed.md`

## Context

*— claude-opus-5-5, 2026-12-26*

**Owner decision (26/12, binding):** the macOS helpers ship signed with the
owner's Developer ID so macOS keeps the TCC grants across updates, and the
certificate lives in GitHub secrets. The orchestrator already created a GitHub
environment `release` whose deployment policy allows ONLY tags matching `v*`,
holding `MACOS_DEVID_P12_BASE64` (base64 `.p12`, cert + key),
`MACOS_DEVID_P12_PASSWORD` and `MACOS_DEVID_IDENTITY` (the codesign identity
name). The identity name and the team id are never written in tracked files.

**Problem.** `build.yml` job `macos-helpers` builds both helpers ad hoc. An
ad-hoc signature's designated requirement (DR) is `cdhash H"…"`: TCC checks a new
build against the DR it recorded, so every release loses Screen Recording and
Accessibility (Apple TN3127,
<https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements>:
«Ad hoc signed code … has a DR but it's tied to that specific version of the
code»). With Developer ID the DR is `identifier "dev.tentacle.desktop" and anchor
apple generic and … certificate leaf[subject.OU] = <team>`, which every future
build satisfies. The evidence report (`.tentacle/tmp/desktop-fresh-signing/REPORT.md`,
Q2, gitignored) records three in-place replacements of a Developer ID helper on
the test Mac with the grants kept (also `docs/feat/desktop-whole-pc.md:366`,
`:455`, `:2169`), and that the grant is also tied to the PATH (bundle-less
executable).

**Repro** (2026-12-26, this Mac, on `main` = `bef6c1042`):

```
$ for f in dist/tentacle-desktop dist/tentacle-voice; do codesign -d -r- $f 2>&1 | grep designated; done
# designated => cdhash H"1ac062be92203bae65c47d5aa846f46e23749fc4"
# designated => cdhash H"db7943ba795acdb20ad840a7c87ab838d48a4160"
$ grep -nE "environment:|--signed|MACOS_DEVID" .github/workflows/build.yml
186:  # signed (a Developer ID identity is the follow-up debt: `desktop:build --signed`).
```

Both helpers' DR is a code hash; the workflow has no environment, no secret, no
`--signed`. `scripts/voice-build.ts` has no `--signed` at all.

## Implementation

*— claude-opus-5-5, 2026-12-26*

### Load-bearing assumption

**A job's `environment` may be an expression, so ONE job can name `release` on a
`v*` tag run and no environment otherwise.** Documented: the contexts
availability table lists `jobs.<job_id>.environment` with `github, needs,
strategy, matrix, vars, inputs`
(<https://docs.github.com/en/actions/reference/workflows-and-actions/contexts>,
read 2026-12-26), and the workflow-syntax page says the environment name can be
an expression
(<https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax>).
**NOT documented:** what an expression that evaluates to `''` does. The widely
used pattern `${{ cond && 'name' || '' }}` runs the job with no environment; I
rely on it and state it as the one unverified point (below). Why not the
documented alternatives:
- `environment: release` always → a `workflow_dispatch` on a branch is refused by
  the `v*`-only policy (the policy «is matched against the `GITHUB_REF` of the
  workflow run»,
  <https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments>)
  — breaks the required branch-dispatch path.
- two jobs (signed on tag, ad-hoc otherwise) → two macos-26 jobs, `release.needs`
  on a job that is skipped on every non-tag run, and the build steps duplicated.
If the `''` form ever misbehaved, the failure is loud and on the NON-tag path
only (the job fails, nothing leaks); the tag path names `release` exactly. A
nonexistent name would be auto-created («Running a workflow that references an
environment that does not exist will create an environment with the referenced
name»,
<https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments>),
so the name is pinned exactly by a test.

### Preconditions

- `scripts/desktop-build.ts:62-63,77-78,107-119` — `--signed <identity>` already
  signs the picture program (`dev.tentacle.desktop.shot`) and the helper with
  `--options runtime --timestamp`, and refuses a non-Developer-ID identity.
- The media sidecar is skipped when `CI` is set (`scripts/desktop-sidecar.ts:33`)
  and is not uploaded by `build.yml`: nothing to sign in CI. Locally `--signed`
  signs it with the same identity (`desktop-sidecar.ts:83-90`).
- `scripts/voice-build.ts` signs ad hoc only; the voice helper captures the mic
  with `AVAudioEngine` (`native/voice-mac/Sources/TentacleVoice/Capture.swift:67,157`).
  Under the hardened runtime the mic is off unless the
  `com.apple.security.device.audio-input` entitlement is signed in.
- The desktop helper already runs fine under the hardened runtime with a
  Developer ID signature (REPORT Q2, test Mac: `flags=0x10000(runtime)`, probe
  `ok`): it needs no entitlement.

### Design

`macos-helpers` (`.github/workflows/build.yml`):
1. `environment: ${{ startsWith(github.ref, 'refs/tags/v') && 'release' || '' }}`
   (same tag predicate the file already uses for `TENTACLE_RELEASE`).
2. **Import** step, `if:` tag: secrets only in step `env`; refuses empty secrets;
   decodes the p12 to `RUNNER_TEMP`; creates a keychain with a random,
   `add-mask`ed password, unlocks it, imports with `-P "${P12_PASSWORD}"
   -T /usr/bin/codesign`, deletes the p12, sets the partition list, prepends the
   keychain to the user search list, and checks the identity is present
   (`grep -q`, nothing printed).
3. Both build steps: `TAG_RUN` + `SIGN_IDENTITY` in env; on a tag
   `--universal --signed "${SIGN_IDENTITY}"`, else a `::notice::` saying the
   build is ad hoc.
4. **Verify** step, `if:` tag, both assets, both slices: `codesign -d -r-` must
   contain no `cdhash`, an `identifier "`, `anchor apple generic`,
   `certificate leaf`; `codesign -dv` must show the `runtime` flag and a
   `Timestamp=`. The requirement names the team, so it is checked, never printed.
5. **Cleanup**, the LAST step, `if: always()`: deletes the p12 and the keychain
   (by its fixed path, so a half-done import is cleaned too).

`scripts/voice-build.ts --signed <identity>`: Developer ID, identifier
`dev.tentacle.voice`, `--options runtime --timestamp --entitlements
native/voice-mac/TentacleVoice.entitlements` (audio-input), and the same
Developer-ID refusal as desktop-build. The ad-hoc default is unchanged.

### Files

`native/voice-mac/TentacleVoice.entitlements` (new) · `scripts/voice-build.ts` ·
`.github/workflows/build.yml` · `scripts/test/ci-workflow.test.ts` ·
`docs/guide/configuration.md` · `changelog.d/desktop-helper-signing.changed.md`.

### Failure modes

- **Tag run, secrets missing/empty** (environment misnamed, secret deleted) →
  import step fails loudly; no ad-hoc asset can be released (`release` needs the job).
- **p12 password wrong / identity name not in the p12** → `security import` or
  the identity check fails the job.
- **Signing silently ad hoc / wrong cert** → `desktop-build`/`voice-build` refuse
  a non-Developer-ID; the Verify step refuses a cdhash DR or a missing anchor.
- **Timestamp server down** → `codesign --timestamp` fails, job fails (rerun).
- **Any failure mid-job** → cleanup still runs (`always()`); runners are
  ephemeral anyway.
- **Branch dispatch** → no environment, empty secrets, import/verify skipped, ad
  hoc with a notice: as today.
- **Secret exposure** → secrets never interpolated into a script (only env);
  GitHub masks them; the generated keychain password is masked. Residual: `-P`
  puts the p12 password on the `security` argv for the instant of the import, on
  a single-tenant ephemeral runner.
- **Voice under hardened runtime** → mic needs the entitlement (added).
- **User upgrade** → ad hoc → Developer ID is a new DR: grants asked once more
  (documented in the guide + changelog). Moving the helper to another path still
  loses them.

### Tests

`scripts/test/ci-workflow.test.ts`, new describe (red first, then mutation):
environment exactly the tag expression and on no other job; secrets only in
`macos-helpers` step env, never in a `run`, only the three names; no `set -x`, no
echo of a secret variable, keychain password masked; keychain created/unlocked/
in the search list on a tag, cleanup `always()` and last, after both builds; both
builds `--signed "${SIGN_IDENTITY}"` on a tag with an ad-hoc notice otherwise;
the Verify step gated on the tag, both assets, every DR/runtime/timestamp check,
after the build. No core journey: a single-principal CI change (AGENTS §8 N/A).

## Execution

*— claude-opus-5-5, 2026-12-26*

1. Repro (Context) on `main`: both DRs `cdhash`, no signing in `build.yml`.
2. Tests written first: **6 fail / 25 pass** on the unchanged workflow (each new
   test red on its assertion; the import error seen first was only a missing
   `bun install` in the fresh worktree).
3. `build.yml` `macos-helpers` rewritten per Design (the stray desktop comment
   block in the middle of the steps moved onto the desktop build step). 31/31.
4. `voice-build.ts --signed` + `TentacleVoice.entitlements`. **Drift:** a first
   entitlements file with an XML comment was rejected by `codesign`
   (`AMFIUnserializeXML: syntax error near line 5`) — the plist now carries no
   comment (the explanation lives in `voice-build.ts`). Local check (no
   Developer ID here, so ad hoc with the same flags): entitlement embedded
   (`[Key] com.apple.security.device.audio-input`), `flags=0x10002(adhoc,runtime)`,
   `Identifier=dev.tentacle.voice`, `--version` runs; `bun scripts/voice-build.ts
   --signed -` exits 1 with the Developer-ID refusal.
5. The Verify step's script, extracted from the YAML and run locally:
   - on a Developer ID, hardened, timestamped universal binary on this Mac (a
     third-party app, both slices) → passes (`exit 0`);
   - on an ad-hoc copy → `the designated requirement is a code hash (ad-hoc)`,
     `exit 1`.
   **Drift:** that run showed two checks too strict — an explicit DR starts with
   `(identifier …`, and the flags may be `(kill,…,runtime)` — so the checks are
   now «contains `identifier "`» and a `flags=0x…(…runtime` grep.
6. Mutation (each on a copy of `build.yml`, restored after): environment always
   `release`; a secret in a `run`; `echo "${P12_PASSWORD}"`; no add-mask;
   cleanup `success()`; desktop built without `--signed`; no cdhash refusal;
   voice dropped from the Verify loop; `set -euxo` → **each 1 fail**.
7. `docs/guide/configuration.md` desktop paragraph and the changelog fragment.
   **Drift:** the fragment names only Screen Recording and Accessibility: the
   voice helper does not disclaim responsibility (no `disclaim` in
   `native/voice-mac` or `voice-spawn`), so its mic grant is attributed to the
   terminal app, and signing it changes little for TCC today. It is signed anyway
   (owner's instruction; it also keeps the notarization path open).
8. Gate (2026-12-26): `bun run check` exit 0 — typecheck clean, Biome «Checked 4057 files … No fixes applied», tests **30741 pass · 29 skip · 0 fail** (the skips are the opt-in live/slow/helper tests; this task adds none).

**Unverified until the first `v*` tag run** (I cannot run CI or read secrets):
the import (p12 format, password, partition list), the `''` environment on a
branch dispatch, the real Developer ID DR of both assets. **How the orchestrator
verifies:**
- branch: `gh workflow run build --ref <branch>` → `macos-helpers` green, the
  two `::notice::` ad-hoc lines, no environment/deployment shown on the run;
- tag: the run's `Verify the Developer ID signatures` step prints one line per
  asset; then `gh release download vX.Y.Z -p 'tentacle-*-darwin'` and, for each,
  `codesign -d -r- <file>` → `identifier "dev.tentacle.desktop"` /
  `"dev.tentacle.voice"` + `anchor apple generic` + `certificate leaf`, no
  `cdhash`; `codesign -dv` → `runtime`, `Timestamp=`, `Authority=Developer ID
  Application`;
- live: install that release over a granted helper in the same path → the next
  release keeps the grants (`tentacle desktop status`).

## Review

*— claude-opus-5-5 (fresh context; SAME model as the executor: shared blind spots possible), 2026-12-26*

**VERDICT: APPROVE** (findings 1–6 non-blocking).

**Gate:** `bun run check` exit 0 — typecheck clean, Biome «Checked 4057 files … No fixes
applied», **30741 pass · 29 skip · 0 fail** (30770 tests, 2163 files). Red-first
re-checked: the new describe on `main`'s `build.yml` → 25 pass / 6 fail.

**What holds:**
- No non-tag path reaches `release`: `build.yml` has no `pull_request*` trigger; a
  push to main skips `macos-helpers`; a branch dispatch has `github.ref` =
  `refs/heads/…`, so `environment` is `''` and the secrets are empty; and even a
  wrong environment expression would be refused by the `v*`-only policy (matched
  against `GITHUB_REF`).
- No step prints the p12, its password or the identity: secrets are only in step
  `env` (never interpolated into `run`), the keychain password is `add-mask`ed,
  `find-identity` is grepped `-q`, the partition-list output goes to `/dev/null`,
  and the Verify step checks the DR and the `-dv` output without printing them.
- Keychain cleanup is the last step with `if: always()` (it also runs on cancel), by
  fixed path, and it removes the p12 too.
- A tag run cannot ship ad hoc: `--signed` is unconditional when `TAG_RUN` is true,
  both build scripts refuse a non-Developer-ID signature, the Verify step refuses a
  `cdhash` DR on both slices of both assets, and `release` needs the job.
- The picture program is signed with the same identity (`desktop-build.ts:73`) and
  carried inside the helper, and the sidecar is not built under CI. A non-tag run
  builds ad hoc, with a notice.
- All four GitHub doc facts were re-read on 2026-12-26 and are cited correctly
  (contexts table: `jobs.<job_id>.environment` = `github, needs, strategy, matrix,
  vars, inputs`; «The value of `name` can be an expression»; «matched against the
  `GITHUB_REF`»; «… will create an environment with the referenced name»). The `''`
  case is indeed undocumented, as the doc says.
- No identity name, team id or personal detail appears in the diff (grep). The
  changelog and guide text match the code.

**Mutations (mine, each reverted; `build.yml` byte-identical, verified with `cmp`):**
voice built without `--signed` → 1 fail ✓; cleanup `success()` → 1 fail ✓; Verify
loop only `arm64` → **0 fail**; `printf "%s\n" "$SIGN_IDENTITY"` → **0 fail**; desktop
`TAG_RUN` compared to `"never"` (signed branch dead) → **0 fail**; hardened-runtime
grep replaced by `true` → **0 fail**.

**Findings:**
1. `scripts/test/ci-workflow.test.ts` (the Verify test): the `"runtime"` piece is
   vacuous, because it also matches the error text «no hardened runtime». Pin the
   grep itself, and both slices (`arm64 x86_64`).
2. The same file (build test): it pins substrings, not that the signed branch is the
   one taken on a tag. A dead `if` passes. A real tag run would still fail loud in
   Verify, so this is test strength only.
3. The echo-detector regex misses `printf "%s\n"` (double quotes) and other forms.
   GitHub masks the secret anyway, so this is a nit.
4. Operational residual (not code): the policy checks only the ref NAME. Anyone
   with write access who can push a `v*` tag (pointing at any commit, with any
   `build.yml`) gets the secrets. Recommend a tag ruleset that restricts creating
   `v*`, and optionally a required reviewer on `release`.
5. Verify does not check `Authority=Developer ID Application`, the exact
   identifier, or the embedded picture program. This is covered by construction in
   `desktop-build.ts`/`voice-build.ts`. Nit.
6. The voice artifact is uploaded before Verify. This is harmless, since `release`
   needs the job. Pre-existing: `desktop-build.ts` prints the identity in its refusal
   message (GitHub masks it).

**Attacks tried:** a branch dispatch / PR reaching the secrets (none possible); a
leak through the outputs of `security`/`codesign` (none found); a half-done import
leaving a keychain (cleaned); a silent ad-hoc fallback on a tag (caught by Verify);
identifying strings in tracked files (none).

**Unverified:** the import and the `''` environment are verified only by the first
branch dispatch and the first `v*` run (Execution lists how). The voice helper's
hardened-runtime microphone path is verified only on a signed build on a real Mac.

**Executor:** honest. It recorded its drifts (entitlements comment, Verify
over-strictness) and named its unverified points. Its mutation list was real, but it
missed the gaps in 1–3.

**Executor's notes/debt:**
- **Notarization out of scope**: it needs the App Store Connect API key in CI;
  `curl | sh` adds no quarantine, so Gatekeeper never checks; a browser download
  would fail Gatekeeper until notarized (a bare Mach-O cannot be stapled; the
  ticket is checked online). Hardened runtime + timestamp are already in place
  for it.
- `install.sh:122-127` still keeps a same-version helper (the ad-hoc-era rule);
  harmless with a stable DR, can be simplified later.
- The voice helper's mic grant belongs to the terminal (no disclaim): a stable
  signature only matters for it if voice ever disclaims.
- `security import -P` exposes the p12 password on argv for an instant on the
  ephemeral runner.
- **Review finding 4 (the orchestrator's, GitHub settings — not code):** the
  `release` policy matches only the ref NAME, so anyone with write access who can
  push a `v*` tag (on any commit, with any `build.yml`) receives the secrets.
  Close it with a tag ruleset restricting who may create `v*` tags, and optionally
  a required reviewer on the `release` environment.

## Execution — round 2

*— claude-opus-5-5, 2026-12-26*

Review findings 1, 2, 3, 5 closed; 4 recorded in Notes/debt (GitHub settings).

1. **Job simulator** (`scripts/test/support/macos-helpers-sim.ts`, new): runs the
   REAL `run` scripts of `macos-helpers` in order under `bash --noprofile --norc
   -eo pipefail`, with fake `bun` / `codesign` / `security` / `lipo` / `openssl` /
   `base64` on PATH that log every call. It evaluates the job's `environment`, each
   step's `if` and `env` for a given `github.ref` (secrets only when the
   environment is `release`; `always()` after a failure) and throws on an
   expression it does not know. The fake `codesign` prints `Authority=` lines only
   for `-dvv`, as the real one does, and has modes `cdhash`, `wrong-identifier`,
   `no-runtime`, `no-authority`, `no-timestamp`.
2. **Tests** (`scripts/test/ci-workflow.test.ts`), three new:
   - tag ref → `bun` called with `--signed <identity sentinel>` for both helpers;
     `-r-` and `-dvv` with `-a arm64` and `-a x86_64` on both assets; no notice;
     no secret sentinel anywhere in the output; keychain imported, then deleted last
     (findings 1, 2, 3);
   - branch ref → no `--signed`, no `security`, no Verify, two ad-hoc notices;
   - each signer mode → the job fails AT Verify with its message, and the keychain
     is still deleted (findings 1, 5).
   The echo detector also became line-based: any line naming a secret variable
   next to `echo|printf|cat|tee|print|logger|>>|::notice::…` fails, except the one
   p12 decode (finding 3).
3. **Red first** on the round-1 `build.yml`: 32 pass / **2 fail** (the tag test:
   no `-dvv`; the Verify test: `wrong-identifier` passed).
4. **Verify step** (`build.yml`): the exact identifier per asset
   (`dev.tentacle.voice` / `dev.tentacle.desktop`); `codesign -dvv` (fails the
   step if it fails) and `^Authority=Developer ID Application: ` (finding 5). The
   greps read here-strings instead of `echo … | grep -q` (a `pipefail` SIGPIPE
   risk), and so does the import's `find-identity` check. Checked with the real
   `codesign` on a Developer ID, hardened, universal third-party binary (expected
   identifier substituted): passes.
5. **Mutations** (each on a copy, `build.yml` restored, `cmp` identical), each red:
   Verify only `arm64` → 1 fail; `printf "%s\n" "$SIGN_IDENTITY"` in the desktop
   build → 2; `printf "%s\n" "$P12_PASSWORD" >&2` in the import → 2; desktop
   `TAG_RUN` = `"never"` → 1; voice `TAG_RUN` inverted → 2; runtime grep → `true`
   → 1; Authority grep → `true` → 1; timestamp check dropped → 2.
6. Gate: `bun run check` exit 0 — Biome «Checked 4058 files … No fixes applied»,
   **30744 pass · 29 skip · 0 fail**.

Still unverified until the first `v*` run: unchanged (Execution above).


## Review round 2

*— claude-opus-5-5 (fresh context of round 1; SAME model as the executor), 2026-12-26*

**VERDICT: REQUEST-CHANGES** (only finding R2-1; everything else closed).

**Mutations from round 1, re-run on `dccd54336`** (each reverted; `build.yml`
byte-identical, verified with `cmp`; clean tree): Verify only `arm64` → 1 fail ✓;
`printf "%s\n" "$SIGN_IDENTITY"` in the import → 2 fail ✓; desktop `TAG_RUN` =
`"never"` → 1 fail ✓; hardened-runtime grep → `true` → 1 fail ✓. Findings 1, 2, 3 and
5 are closed. Finding 4 is recorded as GitHub-settings debt, which is acceptable.
The Verify step now checks the exact identifier per asset and
`Authority=Developer ID Application:`, and uses here-strings instead of
`echo | grep -q`, which removes the SIGPIPE risk. The simulator's secrets are
sentinels. No identity name, team id or personal detail is in the diff (grep).

**Gate: RED.** `bun run check` exit 1: Biome clean (4058 files), **30743 pass ·
29 skip · 1 fail**. A second `bun run test` failed the same way (2/2).

**Findings:**
- **R2-1 (blocking)** `scripts/test/ci-workflow.test.ts` («Verify fails a tag run on each
  missing property…»): it fails in the parallel gate at the default **5000 ms**
  timeout (`[5004.62ms]`, «killed 1 dangling process»). Bun kills the in-flight
  `bash` step, so the simulator reports `failedStep: "Check voice slices, signature
  and smoke"` for `no-timestamp` instead of Verify. Alone, the file passes 3/3 but
  takes ~6 s for 34 tests: the five full-job simulations (each step a `bash` spawn
  with fake tools) sit right at the limit. Fix: give the simulator tests an explicit
  timeout sized for the parallel gate (e.g. `test(…, fn, 30_000)`), and/or simulate
  only the steps from Import onward for the five signer modes. Then show the gate
  green twice.

**Attacks tried:** the four round-1 mutations (all red now); secret sentinels leaking
into the output (the test checks the whole log); a branch ref getting secrets or
running `security`/Verify (the simulator shows neither); a gate run under load
(fails, R2-1).

**Executor:** fixed exactly the findings, with red-first evidence and its own wider
mutation set. It reported the gate green, which did not reproduce here under
parallel load.

## Execution — round 3

*— claude-opus-5-5, 2026-12-26*

R2-1 (the simulator test timing out at 5 s under the parallel gate) closed by
making the simulation cheaper first, then giving it a measured timeout.

1. **Cheaper:** `simulateMacosHelpers(job, ref, { signer, steps, seeded })`
   (`scripts/test/support/macos-helpers-sim.ts`). `steps` picks the steps to run;
   `seeded` lays down what the skipped earlier steps leave (the two assets in
   `dist/`, the temporary keychain in `RUNNER_TEMP`). The five signer-mode cases
   now run only `Verify …` + `Delete the signing keychain` (2 `bash` spawns each
   instead of the whole job, 7). The full job still runs twice: the tag test and
   the branch test, where the whole path is the point.
2. **Measured** (`.tentacle/tmp/desktop-helper-signing/time.ts`, one
   `performance.now()` per simulation):
   - idle: full tag 1177 ms, full branch 573 ms, the five Verify cases 1112 ms
     together (they used to be five full runs, ~5 s);
   - in a loop for the whole of a parallel `bun run test`, which I deliberately
     overloaded with that loop (47 rounds): full tag avg 1677 / **max 3403 ms**,
     branch avg 743 / max 1510 ms, five Verify cases avg 1281 / **max 2136 ms**.
     That overload also made 5 UNRELATED tests time out (TUI fuzz, worktree-gate
     hooks, the denylist scan, …); `ci-workflow.test.ts` passed in it.
3. **Timeout:** the three simulator tests take `SIM_TIMEOUT_MS = 20_000`, ~6× the
   worst measured (3.4 s), justified in a comment that points here. No sleep
   anywhere: each simulation is synchronous spawns that run to completion.
4. **Non-vacuity re-checked** on the slimmer Verify test (each mutation on a copy,
   `cmp`-restored): Verify only `arm64` → 1 fail; `printf "%s\n" "$SIGN_IDENTITY"`
   in the import → 2; desktop `TAG_RUN` = `"never"` → 1; runtime grep → `true` →
   1; Authority grep → `true` → 1; cleanup `success()` → 4.
5. **Gate twice** (no extra load): `bun run check` exit 0 both times — Biome
   «Checked 4058 files … No fixes applied», **30744 pass · 29 skip · 0 fail**, ×2.

## Review round 3

*— claude-opus-5-5 (fresh context of round 1; SAME model as the executor), 2026-12-26*

**VERDICT: APPROVE.**

- **R2-1 closed.** The five signer-mode cases now simulate only the Verify and cleanup
  steps, on top of a seeded `dist/` and keychain. The full job still runs for the
  tag ref and the branch ref. The three simulator tests take `SIM_TIMEOUT_MS = 20_000`,
  justified by measurement in the code comment.
- **Gate under the parallel runner, twice:** `bun run check` exit 0 both times:
  Biome clean (4058 files), **30744 pass · 29 skip · 0 fail** ×2. The two round-2
  runs had failed here on the 5 s timeout.
- **Mutations re-run on `09c5f7a09`** (each reverted; `build.yml` byte-identical,
  verified with `cmp`; clean tree): Verify only `arm64` → 1 fail; `printf "%s\n"
  "$SIGN_IDENTITY"` in the import → 2; desktop `TAG_RUN` = `"never"` → 1;
  hardened-runtime grep → `true` → 1; cleanup `success()` → 4. All red.
- **Seeding** does not weaken the Verify cases: each still asserts that the job fails
  AT Verify with its message, and that the keychain is deleted afterwards.
- No identity name, team id or personal detail is in the diff (grep).

**Still open (not this branch):** finding 4 (a tag ruleset for `v*`), and the live
checks that need the first branch dispatch and the first `v*` tag run (Execution).
