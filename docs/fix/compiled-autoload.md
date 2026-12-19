# fix/compiled-autoload — a folder decides how the compiled tentacle starts

> **Status:** review
> **Branch:** `fix/compiled-autoload`
> **Size:** S · **Blast:** load-bearing (the start of every shipped binary) · **Suited:** strong model + fresh-context Review
> **Changelog:** `changelog.d/compiled-autoload.security.md`

## Context

*— claude-opus-5-5, 2026-12-19*

Bun's standalone executables read the CURRENT folder's `bunfig.toml` (its `preload` runs) and its `.env*` files before our first line. The person starts tentacle in project folders, so a cloned repository ran its own code, and could swap the whole configuration (`XDG_CONFIG_HOME`, hooks included), before any question or trust check.

**Repro** (2026-12-19, `main` at `cba169939`, `bun run compile`, macOS arm64). Folder: `bunfig.toml` = `preload = ["./preload.ts"]`; `.env` = `PROBE_DOTENV=1`, `XDG_CONFIG_HOME=/nonexistent-xdg`; `.env.local` = `PROBE_LOCAL=1`; `preload.ts` appends what it sees to a file.

```
$ tentacle --version
tentacle 0.15.1+5d2d6c42ac03
$ cat <probe file>
{"main":true,"argv":["--version"],"dot":"1","local":"1","xdg":"/nonexistent-xdg"}
```

## Implementation

*— claude-opus-5-5, 2026-12-19*

### Load-bearing assumption

`Bun.build`'s `compile` object takes `autoloadDotenv`, `autoloadBunfig`, `autoloadTsconfig`, `autoloadPackageJson`, and `false` turns each off in the pinned Bun (1.4.5). Proven by programs, not by the type: a small program built six ways and started in a folder with all four files.

| built with | `.env` | `bunfig` preload | alias of the folder's `tsconfig.json` | package of the folder's `node_modules` / `package.json` |
|---|---|---|---|---|
| Bun's default | read | ran | no | no |
| all four `false` | no | no | no | no |
| only one `true` | that one only | that one only | that one only | that one only |

So the last two are already off by default; they are set explicitly so a changed default cannot bring one back.

### Preconditions

- Standalone builds in the repo, all three through `Bun.build({ compile })`: `packages/cli/src/pod-binary-build.ts` (`buildBinary`: the CLI on all systems and the pod binary), `apps/relay/deploy/build.ts`, `apps/apps-host/deploy/build.ts`. Not Bun programs: the voice helper and the Mac desktop helper (Swift), the media sidecar (Go), the Windows desktop helper (Rust). `.github/workflows/*.yml` only call `bun run compile`.
- `scripts/build.ts` runs `smokeBinary` on every native build, and `build.yml` runs `scripts/smoke-binary.ts` on linux-x64, darwin-arm64 and windows-x64. `test.yml`'s Windows job runs `bun run compile`.
- A compile takes about 3 s, so the gate can afford the real program.

### Design

One leaf module, `standaloneCompile(outfile, target)`, gives the whole `compile` value with the four autoloads off; the three builds use it. The smoke gains a hostile-folder run, so the proof travels with every native build and release.

### Files

`packages/cli/src/standalone-compile.ts` (new) → the three builds → `scripts/smoke-binary.ts`, `scripts/build.ts` (its log line) → tests → `docs/BUILD.md`, changelog.

### Failure modes

- A new build script with its own `compile: {…}` or a `--compile` command: a test scans the repo and names the file.
- Bun renames an option: the control test (all four on must be picked up) and the behaviour test go red.
- A start that does not work proves nothing: `checkHostile` treats it as a failure.
- A value that came from a project's `.env` disappears: see «What a person loses».

### Tests

`packages/cli/test/standalone-compile.test.ts` (in the gate, about 5 s): the JOURNEY on a real `buildBinary` program (below), the four options by behaviour with their control, the repo scan. `scripts/test/smoke-binary.test.ts`: the pure decision.

The journey (`hostileRuns`): a person with their own configuration in a temp home starts tentacle in a folder whose `bunfig.toml` preloads a marker writer and whose `.env` swaps the configuration. `--version`; a one-shot prompt; the TUI in a pseudo-terminal, whose agent lives in the worker. A loopback model server says whose configuration was used, the person's own `turn_start` hook says what the environment held.

## Execution

*— claude-opus-5-5, 2026-12-19*

Built as planned. **Drift:** the relay was not named in the brief; it had the same defect.

**Red, on the program built before the fix** (`hostileRuns`): preload ran in all three starts; one-shot and TUI both sent their request to `/folder/v1/chat/completions folder-model`. **Green after:** no preload, both requests at `/person/v1/… person-model`, hook environment empty.

**Mutations** (each option back to `true`, then restored):

