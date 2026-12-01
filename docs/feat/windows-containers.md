# feat/windows-containers — Docker/Podman from native Windows: named-pipe engines and the workspace-mount gate on Windows paths (slice W8)

> **Status:** implementation (APPROVED — orchestrator decisions below, owner-delegated)
> **Branch:** `feat/windows-containers`
> **Size:** L (re-sized from the TODO's M: the security gate was not in W8's eval row, triage `windows-support.md:572`) · **Blast:** load-bearing (§7 "a pod is not trusted" / "model stays on the laptop": the mount is the first thing the laptop gives a container) · **Suited:** Opus plans and reviews (fresh-context Review mandatory); a strong model executes
> **Changelog:** `changelog.d/windows-containers.added.md` — `- **Docker and Podman from native Windows.** …` (engines over named pipes; the folder is mounted at `/mnt/<drive>/…`)

## Context

*— claude-opus-5-5, 2026-12-01*

Slice W8 of `docs/eval/windows-support.md:364` (owner 2026-12-01 «Sì procedi», TODO.md:36), widened by the
native triage (`windows-support.md:572`, `.tentacle/tmp/windows-recount/TRIAGE.md` rows 5 and 19): on native
Windows, `run --engine docker|podman` cannot work today, for three reasons.

1. **No named-pipe engine endpoint.** Docker Desktop listens on `\\.\pipe\docker_engine` (its contexts:
   `npipe:////./pipe/dockerDesktopLinuxEngine`), Podman machine on `\\.\pipe\podman-machine-default`
   (`CONTAINER_HOST=npipe:////./pipe/…`). The resolver knows `unix|tcp|ssh` only
   (`packages/docker/src/engine-endpoint.ts:230-248`), the default context is `/var/run/docker.sock`
   (`:122-129`), and podman discovery has darwin + Linux rows only (`podman-endpoint.ts:47-79`).
2. **The workspace-mount gate is POSIX-only — a security gate.** `planWorkspace` refuses every Windows
   path (`workspace-mount.ts:671-678`, `startsWith("/")`), and all its comparisons are `/`-based
   (`isInside` `:598-600`, `SYSTEM_DIRS` `:606-635`, mask re-rooting `:728-733`, the hide-file walk
   `:288,:420-442`, `caseAliasedFiles` `:159`). It fails closed today (34 native fails: `cli/main` 23,
   `cli/workspace-io` 10, `hop-prompt-facts` 1). W2 deliberately left it whole (D2,
   `docs/feat/windows-platform-core.md:162-171`). **Red-team finding:** lifting only the absolute-path
   refusal would open a hole — the IO half feeds the case check through
   `h.path.startsWith(\`${source}/\`)` (`engine-select.ts:420-423`), which on win32 matches nothing, so a
   hidden FILE (the API key file) inside the folder would get a `/dev/null` mask that another spelling
   bypasses through the case-insensitive share (the macOS mechanism, `workspace-mount.ts:130-137`) **without
   the refusal that protects it on macOS**.
3. **Dial errors** (`docker/byte-duplex` 2): Bun on win32 reports an mTLS rejection as an error
   `…TLSV1_ALERT_CERTIFICATE_REQUIRED` rather than a clean close, so the cert.pem hint
   (`byte-duplex.ts:335-341`, only when `error === undefined`) is lost; and a unix dial to a plain file
   gives `ECONNREFUSED` (not `ENOTSOCK`), so the message says "nothing is listening" (`:60-71`).

