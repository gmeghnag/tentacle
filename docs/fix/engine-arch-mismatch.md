# fix/engine-arch-mismatch — Refuse to inject an emulated-architecture binary

> **Status:** context (Implementation APPROVED by the orchestrator with option (c))
> **Branch:** `fix/engine-arch-mismatch`
> **Size:** S · **Blast:** cross-module · **Suited:** executor after the owner answers · standard Review
> **Changelog:** `changelog.d/engine-arch-mismatch.fixed.md`

## Context

*— claude-sonnet-5-5, 2026-12-19*

TODO «fix: engine architecture mismatch» (found live 2026-11-04): an amd64 image
on arm64 podman runs the x64 binary under qemu and Bun dies with
MemoryExhaustion. Wanted: native platform when pulling/creating, and a refusal
with a remedy BEFORE the binary is copied.

**It still happens in today's code.** The injected target comes from `uname -m`
inside the container (`packages/cli/src/pod-binary.ts:42`), which an emulator
answers with the image's arch. The engine's arch is asked only when that probe
gave nothing (`pod-binary.ts:176-184`), so a mismatch is never seen.

**Repro** (code level, `.tentacle/tmp/engine-arch-mismatch/repro.ts`, run
2026-12-19):

```ts
const root = "<repo>/packages/cli/src";
const { injectAgentBinary, classifyImage, parseProbe, withEngineArch } = await import(
  `${root}/pod-binary.ts`
);
const commands: string[] = [];
const host = {
  engineArch: async () => "arm64" as const,
  runExec: async (t: { command: string[] }) => {
    commands.push(t.command.join(" "));
    return { exitCode: 0, stdout: "0.0.0\n", stderr: "" };
  },
};
const image = parseProbe("tentacle-probe\nx86_64\nglibc /lib64/ld-linux-x86-64.so.2\n");
await injectAgentBinary({
  host,
  name: "c",
  noun: "container",
  probe: () => withEngineArch(host, classifyImage(image)),
  resolveBinary: async (target: string) => {
    console.log("engine=arm64 image=x86_64 → resolves", target);
    return new Uint8Array(4);
  },
  log: () => {},
});
console.log(commands.join("\n"));
```

```
engine=arm64 image=x86_64 → resolves bun-linux-x64
sh -c mkdir -p /usr/local/bin && head -c 4 > /usr/local/bin/tentacle.new && chmod 755 /usr/local/bin/tentacle.new && mv -f /usr/local/bin/tentacle.new /usr/local/bin/tentacle
/usr/local/bin/tentacle --version
```

**Not verified:** no live engine run (engine commands were not permitted to the
planner). The crash itself rests on the 2026-11-04 observation, which was under
qemu. Whether the x64 binary works under Rosetta (Docker Desktop, podman with
Rosetta) is unknown, and it decides the owner question below.

## Implementation

*— claude-sonnet-5-5, 2026-12-19* — APPROVED with option (c), see the measurement

### Measured, and what it decides (orchestrator, 2026-12-19)

Release 0.15.1 `linux-x64` in an amd64 container on an arm64 Mac (podman 5.6, two throwaway VMs; `uname -m` answered `x86_64` in both, while the engine said `arm64`):

| Emulator | `--version` | `--help` | one-shot | `serve --stdio` |
|---|---|---|---|---|
| qemu-user | **abort, rc 134** (`MemoryExhaustion`), 4 s | abort | abort | abort |
| Rosetta | ok, 2 s | ok | ok (reaches the model call) | ok |

So a refusal would take a WORKING setup away from Rosetta users, and the crash always shows already at `--version`, which the injection runs. **Decision: option (c).** Never refuse; no new variable. Copy as today; when the copied binary's `--version` check FAILS and the engine's arch differs from the probe's, the error says why and what to do. Where the text below speaks of a refusal before the copy, read this instead: the check is made only on the failure path, so a healthy run makes no new engine call and prints nothing new.

Message: `container X: this image is linux/amd64 and the engine is linux/arm64: tentacle crashed under emulation. Use the arm64 variant (docker|podman pull --platform linux/arm64 <image>), or turn on Rosetta in the engine, then run again.` The Rosetta clause only on a Mac host with an amd64 image.

Neighbours to PIN with tests (green before and after): `--version` ok on a mismatch injects and runs as today, with no notice; `--version` failing with the SAME arch keeps today's error unchanged; engine arch null, rejecting or absent (k8s) keeps today's error; attach: what today's failure path does to a resident daemon and to a previous binary does not change. Check whether `--version` failing leaves the crashed binary in the container as today, and say it.