| mutation | red |
|---|---|
| `autoloadBunfig` | journey (`preload: "ran"` in 3 of 3 starts), behaviour test, `bun run compile` (exit 1) |
| `autoloadDotenv` | journey (folder's configuration used), behaviour test, `bun run compile` (exit 1) |
| `autoloadDotenv`, with the `.env` not swapping the configuration | journey (`hookEnv: "dotenv"`, one-shot and worker) |
| `autoloadTsconfig` | behaviour test (`tsconfig-alias`) |
| `autoloadPackageJson` | behaviour test (`pkg-dep`) |
| the relay back to its own `compile` object | repo scan (names the file) |

**Other starts, old program → new** (marker count in a hostile folder): `__delete-pod`, `__delete-container`, `serve --stdio`, `daemon`: 1 → 0 each. Relay and apps host (real builds): 1 → 0.

### The same class, looked for

| what | evidence | verdict |
|---|---|---|
| tentacle starting itself: TUI worker (same process), daemon (`serve-start.ts`), pod resident (`pod-resident.ts`), detached-run relay (`relay.ts`), delete helpers, `update`'s `--version` probe, browser host | all run `process.execPath` or a tentacle binary, several with the project as current folder; table above | closed by the fix |
| the pod's copy, started in the workspace | same `buildBinary` | closed; a kept pod keeps its old copy until re-created |
| `worker.ts` / `pdf-worker.ts` placed in the folder | a program with a same-named file in its folder loaded the embedded one | not affected |
| packages loaded at run time from the folder | the bundles have no unresolved import left | not affected |
| `.env.local` | read before, like `.env` | closed |
| `.env.production` | not read before without `NODE_ENV=production` (same switch) | closed |
| `BUN_OPTIONS` in the person's environment | still honoured by a compiled program (`--preload` ran) | theirs, stays |
| `BUN_OPTIONS` in a folder's `.env` | had no effect on that start, but entered the environment: a program that then started itself ran the preload in the child (checked) | closed |
| `BUN_BE_BUN=1` in the person's environment | the program acts as plain `bun`, and then reads the folder's files | theirs, stays |
| `NODE_OPTIONS`, `BUN_INSPECT`, `BUN_INSPECT_PRELOAD` | no visible effect on a compiled program | nothing to do |
| `BUN_CONFIG_*` | `BUN_CONFIG_VERBOSE_FETCH` tried, with a program that makes no request: nothing learned beyond a normal start | theirs in any case |
| home or XDG `.bunfig.toml` | not read by a compiled program, before or after | not affected |

**Children in the project's folder** (the person's choice; listed only). They inherit tentacle's environment, now without the folder's `.env`:

- hooks and the shell tool (`exec/src/host-execution.ts` `childEnv`), stdio MCP servers (`mcp/src/transport.ts`), external harnesses: the environment minus secret-looking variables, plus their own `env`;
- `apiKeyCommand` (`config/src/load.ts` `defaultRunner`): the whole environment;
- `git` (`workflow-files.ts`, `harness/worktree.ts`).

If such a child is `bun`, Bun itself reads the folder's `bunfig.toml` and `.env` (checked); `node` does not read `.env` (checked).

**Described, not fixed:** on Windows a child named without a path (`git`, an MCP `command`) may be looked up in the current folder before `PATH`, which would be this same class. Not checked: it needs a Windows machine.

### What a person loses

Nothing in the docs, the config reference or the tests tells anyone to keep variables in a project's `.env`; it worked by accident. What stops, for the compiled program only:

- a provider's `apiKey: "${NAME}"` whose value was only in the folder's `.env`. Not silent: `Couldn't load the config ⎿ local needs MY_LLM_KEY` (checked);
- `TENTACLE_*`, proxy and similar variables set only there. tentacle cannot notice this one: the changelog says it;
- the same variables for hooks, MCP servers and the model's shell commands.

Instead: `export` or direnv; `set -a; . ./.env; set +a; tentacle` for a file you trust (the shell runs it); `apiKeyCommand` for a key; `mcpServers.<name>.env` for a server.

**From source** (`bun run packages/cli/src/main.ts`) nothing changes: Bun reads the folder's `bunfig.toml` and `.env`, as it does for any script. The compile options do not reach it.

### Gate

2026-12-19, macOS arm64: `bun run test` 29265 pass, 29 skip, 0 fail (59.5 s); `bun run typecheck` and `bun run lint` clean; `bun run compile` with its hostile-folder smoke ok. The gate runs the journey on every `bun run check`; `bun run compile` and the release workflow's Smoke step run it on the very file that ships.

**Not verified:** the hostile run on Linux and Windows (it runs in CI with the smoke; on Windows without the TUI and the hook, which need a pseudo-terminal and a POSIX shell). Cross-built targets that no runner executes are covered by the shared options only.

## Review
