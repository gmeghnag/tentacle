/**
 * The I/O half of kubeconfig resolution (F4.a.2): read the file, materialise
 * file-path and exec-plugin credentials, and assemble `KubeClientOptions` whose
 * `fetch` and `makeWebSocket` carry the cluster TLS material (CA + optional
 * client cert/key) via Bun's per-call `tls` option — so the client trusts a
 * self-signed cluster CA and does mTLS without any global state or `kubectl`.
 */
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";
import { withHiddenWindow } from "@tentacle/core";
import type { KubeClientOptions } from "./client.ts";
import type { WebSocketLike } from "./exec-channel.ts";
import {
  type KubeExecConfig,
  type Kubeconfig,
  type PemSource,
  type ResolveOptions,
  parseKubeconfig,
  resolveContext,
} from "./kubeconfig.ts";

/** Bun extends fetch/WebSocket with a `tls` option; typed locally. */
interface BunTls {
  ca?: string;
  cert?: string;
  key?: string;
  rejectUnauthorized?: boolean;
}
type BunFetchInit = RequestInit & { tls?: BunTls };
type BunWebSocketCtor = new (
  url: string,
  options: { protocols?: string[]; tls?: BunTls },
) => WebSocketLike;

export interface LoadKubeOptions extends ResolveOptions {
  /** Explicit kubeconfig path (else `$KUBECONFIG`, else `~/.kube/config`). */
  readonly path?: string;
}

/** Read a PEM source: inline data, or the contents of its file. */
function readPem(source: PemSource | undefined): string | undefined {
  if (source?.data !== undefined) {
    return source.data;
  }
  if (source?.file !== undefined) {
    return readFileSync(source.file, "utf8");
  }
  return undefined;
}

/** The subset of a kubectl `ExecCredential` status we consume. */
interface ExecCredentialStatus {
  token?: string;
  clientCertificateData?: string;
  clientKeyData?: string;
}

function execFailure(exec: KubeExecConfig, reason: string): Error {
  return new Error(`exec credential plugin "${exec.command}" failed: ${reason}`);
}

function execStatus(stdout: string): ExecCredentialStatus {
  const parsed = JSON.parse(stdout) as { status?: ExecCredentialStatus };
  return parsed.status ?? {};
}

/** Run an exec credential plugin and return the token / client cert it yields. */
export function runExecPlugin(
  exec: KubeExecConfig,
  host: ExecPluginHost = defaultExecPluginHost(),
): ExecCredentialStatus {
  // The plugin's own `env` entries are overrides on BOTH worlds: the process it
  // gets (as today) and the env its command is resolved in (so a kubeconfig that
  // puts a tool's directory on `PATH` is honoured).
  const overrides = execOverrides(exec);
  const env = execPluginEnv(process.env, overrides, host.platform);
  const spawn = execPluginSpawn(exec, host);
  const proc = Bun.spawnSync(
    [...spawn.argv],
    withHiddenWindow({
      env,
      stdout: "pipe",
      stderr: "pipe",
      ...(spawn.windowsVerbatimArguments === true ? { windowsVerbatimArguments: true } : {}),
    }),
  );
  if (!proc.success) {
    throw execFailure(exec, proc.stderr.toString("utf8").trim() || "(no stderr)");
  }
  return execStatus(proc.stdout.toString("utf8"));
}

/**
 * `runExecPlugin` without blocking the event loop, killed past `timeoutMs`. No
 * stdin: a plugin cannot wait on one. After a kill the pipes are NOT awaited: a
 * grandchild of the plugin may still hold them.
 */
async function runExecPluginAsync(
  exec: KubeExecConfig,
  timeoutMs: number,
  host: ExecPluginHost = defaultExecPluginHost(),
): Promise<ExecCredentialStatus> {
  // The SAME command resolution and env as `runExecPlugin` (feat/windows-k8s):
  // only the spawn is asynchronous and bounded.
  const env = execPluginEnv(process.env, execOverrides(exec), host.platform);
  const spawn = execPluginSpawn(exec, host);
  const proc = Bun.spawn(
    [...spawn.argv],
    withHiddenWindow({
      env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      timeout: timeoutMs,
      killSignal: "SIGKILL",
      ...(spawn.windowsVerbatimArguments === true ? { windowsVerbatimArguments: true } : {}),
    }),
  );
  // Drained from the start: a plugin filling a pipe would never exit.
  const stdout = new Response(proc.stdout).text();
  const stderr = new Response(proc.stderr).text();
  // Left unread on a failure path: their rejection must not surface as unhandled.
  stdout.catch(() => {});
  stderr.catch(() => {});
  const code = await proc.exited;
  if (proc.signalCode !== null) {
    throw execFailure(
      exec,
      proc.signalCode === "SIGKILL"
        ? `no answer within ${timeoutMs / 1000}s`
        : `ended by ${proc.signalCode}`,
    );
  }
  if (code !== 0) {
    throw execFailure(exec, (await stderr).trim() || "(no stderr)");
  }
  return execStatus(await stdout);
}