Constraints: no live engine on the family PC (owner 01/12: no WSL2/Podman install there) — everything is
proven with fakes, natively where IO is involved; the live smoke (Podman + Docker on the owner's Surface)
is stated unverified in Review and does not block.

**Repro** (planner, Mac, 2026-12-01, `.tentacle/tmp/windows-containers/repro.ts` — the pure functions fed
Windows inputs; the native fails are the triage's, on main 954a1e6c, `windows-support.md:588`):

```ts
// imports from packages/{cli,docker}/src via relative paths
const base = { engine: "docker", endpointLocal: true, noMount: false,
  cwd: "C:\\Users\\u\\proj", realCwd: "C:\\Users\\u\\proj", home: "C:\\Users\\u",
  configDir: "C:\\Users\\u\\.config\\tentacle", hide: [], binDir: "/usr/local/bin", entries: ["a.txt"] };
show("1", () => planWorkspace(base));
show("2", () => resolveEngineEndpoint({ env: { DOCKER_HOST: "npipe:////./pipe/docker_engine" }, readFile: () => undefined }));
show("3", () => resolveHostEndpoint("npipe:////./pipe/podman-machine-default", "CONTAINER_HOST"));
show("4", () => resolveEngineEndpoint({ env: {}, homeDir: "C:\\Users\\u", readFile: () => undefined }));
show("5", () => podmanSocketCandidates({ env: {}, platform: "win32", tmpdir: "C:\\T", exists: () => false, listDir: () => [], readFile: () => undefined }));
show("7", () => ["C:\\Users\\u\\proj\\Key"].filter((p) => p.startsWith(`${source}/`)));  // engine-select.ts:422
```
```
1 planWorkspace(C:\Users\u\proj) → {"kind":"refuse","message":"cannot mount \"C:\\\\Users\\\\u\\\\proj\": not an absolute path"}
2 DOCKER_HOST=npipe:////./pipe/docker_engine → throws: unsupported Docker host scheme in npipe:////./pipe/docker_engine (DOCKER_HOST): use unix://, tcp:// (TLS) or ssh://
3 CONTAINER_HOST npipe → throws: unsupported Docker host scheme in npipe:////./pipe/podman-machine-default (CONTAINER_HOST): …
4 default context, no env (any platform) → {"kind":"unix","path":"/var/run/docker.sock","local":true,"source":"context \"default\""}
5 podman candidates on win32 → ["/run/podman/podman.sock"]
7 engine-select filter keeps the hidden file? → []
```

## Implementation

*— claude-opus-5-5, 2026-12-01*

### Load-bearing assumption

**Every engine flow tentacle runs completes over a byte stream that is full-duplex but may lack a
write-side half-close** — because a Windows named pipe has no FIN, and the dialer will be the same
`Bun.connect({ unix })` (`byte-duplex.ts:357-377`). Evidence: (a) `Bun.connect({unix})` on a
`\\.\pipe\…` path echoes bytes on the PC (`windows-support.md:522`, probe `bun-connect-pipe` PASS,
`docs/feat/windows-ci.md:164`); (b) the binary upload never needs stdin EOF: it runs
`head -c <N> > tmp` (`packages/cli/src/pod-binary.ts:303-329`); (c) the daemon channel's close is
`end()` then `close()` (`packages/docker/src/exec-channel.ts:193-196`), so a missing FIN degrades to a
full close, which the engine reports as EOF to the daemon anyway; (d) HTTP over the duplex is
Content-Length/chunked framed (`http-conn.ts:186,300` end the reader on the response's own framing).
**Unproven natively:** what `end()` does on a Bun pipe client (half-close, full close, or a no-op until
`close()`), and that a hijacked exec stream + `/_ping` + `/info` round-trip over a pipe. **Execution step 0
proves it first** with the fake pipe engine (Tests T-A1); if `end()` turns out to *drop queued bytes*,
STOP and amend the plan (the cure would be: on `npipe`, `end()` = flush-then-no-op, close on `close()`).

### Preconditions

- One dialer seam: `dialerFor` (`packages/docker/src/engine-dialer.ts:11-13`) is used by the CLI wiring and
  the exit-net child alike; `socketDialer` takes `{ unix: path }` (`byte-duplex.ts:357-359`). A new
  endpoint kind needs only the resolver, the dialer's `where`/`dialError`, the label and the kept-index URL.
- Endpoint precedence is pure and injected (`engine-endpoint.ts:70-97`: context > `DOCKER_HOST` >
  `DOCKER_CONTEXT` > `currentContext` > default); a context's `Host` goes through the same
  `hostEndpoint` (`:206-219`), so `npipe://` in a Docker Desktop context is covered by the scheme switch.
- Podman ignores `DOCKER_HOST` on purpose and honours `CONTAINER_HOST` then discovery
  (`podman-endpoint.ts:82-112`); discovery is injected (`exists`, `listDir`, `platform`), wired from
  `engine-select.ts:248-262` and `preview-resolver.ts:51-56`.
- A kept workload re-dials from the URL stored at create (`engine-select.ts:288-297` `endpointUrl`,
  `:321-325`, `:639-640` `resolveHostEndpoint(options.host, …)`): a new kind must round-trip there.
- The mount plan is pure and decided before anything is created and before Ink (`main.ts:1986-2034`,
  `hop-targets.ts:448-460` — the same `laptopWorkspaceInput` → `planWorkspace` pair); every compared path
  is a realpath resolved in the IO half (`engine-select.ts:367-373`, `:468`, `:496`).
- The post-start probe re-checks in the container that the target is a non-empty writable dir and every
  mask is present and empty, and the host removes the container otherwise
  (`workspace-mount.ts:895-950`, wired at `engine-docker.ts:264`).
- `/info` is already fetched for a mounted create, and a failure degrades to "no facts"
  (`engine-docker.ts:178-186`); `facts.desktop` = Docker Desktop (`workspace-mount.ts:825-840`).
- W2's platform path helpers exist and fold case on win32: `isWithinDir`, `isStrictlyInside`,
  `isRootPath`, `tildeForm` (`packages/core/src/platform/paths.ts:54-100`).
- W5's win32 test pattern: inject `platform: "win32"` for the pure rows, and let real-IO tests use the
  host's native endpoint (a pipe on win32, a unix socket elsewhere) so no test is skipped on either OS
  (`packages/cli/test/control-socket.test.ts:185-190`). `posixOnly` (`scripts/test/support/posix-only.ts`)
  is NOT used for anything this task fixes.
- The test guard sets `DOCKER_HOST=unix://<NONEXISTENT>/docker.sock` on every OS
  (`scripts/test-env-guard.ts:68-71`); on win32 `NONEXISTENT` is a `C:\…` path, which a POSIX-only
  `unix://` parser rejects as "not absolute" (`engine-endpoint.ts:233-238`).

#### Orchestrator decisions (owner-delegated; the recommended option, approved)

- **OD1 — a distinct endpoint kind `npipe`**, not a `unix` endpoint with a pipe path: labels, the kept
  URL (`npipe:////./pipe/<name>`), the dial errors and the "is this local" rule stay honest. Only the
  LOCAL pipe namespace is accepted (`\\.\pipe\<name>`); a remote `\\server\pipe\…` is refused with a hint.
- **OD2 — platform as an input** (`ResolveEndpointInput.platform?`, defaulting to the POSIX row): on win32
  the `default` context is `npipe:////./pipe/docker_engine`. Both production callers pass
  `io.platform`; a test pins each.
- **OD3 — Podman discovery on win32 is the pipe list**, no spawn of `podman machine inspect` (discovery
  stays pure and CLI-free, like darwin/Linux): candidates `\\.\pipe\podman-machine-default`, then every
  other `podman-*` entry of `listDir("\\\\.\\pipe\\")`, sorted. A machine named `foo` serves
  `\\.\pipe\podman-foo`, so the list covers `inspect`'s answer. If the PC shows `existsSync`/`readdirSync`
  cannot see pipes (step 0), keep the default name only and say `CONTAINER_HOST` in the not-found error.
- **OD4 — accepted risk, same as the docker CLI: the pipe namespace is machine-global**, so another local
  user could create `docker_engine`/`podman-*` while the real engine is down and impersonate it. This does
  NOT weaken a §7 rule: the key never goes to the engine or the container (`ProxyModelProvider`), every
  pod-requested laptop effect stays gated on the laptop, and an impostor engine mounts nothing (the bind is
  done by whoever serves the pipe). What it can see is what any untrusted pod sees. Documented in
  `docs/guide` (running on Windows) and as debt (a pipe-server-owner check via `GetNamedPipeServerProcessId`
  ffi), not built here.
- **OD5 — the mount target on win32 is `/mnt/<drive>/<rest>`** from the realpath (`C:\Users\u\proj` →
  `/mnt/c/Users/u/proj`): the WSL convention, so the same project shows the same container path from WSL
  and from native Windows, and it is stable across `C:\` vs `c:\` spellings. A source that is not on a
  drive letter (UNC `\\server\share`, a mapped network drive that realpaths to UNC, `\\?\Volume{…}`,
  `\\.\…`) is REFUSED ("cannot mount a network or device path"). `\\?\C:\…` and `\\?\UNC\…` are
  normalised first (to `C:\…` / refused as UNC).
- **OD6 — the engine's bind SOURCE is per engine, chosen at create time from `/info`**: Docker Desktop
  (`facts.desktop`) and unknown facts → the Windows path (Docker Desktop's API translates it); otherwise
  (Podman machine / any WSL-VM engine) → `/mnt/<drive>/<rest>`. The plan's `source` stays the laptop
  realpath (labels, messages, comparisons). A wrong guess is caught by the existing probe (empty mount →
  exit 5, container removed) — never a silent mount of the wrong thing.
- **OD7 — case on win32 is assumed insensitive, without trusting `lstat` ids**: every hidden FILE whose
  name has a letter (or any non-ASCII) is "case-reachable" on win32 (so the API key file inside the folder
  is refused outright and a user-added file needs `--confirm-mount`, as on macOS). No dependence on what
  `ino` Bun reports on NTFS (a per-path `ino` would fail OPEN). Cost: a per-directory case-sensitive NTFS
  dir (rare, WSL-made) over-refuses — accepted, fails closed.
- **OD8 — a directory mask is VERIFIED per run on win32**: "a dir mask holds under every spelling" was
  verified live on macOS only (`workspace-mount.ts:132-136`). On win32 the plan marks the mount
  `caseInsensitive`, and the probe also checks the case-swapped spelling of each dir mask: if it exists it
  must be an empty dir (exit 7, container removed). The swapped spelling is computed on the laptop and
  passed as a positional arg (no `tr` in the image). POSIX probe unchanged.
- **OD9 — `.tentacle/hide` patterns match case-insensitively on win32** (git's `core.ignorecase` default
  there): strictly more hiding; POSIX unchanged.
- **OD10 — `apiKeyFileOf` accepts `\` in a path on win32** (bare and double-quoted words; `` ` ``, `$`
  other than `$HOME`, `%` still mean "cannot name the file"): `cat C:\keys\k` and `cat .\key.txt` are named
  and hidden, instead of a "NOT hidden" warning. POSIX regex unchanged.
- **OD11 — dial errors**: an error whose code/message contains `CERTIFICATE_REQUIRED` gets the cert.pem
  hint on every OS; on win32 a `unix` `ECONNREFUSED` says "nothing is listening on X (or it is not a
  socket)". `npipe`: `ENOENT` → "Docker Desktop is not running / `podman machine start`"; `EACCES`/`EPERM`
  → "permission denied on the engine pipe — is your user in the `docker-users` group?"; `EBUSY` → "the
  engine pipe is busy — retry" (no retry loop; debt). The test guard points `DOCKER_HOST` /
  `CONTAINER_HOST` at `npipe:////./pipe/tentacle-test-guard-nonexistent` on win32.
- **Out of scope (debt):** Docker Desktop in *Windows-containers* mode (the Linux image pull fails with the
  engine's own error); a pipe-owner check (OD4); `EBUSY` retry; WSL-made case-sensitive dirs (OD7).

### Design

**A. Engine endpoints over named pipes** (`@tentacle/docker`, cross-module).
- `EngineEndpoint` gains `{ kind: "npipe"; path: string /* \\.\pipe\name */; local: true; source }`.
- `hostEndpoint` (`engine-endpoint.ts:224-249`): `case "npipe"` — strip `npipe:`, turn `/` into `\`,
  collapse the leading run of separators to `\\`, require `^\\\\\.\\pipe\\[^\\]+$` (case-insensitive), else
  throw ("an npipe host must name a local pipe, e.g. npipe:////./pipe/docker_engine"). On win32, a `unix://`
  that is not `/`-absolute says "use npipe://" in its error.
- `defaultContext` on win32 → `npipe` `\\.\pipe\docker_engine`, source `context "default"`.
- `endpointLabel` / `endpointUrl` (`engine-endpoint.ts:328-336`, `engine-select.ts:288-297`):
  `npipe:////./pipe/<name>` — the same string `hostEndpoint` parses back (round-trip test).
- `podmanSocketCandidates` win32 row (OD3); the not-found error names `podman machine start` and
  `CONTAINER_HOST=npipe:////./pipe/…`; `resolvePodmanEndpoint` returns `npipe` for a found pipe.
- `SocketEndpoint` = `unix | tcp | npipe`; `socketDialer` dials `npipe` with `{ unix: ep.path }`
  (Bun's pipe path); `where()` prints the pipe; `dialError` per OD11. `dialerFor` unchanged.

**B. The mount gate on Windows paths** (`cli/workspace-mount.ts`, pure; `platform` is a field of
`WorkspaceInput`, never a read of `process`). POSIX rows stay byte-for-byte today's.
- `WorkspaceInput.platform` (required). Internal path ops become platform-aware through W2's helpers:
  `isInside` → `isStrictlyInside(c, p, platform)`, `isWithin` → `isWithinDir`.
- **Exact re-rooting, fold-checked**: on win32 every compared path is a `realpathSync.native` result (one
  canonical case). A mask is placed at `target + "/" + rel` where `rel` comes from an EXACT
  (case-sensitive) `source + "\"` prefix, `\` → `/`. If a hidden path is fold-inside but not
  exact-inside (spelling drift, or a Unicode lower-casing that changes length — `foldRaw` assumes
  length-preserving, `paths.ts:29-32`), the plan REFUSES ("cannot place the mask for X") — never a mask at
  a guessed path (the engine would create that path and the probe would pass).
- New pure `workspaceTargetFor(realCwd, platform): string | undefined` — POSIX: `undefined` unless
  `/`-absolute (today's rule, the logical cwd stays the target); win32: normalise `\\?\` (OD5), then a
  drive path → `/mnt/<lower drive>/<rest with />`, anything else → `undefined` → refuse with the OD5
  message. NUL → refuse (today's `:672`).
- `dangerOf` on win32: home / holds-home / inside-a-hidden-dir as today (fold-aware); "a system
  directory" = a drive root (`isRootPath`) or `<drive>:\Windows`, `\Program Files`,
  `\Program Files (x86)`, `\ProgramData` (folded compare). `BINARY_DIRS` stays a POSIX-source rule; the
  binDir-vs-target check (`:697-702`) applies unchanged to the `/mnt/…` target.
- `caseAliasedFiles(paths, fs, platform)`: split at the last `/` or (win32) `\`; on win32, OD7 (letter or
  non-ASCII ⇒ aliased) without calling `fs.id`.
- Hide file: `loadHideFile` / `resolveHideFile` build paths with the platform separator and compare with
  the platform helpers; regexes get the `i` flag on win32 (OD9). Patterns themselves stay `/`-separated
  (gitignore syntax); `rel` passed to `hidesPath` stays `/`-joined.
- `WorkspaceMount.caseInsensitive?: true` (win32). `workspaceProbeCommand` adds, for each dir mask when
  set, an arg `c:<target-path with the last component case-swapped>` (skipped when the swap equals the
  name); the script: `c:*) [ ! -e "$m" ] || { [ -d "$m" ] && [ -z "$(ls -A "$m" 2>/dev/null)" ]; } || { echo "mask $m is not empty"; exit 7; }`.
- New pure `workspaceBindSource(source, facts, platform)` (OD6); `workspaceMounts(mount, bindSource)`.
- `attachCwdWarning(workspace, cwd, platform)`: on win32 compares against `workspaceTargetFor(cwd)` (the
  caller passes the native realpath).
- `apiKeyFileOf(command, platform)` / `hideList(…, platform)` / `keyFileUnknownOwners(config, platform)`
  per OD10.

**B-IO.** `laptopWorkspaceInput` (`engine-select.ts:354-450`) takes `platform` (default
`process.platform`), resolves with `realpathSync.native` on win32 (8.3 names, junctions, canonical case;
JS `realpathSync` elsewhere, unchanged), passes it to `loadHideFile`/`nodeHideFs` too, and replaces the
`startsWith(\`${source}/\`)` filter (`:422`) with `isStrictlyInside(h.path, source, platform)`.
`engine-docker.ts` passes `bindSource` into `containerBody` from the facts it already fetches.
`engine-runtime.ts:1038` passes the platform and the realpath'd cwd.

**C. Dial errors + guard** per OD11 (`byte-duplex.ts`, `scripts/test-env-guard.ts`).

### Files

Dependency order (no protocol, daemon, client or TUI change; no on-disk format change — the kept index
already stores the endpoint as a URL string):

1. `packages/docker/src/engine-endpoint.ts` — `npipe` kind, scheme, win32 default, label.
2. `packages/docker/src/podman-endpoint.ts` — win32 candidates, `npipe` result, error text.
3. `packages/docker/src/byte-duplex.ts` — `SocketEndpoint`, `where`, `dialError` (OD11), mTLS hint.
4. `packages/cli/src/workspace-mount.ts` — B (platform-aware gate, target/bind-source, probe, key file).
5. `packages/cli/src/engine-select.ts` — `endpointUrl`, `platform` to `resolveEngineEndpoint`,
   `laptopWorkspaceInput` (native realpath, `:422` filter).
6. `packages/cli/src/preview-resolver.ts` — pass `platform` (`:49`).
7. `packages/cli/src/engine-docker.ts` — `bindSource` into `containerBody` (`:111`, `:178-195`).
8. `packages/cli/src/engine-runtime.ts` — `attachCwdWarning` call (`:1038`).
9. `packages/cli/src/main.ts`, `packages/cli/src/hop-targets.ts` — pass `platform` to `hideList` /
   `keyFileUnknownOwners` / `laptopWorkspaceInput` (`main.ts:1993-2002`, `hop-targets.ts:449`).
10. `scripts/test-env-guard.ts` — win32 `npipe` guard values.
11. Tests (below); `docs/guide/running.md` (Windows: engines, `/mnt/<drive>` target, OD4 note);
    `changelog.d/windows-containers.added.md`.

### Failure modes

| Case | Converges to |
|---|---|
| Engine not running (pipe absent) | `ENOENT` → actionable "not running / `podman machine start`" (OD11); nothing created |
| Pipe busy / denied | message naming `docker-users` / retry; nothing created |
| `end()` on a pipe is not a half-close | flows still finish (load-bearing §); a byte-loss outcome → STOP and amend |
| Remote `\\server\pipe\x` in `DOCKER_HOST` | refused at resolve, before any dial |
| Impostor engine on a squatted pipe | OD4: sees what an untrusted pod sees; no key, no laptop effect ungated, no real mount |
| Docker Desktop in Windows-containers mode | the engine's own pull/create error (debt) |
| cwd on UNC / mapped drive / `\\?\Volume` / device path | refused, nothing created (OD5) |
| `\\?\C:\…` realpath | normalised; the same gate as `C:\…` |
| cwd typed `c:\users\U\proj`, realpath `C:\Users\u\proj` | target from the realpath: one stable `/mnt/c/Users/u/proj` |
| cwd is (or holds) home, a drive root, `C:\Windows`… | `danger` → y/N or `--confirm-mount` (as POSIX) |
| cwd inside config dir / `~\.ssh` (any case spelling) | refused (fold-aware `isWithinDir`) |
| Junction / symlink in the cwd pointing at `~\.ssh` | the native realpath is compared, as POSIX does with symlinks; a link left inside the mount points at a Windows path that does not exist in the container |
| API key file inside the folder | refused, never overridable (OD7 — every letter name is case-reachable) |
| User-added hidden file inside the folder | refused unless `--confirm-mount`, then warned (as macOS) |
| Dir mask bypassed by another spelling through the share | probe `c:` arg fails → exit 7 → container removed (OD8) |
| Hidden path fold-inside but not exact-inside | refuse ("cannot place the mask"), never a guessed mask path |
| Wrong bind-source form for the engine | probe exit 5 (empty) or the create error → container removed / nothing created |
| `/info` fails | no facts → Windows-path bind source; the probe still decides |
| `.tentacle/hide` written `Secrets/`, folder `secrets` | hidden on win32 (OD9) |
| `run` on POSIX | byte-for-byte today's plans, probe args and errors (pinned by the unchanged POSIX tests) |

### Tests

Red before green (§9): each new test is shown failing on main first, on its **property** assertion (not
an import/type error — add the new parameter as optional-unused first if needed to get a clean red).
Iterate per file on the Mac; the IO tests also run natively on the PC.

**Execution step 0 (native, before code):** in `%USERPROFILE%\tentacle-w2` (detached at this branch, from a
bundle) and a scratch dir of the executor's own, run `probe-w8.ts` (paste script + output in Execution):
(P1) a `Bun.listen({ unix: "\\\\.\\pipe\\tentacle-w8-<rand>" })` HTTP fake answering `GET /_ping`,
`GET /info`, and a hijacked `POST /exec/x/start` echo; dial with `Bun.connect({ unix })`; then `end()`
while the server still writes — record: bytes delivered, does the server see EOF, does the client keep
reading; (P2) `existsSync` and `readdirSync("\\\\.\\pipe\\")` see that pipe; (P3)
`realpathSync.native` of a junction, an 8.3 short name, a `c:\`-lower-cased path, and a `subst` drive (if
`subst` needs no admin) — any `\\?\` prefix in the output?; (P4) `lstatSync(…,{bigint:true})` `dev:ino` of
`Key` vs `kEY` (informative only: OD7 does not depend on it).

- **T-A1 (`docker/test/npipe-engine.test.ts`, real IO, both OSes):** a fake engine on the host's native
  local endpoint (pipe on win32, unix socket elsewhere — the W5 pattern); `DockerClient` over
  `dialerFor(endpoint)` does `ping`, `info`, and a hijacked exec round-trip; on win32 the endpoint is
  `kind: "npipe"`. Red on main on win32 (no `npipe` kind → resolve throws).
- **T-A2 (`engine-endpoint.test.ts`, pure):** `npipe:////./pipe/docker_engine`, `npipe://\\.\pipe\x` →
  `\\.\pipe\…`; a Docker Desktop context `Host: npipe:////./pipe/dockerDesktopLinuxEngine`; remote
  `npipe:////server/pipe/x` and empty name refused; win32 default context = `docker_engine`, linux/darwin
  default unchanged; `endpointLabel`/`endpointUrl` → `hostEndpoint` round-trip.
- **T-A3 (`podman-endpoint.test.ts`, pure):** win32: default pipe first, other `podman-*` pipes sorted,
  non-podman pipes ignored; not found → the error names `podman machine start` and
  `CONTAINER_HOST=npipe:…`; `CONTAINER_HOST=npipe:…` honoured.
- **T-C (`byte-duplex.test.ts`):** a `CERTIFICATE_REQUIRED` close error → the cert.pem hint (injected
  error, so it runs on every OS); win32 `ECONNREFUSED` text; `npipe` `ENOENT`/`EACCES`/`EBUSY` texts
  (injected errors). The two existing native fails go green on the PC.
- **T-B1 (`workspace-mount.test.ts`, pure, `platform: "win32"`):** mount of `C:\Users\u\proj` → target
  `/mnt/c/Users/u/proj`, masks re-rooted with `/`; `\\?\C:\…` same plan; UNC, `\\?\UNC\…`,
  `\\?\Volume{…}`, `\\.\x` refused; home / holds-home / drive root / `C:\WINDOWS` (any case) → danger;
  cwd = config dir or `~\.SSH` (other case) → refused; a hidden path fold-inside but not exact-inside →
  refused (mutation: place the mask at the folded rel ⇒ the test fails).
- **T-B2 (security, pure):** win32, the API key file inside the folder → refuse (non-overridable); a
  user-added file → refuse without `--confirm-mount`, proceed + warning with it; `caseAliasedFiles` on
  win32 never calls `fs.id` (spy) and flags `Key`, `.env`, `é`; a digits-only name is not flagged.
  **Mutation:** restore the `startsWith(\`${source}/\`)` filter in `engine-select.ts` ⇒ the IO test below
  fails.
- **T-B3 (`workspace-io.test.ts`, real IO, both OSes):** `laptopWorkspaceInput` on the host's real temp
  dirs; on win32 additionally: a junction in the cwd to a hidden dir resolves to the target's realpath and
  is masked there; an 8.3 spelling of the cwd gives the same plan; the hidden key FILE inside the cwd lands
  in `caseAliased`. The 10 current native fails go green **without** weakening an assertion — expected
  targets come from `workspaceTargetFor`, never from a relaxed matcher.
- **T-B4 (probe, pure):** win32 `caseInsensitive` mount → one `c:` arg per dir mask with the swapped last
  component; POSIX args unchanged (snapshot of today's argv). Run the script itself with `sh` on the Mac
  (as the existing probe tests do, if they do; else a pure argv test only) for: swapped path absent → ok;
  present and empty → ok; present and non-empty → exit 7.
- **T-B5:** `workspaceBindSource` rows (POSIX identity; win32 Desktop / unknown → Windows path; win32
  non-Desktop → `/mnt/c/…`); `containerBody` carries it; `attachCwdWarning` win32: same project in another
  case → no warning, another folder → warning; `apiKeyFileOf` win32 rows (OD10) + POSIX rows unchanged;
  `.tentacle/hide` `Secrets/` hides `secrets` on win32 only.
- **T-guard:** `scripts/test` asserts the guard's win32 values are `npipe:` URLs at a nonexistent pipe.
- **Native gate:** on the PC, the touched files (`docker/test/*endpoint*`, `byte-duplex`, `npipe-engine`,
  `cli/test/main`, `workspace-io`, `workspace-mount`, `hop-prompt-facts`) — expect the 36 W8 fails gone and
  no new fail; then `bun run check` on the Mac (POSIX baseline: all pass except the five opt-in skips).
- **Not verified here (state in Review):** a live Docker Desktop / Podman machine — the real bind-source
  translation (OD6), the dir-mask behaviour through the share (OD8), `end()` against a real engine. The
  live smoke on the owner's Surface: `run --engine podman --rm` with a small image from a folder holding a
  `.ssh` dir and a key file (expect: key-file refusal; after moving it, mount + masks; `ls /mnt/c/…/.SSH`
  empty), then the same with Docker Desktop if present.

## Execution

*— claude-opus-5-5, 2026-12-01* (resumed a DeepSeek run stopped by the watchdog; its working-tree edits
were audited file by file, kept where right, corrected below)

**Step 0 — NOT RUN.** This session cannot reach the PC (`ssh … 192.168.1.2` needs an approval a
non-interactive run cannot give), and the DeepSeek run left no probe script or output (none in
`.tentacle/tmp/windows-containers/`), although its code comments claimed "probed on Bun 1.4.5" — those
comments were rewritten to say "not probed". Consequence: the plan's **conservative cure is applied
up-front** (drift 1), so the STOP condition ("`end()` drops queued bytes") cannot bite; P1–P4 remain to be
run natively (see "Unverified").

**Repro after** (`.tentacle/tmp/windows-containers/after.ts`, the Context inputs with `platform: "win32"`):
```
1 {"kind":"mount","mount":{"source":"C:\\Users\\u\\proj","target":"/mnt/c/Users/u/proj","masks":[],"probeEntry":"a.txt","caseInsensitive":true},…}
4 {"kind":"npipe","path":"\\\\.\\pipe\\docker_engine","local":true,"source":"context \"default\""}
7 ["C:\\Users\\u\\proj\\Key"]          (isStrictlyInside, the new engine-select filter)
```
(Context rows 2/3/5/6 now give the npipe endpoints, the pipe candidate list and the aliased key file.)

**As built** (plan order): A — `engine-endpoint.ts` (`npipe` kind, `npipePath` local-only, win32 default
context, `npipeUrl` = label = kept URL), `podman-endpoint.ts` (win32 pipe list, `npipe` result, error text),
`byte-duplex.ts` (OD11 texts, `mtlsHint` for both mTLS shapes, `SocketDuplex(canHalfClose)`),
`engine-dialer.ts`. B — `workspace-mount.ts` (platform field; `workspaceTargetFor`, `workspaceBindSource`,
`exactRel` refusal, win32 system dirs, OD7 `caseAliasedFiles`, OD8 `c:` probe args, OD9 `i` flag, OD10
regexes, `attachCwdWarning` win32). B-IO — `engine-select.ts` (`realpathSync.native` on win32,
`isStrictlyInside` filter, platform into the endpoint resolver), `engine-docker.ts` (bind source from the
`/info` facts), `engine-runtime.ts`, `main.ts`, `hop-targets.ts`, `preview-resolver.ts`. C —
`scripts/test-env-guard.ts` (`guardedEngineUrl`). Docs: `docs/guide/running.md` "On native Windows";
`changelog.d/windows-containers.added.md`.

**Drift from Implementation:**
1. `end()` on `npipe` = flush, never `shutdown()`; `close()` is the EOF (the plan's named cure, applied
   without step 0's evidence — safe either way: no queued byte is dropped by `end()`).
2. `dialerFor(ep, options?)` gained an optional `SocketDialerOptions` (plan: "unchanged") — the only way
   the OD11 win32 wording gets the platform; both production sites pass `process.platform` (added by me:
   DeepSeek had left them unwired).
3. `planWorkspace` drops a `\\?\` / `\\?\UNC\` prefix from EVERY compared input path (`withoutLongPrefixes`,
   added by me): DeepSeek normalised only the target, so a `\\?\C:\…` source refused its own masks
   ("cannot place the mask") and missed `\\?\C:\Windows` as a system dir. Test shown RED first.
4. `posixOnly` pins (`scripts/test/posix-only.test.ts`, DeepSeek left it RED): `workspace-io` `mode` 1→3
   (the two `chmod 000` `.tentacle/hide` rows — among W8's 10 native fails, but their remaining cause is
   NTFS modes, not the gate); `workspace-mount` `bin` 1→2 (T-B4 runs the probe script with `sh`); a pinned
   GATE for `workspace-io`'s win32-only block (it ADDS native tests, skips nothing). DeepSeek had dropped
   the `asUser` guard on the two chmod rows — restored as an in-body return (root reads through 000).
5. T-B5 `create` test added by me (`engine-docker.test.ts`: Desktop / `/info` failure → `C:\…`, other
   engine → `/mnt/c/…`) — no test covered `containerBody` receiving the bind source.

**Mutations** (each reverted; the target test went red, nothing else):
| # | mutation | red test |
|---|---|---|
| M1 | `workspaceMounts(workspace)` (drop `bindSource`) | engine-docker "win32 laptop (W8 OD6)…" |
| M2 | `exactRel` on folded paths (mask at the folded rel) | "a mask inside only by case/spelling is REFUSED…" |
| M3 | skip the OD7 win32 branch in `caseAliasedFiles` | "every lettered / non-ASCII name is flagged, with NO filesystem call" |
| M4 | drop the `c:` probe args | "one `c:` arg per DIR mask…" |
| M5 | `SocketDuplex(true)` for npipe | "a pipe's end() keeps reading… no FIN sent" |
| M7 | no `withoutLongPrefixes` (pre-fix code) | "a `\\?\` realpath is the SAME gate…" |
| M6 | restore the `startsWith(\`${source}/\`)` filter | **not verifiable on the Mac**: macOS `realpath` (JS and native) canonicalises case and uses `/`, so both filters agree on every Mac input; the catching test is the win32-only T-B3 "hidden key FILE … REFUSES" |

**Tests** (Mac, narrow): the 17 covering files (`docker/test/{byte-duplex,engine-endpoint,podman-endpoint,
npipe-engine,container-cleanup}`, `cli/test/{workspace-mount,workspace-io,engine-docker,engine-select,
engine-runtime,hop-prompt-facts,preview-resolver,session-hop-targets}`, `scripts/test/{env-guard,
posix-only,changelog-guard,changelog}`) → **479 pass, 0 fail**. `biome check` on every touched file: clean.
Full `bun run check`: left to the orchestrator's gate (owner budget rule).

**Unverified (state in Review):** step 0 P1–P4 and the native gate on the PC (T-A1 over a real pipe, T-B3's
junction / 8.3 / key-file rows, M6, the 36 W8 fails gone) — run `bun test` on the plan's native file list
in `%USERPROFILE%\tentacle-w2` at this branch; the live Docker Desktop / Podman smoke (OD6, OD8) as the
plan says.

## Review

*— claude-opus-5-5, 2026-12-01* (fresh context; SAME model as the planner, different from the
DeepSeek executor — shared plan blind spots may survive)

**Verdict: APPROVE-WITH-NITS** (no HIGH/MEDIUM).

**Gate (Mac, this branch):** `bun run typecheck` clean · `bun run lint` clean (3033 files) ·
`bun run test` 23515 pass / 15 skip / 0 fail (no new skip in the diff: `posixOnly` runs on POSIX).
Touched files: 414 pass / 1 opt-in skip / 0 fail.

**Mutations (each reverted, tree byte-identical, `git status` empty):**
1. `exactRel` guesses a folded rel instead of refusing → "a mask inside only by case/spelling is
   REFUSED" FAILS. 2. `caseAliasedFiles` win32 → `false` → "every lettered / non-ASCII name is
   flagged" FAILS. 3. probe drops the `c:` args → "one `c:` arg per DIR mask" FAILS. 4. npipe `end()`
   sends a FIN (`shutdown()`) → "a pipe's end() keeps reading … no FIN sent" FAILS.
   (Plan's T-B2 mutation — restore the `startsWith` filter — is vacuous on a POSIX host, where both
   filters agree; it only bites on the PC.)

**Attacks tried:** (a) POSIX drift: `isInside`→`isStrictlyInside(…, "linux")` equals the old rule
for every realpath (differs only on a trailing-`/` parent, which realpath never yields) — holds.
(b) Mask at a guessed path: refused by exact-prefix `exactRel`, pinned by mutation 1 — holds.
(c) Remote/odd pipes: `npipe:////server/pipe/x`, nested names refused by the local-namespace regex;
`endpointUrl`↔`hostEndpoint` round-trip — holds. (d) Long-path prefixes: `withoutLongPrefixes`
drops `\\?\` from every compared field incl. `caseAliased` — consistent. (e) Key file inside the
folder on win32: always aliased (OD7) → non-overridable refuse — holds.

**Nits (LOW):**
- N1 `workspace-mount.ts:1194` / `swapAsciiCase`: a dir mask whose name has no ASCII letter
  (e.g. Cyrillic-only `.tentacle/hide` entry) gets no `c:` canary, while OD7 treats non-ASCII files
  as case-bearing. Only matters when EVERY dir mask is such a name; fails open there.
- N2 the canary checks one swapped spelling of the LAST component; it is a share-is-case-insensitive
  detector, not a per-spelling proof — fine while the masked dir is non-empty, blind when empty.

**Not verified (needs the PC / Surface live smoke in Tests):** Docker Desktop translating a Windows
`Mounts[].Source` (OD6); whether Desktop's share makes `.SSH` resolve to the real dir (then every run
with a non-empty in-folder dir mask exits 7 — fail-closed but a usability risk); `end()` on a real
pipe engine.

**Executor:** stayed within the plan's files; tests are property-level and non-vacuous.