### Orchestrator decisions

Picked under the owner's delegation; they hold for (a) and (b).

- **No change to pull/create.** A missing image is pulled with no platform
  (`packages/docker/src/client.ts:244-249`), which by the engine's default is
  its native one, or the only one there is (engine behaviour, not verified
  live). Forcing `platform=` would break amd64-only images. A cached image of
  the other arch is used as it is (`packages/cli/src/engine-docker.ts:234-246`):
  re-pulling would move the user's local tag, possibly over a chosen variant or
  a local build. The message gives the command instead.
- **No new `--platform` flag.** None exists today.
- **k8s unchanged.** The k8s host has no `engineArch`, so nothing is compared.
  Reading node arch needs node RBAC.
- **Unknown engine arch never refuses.**

### Load-bearing assumption

`GET /info` reports the engine's real arch while the in-container `uname -m`
reports the emulated one. First half: `engine-docker.ts:414-418` and
`pod-binary.ts:132-141`. Second half: standard qemu-user and Rosetta behaviour,
**not proven here**. The executor records `docker|podman info` arch and
`uname -m` in an amd64 container on the arm64 Mac before editing. If they agree,
STOP.

### Preconditions

- Every copy goes through `injectAgentBinary`: `run` at
  `packages/cli/src/engine-runtime.ts:857`, `attach` at `:1295`.
- It probes before resolving any bytes (`pod-binary.ts:291-298`), so a throw
  there copies nothing and, on `attach`, never reaches `beforeCommit` (the
  resident is not stopped).
- Both reuse paths skip it (`engine-runtime.ts:838`, `:1254`).

### Design

In `injectAgentBinary`, after the unsupported-image check: if `probe.status` is
`ok`, `host.engineArch?.()` answers non-null (a rejection counts as null) and it
differs from `probe.arch`, throw before `resolveBinary`. Under (a), skip when
the laptop env has `TENTACLE_ALLOW_EMULATION=1`, passed in as a dep (pure, no
global read in the check).

Message (under (b), drop the last clause):

> `container X: this image is linux/amd64 but the engine is linux/arm64: tentacle would run emulated and can crash. Pull the arm64 variant (docker|podman pull --platform linux/arm64 <image>) or use an arm64 image, then run again; TENTACLE_ALLOW_EMULATION=1 tries anyway.`

Arch words and `docker|podman` follow the actual engine; `host.kind` is added to
the dep's `Pick`.

### Files

1. `packages/cli/src/pod-binary.ts`: `PodBinaryDeps.host` also picks
   `engineArch` and `kind`; the check and message; the optional allow dep.
2. `packages/cli/src/engine-runtime.ts`: pass the env value at `:857` and
   `:1295` (only under (a)).
3. `packages/cli/test/pod-binary.test.ts`, `engine-docker.test.ts`.
4. `changelog.d/engine-arch-mismatch.fixed.md`; under (a) also the docs of the
   variable where the other `TENTACLE_*` user variables are listed.

### Failure modes

- `/info` fails or has no `Architecture`: proceed as today.
- Probe `unknown`/`probe-failed`: arch already comes from the engine, so there
  is no mismatch to see; proceed.
- Image already ships a matching tentacle: reused, no refusal, even if emulated.
  Left as is (works today or fails on its own); debt.
- Refused `run` without `--rm`: the container stays, like the musl refusal
  today. The user removes it (`tentacle rm <name>`) before running again with
  the same name. The executor checks the printed lines say so.
- Refused `attach`: the container and any resident daemon are untouched.

### Tests

Red first, with the existing fakes in `pod-binary.test.ts` and
`engine-docker.test.ts`.

- Engine arm64, probe x86_64: rejects naming both arches and the pull command;
  `resolveBinary` not called, no exec that writes. Same for x64 engine with an
  aarch64 probe. Mutation: drop the check.
- Must NOT change (green before and after): matching arches inject; engine arch
  null, rejecting or absent (k8s) injects from the probe; unknown probe still
  takes the engine arch; a reused image binary on a mismatch is not refused;
  `attach` to a matching container injects as today; a missing image is pulled
  with no platform and retried once.
- Under (a): the variable set injects the x64 target as today.
- `engine-docker.test.ts:866` pins the call list: the new `info` call changes
  it; update only that entry.