/**
 * Apply a plugin's `env` overrides to a base env. On win32 env keys are NOT
 * case-sensitive: Windows spells the variable `Path` while a kubeconfig writes
 * `PATH`, so a plain spread keeps BOTH and `envValue`'s first match (the
 * inherited `Path`) silently wins — the override is ignored. Any base key equal
 * to an override ignoring case is therefore dropped on win32, leaving one
 * spelling. POSIX keys are case-sensitive and kept as they are.
 */
export function execPluginEnv(
  base: Readonly<Record<string, string | undefined>>,
  overrides: Readonly<Record<string, string>>,
  platform: string,
): Record<string, string> {
  const replaced = new Set(Object.keys(overrides).map((name) => name.toUpperCase()));
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined || (platform === "win32" && replaced.has(key.toUpperCase()))) {
      continue;
    }
    env[key] = value;
  }
  return { ...env, ...overrides };
}

/**
 * WHICH kubeconfig file to read (docs/feat/windows-k8s D1): `KUBECONFIG`'s path
 * list, split on the platform's separator (`;` on win32 — a `:` there is inside
 * every absolute path), first NON-EMPTY entry (kubectl ignores empty entries);
 * else `~/.kube/config`. A pure function of `(env, homeDir, platform)`, so the
 * win32 rule is testable on any host.
 */
export function kubeconfigPath(
  env: Readonly<Record<string, string | undefined>>,
  homeDir: string,
  platform: string,
): string {
  const fromEnv = env.KUBECONFIG;
  if (fromEnv !== undefined && fromEnv.length > 0) {
    const first = fromEnv.split(platform === "win32" ? ";" : ":").find((entry) => entry.length > 0);
    if (first !== undefined) {
      return first;
    }
  }
  return pathOf(platform).join(homeDir, ".kube", "config");
}

/** A platform's path rules from its name alone (`packages/tui/src/os-open.ts`'s `pathOf` shape). */
function pathOf(platform: string): typeof posix {
  return platform === "win32" ? win32 : posix;
}

/** The host an exec-credential-plugin spawn is decided from (injectable for tests). */
export interface ExecPluginHost {
  readonly platform: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly isFile: (path: string) => boolean;
}

/** What to spawn for an exec credential plugin: argv, and cmd.exe's verbatim flag. */
export interface ExecPluginSpawn {
  readonly argv: readonly string[];
  readonly windowsVerbatimArguments?: true;
}

/** `PATHEXT`'s default when the variable is unset or empty (cmd.exe's own list). */
const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";

/**
 * What `cmd.exe` would reinterpret in a nominally-quoted argument (the BatBadBut
 * class): `"` ends our quoting, `%`/`!` expand even inside quotes, CR/LF/NUL end
 * a command line. Refused outright — never run half-escaped.
 */
const CMD_UNSAFE: readonly (readonly [string, string])[] = [
  ['"', '"'],
  ["%", "%"],
  ["!", "!"],
  ["\r", "CR"],
  ["\n", "LF"],
  ["\0", "NUL"],
];

/** An env entry by case-insensitive name (win32 env keys are not case-sensitive). */
function envValue(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
): string | undefined {
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === name) {
      const value = env[key];
      if (value !== undefined && value.length > 0) {
        return value;
      }
    }
  }
  return undefined;
}

/** `PATHEXT` as candidate suffixes, in its own order; unset/empty ⇒ cmd.exe's default list. */
function pluginExtensions(env: Readonly<Record<string, string | undefined>>): readonly string[] {
  const raw = envValue(env, "PATHEXT");
  const exts = (raw ?? DEFAULT_PATHEXT)
    .split(";")
    .map((ext) => ext.trim())
    .filter((ext) => ext.length > 0);
  return exts.length > 0 ? exts : DEFAULT_PATHEXT.split(";");
}

