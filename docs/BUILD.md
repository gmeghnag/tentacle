# Building a standalone binary

`tentacle` compiles to a single self-contained executable with
[`bun build --compile`](https://bun.sh/docs/bundler/executables) — no Bun or
`node_modules` needed on the target machine.

## Build it

```sh
bun install          # once
bun run compile      # → dist/tentacle
```

`bun run compile` runs `scripts/build.ts`, which calls `Bun.build({ compile })`
with a small plugin (see below). The result is `dist/tentacle` (~60 MB — it
embeds the Bun runtime). Run it like any binary:

```sh
./dist/tentacle --help
./dist/tentacle                       # interactive TUI
./dist/tentacle "summarise this repo" # one-shot
./dist/tentacle daemon --token "$(cat ~/.cache/harness-remote-token)"
```

Configuration still comes from `~/.config/tentacle/` and the `TENTACLE_*`
environment variables exactly as when run from source.

One difference, on purpose: the binary reads nothing of the folder it is started
in before its own code runs. Bun's standalone executables read that folder's
`bunfig.toml` (whose `preload` runs) and `.env*` files by default;
`standaloneCompile` (`packages/cli/src/standalone-compile.ts`) turns every such
autoload off, and every standalone binary of this repo must be built through it
(`docs/fix/compiled-autoload.md`). From source, `bun run` still reads both. To
give tentacle a variable kept in a `.env` you trust, load it in your shell:
`set -a; . ./.env; set +a; tentacle`.

## Cross-compile

Pass a Bun target triple via `TARGET`:

```sh
TARGET=bun-linux-x64     bun run compile   # Linux x64
TARGET=bun-linux-arm64   bun run compile   # Linux arm64
TARGET=bun-darwin-arm64  bun run compile   # macOS Apple Silicon
TARGET=bun-darwin-x64    bun run compile   # macOS Intel
TARGET=bun-windows-x64   bun run compile   # Windows x64 (produces .exe)
```

(See `bun build --help` for the full list.) All of them are produced from one
host; no target toolchain is required.

## Why a build script instead of a one-line `bun build --compile`

Two of the TUI's transitive dependencies don't bundle cleanly on their own, so
`scripts/build.ts` smooths them over:

1. **`react-devtools-core`** — `ink` imports it eagerly but only uses it in its
   (never-enabled) DEV mode. A local no-op stub (`stubs/react-devtools-core`,
   wired as a root `dependencies` entry) satisfies the import without pulling in
   the real, heavy package.
2. **`yoga-wasm-web` (`yoga.wasm`)** — ink's layout engine reads `yoga.wasm`
   from disk at runtime, which a compiled binary has no filesystem for. The
   build plugin aliases `yoga-wasm-web/auto` to `scripts/yoga-auto.ts` and
   embeds the wasm bytes (base64) through a `virtual:yoga-wasm` module, so the
   layout engine is fully self-contained in the binary.

Both are build-time concerns only; running from source (`bun run
packages/cli/src/main.ts`) needs neither.

Every module spawned as a `Worker` is its own build entrypoint
(`BINARY_ENTRYPOINTS` in `packages/cli/src/pod-binary-build.ts`): `main.ts`,
the daemon `worker.ts`, and the PDF parser `pdf-worker.ts`. All three sit in
`packages/cli/src`, so they are embedded at one `$bunfs` root.

## macOS code signing (Apple Silicon)

`bun build --compile` appends the JS payload *after* the linker ad-hoc-signs the
executable, so the embedded signature no longer matches the file. The binary
runs where it was built, but macOS SIGKILLs it (`killed: 9`) once it is copied or
moved to a new path (e.g. installing it to `~/bin`). So `scripts/build.ts`
re-signs the output ad-hoc (`codesign --sign - --force`) on macOS after
compiling; the signature then covers the whole file and survives relocation.

If you have an older, unsigned copy lying around, either recompile and reinstall,
or re-sign it in place:

```sh
codesign --sign - --force ~/bin/yaha
```

## The macOS voice helper

`bun run voice:build [--universal]` builds `native/voice-mac` → `dist/tentacle-voice`
(ad-hoc signed the same way); CI builds it `--universal` on a `macos-26` runner and
ships it as the release asset `tentacle-voice-darwin`, which `install.sh` puts next to
`tentacle` on macOS (`docs/feat/voice-release.md`).

## The iPhone app: a new dev build after a native module lands

`apps/mobile` is an Expo **dev build**: a JS-only change reaches the phone over
Metro, but a new NATIVE module needs the app rebuilt and reinstalled
(`cd apps/mobile && bunx expo run:ios`) — and, since a module's `app.plugin.js`
only edits the generated project at prebuild, a clean
`bunx expo prebuild --platform ios` first. `expo-document-picker` (attaching a
PDF from the phone, `docs/feat/pdf-read.md` D7) is the latest such addition.