Journey test: none, one client.

## Execution

*— Ergo, 2026-12-19*

**Load-bearing check.** Could not be re-run live in this worktree: the Docker
daemon is not running, and podman 5.6 is installed with no initialized machine
(`podman machine start` → `VM does not exist`). `docker info` / `podman info`
therefore gave no engine arch. The check is not contradicted: the
orchestrator's 2026-12-19 measurement recorded above (same arm64 Mac class)
found `GET /info` = `arm64` while `uname -m` in an amd64 container answered
`x86_64` under both qemu-user and Rosetta. That recorded measurement is the
evidence this implementation rests on; a fresh live run remains unverified here.

**As built (option (c), in dependency order).**

1. `packages/cli/src/pod-binary.ts`
   - `PodBinaryDeps.host` now picks `engineArch` and `kind`; new optional
     `hostIsMac` dep (the Rosetta clause needs the laptop platform, so it is
     injected, not read from a global in the check).
   - `emulationRemedy(...)`: on the `--version` FAILURE path only, if the probe
     was positive (`status === "ok"`), `host.engineArch()` is non-null (a
     rejection counts as null), differs from `probe.arch`, and the engine is
     docker/podman, it returns the approved message. The copy and the healthy
     path are untouched: a healthy run makes no `engineArch` call and prints
     nothing new. No `TENTACLE_ALLOW_EMULATION`, no pull/create change, no new
     flag, no protocol/schema change.
   - The failure path throws `container X: this image is linux/amd64 and the
     engine is linux/arm64: tentacle crashed under emulation. Use the arm64
     variant (docker|podman pull --platform linux/arm64 <image>)[, or turn on
     Rosetta in the engine], then run again.` `<image>` is the placeholder of
     the approved message (attach has no image reference); `docker|podman` and
     the arch words follow the engine/probe.
2. `packages/cli/src/engine-runtime.ts`: both injection call sites (`run` and
   `attach`) pass `hostIsMac: process.platform === "darwin"`.
3. Tests in `packages/cli/test/pod-binary.test.ts` and
   `packages/cli/test/engine-docker.test.ts` (below).
4. `changelog.d/engine-arch-mismatch.fixed.md`.

**Repro after the fix** (`.tentacle/tmp/engine-arch-mismatch/repro-after.ts`,
output):

```
engine=arm64 image=x86_64 -> resolves bun-linux-x64
error: container c: this image is linux/amd64 and the engine is linux/arm64: tentacle crashed under emulation. Use the arm64 variant (podman pull --platform linux/arm64 <image>), or turn on Rosetta in the engine, then run again.
engineArch calls: 1
sh -c mkdir -p /usr/local/bin && head -c 4 > /usr/local/bin/tentacle.new && chmod 755 /usr/local/bin/tentacle.new && mv -f /usr/local/bin/tentacle.new /usr/local/bin/tentacle
/usr/local/bin/tentacle --version
healthy: tentacle 1.2.3 engineArch calls: 0
```

**Failure modes checked (tests).**

- engine arch null, rejecting, or absent (k8s): today's `--version` error, no
  emulation claim;
- probe `unknown`/`probe-failed`: no mismatch claim (its arch came from the
  engine);
- same arch: today's error unchanged;
- healthy `--version` on a mismatched image: injects and runs as today, and
  `engineArch` is never called;
- attach: the new message, but no start/remove/exit-net and no change to the
  resident/replace path;
- a kept `run` failure still gets the existing `stillUp` tag (existing
  `engine-runtime` tests), so the printed failure says the container stays and
  how to remove it;
- the crashed binary is left where the install renamed it, exactly as today:
  `run` removes the container unless kept, while a kept run and `attach` leave
  it (in `attach` a failed replace may fall back to a previous binary at
  another path, as before).

**Mutation checks (each reverted; final file diffed against the pre-mutation
copy, identical).**

- drop the remedy (`if (false && emulation !== null)`): pod-binary 3 fail, 
  engine-docker 2 fail (the new message assertions) → restored;
- drop the `probe.status === "ok"` guard: the inconclusive-probe test fails
  (it claims emulation) → restored;
- call `engineArch` on the healthy path: the "never asks the engine arch"
  test fails (`0` → `1`) → restored.

