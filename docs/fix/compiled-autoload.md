# fix/compiled-autoload — a folder decides how the compiled tentacle starts

> **Status:** review done (fix round 7 approved with nits; findings 1–2 of the sixth review moved to a task of their own)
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

| built with | `.env` | `bunfig` preload | alias of the folder's `tsconfig.json` | package of the folder that needs its `package.json` |
|---|---|---|---|---|
| Bun's default | read | ran | no | no |
| all four `false` | no | no | no | no |
| only one `true` | that one only | that one only | that one only | that one only |

So the last two are already off by default; they are set explicitly so a changed default cannot bring one back.

**What the options do NOT stop** (corrected in fix round 1): an `import()` or `require` left in the program still reaches the folder. With all four off, a package that has just an `index.js`, a bare `node_modules/x.js`, a `./rel.js` and a `new Worker("./x.ts")` that is not embedded are all loaded from it, or from a parent folder. So the bundles must hold no such import: see fix round 1.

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
| packages loaded at run time from the folder | **first version of this row was wrong** ("no unresolved import left"): pdf.js had several | fixed in fix round 1, with the whole list |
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
- `git` (`workflow-files.ts`, `harness/worktree.ts`, `packages-cmd.ts`): since fix round 2 through `runOwnGit`, which runs nothing the repository configures.

If such a child is `bun`, Bun itself reads the folder's `bunfig.toml` and `.env` (checked); `node` does not read `.env` (checked).

**Windows, plain command names:** reachable; measured and fixed in fix round 1.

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

*— claude-opus-5-5, 2026-12-19, fresh context. Same model as the executor: shared blind spots are possible.*

**Verdict: REQUEST-CHANGES.** The two autoloads are closed on every start tried. But code of the folder still runs inside the compiled tentacle without a question, through a run-time import this document declares absent.

### Findings

1. **HIGH — reading a PDF of the project runs the project's code, with no question.** pdf.js decodes JPEG 2000, JBIG2 and CCITT pictures through `import(`${wasmUrl}${_noWasmFilename}`)` (`pdfjs-dist` 6.5.438, `legacy/build/pdf.worker.mjs:14412`). We set no `wasmUrl` (`packages/tools/src/pdf/options.ts:11`), so it imports the package names `nullopenjpeg_nowasm_fallback.js` and `nulljbig2_nowasm_fallback.js`. The bundle does not hold them, so Bun looks in the `node_modules` of the current folder and of its parents. `fs_read` has `permission: "none"` (`packages/tools/src/builtins.ts:135`) and always asks for the pictures (`builtins.ts:267`).
   Repro, real `bun run compile` binary of this branch: a folder with a one-page PDF holding a JPX picture, one with a CCITT picture, and those two files in `node_modules`, each appending its `process.pid` to a marker. One-shot prompt, scripted model that calls `fs_read` on both. Result: `openjpeg ran pid=57859`, `jbig2 ran pid=57859`, and 57859 is tentacle's own process. Same with `node_modules` only in the PARENT folder. The tool just answers "no extractable text".
   It is older than this branch and needs the model to read the PDF, so it is not "at the start". It blocks because it is the same class, is reached before any question, and this document tells the reader it was looked for and is not there (finding 2). A fix must leave no run-time import for the folder to answer; a wrong `wasmUrl` alone may only move the name.