/** The `PATH` directories to search, in order, empty entries skipped. */
function pluginPathDirs(env: Readonly<Record<string, string | undefined>>): readonly string[] {
  return (envValue(env, "PATH") ?? "")
    .split(";")
    .map((dir) => dir.trim().replace(/^"(.*)"$/, "$1"))
    .filter((dir) => dir.length > 0);
}

/**
 * Resolve the plugin's command the way kubectl does (Go's `exec.LookPath`): an
 * explicit extension is taken as given, else each `PATHEXT` suffix is tried in
 * order; a name with a separator is checked as given and never searched on
 * `PATH`, and the current directory is never searched (CreateProcess's CWD-first
 * lookup is a hijack vector).
 */
function resolvePlugin(command: string, exts: readonly string[], host: ExecPluginHost): string {
  const upper = command.toUpperCase();
  const hasExt = exts.some((ext) => upper.endsWith(ext.toUpperCase()));
  const candidates = hasExt ? [command] : exts.map((ext) => `${command}${ext}`);
  const dirs = /[\\/]/.test(command) ? [""] : pluginPathDirs(host.env);
  for (const dir of dirs) {
    for (const candidate of candidates) {
      const full = dir === "" ? candidate : win32.join(dir, candidate);
      if (host.isFile(full)) {
        return full;
      }
    }
  }
  throw new Error(
    `exec credential plugin "${command}" not found (searched PATH with ${exts.join(" ")})`,
  );
}

/** A plugin's `env` entries as an override map (later entries win, as kubectl's do). */
function execOverrides(exec: KubeExecConfig): Record<string, string> {
  const overrides: Record<string, string> = {};
  for (const entry of exec.env ?? []) {
    overrides[entry.name] = entry.value;
  }
  return overrides;
}

/**
 * The argv to spawn for an exec credential plugin (docs/feat/windows-k8s D2).
 * POSIX is byte-identical to today. On win32 the command is resolved here, and a
 * `.cmd`/`.bat` (a plugin's npm shim) runs through `%SystemRoot%\System32\cmd.exe
 * /d /s /c` with the whole command line handed over verbatim (OD1) — one quoting
 * dialect, and no character `cmd.exe` would reinterpret.
 */
export function execPluginSpawn(exec: KubeExecConfig, host: ExecPluginHost): ExecPluginSpawn {
  const args = exec.args ?? [];
  if (host.platform !== "win32") {
    return { argv: [exec.command, ...args] };
  }
  // The plugin's own `env` is part of every lookup: a kubeconfig may put its
  // tool's directory on `PATH`, or move `PATHEXT` / `SystemRoot`.
  const env = execPluginEnv(host.env, execOverrides(exec), host.platform);
  const resolved = resolvePlugin(exec.command, pluginExtensions(env), { ...host, env });
  if (!/\.(cmd|bat)$/i.test(resolved)) {
    return { argv: [resolved, ...args] };
  }
  const tokens = [resolved, ...args];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] as string;
    for (const [char, label] of CMD_UNSAFE) {
      if (token.includes(char)) {
        const what =
          index === 0
            ? `path "${resolved}" contains ${label}`
            : `argument ${index} contains ${label}`;
        throw new Error(
          `exec credential plugin "${exec.command}": ${what}, which cmd.exe would reinterpret — not run`,
        );
      }
    }
  }
  const systemRoot = envValue(env, "SYSTEMROOT") ?? "C:\\Windows";
  const line = tokens.map((token) => `"${token}"`).join(" ");
  return {
    argv: [win32.join(systemRoot, "System32", "cmd.exe"), "/d", "/s", "/c", `"${line}"`],
    windowsVerbatimArguments: true,
  };
}

/** The real host: this process's platform and env, and `stat` for `isFile`. */
export function defaultExecPluginHost(): ExecPluginHost {
  return {
    platform: process.platform,
    env: process.env,
    isFile: (path) => statSync(path, { throwIfNoEntry: false })?.isFile() === true,
  };
}

function defaultKubeconfigPath(): string {
  return kubeconfigPath(process.env, homedir(), process.platform);
}