**Verification (narrow, per the owner's budget).** `bun test
packages/cli/test/pod-binary.test.ts packages/cli/test/engine-docker.test.ts
packages/cli/test/engine-runtime.test.ts` → 213 pass, 0 fail. `bunx biome check`
on the four changed files → clean. Full `bun run check` is the orchestrator's
gate.

### Fix round 1

*— ergo, 2026-12-19*

- **MEDIUM fixed:** `packages/cli/src/pod-binary.ts:433` now appends
  `(exit N): <detail>` to the emulation remedy instead of throwing the remedy
  in place of the real `--version` failure. `detail` keeps stderr, the k8s /
  engine `status`, or the fallback text; the remedy still explains the arch
  mismatch.
- **Regression pins:** `pod-binary.test.ts` exact-message assertions now require
  `(exit 1): MemoryExhaustion` / `(exit 1): Exec format error`, plus a new
  status-only case proving the engine status survives (stderr empty).
  `engine-docker.test.ts` run and attach require `(exit 134):
  MemoryExhaustion` (exact on run, `toContain` on attach).
- **Red before green:** with the tests changed and the buggy production line
  still in place, `bun test packages/cli/test/pod-binary.test.ts
  packages/cli/test/engine-docker.test.ts` → **94 pass, 5 fail** (3 pod-binary,
  run, attach), each missing `(exit N): <detail>`. After the one-line fix →
  **99 pass, 0 fail**, 306 expects.
- **Mutation check:** temporarily reverting the throw to
  `` `${prefix} ${emulation}` `` → **94 pass, 5 fail**, same 5 assertions;
  restoring the append → **99 pass, 0 fail**. No mutation left in the tree.
- `bunx biome check` on the three changed files: clean. Full gate is the
  orchestrator's script per the owner's budget.

## Review

*— claude-opus-5-5, 2026-12-19* (fresh context; the executor is "ergo" per commit 352f99632)

**Verdict: REQUEST-CHANGES** (one MEDIUM).

1. **MEDIUM — the emulation message drops the real `--version` error.**
   `packages/cli/src/pod-binary.ts:430-433` throws the remedy *instead of* the
   `detail`. With Rosetta on (the measured working setup), a `--version` that
   fails for another reason (the 15 s timeout under slow emulation, a `noexec`
   mount, a k8s/engine `status`) on a mismatched image is reported as "crashed
   under emulation", and its stderr is lost. That swaps a loud error for a
   guess. It also contradicts the changelog ("instead of only the raw crash"
   means the raw crash is kept). Fix: append `(exit N): <detail>` to the remedy
   and pin it in the tests.

**Gate (narrow):** `pod-binary.test.ts` + `engine-docker.test.ts` → 98 pass,
0 fail; `bun run lint` clean; `bun run typecheck` clean. I did not run the full
`bun test`.
**Mutation:** made `emulationRemedy` always return `null` → 5 new tests fail
(3 unit, run, attach). Reverted; the tree is clean.
**Premises:** `engineArch` = `GET /info` `Architecture`
(`engine-docker.ts:416-418`) TRUE. The healthy path makes no `/info` call
(the test pins `asked === 0`) TRUE. The k8s host has no `engineArch`, and
`kind` is gated, TRUE. The probe is `ok` only when its arch came from
in-container `uname` TRUE.
**Attacks tried:**
- An inconclusive probe → no claim (pinned).
- `/info` rejects → today's error (pinned).
- Attach → no new effect. The check runs after the commit, on the same failure
  path as before, and `neverOwned` holds.
- Privacy scan of the doc and changelog: no IPs, names or paths.
**Holds:** option (c) as approved; no new engine call on success; no §7
invariant touched (the lifecycle and the single broker are unchanged).

### Round 2

*— claude-opus-5-5, 2026-12-19*

**Verdict: APPROVE.** Finding 1 is fixed. `pod-binary.ts:435` now appends
`(exit N): <detail>` to the remedy, and the detail covers both stderr and a
status-only failure (new test). The changelog's "instead of only the raw crash"
is accurate now.

**Mutation:** I dropped the appended detail → 5 tests fail (3 unit, run,
attach). Reverted; the tree is clean.

**Gate (narrow):** `pod-binary.test.ts` + `engine-docker.test.ts` → 99 pass,
0 fail; `bun run lint` clean; `bun run typecheck` clean.

**Regressions:** none. The diff changes only the emulation throw; the
same-arch, k8s and null-arch paths are untouched and still pinned. Full
`bun run check` remains the orchestrator's merge gate.