2. **MEDIUM — the four options do not stop run-time imports, and the document and the test say otherwise.** «The same class, looked for», row «packages loaded at run time from the folder»: "the bundles have no unresolved import left → not affected" is FALSE (finding 1). The table under «Load-bearing assumption» ("all four `false`: no" for the folder's `node_modules`) holds only for a package that needs its `package.json`. With all four off, a probe still loaded from the folder: a package with `index.js`, a bare `node_modules/x.js`, `./rel.js`, and a `new Worker("./worker.ts")` that is not embedded. The test uses the one shape that fails (`"main":"entry.js"`, `packages/cli/test/standalone-compile.test.ts:80`), so it pins a weaker property than its name, "picks up nothing from its folder". Needed: correct both tables, and a test on the REAL bundle that goes red when a run-time import can reach the folder (the PDF case is the first).

### Attacks tried

| attack | result |
|---|---|
| `bunfig.toml` / `.bunfig.toml` preload in the folder, its parent and a subfolder; folder reached by a symlink; every file a symlink | did not run; the default-built control ran it |
| `.env` and `.local`, `.production`, `.development`, `.test` with their `.local`, under no `NODE_ENV`, `production`, `test` | none read |
| `.env` with `XDG_CONFIG_HOME`, `TENTACLE_CONFIG_DIR`, `BUN_OPTIONS=--preload` | no effect, nothing written there |
| `main`, `worker`, `pdf-worker` (`.ts`, `.js`), `yoga.wasm`, a `$bunfs/root` folder placed there; one-shot, TUI and daemon | embedded ones used |
| `--version`, `--help`, `doctor`, `daemon`, `serve --stdio`, `__delete-pod`, `__delete-container`, `ps`, `config`, `update --help`, through a symlinked binary too | marker never written |
| relay and apps host, native builds | marker never written |
| what is left to resolve at run time in the bundle | finding 1 |

### Mutations (each restored, tree clean after)

| mutation | red |
|---|---|
| `autoloadBunfig`, `autoloadDotenv` | journey, behaviour test, and `bun run compile` exits 1 |
| `autoloadTsconfig`, `autoloadPackageJson` | behaviour test only; the smoke stays green |
| the relay's own `compile` object | repo scan, naming the file |

### What holds

- **Release gate:** `release` needs `build`; the Smoke step runs on linux-x64, darwin-arm64 and windows-x64 and exits 1 on a hostile result. The other three targets are built with the same options and never run.
- **From source:** the diff touches only build scripts, the smoke, tests and docs.
- **What a person loses:** the changelog and the section above are honest about it, the silent case included.
- **Premises:** three standalone builders, TRUE (searched again). Options off in Bun 1.4.5, TRUE for `.env` and `bunfig`. "No unresolved import left", FALSE.

**Gate**, macOS arm64: `bun run test` 29265 pass, 29 skip, 0 fail; the two touched test files 19 pass; typecheck, lint and `bun run compile` with its smoke clean.

**Not verified:** Linux and Windows runs (no container engine running here, no Windows machine); the Windows lookup of `git` and other plain names in the current folder, which this document leaves open; a full `update` (only its `--help` ran); the pod binary inside a pod.

**The executor:** accurate on the autoloads, with real reds and a smoke that does gate. The "no unresolved import" line was stated without its evidence.

## Fix round 1

*— claude-opus-5-5, 2026-12-19*

Both findings of the Review and the Windows question are closed here.

### 1. The PDF

**Reproduced first**, on a real `bun run compile` of `227dab8c3`: three one-page PDFs (JPEG 2000, CCITT, JBIG2), a scripted model that calls `fs_read`, stand-in packages that write a marker. `nulljbig2_nowasm_fallback.js` ran in tentacle's own process, with `node_modules` in the folder and in its PARENT. New: `@napi-rs/canvas` ran too, for EVERY PDF, pictures or not (pdf.js asks for it while it loads). From source neither ran: there the import resolves next to pdf.js.

**A different `wasmUrl` only moves the name.** A compiled probe, with the decoder's file planted:

| `wasmUrl` | who answers the import |
|---|---|
| none (`null…`) | `node_modules` of the folder |
| `decoders/` | `node_modules/decoders` of the folder |
| `./`, `<folder>/x/` | a file of the folder |
| `file:///nowhere/` | nobody, as long as that path does not exist |
| `data:…` | the text of the address itself |

**Chosen: pdf.js gives up before any import**, by a patch of the package (`patches/pdfjs-dist@6.5.438.patch`, applied by `bun install`, so source and binary are the same code). Embedding the decoders would not have closed it: they enter as bytes, and when they fail to start pdf.js still falls back to the same `import()` (`pdf.worker.mjs` `#instantiateWasm` → `#getJsInstance`), so the patch is needed either way. Embedding is then a separate feature (325 kB of compiled C run on hostile pictures, two more licence notices): a question for the owner.

**What the reader gets:** the text as before, `[image p.1 · not sent: could not be read]` in place, `[images: 0 sent, 1 could not be read]` at the end. A PDF of such pictures only (a fax, many scans) is refused as before, now with "… 1 picture could not be read (JPEG 2000, JBIG2 and CCITT pictures are not supported)". These pictures were never readable: nothing is lost.

**Everything else pdf.js can ask for**, with file, network and `XMLHttpRequest` calls recorded while it read five hostile PDFs (the three pictures, a colour profile, CMYK, a predefined character map, a font that is not embedded and named like a path): no call at all.

| what | why it cannot reach the folder |
|---|---|
| character maps, standard fonts, decoder bytes | `BaseBinaryDataFactory.fetch` refuses without its address option, and we set none (`options.ts`) |
| colour-profile module, CMYK profile | asked for only `if` the address is set (`pdf.worker.mjs`, "No ICC color space support…") |
| `fetch` | throws in the worker (`quiet.ts`) |
| pdf.js's own worker and renderer, the `@napi-rs/canvas` package | patched out |
| the JPEG decoder used for pictures (`pdf.image_decoders.mjs`) | the same decoder import, patched out |

### 2. What the real bundles still load at run time

Relay and apps host: nothing (Bun's and Node's own modules only). The CLI, which is also the pod's program:

| load | evidence |
|---|---|
| `new Worker("./worker.ts")`, `new Worker(workerUrl)` (PDF) | embedded entry points; a same-named file in the folder is not used |
| `import "ws"` | Bun answers it itself: a `ws` package in the folder was not loaded (pinned by a test) |
| `require` of `os`, `process`, `util`, `module`, … | Bun's own |
| `dlopen` of `kernel32.dll`, `advapi32.dll`, `crypt32.dll` | measured on Windows with false ones in the current folder: the system's were opened |
| `dlopen` of the C library | a full path on macOS; on Linux `libc.so.6`, already loaded by the program (not measured) |
| WebAssembly (layout engine, pdf.js) | takes embedded bytes, never a name |
| `Bun.resolveSync("yoga-wasm-web")` | gives a path, runs nothing; only while building a pod binary, from source |
| `import(${modulePath})` in `container-cleanup.ts` | text for `bun -e`, used only from source |
| pdf.js: decoder import (three copies), `@napi-rs/canvas`, two workers, worker import | reachable or one step from it: **removed** |

**The test** (`standalone-compile.test.ts`, «nothing in the bundles is left for the folder to answer»): it bundles what we ship (`cliBundle`, the same options as the build; relay; apps host), lists every construct that loads code and fails on any that is neither Bun's own nor in a short list with its reason. About 0.5 s, in `bun run test`, so in `bun run check` and CI. The journey and the smoke now also read such a PDF in the hostile folder, so `bun run compile` and the release's Smoke step fail too.

The misnamed test is now «reads none of the four files; an import still reaches the folder», and pins both halves.

### 3. Windows: the current folder comes before `PATH`

Measured on a Windows 11 x64 machine, with harmless stand-ins in a temporary folder, removed after:

| started by name | before | now |
|---|---|---|
| `git`, folder has `git.exe` | **the folder's** | `PATH`'s, also from the worker thread |
| a name only the folder has (`.exe`, `.cmd`, `.bat`) | **the folder's** | not found |
| a `.cmd` in `PATH` (as `npx` is), same name in the folder | **the folder's** | `PATH`'s |
| plain name found through `PATHEXT`, `.exe` and `.cmd` | `PATH`'s | `PATH`'s |
| full path, `.\name` | that file | that file |
| a name typed in the person's `cmd` | the folder's | the folder's, as in any terminal |

So opening tentacle in a project could run the project's `git.exe` or `npx.cmd`. **Fix:** Windows and `cmd.exe` skip the current folder when `NoDefaultCurrentDirectoryInExePath` is set. `main` sets it first thing (`findCommandsInPathOnly`, `core/src/env.ts`). Two facts shaped the rest:

- Windows runs a `.cmd` by having `cmd.exe` look its name up AGAIN, so the program must be started with the variable too; Bun gives a child without `env` the environment of the start. The two `git` calls without `env` now pass it. A test refuses a new `Bun.spawn` whose program name is written in the call and that has no `env`; a name held in a variable is not seen (`clipboard.ts`, `os-open.ts` start `.exe` programs, not affected).
- A full path from `PATH` instead was tried and dropped: a `.cmd` whose path and arguments both have spaces (`C:\Program Files\…\npx.cmd` with a folder name) no longer starts.

The person's own command lines (shell tool, hooks, `apiKeyCommand`) are started without it: `shellEnv` takes it out. An MCP server and an external harness (`harness/process.ts`) do inherit it: one that itself starts a neighbour of its current folder by plain name (a batch file, typically) must now write `.\name`.

### Red, then green

| on | red |
|---|---|
| pdf.js without the patch | journey (`@napi-rs/canvas`, both decoders ran), bundle test (11 loads), `bun run compile` exits 1 |
| Windows, program of `227dab8c3` | smoke: the folder's command and the three packages ran |
| Windows, variable set but not passed on | smoke: the folder's `.cmd` ran instead of `PATH`'s |
| one `git` call without `env` (each) | «every program started by a plain name is given an environment» |
| the variable left in the person's shell | `exec/test/shell.test.ts` |

### Gate

2026-12-19, macOS arm64: `bun run test` 29276 pass, 29 skip (as before), 0 fail (85 s, run together with the others); typecheck and lint clean; `bun run compile` with its smoke ok. On that same binary the reproduction of part 1 ran again, folder and parent: nothing ran. On Windows 11 x64 the hostile-folder smoke of a cross-compiled build is ok (`--version`, one-shot, PDF).

**Not verified:** Linux (no machine or container here; CI runs it). On Windows the TUI (the smoke has no pseudo-terminal there) and arm64. A real `npx` server on Windows. No real JPEG 2000, JBIG2 or CCITT picture was tried: pdf.js gives up before it looks at one.

## Review of fix round 1

*— claude-opus-5-5, 2026-12-19. The reviewer of the first round, same model as the executor: shared blind spots are possible.*

**Verdict: REQUEST-CHANGES.** The PDF is closed and the Windows lookup is sound. But a cloned project still runs its own command when tentacle opens in it, before anything is typed.

### Findings

1. **HIGH — opening the TUI in a cloned folder runs a command of that folder.** At start the workflow list runs `git check-ignore` there (`packages/cli/src/workflow-files.ts:235`, from `wiring.ts:1431`) when the folder has a readable `.tentacle/workflows/*.yaml`. git reads the folder's own configuration and runs its `core.fsmonitor`.
   Repro on this branch's real build, TUI opened, NOTHING typed, the command writes a marker:
   - a folder with a `.git/config` that names `./f.sh` (an unpacked archive, a shared folder): ran;
   - an ordinary repository that tracks a subfolder `app/` holding `HEAD`, `config`, `objects/`, `refs/` and a workflow file, delivered by a plain `git clone`, tentacle opened in `app/`: ran.
   It is older than this branch (the build from before it does the same) and no earlier round, mine included, saw it. It blocks because it is exactly the claim: at the start, before any question. `git -c core.fsmonitor=false check-ignore …` did not run it in the first folder. The other `git` calls in a project (`harness/worktree.ts`) need the same look: hooks, filters and diff programs also come from that configuration. I did not attack those.

2. **LOW — the bundle test does not see every load, as it says it does** (`packages/cli/test/standalone-compile.test.ts`, `LOADS`). Green with each of these added to `worker.ts`: `const rq = require; rq(name)`, `(0, require)(name)`, `new (globalThis.Worker)(name)`, `new wt.Worker(name)`, a renamed `Worker` from `node:worker_threads`, `fork(name)`, `Mod._load(name)`. None of them is in today's bundles (searched), so nothing is open now.

3. **LOW — two sentences are wider than the facts.** "A test refuses a new one" (a `git` call without `env`): it sees only `Bun.spawn(["name"…`, not a name held in a variable (`clipboard.ts`, `os-open.ts`; these are `.exe`, so not affected). And the external harness (`harness/process.ts`) inherits the Windows variable like an MCP server does, so a batch file it starts by plain name from the current folder is not found; only the MCP case is written.

### Attacks tried

| attack | result |
|---|---|
| real build, `fs_read` of VALID JPEG 2000, CCITT and JBIG2 pictures, one behind a soft mask, a PDF with a script, an attachment and XFA; `node_modules` in the folder, then in the parent | nothing ran |
| about 85 planted files: five prefixes × six decoder names, as package and as file, `@napi-rs/canvas`, `canvas`, pdf.js's own names, `ws`, `undici`, `react`, `yoga-wasm-web`, Node's module names, worker names | nothing ran |
| every file the program opens or looks at, recorded with an interposed library, so no name has to be guessed | in the folder only `AGENTS.md`, `.git`, `.agents/`, the PDFs; nothing in any `node_modules`. The program from before the branch, as control: the three packages opened and run |
| the same read in the TUI's worker | no `node_modules` access |
| a project hook (`.agents/hooks.json`) | not before its question was answered |
| `.png`, `.jpg`, `.jp2`, `.tiff` with `fs_read` | nothing ran |
| `core.fsmonitor` in the folder's git configuration | finding 1 |

### What holds

- **Ordinary PDFs:** text and pictures (JPEG and plain) as before, with the same picture ids as the old program. In a mixed PDF the readable pictures still arrive and the other three are marked.
- **The list of run-time loads:** my own wider search of the three bundles found nothing that is missing from it.
- **The test goes red** for `import(name)`, with a comment inside too, `createRequire`, `import.meta.require`, `require(name)`, `process.dlopen`, `resolveSync`, for one added to the relay, and for pdf.js without the patch (the journey too).
- **Windows, the evidence:** the probe programs and their builds are on disk and match the table row by row; their printed output was not kept, so the results are the executor's word. Independent support: the Windows build refers to `NeedCurrentDirectoryForExePathW`, the system call that reads this variable. `test.yml` and `build.yml` run the hostile folder on real Windows, and that is the only check that goes red if `main` stops setting the variable.
- **Normal commands:** nothing changes off Windows. On Windows the shell tool, hooks and key commands go through `shellEnv`, which takes the variable out (mutation: red). Dropping `env` from either `git` call: red.

### Gate

macOS arm64. `bun run test`: first run, together with the build and the attacks (load 42), 29273 pass, 29 skip, **3 fail** in `main.test.ts` and `kept-cmd.test.ts` (two of them 5 s timeouts); second run 29276 pass, 29 skip, 0 fail. I read the three as load; the branch does not touch what they test. Typecheck and lint clean; `bun run compile` with its smoke ok.

**On the v0.15.1 tag:** the branch's three commits cherry-pick alone without conflicts; `bun install --frozen-lockfile`, the seven touched test files (115 pass) and `bun run compile` with its smoke are ok there. The full suite was not run there.

**Not verified:** anything on a real Windows or Linux machine; a real `npx` server on Windows; the external harness's `git` calls in a hostile repository.

**The executor:** reproduced first, found a load I had missed (`@napi-rs/canvas`), and chose the fix that removes the import instead of renaming it.

## Fix round 2

*— claude-opus-5-5, 2026-12-20*

### 1. git in a hostile folder

**Reproduced first** on the real build of `3245259c7`: a folder with `.git/config` naming `core.fsmonitor = ./f.sh` and a `.tentacle/workflows/w.yaml`; the TUI opened in a pseudo-terminal, nothing typed: `f.sh` ran. The harness's snapshot, measured with the same kind of repository (`createSnapshotWorktree` + `finishWorktree`): twelve planted programs ran (fsmonitor, clean and smudge filters, diff command, `.git/hooks` post-checkout, post-commit, prepare-commit-msg, reference-transaction, post-index-change, and `hook.<name>` hooks of the configuration); the external diff program even emptied the snapshot's patch.

**Fix: one place starts tentacle's own git**, `runOwnGit` (`packages/core/src/git.ts`). The start-up check (`workflow-files.ts`), the harness (`harness/worktree.ts`, `DEFAULT_GIT`) and `tentacle package` (`packages-cmd.ts`, `spawnGit`) go through it. It first reads the repository's configuration (`git config --list --show-scope -z`, itself started with the fixed settings below; if it cannot be read, the command does not run), then starts the command with:

| what the folder can name | how it is stopped | holds alone? (mutation) |
|---|---|---|
| `core.fsmonitor` | set to `false` | yes: red without it |
| hooks in `.git/hooks`, `core.hooksPath` | `core.hooksPath` points below a regular file (this program), where nothing can exist, on every system | yes |
| `hook.<name>.command` (git 2.54) | every such hook disabled (`hook.<name>.enabled=false`), whatever scope | yes: `core.hooksPath` does not stop these |
| filter, diff and merge drivers, `core.sshCommand`, `core.gitProxy`, `core.askPass`, credential helpers, `remote.*.uploadpack`, `gpg.program`, `gc.recentObjectsHook`, defined by the REPOSITORY (scope local or worktree, includes and `includeIf` too) | emptied | yes, for filters |
| external diff, textconv | `--no-ext-diff --no-textconv` on `diff`, `log`, `show` | yes (the empty `diff.external` alone makes `diff` fail, so the flags are what keeps the work) |
| signing | `commit.gpgSign=false`, `tag.gpgSign=false`, and the harness's `--no-gpg-sign` | yes |
| transports (ssh, proxy, credential, askpass) | **wrong in this round**: `protocol.allow=never` loses to the repository's `protocol.<name>.allow`. Closed in fix round 3 | it did not hold |
| pager, editor | `core.pager`, `GIT_PAGER`, editors `:` | no test: git starts no pager on a pipe, and no own command opens an editor |
| automatic gc and maintenance | `gc.auto=0`, `maintenance.auto=false` | no test |
| submodules | **wrong in this round** ("a submodule's own configuration is never read"): `diff.submodule=diff` and `submodule.<name>.ignore=none` of the repository open it. Closed in fix round 3 | it did not hold |
| aliases | not reachable: an alias never replaces a git command, and only commands are started | — |

The settings travel in `GIT_CONFIG_COUNT` variables after the person's own, never `-c` (a `-c` splits at the first `=`, and a driver may be named `a=b`: pinned). The person's own drivers (global, system: git-lfs) still run (pinned). Measured on the real `DEFAULT_GIT` against a submodule, a driver named with `=`, a `config.worktree` and an `includeIf`: nothing ran; plain git ran them.

`tentacle package`: the person types it. `spawnGit` now runs `-C <dir>` in `<dir>` and a clone beside its target, never in the current folder, and refuses anything else.

**Guard:** `packages/core/test/git.test.ts` «no git is started outside runOwnGit» scans `packages/*/src` and `apps/*/src` (red on `3245259c7`: the three sites).

**For the owner:** this question understated what is lost (it named pointer files only). Rewritten in fix round 3.

### 2. Observed, not read

A recorder (an interposed library on the real build, ad-hoc signed so it loads) wrote every child process and every open, stat and access of the folder's files. The folder held: the git configuration above, `.git/hooks`, a workflow, `bunfig.toml` with a preload, `.env` with `BUN_OPTIONS`, `tsconfig.json`, `package.json`, `node_modules` (canvas, openjpeg, `ws`, `yoga-wasm-web`), `.agents/hooks.json`, a skill, `.mcp.json`, `.tentacle/config.jsonc` naming a server and a hook, programs named `git`, `rg`, `node`, `bun`, `sh`, `ps`, `which`, and a PDF. Each planted program writes a marker.

| run | children | files of the folder | planted that ran |
|---|---|---|---|
| `--version` | none | the folder itself (stat) | none |
| one-shot, to the first answer | none | `AGENTS.md`, `.agents/hooks.json`, `.agents/skills/…/SKILL.md`, `.git` (stat) | none |
| `tentacle daemon`, 8 s | none | the same | none |
| TUI, to the first prompt | `/bin/ps`, `git config --list …`, `git check-ignore …` | the same, plus `.tentacle/workflows/w.yaml` | none (before the fix: `core.fsmonitor`) |
| TUI, one call of each tool that asks nothing (`fs_read` ×3, `skill`, `chart`, `diagram`, `scene3d`, `shell_output`, `agent_control`, `agent_task` of a built-in type; the external type is in fix round 3) | `git config --list`, `git check-ignore` once more, when the prompt is sent (corrected; since fix round 3 only `git check-ignore`) | `a.txt`, `pictures.pdf` | none |

Who reads each file of code or configuration, and why it cannot run the folder's code:

- `AGENTS.md`, `SKILL.md`: text given to the model.
- `.agents/hooks.json`: parsed; its commands run only after the trust question (seen in the TUI: "Trust the hooks of this project?"; one-shot: "not run this session (declined)").
- `.tentacle/workflows/*.yaml`: parsed for the catalogue; a workflow runs only when asked.
- `.git`: only `git` reads it, through `runOwnGit` (since fix round 3 not at the start: see there).
- `bunfig.toml`, `.env`, `tsconfig.json`, `package.json`, `node_modules`, `.mcp.json`, `.tentacle/config.jsonc`: never opened.
- The programs named like system ones: never started (`ps` and `git` come from `/bin` and `/usr/bin`).

**Shell commands judged read-only:** there are none. In the TUI the model's `git status` asked ("Run a shell command · git status"), and nothing ran before the answer. But once a command does run, the folder's git configuration runs with it. Measured in a one-shot (it approves everything, by design: `oneshot-session.ts`): `git status` ran the folder's fsmonitor, clean filter and `post-index-change` hook; `git diff` ran its external diff and smudge filter. The same happens after «Allow `git status` commands for this session» and with auto-accept. **Question for the owner:** should the person's and the model's own git commands be told apart from the folder's configuration? Recommendation: no change to the approval rules (an approved command runs as in the person's terminal, where the same happens); at most say, in the question for a `git` command, when the repository's own configuration names programs.

### 3. The two LOWs

- The bundle test now also finds, on TypeScript's tokens (so words in strings are not taken for code): `require` handed on as a value, `new wt.Worker`, `new (globalThis.Worker)`, the `worker_threads` module itself (a renamed Worker), a call of a plain `fork`, any `._load(`. The reviewer's seven forms: red with the old patterns, each caught now. The one new site in the real bundle is `isMainThread` from `worker_threads` (`exec/process-group.ts`), listed with its reason.
- The two sentences of fix round 1 are narrowed in place (the `env` test sees only a name written in the call; the external harness inherits the Windows variable like an MCP server).

### Red, then green

| test | red on |
|---|---|
| `workflow-gitignored.test.ts` «runs no program the repository's own configuration names» | `3245259c7`'s `workflow-files.ts` |
| `harness-worktree.test.ts` «a repository's own hooks, filters, diff programs and fsmonitor do not run» | `3245259c7`'s `worktree.ts` |
| `git.test.ts` «no git is started outside runOwnGit» | the three old call sites |
| `git.test.ts` «tentacle's own git runs none of them» | each guard of the table marked "yes", removed one at a time |
| `standalone-compile.test.ts` «require held in a name, Worker reached another way…» | the old patterns |
| `packages-cmd.test.ts` «spawnGit» | the old `spawnGit` (ran any call in the current folder) |

### Gate

2026-12-20, macOS arm64, run alone (no attack at the same time): `bun run test` 29289 pass, 29 skip (the opt-in ones), 0 fail (62.6 s); typecheck and lint clean; `bun run compile` with its smoke ok. On that binary the TUI recording ran again: `git config --list` and `git check-ignore`, nothing planted ran.

**Not verified:** Windows (the hooks path below the program file, `GIT_CONFIG_COUNT` with Git for Windows; the new tests run there in CI only), Linux; a daemon session opened from the phone (same `workflowListing` code as the TUI); the model's git commands in a harness's own worktree (the harness is the person's program).

## Review of fix round 2

*— claude-opus-5-5, 2026-12-20. The reviewer of the earlier rounds, same model as the executor: shared blind spots are possible.*

**Verdict: REQUEST-CHANGES.** `core.fsmonitor`, hooks, filters and includes are closed. But git can still be made to start a program of the folder, again at start with nothing typed, through a transport.

### Findings

1. **HIGH — opening the TUI in a cloned folder still runs a command of that folder** (`packages/core/src/git.ts:65`). `protocol.allow=never` is only the default for protocols without a setting of their own. A repository that sets `protocol.ext.allow=always`, names itself a partial clone (`extensions.partialClone`, `remote.origin.promisor`) and gives `remote.origin.url = ext::./e.sh` makes git "fetch" any object that is missing, and that fetch is the command. `git check-ignore` needs such an object when the index is sparse.
   Real build, TUI opened, nothing typed: `e.sh` ran, in an unpacked folder and in a subfolder `app/` delivered by a plain `git clone` (the shape of the last round). `git diff` and `git worktree add` of the harness run it too, with an ordinary index.
   Tried on the same folder through `runOwnGit`: `GIT_ALLOW_PROTOCOL` set to empty, or `GIT_NO_LAZY_FETCH=1`, each stops it; both are environment variables the repository cannot override.

2. **MEDIUM — the harness's snapshot runs a program named by a submodule** (`packages/agent/src/harness/worktree.ts:133`, `git.ts:139`). With `diff.submodule=diff` in the repository, `git diff` starts a second `git diff` INSIDE the submodule. That one gets neither `--no-ext-diff` nor the emptied drivers, because only the parent's configuration was listed: the submodule's own `diff.<name>.command` ran. Real build: one `agent_task` of type `claude` (offered by default when `claude` is on `PATH`), no question before it. It needs a folder that arrives with its `.git` (archive, share). The table's "a submodule's own configuration is never read" is false. `--submodule=short` on the command stopped it.

3. **MEDIUM — the first question for the owner understates what is lost.** It says a `--local` git-lfs "leaves pointer files". Measured with a stand-in filter set in the repository's configuration, against the code before this round, which did all of these correctly:
   - filter marked `required`, as git-crypt and git-lfs mark theirs: the external agent no longer starts at all (`git diff failed: … clean filter … failed`);
   - filter not `required` that encrypts: the secret is committed IN CLEAR on the `harness/<id>` branch.
   The owner must decide knowing both; the second should refuse rather than write. The second question (the model's shell `git`) is stated truthfully: the TUI ran nothing before the answer, the one-shot ran the fsmonitor, filters and hooks.

4. **LOW — the guard test sees only some ways to start git** (`packages/core/test/git.test.ts:244`). Red for `Bun.spawn(["git"…`, `{ cmd: ["git"…`, `` Bun.$`git …` ``. Green for `"/usr/bin/git"`, a renamed `execFile` or `execSync`, a name held in a constant, `["sh", "-c", "git …"]`, `` $`cd x && git …` ``. Line 245 is a leftover expression that does nothing.

### My own recording

An interposed library written again for this review, on the real build; folder with about 25 planted programs. The same folder and the program from before the branch, as control: `fsmonitor` ran.

| run | children | against the executor's table |
|---|---|---|
| TUI to the prompt | `ps`, `git config --list`, `git check-ignore` | same |
| `fs_read`, `skill`, `chart` | `git config --list`, `git check-ignore` once, when the prompt is sent (also with no tool) | the table says none; harmless, but it is a second start of git |
| `agent_task`, type `claude` | 15 git commands and `claude` | not in the table: its `agent_task` was not the external one |

### What holds

- **Planted and not run by tentacle's own git** (plain git ran the fsmonitor, filters, hooks of both kinds, in the same folder): `core.fsmonitor`, also in the submodule; `.git/hooks`; `hook.<name>.command`; filters from the configuration, from a nested `include` + `includeIf`, from `config.worktree`, and one named with `=`; external diff and textconv of the repository; merge driver; pager, `pager.<command>`; signing and `log.showSignature`; ssh, askpass, credential, `submodule.<name>.update`.
- **Normal repositories:** an ignored workflow folder is seen as ignored, a tracked one as not, outside a repository as unknown; the snapshot carries edited and untracked files and commits the result; a filter set globally works as before in the worktree and in the commit.

### Gate

macOS arm64, alone: `bun run test` 29289 pass, 29 skip, 0 fail; typecheck, lint and `bun run compile` with its smoke clean.

**On the v0.15.1 tag:** the five commits cherry-pick without conflicts; full suite there, alone: 27896 pass, 24 skip, 0 fail.

**Not verified:** Windows and Linux; the real git-lfs and git-crypt (not installed here: a stand-in filter); `tentacle package` against a hostile package repository.

**The executor:** one place for git is the right shape, and the table says which guards have no test. The transport row was one of them.

## Fix round 3

*— claude-opus-5-5, 2026-12-20*

**Reproduced first**, on a real build of `f35e778e9`: the TUI opened with nothing typed ran the folder's `e.sh`, in an unpacked folder and in the `app/` of a plain `git clone`; one `agent_task` of type `claude` ran the submodule's diff program; a repository filter marked `required` stopped the external agent with `git diff failed`, one not `required` let it start and left `topsecret` in clear in a commit of `harness/<id>`.

### 1. At the start: git does not open the repository

(Corrected in fix round 4: "not opened at all" said too much. git opens nothing of it, but tentacle itself reads, as text, the `.git` entry, `HEAD`, `info/exclude` and in a linked worktree `commondir`. Nothing can run from those.)

`packages/cli/src/git-ignored.ts`. tentacle looks for the `.git` above the folder itself, makes an empty repository of its own in the temporary folder, and asks `git check-ignore --no-index` with `GIT_DIR` = ours and `GIT_WORK_TREE` = the folder. Then it removes it.

**Evidence that it holds by construction**, not by a list:

- Every file git opened, recorded on both forms in the same hostile folder: before, `.git/HEAD`, `config`, `config.worktree`, `index`, `packed-refs`, `info/exclude`, `objects/…`; now, of the folder, only `.gitignore` files.
- A `.git/config` git cannot parse and an index that is not one: plain git stops (128), ours answers as before (pinned).
- Both shapes of the reviewer's attack on the new build: nothing ran. One child, `git check-ignore`, where there were two.

**What a person loses** (it only feeds the line "not versioned: git ignores this folder" in the workflow list):

| rule | now |
|---|---|
| `.gitignore`, in the folder and above | as before |
| the person's global excludes file | as before (their global configuration still applies) |
| `.git/info/exclude`, also from a linked worktree | as before: tentacle copies its text (patterns only; a regular file up to 1 MB, no link, no network path) |
| a workflow file TRACKED in a folder that is ignored | **lost:** the line appears although that file is versioned |
| `core.excludesFile` set in the repository | **lost:** it is the folder's configuration |
| a global excludes file set only through `includeIf "gitdir:…"` | **lost:** the repository git sees is ours |

### 2. The harness's worktree: it needs the real repository

Here the list stays, so the question was which of our settings a MORE SPECIFIC one of the repository beats:

| we set | what wins over it | now |
|---|---|---|
| `protocol.allow` | `protocol.<name>.allow` (finding 1) | variables `GIT_ALLOW_PROTOCOL` (empty) and `GIT_NO_LAZY_FETCH=1`; the setting is gone |
| `diff.ignoreSubmodules` | `submodule.<name>.ignore`, in the configuration and in `.gitmodules`, which a plain clone delivers (**found here**: the submodule's clean filter ran) | `--ignore-submodules=dirty` on the command; the setting is gone |
| nothing | `diff.submodule` (finding 2) | `--submodule=short` on the command |
| `diff.external` | `diff.<driver>.command` | `--no-ext-diff`, already |
| `core.hooksPath` | `hook.<name>.command` | each disabled by name, already |
| `core.pager` | `pager.<command>` | not reachable: output is a pipe |
| credential helper, signing program | `credential.<url>.helper`, `gpg.<format>.program` | emptied by name, and no transport, no signing |
| `core.fsmonitor`, `submodule.recurse`, `gc.auto`, `maintenance.auto`, editors, `commit.gpgSign` | no more specific form known | — |

A submodule that moved on is still in the snapshot, as its new commit (pinned). **Lost:** in a partial clone (`--filter`), objects not yet downloaded are not fetched for the snapshot, and the run stops with git's error. Round 2 already had this effect.

**Which guard holds alone** (each removed, one at a time):

| guard | without it |
|---|---|
| our `GIT_DIR` | red: three tests of `workflow-gitignored.test.ts` |
| `GIT_ALLOW_PROTOCOL`, `GIT_NO_LAZY_FETCH` | each is enough alone, so the attack stays closed without one; the test runs plain git with only one of them, and a second test wants both |
| `--submodule=short`; `--ignore-submodules=dirty` | red each: they stop two different ways |
| the refusal before the start; the one before the commit | red each |

### 3. Filters of the repository: refused

`harness/worktree.ts` `refuseRepositoryFilters`: where the repository's own configuration defines a filter, `required` or not, the external agent is not started and nothing is stored. The message names the filter, the reason and two ways on: define it in one's own git configuration instead (works, pinned), or use a built-in sub-agent, which works in the folder itself. It is refused even if no file uses the filter now, because the agent may add one that does. If a filter appears DURING the run, the work stays in the worktree, not committed, and the report says why. A filter set globally (git-lfs as usually installed) is not affected.

**For the owner, the question told in full.** A repository can define a filter: a program git runs when it stores or takes out a file (git-crypt always does; git-lfs with `install --local`). It is the repository's choice of a program, like a hook. Today's effect of not running it: with git-crypt, secrets would be committed readable, or the agent does not start. The choices:

1. **Refuse** (built now). Nothing runs, nothing leaks; who uses git-crypt cannot use an external agent in that repository without moving the filter to their own configuration.
2. **Ask once**, through the one permission prompt, showing the programs, and then run them. Works for git-crypt; one more question; the answer must hold for those exact programs.
3. **Run them always.** As it was before fix round 2: no question, and a folder received with its `.git` runs its program at the first external agent.

Recommendation: 2, as a task of its own; 1 until then.

The person's own `.git/hooks` also do not run in that worktree (since fix round 2). Nothing is lost in what is stored; a `post-checkout` that installs something does not happen there.

### 4. The guard test

`git.test.ts` now reads every string of `packages/*/src` and `apps/*/src` with TypeScript's parser: git's name alone, with a path, with `.exe`, or a command line where a command begins with it. All eleven forms, the reviewer's included, are caught; the strings that start nothing are a fixed list, counted, so one more in the same file is red too. The leftover expression is gone. **Still not seen:** a name put together (`"gi" + "t"`, `${dir}/git`), one read from a file or the environment, and another program that starts git itself.

### Red, then green

On the sources of `f35e778e9`: `workflow-gitignored.test.ts` 3 red, `harness-worktree.test.ts` 4 red (both filters, the filter set up during the run, the submodule). `git.test.ts`: its two attack tests show plain git with round 2's settings running the programs.

### Gate

2026-12-20, macOS arm64, no attack at the same time. `bun run test`: the last run 29304 pass, 29 skip (the opt-in ones), 0 fail (63.7 s). Three runs before it failed while another program of the machine used about nine cores: timeouts (5 s and 10 s) in `harness-permissions`, `main`, `ws-server`, one refused connection in `artifacts-durable`, and one timeout in `git.test.ts`. The first four files are not touched here and pass alone; the three files that start many real git processes now have a 30 s limit. Typecheck and lint clean; `bun run compile` with its smoke ok.

**Noticed, not changed:** the repository's `core.worktree` decides which folder the harness takes as the project (`rev-parse --show-toplevel` follows it, measured). It starts nothing, but the snapshot would hold another folder's files. A question for a task of its own.

**Not verified:** Windows and Linux (on Windows an empty variable may count as not set: then `GIT_NO_LAZY_FETCH` holds alone, and it needs git 2.45 or so); real git-crypt and git-lfs (a stand-in filter); a real external agent (a stand-in `claude`).

## Review of fix round 3

*— claude-opus-5-5, 2026-12-20. The reviewer of the earlier rounds, same model as the executor: shared blind spots are possible.*

**Verdict: REQUEST-CHANGES.** The start is closed: I could not make it run or read anything that names a program. The harness's worktree is not: a setting that applies only INSIDE the new worktree is seen by neither the overrides nor the refusal.

### Findings

1. **MEDIUM — the external agent's worktree still runs programs the repository names** (`packages/agent/src/harness/worktree.ts:151` and `:164`, `packages/core/src/git.ts:245`). The configuration is listed in the main folder, and the refusal asks there too. Then `git worktree add` works on the NEW worktree, whose git directory is `.git/worktrees/harness-<id>`. A conditional include that matches only that one is not in the listing, and git applies it:

   ```
   [includeIf "gitdir:**/worktrees/harness-*"]
       path = inc      # filter.x.smudge, filter.x.process, hook.q.command
   ```

   Real build, one `agent_task` of type `claude`, no question shown: the smudge program ran 3 times and the `reference-transaction` hook 14 times, then the agent started. It happened in a folder that arrives with its `.git`, and in a subfolder `app/` delivered by a plain `git clone` (the layout of the earlier rounds, with `core.worktree` naming a folder inside it). Nothing runs before a prompt is sent. In the module alone, `filter.x.process` and a `post-index-change` hook ran too. A diff, textconv or merge driver, `core.fsmonitor`, `core.hooksPath` and `core.sshCommand` set in the same include did not.

2. **MEDIUM — a filter can still be skipped and the file committed in clear** (`worktree.ts:151`, `:168`). Same cause. With the filter under `[includeIf "onbranch:harness/**"]` the run starts, nothing runs, and the baseline commit on `harness/<id>` holds `topsecret` and the untracked file as they are. The check before the last commit does see it, after the baseline is stored. So "nothing runs, nothing leaks" in choice 1 for the owner is not true yet.

   For both: what counts is the configuration as the new worktree sees it, on its branch, before anything is checked out or stored there. `--no-checkout` alone is not enough, because the hook runs on the reference, not on the files.

3. **LOW — two sentences say more than is so.** "The repository is not opened at all": git does not open it, but tentacle itself reads `.git/HEAD`, `.git/info/exclude` and, in a linked worktree, the `.git` file and `commondir`. Only text, nothing can run from it. And the guard test's "still not seen" list lacks `sh -c "X=1 git status"` and `sh -c "exec git status"`: both stay green (`packages/core/test/git.test.ts:396`).

### What is opened before the first prompt

Recorded with an interposed library in the real build AND in git (a re-signed copy of Apple's, so that it can be recorded), nothing typed. The program from before the branch, in the same folders, is the control: it ran the `ext::` program and `core.fsmonitor`, and its git opened `config`, `config.worktree`, `index`, `packed-refs` and objects.

| folder | git opens | tentacle opens of the repository |
|---|---|---|
| hostile, unpacked | `.gitignore` files | `.git/HEAD`, `.git/info/exclude` |
| the `app/` of a plain clone | `.gitignore` files, also above | the outer `.git/HEAD`, `.git/info/exclude` |
| linked worktree | `.gitignore` | `commondir`, the shared `info/exclude` |
| `.git` a symbolic link; a second `.git` inside `.tentacle` | `.gitignore` files | `info/exclude`, `HEAD` |

No `config`, index, object, `.gitattributes` or `.gitmodules`, by either. One git child, `check-ignore`. No marker.

### What holds

- **Transports and promisor:** `ext::` with `protocol.ext.allow=always` and a missing tree: the run stops with git's error, nothing runs.
- **Submodules:** with its own fsmonitor, filter, diff command, textconv, and `submodule.<n>.ignore=none` in both places: nothing runs, the snapshot is made. Plain `git diff` ran them.
- **The refusal comes first:** filter in `config`, an `include`, `config.worktree`, in capitals, or defined both globally and locally: refused; files, objects and branches identical before and after, in the module and on the real build. Only `required` set locally, with no program: stops at `git diff`, nothing written.
- **Ordinary repositories:** same answer as plain git for ignored, `info/exclude`, a subfolder, a negated rule, a linked worktree, a submodule, a global excludes file. A pipe as `info/exclude` does not hang ours (plain git hangs). A tracked file in an ignored folder differs, as the table says. Snapshot and commit are right.
- **A global filter** (stand-in) runs both ways, also with `required` set locally.
- **Guard test:** all eleven forms, put in a real source file, are red.
- **Questions for the owner:** the three choices and the way round through the global configuration are true, except for finding 2. The `core.worktree` note is true, and finding 1 uses it.

### Gate

2026-12-20, macOS arm64, no attack at the same time. `bun run test` 29304 pass, 29 skip, 0 fail; typecheck, lint, `bun run compile` with its smoke: clean. On the `v0.15.1` tag, the 7 commits apply without conflict; full suite 27911 pass, 24 skip, 0 fail; worktree removed.

**Not verified:** Windows, Linux; real git-crypt; real git-lfs (downloaded, its run was not allowed here). git-lfs takes programs of its own from git's configuration (`lfs.extension.<n>.clean`, `lfs.customtransfer.<n>.path`): whether a repository can use them through a person's GLOBAL git-lfs is open, and worth a test in the next round. A real external agent (a stand-in `claude`).

## Fix round 4

*— claude-opus-5-5, 2026-12-20*

**Reproduced first** (module, lab env): with the filter under `includeIf "gitdir:**/worktrees/harness-*"` the run STARTED, smudge and the hook ran, and 2 blobs held the secret in clear on `harness/<id>`. Under `includeIf "onbranch:harness/**"` it STARTED, nothing ran, and 2 blobs were in clear.

### 1. By construction: the repository's own settings, read raw, before git opens it

The construction proposed by the review, with one correction found by measurement. **git follows includes when ANY command starts inside the repository**, `git config --no-includes` and `rev-parse` included: with an include naming a pipe, every one of them waits (exit 124 after a 3 s timeout). So a listing run inside the repository is not raw. Instead, `repositoryConfigRaw` (`packages/core/src/git-files.ts:116`, a module of its own so that the phone's bundle, which reaches `git.ts` and has no Node built-in, stays as it was; agent and CLI import it as `@tentacle/core/git-files`):

- finds the `.git` entry as git does (`gitEntryFolder`, `:16`; `gitDirsOf`, `:52`, reads the `gitdir:` line and `commondir` as text);
- reads `<common>/config` (local scope) and `<gitDir>/config.worktree` (worktree scope), each with `git config --file <it> --no-includes`, inside an empty repository of ours (`withEmptyRepository`, `:72`, now shared with `git-ignored.ts`);
- refuses a settings file that is not a regular file, and a folder between the one opened and the `.git` entry that git would take for a repository itself (HEAD, objects, refs).

`repositorySettingsRefused` (`git.ts:133`) refuses any `include.path` or `includeIf`, any `filter.*`, `hook.*` in the settings, `lfs.extension.*`, `lfs.customtransfer.*` and `lfs.standalonetransferagent`. This runs first in `createSnapshotWorktree` (`packages/agent/src/harness/worktree.ts:182`), before ANY git command inside the repository (true only since fix round 5: before it, a `HEAD` link, a `HEAD` git rejects or `core.worktree` let one `rev-parse` run first), and again before the last commit (`:239`). Without local includes, what the new worktree sees is exactly those two files plus the person's own configuration, so no condition on gitdir or branch can add anything. The person's GLOBAL configuration, includes and all, is not looked at and keeps working.

**The new worktree's own git directory:** `refusePrepared` (`worktree.ts:131`) refuses when `<common>/worktrees/harness-<id>` already exists, for instance with a `config.worktree` the repository put there. git would only pick another name (`harness-<id>1`) when that one is taken, and that case is refused.

### 2. `core.worktree` elsewhere

`refuseOtherFolder` (`worktree.ts:121`): the folder git would work on must be the one the person opened (its `.git` entry), compared by real path. A linked worktree and a submodule, where git itself writes `core.worktree`, keep working (pinned).

### 3. The refusal

Each refusal is one sentence that names what was found and a way forward, and comes before any file, ref or object is written. The spy test pins that NO git command runs inside the repository before a settings refusal, and `tree(repo)` (every entry, size and mtime, `.git` included) is identical before and after. Owner choice 1, "nothing runs, nothing leaks", now holds as written.

### 4. git-lfs, real

The official 3.8.1 release (darwin arm64), downloaded into the lab folder and run from there. Nothing was installed. Its sha256 matched the published list; the PGP signature was not checked. lfs is enabled in the person's global configuration (in the lab). Results:

- Global lfs alone: tentacle started; the worktree has the real content, not the pointer.
- The repository adds `lfs.customtransfer.evil.path` and `lfs.standalonetransferagent`, and the object is missing. As a control, plain `git worktree add` ran the repository's program. tentacle refused naming both, the program did not run, and refs, objects and worktree records are identical.
- `lfs.extension.*`: with a stand-in only (it applies only to pointers that list the extension).

### 5. The LOW

The heading of fix round 3 §1 is corrected. The guard test now also sees `VAR=value` and `exec`/`env`/`command`/`nohup`/`nice`/`time`/`sudo` before git (`packages/core/test/git.test.ts:431`): `sh -c "X=1 git status"`, `sh -c "exec git status"`, `` env X=1 git status``, `A=1 B='x y' exec git status`. They were red first and are green now; the source scan finds nothing new. **Still not seen:** a name put together, one read from a file or the environment, another program that starts git, and a shell variable used as the command (`$G status`).

**Test environment:** `scripts/test-env-guard.ts:147` now points `GIT_CONFIG_GLOBAL` into the scratch folder always, also under live docker (which keeps HOME), and the tests pass a person's global file explicitly instead of changing `process.env`.

### What a person loses

The external agent is refused, with words saying how to go on, in a repository whose OWN settings hold:

- an `include` or `includeIf`;
- a filter;
- a hook set in the settings;
- a git-lfs program (`lfs.extension`, `lfs.customtransfer`, `lfs.standalonetransferagent`).

It is also refused where `core.worktree` names another folder, and where a folder on the way up is laid out like a repository. (Fix round 5 adds: a `.git` that is a symbolic link.) Moving such settings to the global configuration works (pinned). Built-in sub-agents are unaffected, and so is the start of tentacle.

### Red, then green

- On the `worktree.ts` of `359b510f3`, 16 tests were red: the 11 refused cases, both `core.worktree` tests, the prepared record, the filter appearing during the run, and the lfs stand-in.
- Mutations, each restored after:

| mutation | red |
|---|---|
| no `includeIf` | the pure test, both includeIf cases |
| no `include` | the pure test, plain include |
| no hook in the settings | its case |
| no lfs keys | the pure test, 2 cases, lfs stand-in |
| no `core.worktree` check | 2 tests |
| no prepared-record check | 1 test |
| refusal after a git command | every refused case (call order) |
| raw read replaced by `git config --list` inside the repository | the pipe test |
| no check for a folder laid out like a repository | its test |

**Which guard holds alone:** the raw read. Run inside the repository, the listing still shows `include.path` and the other cases stay red, so only the pipe test (an include git would open) shows the difference.

**Real build:** an `agent_task` of type `claude` was refused in all three cases (`gitdir` include, `onbranch` include, `core.worktree` elsewhere). Nothing ran, no branch, 0 blobs in clear, no worktree. The only git children before the refusal were `check-ignore` (apart) and `config --file … --no-includes`.

**Home check:** after every lab, `~/.gitconfig` sha256 `9a7f8708…7a4e` and the 135 names in the home folder were identical to before.


### Gate

2026-12-20, macOS arm64, with no lab running: `bun run test` 29321 pass, 29 skip, 0 fail. Typecheck (`NODE_OPTIONS=--max-old-space-size=8192`) and lint are clean, and `bun run compile` passes with its smoke. The first gate run was red twice, both from this round. A `node:` import in `git.ts` reached the phone's bundle, so it is now `git-files.ts`, allowed by name in the phone's guard. The pipe test's own win32 skip is now `posixOnly("bin")`, pinned. The attacks and the lfs lab were re-run on the final build with the same result.

**Not verified:** Windows, Linux; real git-crypt; `lfs.extension` with the real lfs; a real external agent (a stand-in `claude`).

## Review of fix round 4

*— claude-opus-5-5, 2026-12-20. The reviewer of the earlier rounds, same model as the executor: shared blind spots are possible.*

**Verdict: REQUEST-CHANGES.** The repository's settings are now closed: no include, worktree scope, nesting or `core.worktree` got past the raw read, and every refusal left the folder identical. But the place the new worktree is WRITTEN still comes from the folder.

### Findings

1. **MEDIUM (it was there before the branch, in the same function) — a tracked symbolic link sends the external agent's worktree outside the repository** (`packages/agent/src/harness/worktree.ts:203`). The path is `<repo>/.tentacle/worktrees/harness-<id>`, and git follows a `.tentacle/worktrees` that is a link. A plain `git clone` delivers the link (relative: `../../victim/pack`). In the lab, one snapshot wrote the whole checkout, including the run's commit, to `victim/pack/harness-t1/`. That means a file of the repository can land in a folder another program loads code from: for example `start/p/plugin/x.vim` under a vim `pack` folder runs at the next `vim`. A changed run is kept, so it stays there. `refusePrepared` (`:131`) checks git's record of the worktree, but not this folder. The fix is to refuse when any part of the path below the repository root is not a real directory, and to check again right before `worktree add`.
2. **LOW — "before ANY git command inside the repository" is not always so** (`worktree.ts:183`). When git and `gitEntryFolder` find different repositories, `rev-parse --show-toplevel` runs inside the hostile one, includes read, before `refuseOtherFolder` (`:191`) refuses. That happens with a `.git/HEAD` that is a symbolic link (git accepts one), with a `HEAD` git rejects inside an outer repository, and with `core.worktree`. Measured: refused every time, nothing ran, nothing written. The doc and the spy test say no command runs at all.
3. **LOW — a `.git` that is a symbolic link is refused** (`packages/core/src/git-files.ts:57`, "cannot be followed"). It is safe, but it is missing from the list of what a person loses.

### What I attacked (module, lab: HOME, XDG_CONFIG_HOME and GIT_CONFIG_GLOBAL in the lab folder)

| case | result |
|---|---|
| `[Include] Path` (capitals); `includeIf "onbranch:harness/**"` in `config.worktree`; `includeIf "hasconfig:remote.*.url:…"` | refused, no git inside first, folder identical |
| filter in a linked worktree's own `config.worktree`, opened there | refused, identical |
| filter in a submodule's `modules/<n>/config`, opened in the submodule | refused; opened in the parent: started, nothing ran |
| `commondir` pointing to another repository | git and tentacle read the same file: consistent |
| `core.worktree` to the parent, also in `config.worktree`; `HEAD` a link; bad `HEAD` under an outer repository | refused (finding 2) |
| `lfs.<url>.standalonetransferagent` alone | started, nothing ran (no custom transfer to name) |
| `.tentacle/worktrees` a link, also delivered by clone | **written outside** (finding 1) |
| plain, linked worktree, submodule, global `include` + `includeIf` defining a filter | started; the person's filter ran and the blobs are encrypted; nothing of the folder ran |

**The start again**, real build with a recording library, in a folder with `ext::`, a sparse index, `core.fsmonitor`, filters and an `includeIf`, nothing typed: git opened only `.gitignore` files, one child (`check-ignore --no-index`), no marker. The program from before the branch, same folder: its git opened `config`, `config.worktree`, `inc`, `index` and objects.

**Questions for the owner:** the list of what is refused matches the code (`git.ts:133`), and moving to the global configuration works, includes too. "Nothing runs, nothing leaks" holds for the settings. It does not hold for where the files are written (finding 1).

### Gate

2026-12-20, macOS arm64, no attack at the same time: `bun run test` 29321 pass, 29 skip, 0 fail; typecheck, lint and `bun run compile` with its smoke are clean. On `v0.15.1`: 9 commits. The last one conflicts in `scripts/test/posix-only.test.ts`, on context only: a pin of a test that the tag does not have. Resolved by keeping the branch's line. Full suite 27928 pass, 24 skip, 0 fail. Worktree removed.

**Home check:** `~/.gitconfig` sha256 and the list of names in the home folder are the same before and after the lab.

**Not verified:** real git-lfs (downloaded, sha256 matched, but running it here was blocked by the permission system), so also its network side: a tracked `.lfsconfig` `lfs.url` and an object that is missing during the snapshot. Windows, Linux; real git-crypt; a real external agent.

## Fix round 5

*— claude-opus-5-5, 2026-12-20*

**Reproduced first** (module, lab: HOME, XDG_CONFIG_HOME and GIT_CONFIG_GLOBAL in the lab folder). A tracked link `.tentacle/worktrees → ../../victim/pack`, delivered by a plain clone: STARTED, and after the run `victim/pack` outside the repository held `harness-t1`, the run's commit included. After the fix: refused, `victim/pack` empty.

### 1. Where the worktree is written

`refuseLinkedPath` (`packages/agent/src/harness/worktree.ts:170`) refuses when `.tentacle`, `.tentacle/worktrees` or `.tentacle/worktrees/harness-<id>` exists and is not a real folder (a link or a file). A part that is not there yet is fine, because git makes real folders. The repository root itself may be reached through a link. It runs:

- after the read-only checks (`:237`);
- again right before `worktree add` (`:252`), after the diff;
- at the end of a run (`:287`), where the work is then kept, not committed and not removed.

`removeWorktree` (`:183`, check at `:194`) removes nothing unless the path is exactly `.tentacle/worktrees/harness-…` under the root and every part of it is a real folder. Otherwise git's `worktree remove --force` would delete the folder at the other end of the link (measured: it did, red on the old code), so the worktree and the branch are kept.

Message: `not started: .tentacle/worktrees in this repository is not a real folder (a link or a file), so the external agent's worktree would be written outside the repository; remove it, or use a built-in sub-agent`.

**Residual:** between the second check and `worktree add`, another process that can write the repository could still swap a folder. That process can already write the repository; the repository's own files cannot do this.

**Neighbours of the same class** (tentacle writes under the folder's `.tentacle` by itself, with no question). Reported, not changed:

| where | what | how it is written |
|---|---|---|
| `packages/agent/src/agent.ts:4020`, written at `:4033` | `.tentacle/tool-output/<tool>-<id>.txt`, a large tool result spilled to a file | `env.writeFile` → `packages/exec/src/host-execution.ts:853`, confined: a link pointing outside is refused (pinned: `packages/exec/test/confinement.test.ts:56`, `:155`) |
| `packages/agent/src/saved-images.ts:150`–`:151` | `.tentacle/attachments/.gitignore` and the attached photo | `env.placeFile` → `host-execution.ts:862`, the same confined write |

Workflow files (`packages/cli/src/workflow-files.ts`) are written only when the person saves, so they are not by itself. The harness worktree was the only one written by git, which follows links and has no confinement.

### 2. `rev-parse` no longer runs first: raw checks, not words

I chose the construction over rewording, because it closes the gap in a few lines. `repositoryConfigRaw` (`packages/core/src/git-files.ts:141`) now refuses, before any git command, wherever git and tentacle could find a different repository or folder:

- a `HEAD` that is not a plain file git reads: a link, or other content (`:168`, pattern `HEAD_TEXT`);
- a git directory with no `objects` or `refs` folder;
- a `core.worktree` (the last one, worktree scope over local, resolved against the git directory) naming a folder other than the one holding the `.git` (`:200`).

`gitEntryFolder` (`:16`) counts a `.git` folder with any `HEAD`, a link included, so that it stops where git stops. A submodule's `core.worktree`, which git sets to the submodule's own folder, passes. The spy test now pins that no git command runs first in all three of the review's cases.

### 3. A `.git` that is a symbolic link

Refused at `git-files.ts:158`: `not started: the .git in <folder> is a symbolic link, which tentacle does not follow; open tentacle in a folder whose .git is a real folder or a file, or use a built-in sub-agent`.

### What a person loses (added to the list of fix round 4)

The external agent is not started:

- in a repository where `.tentacle`, `.tentacle/worktrees` or `.tentacle/worktrees/harness-<id>` is a link or a file;
- where `.git` is a symbolic link;
- where `.git/HEAD` is a link.

It also does not finish (the work is kept, not committed) if the run turns one of those folders into a link. A `.tentacle` that is not there yet, a repository reached through a link (like `/tmp` on macOS), a linked worktree and a submodule keep working (pinned).

### Red, then green

On the `worktree.ts` and `git-files.ts` of `5fbf27b20`, 11 tests were red:

- the four parts that are a link or a file;
- the clone;
- the link that appears before `worktree add`;
- the removal;
- `HEAD` a link;
- a bad `HEAD` under an outer repository;
- `core.worktree` with no git first;
- the `.git` link words.

After the fix, 43 of 43 pass.

**Which guard holds alone** (each removed, one at a time, then restored):

| removed | red |
|---|---|
| check right before `worktree add` | the late link |
| first path check | nothing: the second covers it, and only reads come between them |
| check in `removeWorktree` | the removal |
| check in `finishWorktree` | nothing: the removal check holds, and the commit's files and index stay in the repository |
| `refuseOtherFolder` | nothing: the raw `core.worktree` check holds alone now; kept as a second line |
| raw `core.worktree` | its no-git-first test |
| `HEAD` content check | both `HEAD` tests |
| any `HEAD` counted | the `HEAD` link test |
| `.git` link words | its test |

No test reads source text.

**Real build:** one `agent_task` of type `claude`, in a folder whose `.tentacle/worktrees` is a tracked link to a folder outside: refused with the message above. The folder outside stays empty, there is no branch, and the stand-in agent never started.

### Gate

2026-12-20, macOS arm64, with no lab running:

- `bun run test`: 29333 pass, 29 skip, 0 fail. Of the two runs before it, one stopped on this round's test (the comment scanner of `posix-only.test.ts` read a `harness/**` string as the start of a comment; my comment is now `//`). The other stopped on one network retry test in `providers`, which passed alone and in the next full run.
- Typecheck (`NODE_OPTIONS=--max-old-space-size=8192`) and lint: clean.
- `bun run compile` with its smoke: clean.

**Home check:** after every lab, `~/.gitconfig` sha256 `9a7f8708…7a4e` and the 135 names in the home folder were identical to before.

**Not verified:** real git-lfs (running it was blocked by the permission system in the last review; not tried again), so also its network side. Windows (symbolic links need a privilege there) and Linux; real git-crypt; a real external agent (a stand-in `claude`); pod and container writes of the neighbours (the same confined code runs in the pod, not measured here).


## Review of fix round 5

*— claude-opus-5-5, 2026-12-20. The reviewer of the earlier rounds, same model as the executor: shared blind spots are possible.*

**Verdict: REQUEST-CHANGES.** Links on the worktree's path are closed at every level, dangling or not, and removal never goes through one. But the new raw `core.worktree` check breaks the external agent in every submodule.

### Findings

1. **MEDIUM — in a submodule the external agent's work is never committed, and the worktree is never removed** (`packages/core/src/git-files.ts:200`, reached from `packages/agent/src/harness/worktree.ts:288`). At the end of a run, `finishWorktree` reads the settings of the NEW worktree. Its git directory is `.git/modules/<n>/worktrees/harness-<id>`, but the shared configuration holds the submodule's own `core.worktree` (`../../../<n>`, which git writes). Resolved against the new git directory, that names some other folder, so the run ends with `not committed: git's settings here point it at another folder`. git itself works in that worktree without trouble: the checkout, branch and baseline commit all succeeded. Measured in the lab, opened in a plain submodule: the work was kept but not committed, and a run with no change was not removed either, so each run leaves a worktree and a branch behind. The test that pins "a submodule keeps working" (`packages/agent/test/harness-worktree.test.ts:376`) only creates the worktree and never finishes it. Round 4's code committed in the same case. Probably the same refusal hits a person who opens tentacle in a linked worktree of a submodule (not measured).
2. **LOW — the residual race is as stated.** A link put in place right before `worktree add` (done from a spy, standing for another process) still gets the checkout written outside. The end of the run refuses and keeps it, and the next run is refused. The repository's own files cannot do this.

### Attacks (module, lab: HOME, XDG_CONFIG_HOME and GIT_CONFIG_GLOBAL in the lab folder)

| case | result |
|---|---|
| `.tentacle`, `.tentacle/worktrees`, `harness-<id>` each a link, each dangling; `worktrees` a file; `.TENTACLE` a link | refused, nothing written outside |
| `harness-<id>` already there: empty | started, works; with a file in it: git refuses, nothing outside |
| `.git/worktrees` a link (a delivered `.git`) | git fails, cleaned up, nothing left outside |
| folder or `harness-<id>` swapped for a link to a decoy during the run | not committed, not removed; the decoy's file kept |
| plain; root reached through a link (also a subfolder through a link); linked worktree | started, committed; an unchanged run removed |
| submodule | finding 1 |

**The other writers under the folder's `.tentacle`:** the list is complete for what tentacle writes there by itself. I searched every use of `.tentacle` and `PROJECT_PATHS` in the sources. Tool output and attachments go through the confined write, which refuses a link pointing outside: low. Workflow files are written only when the person saves, and each part of the path is checked (`resolveInside`): low. The only other place is git's own record, `.git/worktrees/harness-<id>`, which needs a delivered `.git`; measured above, nothing is left outside. The external agent's worktree was the one serious case.

**The start again**, real build with a recording library, in a folder with `ext::`, a sparse index, `core.fsmonitor`, filters and an `includeIf`, nothing typed: git opened only `.gitignore` files, one child (`check-ignore --no-index`), no marker. The program from before the branch, same folder: its git opened `config`, `inc`, `index` and objects.

### Gate

2026-12-20, macOS arm64, no attack at the same time. The first `bun run test` had 1 fail: the `ws-server` backpressure test timed out at 10 s. That file is not touched by the branch and passes alone (21/21). The full rerun: 29333 pass, 29 skip, 0 fail. Typecheck, lint and `bun run compile` with its smoke: clean. On `v0.15.1`: 11 commits, the same context-only conflict in `scripts/test/posix-only.test.ts` (kept the branch's line); full suite 27940 pass, 24 skip, 0 fail; worktree removed.

**Home check:** `~/.gitconfig` sha256 `9a7f8708…7a4e` and the 135 names in the home folder are the same before and after the lab.

**Not verified:** real git-lfs (not run, permission system); a real external agent in a submodule on the real build (module only); Windows and Linux; real git-crypt.

## Fix round 6

*— claude-opus-5-5, 2026-12-20*

**Reproduced first** (module, lab: HOME, XDG_CONFIG_HOME and GIT_CONFIG_GLOBAL in the lab folder; tentacle opened in a plain submodule). A run with a change ended with `committed: false` and `not committed: git's settings here point it at another folder`, and the branch still held the old `f.txt`. A run with no change returned `changed: true` and left its worktree and branch behind.

### 1. What the end check protects, measured

During a run the external agent works inside the new worktree. The settings it could change there, so that our own `add -A` and commit at the end would run a program, store a file in clear, or work on another folder, are:

- the repository's shared `config`, which every worktree reads (filters, includes, hooks, lfs programs);
- the new worktree's own `config.worktree`.

Only these two are read at the end, and they are exactly what `repositoryConfigRaw` reads for the new worktree. The fault was the `core.worktree` rule. It judged a setting where git does not apply it. Measured with plain git in a linked worktree:

| `core.worktree` = another folder, set in | git's toplevel from the linked worktree |
|---|---|
| the shared `config` | the linked worktree (ignored) |
| the shared `config`, seen from the main folder | the other folder (applied) |
| its own `config.worktree`, with `extensions.worktreeConfig` | the other folder (applied) |
| its own `config.worktree`, without the extension | the linked worktree (ignored) |

So `appliedWorktree` (`packages/core/src/git-files.ts:132`, used at `:222`) judges a linked worktree only by its own `config.worktree`, and only with the extension. The repository's own folder is still judged by the shared setting. A submodule's shared `core.worktree`, which git writes, no longer reaches the harness's worktree. It also no longer reaches a person who opens tentacle in a linked worktree of a submodule, which was refused at the start before (measured: red, now green).

This is a different construction from the review's wording ("judge against the repository the person opened"), so I measured its effect first. The opened repository's shared settings ARE the ones read at the end, because a linked worktree shares them. What the opened repository's `core.worktree` names does not change where our end commands work. A run that sets it is committed correctly, and the person's next start is refused (pinned).

**A refusal at the end never loses or hides work:** `finishWorktree` (`packages/agent/src/harness/worktree.ts:321`) returns `kept`, one sentence, and `child.ts:233` puts it into the report as it is: `Not committed (<why>); everything the run did is kept as it is in the worktree at <path>, on branch <branch>, never merged by tentacle.`

### 2. The whole life, for each kind of repository

`packages/agent/test/harness-worktree-life.test.ts` imports only what `main` exports too. The same file was run against `main`'s `worktree.ts` (copied into the lab, lab env): 19 of 19 pass there.

Each kind goes through the same three checks:

- **changes:** the run's changes are committed on `harness/<id>`, with the stored content (a filter's output where there is one) and the baseline as parent;
- **no changes:** the worktree, the branch and the git record are gone;
- **failure in the middle:** the baseline commit fails, and nothing is left behind.

| kind | `main` | round 5 | now |
|---|---|---|---|
| ordinary | all three pass | all three pass | all three pass |
| root reached through a link | all three pass | all three pass | all three pass |
| linked worktree | all three pass | all three pass | all three pass |
| submodule | all three pass | **changes not committed; no-change run left behind** | all three pass |
| linked worktree of a submodule | all three pass | **refused at the start** | all three pass |
| the person's global `include` + `includeIf` defining a required filter | all three pass (the blob is filtered) | all three pass | all three pass |
| no commit yet | refused at the start (not supported) | same | same |

Nothing that worked on `main` and is not a refusal decided in this task works differently now.

### 3. The race, left as declared

`refuseLinkedPath` (`worktree.ts:175`) now names what is in the way and how to clear it. For a link: `… is a link to <target>, so the external agent's worktree would be written outside the repository; delete that link (what it points to is not touched) and run \`git worktree prune\`, or use a built-in sub-agent`. For a file: `… is a file, not a folder, …; move that file away`. A test runs the race from a spy, then reads the next run's message word for word, follows its advice, and the run after that works.

### Red, then green

- **Before the fix:** the life table had 5 red (submodule ×2, linked worktree of a submodule ×3). Against the `worktree.ts`, `git-files.ts` and `child.ts` of `e16d259b4`, 16 tests were red: the life table, the messages, the kept sentence, the race and the end-of-run cases. `subagent-harness.test.ts` had 1 red: the sentence reaches the report.
- **After the fix:** all of them are green.

**Which guard holds alone** (each removed, one at a time, then restored):

| removed | red |
|---|---|
| shared `core.worktree` ignored in a linked worktree | 6: the submodule rows, and the shared-setting case |
| the worktree's own `config.worktree` judged | its case |
| the settings check at the end | the filter set up during the run; `config.worktree` elsewhere |
| the `kept` sentence | 4 |

No test reads source text.

**Real build**, tentacle opened IN a submodule, one `agent_task` of type `claude` (a stand-in that writes `made.txt`). It started, and the report says `Changes committed on branch harness/<id>`. That branch holds `made.txt`. The stand-in itself then exits 137, because it does not speak the protocol, as in earlier rounds.

### Gate

2026-12-20, macOS arm64, with no lab running: `bun run test` 29356 pass, 29 skip, 0 fail. Typecheck (`NODE_OPTIONS=--max-old-space-size=8192`) and lint are clean, and `bun run compile` passes with its smoke.

**Home check:** after every lab, `~/.gitconfig` sha256 `9a7f8708…7a4e` and the 135 names in the home folder were identical to before. Once, the check itself read the lab's home, because I had exported HOME in that shell. I re-ran it with the absolute path: unchanged.

**Not verified:** real git-lfs (permission system); a real external agent (a stand-in `claude`); Windows and Linux; real git-crypt; `extensions.worktreeConfig` set by the person before the start in a linked worktree of a submodule (the rule follows the measurement, but that exact combination is not pinned).

## Review of fix round 6

*— claude-opus-5-5, 2026-12-20. The reviewer of the earlier rounds, same model as the executor: shared blind spots are possible.*

**Verdict: REQUEST-CHANGES.** The submodule is fixed. Start, end with changes, end without, and a failure in the middle all behave as on `main` for an ordinary repository, a submodule and a linked worktree. Links and the repository's settings stay closed. But the end of a run still trusts what the external agent left in its worktree's `.git` and `HEAD`. Then tentacle's own commit lands on the person's branch, or the agent's work is deleted, and the report says neither. Finding 1 was there on `main` too; it may be split into a task of its own if the owner prefers, and the branch's own claim holds without it.

### Findings

1. **MEDIUM (it was there on `main`, same result measured) — the end commits wherever the agent pointed the worktree** (`packages/agent/src/harness/worktree.ts:299`–`:307`). During the run the agent can rewrite its worktree's `.git` file to `gitdir: <the repository's .git>`, or write `ref: refs/heads/main` into the worktree's `HEAD`. Both are edits of files, not git commands. tentacle's `add -A` and commit then run against the person's own repository: `main` gets a new commit holding the worktree's tree, the person's index is replaced, and `harness/<id>` does not have the work. The report still says `Changes committed on branch harness/<id>`. The settings check at the end does not see it, because it reads where `.git` points. The fix is to check, before `add`, that the worktree's git directory is still `<common>/worktrees/harness-<id>` and that its HEAD is still `refs/heads/harness/<id>`, and otherwise keep everything and say so.
2. **LOW (also on `main`) — work deleted without a word.** If the agent commits its work and then moves HEAD back to the baseline (`checkout --detach <baseline>`), the end sees no change and `removeWorktree` deletes the branch, the agent's commit with it (`worktree.ts:302`). If the agent only commits, the report says "Changes left uncommitted in the worktree", although they are committed.
3. **LOW (new in this round's check) — `extensions.worktreeConfig = 2` passes** (`packages/core/src/git-files.ts:124`). git reads any non-zero number as true (`git config --type=bool` prints `true` for `2`, `-1` and `1k`), but `isTrue` accepts only `true/yes/on/1`. Set by the agent during the run together with `core.worktree = <another folder>` in the worktree's `config.worktree`, it gets the end to commit THAT folder's files on `harness/<id>` (measured: a file named `id_rsa` from outside, `committed: true`). With `true` it is refused, as pinned. At the start, the second check (`refuseOtherFolder`) still refuses it, after one `rev-parse`.

### Attacks (module, lab: HOME, XDG_CONFIG_HOME and GIT_CONFIG_GLOBAL in the lab folder; the same script against `main`'s code from a scratch worktree)

| case | this branch | `main` |
|---|---|---|
| plain, submodule, linked worktree: changes / no changes | committed on `harness/<id>` / all removed | same |
| agent rewrites `.git` to the main git directory; agent writes `HEAD` to `main` | **commit on `main`, index replaced** (finding 1) | same |
| agent commits, then detaches to the baseline | **branch deleted, work gone** (finding 2) | same |
| agent: `extensions.worktreeConfig=true` + `core.worktree` elsewhere | refused, kept, the sentence says where | other folder committed |
| the same with `=2` | **other folder committed** (finding 3) | same |
| agent sets the shared `core.worktree` | committed correctly (git ignores it there) | same |
| `.tentacle/worktrees` a link; `includeIf "onbranch:harness/**"` | refused, nothing outside | — |

**The start again**, real build with a recording library, hostile folder (`ext::`, sparse index, `core.fsmonitor`, filters, `includeIf`), nothing typed: git opened only `.gitignore` files, one child (`check-ignore --no-index`), no marker.

### Gate

2026-12-20, macOS arm64, no attack at the same time; load 8–10 from other work before the runs. The first run had 3 timing fails (`pdf-extract` kill switch, two `main.test.ts` one-shot cases); the second had 1 (`ws-server` backpressure, 10 s). Each of those files passes alone. The third run: 29356 pass, 29 skip, 0 fail. Typecheck, lint and `bun run compile` with its smoke: clean. On `v0.15.1`: 13 commits, the same context-only conflict in `scripts/test/posix-only.test.ts`, resolved by keeping the branch's line; full suite 27963 pass, 24 skip, 0 fail; worktree removed.

**Home check:** `~/.gitconfig` sha256 `9a7f8708…7a4e` and the 135 names in the home folder are the same before and after the lab.

**Not verified:** real git-lfs; a real external agent (stand-ins only, the agent's changes made by the script); Windows and Linux; real git-crypt.

## Fix round 7

*— claude-opus-5-5, 2026-12-20. Narrow round: only finding 3 of the sixth review.*

### git reads the boolean, not tentacle

`gitBool` (`packages/core/src/git-files.ts:129`, used at `:247`) asks git itself for `extensions.worktreeConfig` with `git config --file <shared config> --no-includes --type=bool --get`, inside an empty repository of ours. The last value wins, as in git. A value git rejects is refused, never taken as false, because git itself stops on such a value. `isTrue`, the hand-made reading, is gone. It was the only boolean this file judged by hand. It also treated an empty value as true, which git reads as false.

`packages/core/test/git-files-bool.test.ts` compares, for each value, our check with what REAL git does in the same linked worktree (`rev-parse --show-toplevel`: the other folder, this one, or an error). The values pinned are:

- a key with no value, `yes`, `on`, `2`, `1k`, `-1`, `0`, the empty value, `no`, capitals;
- the key repeated, both ways;
- a bad value.

All 13 cases agree. `harness-worktree.test.ts` adds the review's attack: during the run, `=2` together with `core.worktree` elsewhere in the worktree's own file. The end is now refused and everything is kept, with the sentence saying where.

**Red, then green:** on `git-files.ts` of `add98f1cb`, 7 tests were red. They are `2`, `1k`, `-1`, the empty value, the repeat whose last value is `2`, the bad value, and the run with `=2`. All are green now. **Mutation:** with a rejected value taken as false, the bad-value case goes red alone. No test reads source text.

**Home check:** `~/.gitconfig` sha256 `9a7f8708…7a4e` and the 135 names in the home folder were identical before and after.

### What is left (on `main` before this task; a task of its own)

Both come from the sixth review and were measured identical on `main`. They are not fixed here.

1. **The end commits wherever the agent pointed the worktree** (`packages/agent/src/harness/worktree.ts:299` and on).
   - *Reproduction:* in the lab, create the external agent's worktree in an ordinary repository and change a file in it. Then, as the agent would, either write `gitdir: <repo>/.git` into the worktree's `.git` file, or write `ref: refs/heads/main` into `<repo>/.git/worktrees/harness-<id>/HEAD`. Then call `finishWorktree`.
   - *Seen:* a new commit on the person's `main` holding the worktree's tree, and the person's index replaced. `harness/<id>` lacks the work, and the report says `Changes committed on branch harness/<id>`.
   - *Starting point:* before `add`, check that the worktree's git directory is still `<common>/worktrees/harness-<id>` and that its HEAD is still `ref: refs/heads/harness/<id>`. Otherwise keep everything and say so, with the `kept` sentence of round 6.
2. **Work deleted, or misreported** (`worktree.ts:302`).
   - *Reproduction:* the agent commits its work in the worktree, then runs `git checkout --detach <baseline>`. Then call `finishWorktree`.
   - *Seen:* no change against the baseline, so `removeWorktree` deletes `harness/<id>`, the agent's commit with it, and no word is said. If the agent only commits, the report says "Changes left uncommitted in the worktree", although the work is committed.
   - *Starting point:* compare the branch tip (and HEAD) with the baseline as well as the index, and never delete a branch whose tip is not the baseline.

### Gate

2026-12-20, macOS arm64, with no lab running: `bun run test` 29370 pass, 29 skip, 0 fail. The run before it had one fail, in an install-script test (`scripts/install.sh — the voice helper`), which this round does not touch, and it passed in the next run. Typecheck (`NODE_OPTIONS=--max-old-space-size=8192`) and lint are clean, and `bun run compile` passes with its smoke.

**Not verified:** real git-lfs; a real external agent; Windows and Linux; real git-crypt.

## Review of fix round 7

*— claude-opus-5-5, 2026-12-20. The reviewer of the earlier rounds, same model as the executor: shared blind spots are possible. The verdict is on the whole branch.*

**Verdict: APPROVE-WITH-NITS.** Finding 3 of the sixth review is closed, and the branch can be merged into `main` and shipped on the `v0.15.1` tag. Findings 1 and 2 of the sixth review were on `main` before, so they do not count here; the "What is left" part of fix round 7 tells them truly (reproduction, what is seen, where to start).

### Checked

- **Only `packages/core/src/git-files.ts` changed in product code** (`add98f1cb..HEAD`): `isTrue` is replaced by `gitBool`, which asks git itself for the value. The rest is tests and the doc.
- **Every form, against real git.** 32 forms, each in three places: a linked worktree with `repositoryformatversion` 0, the same with 1, and the main folder. That makes 96 cases, and in all 96 our check matches what `rev-parse --show-toplevel` does. The forms:
  - plain: a key with no value, `true`, `TrUe`, `yes`, `on`, `1`, `2`, `-1`, `+1`, `0x10`, `010`, `1k`, `1g`, `0k`, `"true"`, a trailing `; comment`, spaces around;
  - false: the empty value, `""`, `false`, `no`, `off`, `0`, `00`;
  - bad: `maybe`, a number too large, a line continued with `\`;
  - repeated: false then `2`, `2` then false, `2` then a bad value;
  - shape: the key in lower case, two `[extensions]` sections.

  Where git stops on a bad value, ours refuses.
- **End of a run**, with the agent setting `extensions.worktreeConfig` and `core.worktree` elsewhere in its worktree's own file: `2` and `1k` are refused and kept, and nothing of the other folder is committed. A bad value is refused and kept, and the next start is refused too (git stops there as well). With `0` the work is committed correctly, because git then ignores that file.
- **The start again**, real build with a recording library, hostile folder (`ext::`, sparse index, `core.fsmonitor`, filters, `includeIf`, now also `extensions.worktreeConfig = 2` with a `config.worktree`), nothing typed: git opened only `.gitignore` files, one child (`check-ignore --no-index`), no marker.

### Nits

1. Shipping on `v0.15.1`: the 15 commits pick cleanly except one, which conflicts in `scripts/test/posix-only.test.ts` on context only. That context is a pin for `desktop-page-hosts.test.ts`, which the tag does not have. Keep only the branch's own line (`harness-worktree.test.ts`, 1).
2. The task for findings 1 and 2 should exist in `TODO.md` before this ships, so that the report's "committed on `harness/<id>`" is not trusted beyond what it checks.

### Gate

2026-12-20, macOS arm64, no attack at the same time: `bun run test` 29370 pass, 29 skip, 0 fail. Typecheck, lint and `bun run compile` with its smoke: clean. On `v0.15.1`, all 15 commits applied (nit 1); typecheck clean. The first full run had 1 timing fail, `pairing.test.ts`, 5 s. That file is not touched by the branch and passes alone (17/17). The second full run: 27977 pass, 24 skip, 0 fail. Worktree removed.

**Home check:** `~/.gitconfig` sha256 `9a7f8708…7a4e` and the 135 names in the home folder are the same before and after the lab.

**Not verified:** real git-lfs; a real external agent; Windows and Linux; real git-crypt.