/**
 * The kubeconfig's `current-context` name (`tentacle ps` records WHICH context a
 * kept pod was created through); `undefined` when there is none or the file
 * cannot be read or parsed.
 */
export function currentKubeContext(path: string = defaultKubeconfigPath()): string | undefined {
  try {
    return parseKubeconfig(readFileSync(path, "utf8"))["current-context"] || undefined;
  } catch {
    return undefined;
  }
}

/**
 * The parsed kubeconfig (the file `loadKubeClientOptions` reads); `undefined`
 * when it cannot be read or parsed. For display (`tentacle ps`), never auth.
 */
export function readKubeconfig(path: string = defaultKubeconfigPath()): Kubeconfig | undefined {
  try {
    return parseKubeconfig(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

/** Step 1: the context the file names, with its inline / file credentials read. */
function readKubeContext(options: LoadKubeOptions) {
  const path = options.path ?? defaultKubeconfigPath();
  const resolveOpts: ResolveOptions = {
    ...(options.context ? { context: options.context } : {}),
    ...(options.namespace ? { namespace: options.namespace } : {}),
  };
  const ctx = resolveContext(parseKubeconfig(readFileSync(path, "utf8")), resolveOpts);

  return {
    ctx,
    ca: readPem(ctx.ca),
    cert: readPem(ctx.clientCert),
    key: readPem(ctx.clientKey),
    token: ctx.token ? readPem(ctx.token)?.trim() : undefined,
  };
}

/** Step 2: the options, from the context and what its exec plugin answered. */
function assembleKubeOptions(
  read: ReturnType<typeof readKubeContext>,
  status: ExecCredentialStatus | undefined,
): KubeClientOptions {
  const { ctx, ca } = read;
  let { cert, key, token } = read;

  if (status) {
    if (status.token) {
      token = status.token;
    }
    if (status.clientCertificateData) {
      cert = Buffer.from(status.clientCertificateData, "base64").toString("utf8");
    }
    if (status.clientKeyData) {
      key = Buffer.from(status.clientKeyData, "base64").toString("utf8");
    }
  }

  const tls: BunTls = {};
  if (ca) {
    tls.ca = ca;
  }
  if (cert) {
    tls.cert = cert;
  }
  if (key) {
    tls.key = key;
  }
  if (ctx.insecureSkipTlsVerify) {
    tls.rejectUnauthorized = false;
  }
  const hasTls = Object.keys(tls).length > 0;

  const doFetch: typeof fetch = (input, init) => {
    const merged: BunFetchInit = { ...init, ...(hasTls ? { tls } : {}) };
    return fetch(input as string, merged);
  };
  const WS = WebSocket as unknown as BunWebSocketCtor;
  const makeWebSocket = (url: string, protocols: string[]): WebSocketLike =>
    new WS(url, { protocols, ...(hasTls ? { tls } : {}) });

  return {
    server: ctx.server,
    namespace: ctx.namespace,
    ...(token ? { token } : {}),
    // The delete-on-exit child process needs the TLS material explicitly (the
    // async `fetch` below already bakes it in, but the child does its own call).
    ...(hasTls ? { tls } : {}),
    fetch: doFetch,
    makeWebSocket,
  };
}

/**
 * Resolve `KubeClientOptions` from a kubeconfig. Supports CA trust, bearer
 * tokens (inline/file), client-cert mTLS, and exec credential plugins. Throws a
 * clear error for anything missing or unreadable.
 */
export function loadKubeClientOptions(options: LoadKubeOptions = {}): KubeClientOptions {
  const read = readKubeContext(options);
  return assembleKubeOptions(read, read.ctx.exec ? runExecPlugin(read.ctx.exec) : undefined);
}

/**
 * `loadKubeClientOptions` for a caller on a time budget (plain `tentacle ps`):
 * the exec plugin runs without blocking the event loop and is killed past
 * `execTimeoutMs`.
 */
export async function loadKubeClientOptionsAsync(
  options: LoadKubeOptions & { readonly execTimeoutMs: number },
): Promise<KubeClientOptions> {
  const read = readKubeContext(options);
  return assembleKubeOptions(
    read,
    read.ctx.exec ? await runExecPluginAsync(read.ctx.exec, options.execTimeoutMs) : undefined,
  );
}
