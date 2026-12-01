/**
 * The I/O half of kubeconfig resolution (F4.a.2): read the file, materialise
 * file-path and exec-plugin credentials, and assemble `KubeClientOptions` whose
 * `fetch` and `makeWebSocket` carry the cluster TLS material (CA + optional
 * client cert/key) via Bun's per-call `tls` option — so the client trusts a
 * self-signed cluster CA and does mTLS without any global state or `kubectl`.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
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

/** The plugin's environment: ours, plus what the kubeconfig adds. */
function execEnv(exec: KubeExecConfig): Record<string, string> {
  const env: Record<string, string> = { ...process.env } as Record<string, string>;
  for (const entry of exec.env ?? []) {
    env[entry.name] = entry.value;
  }
  return env;
}

function execFailure(exec: KubeExecConfig, reason: string): Error {
  return new Error(`exec credential plugin "${exec.command}" failed: ${reason}`);
}

function execStatus(stdout: string): ExecCredentialStatus {
  const parsed = JSON.parse(stdout) as { status?: ExecCredentialStatus };
  return parsed.status ?? {};
}

/** Run an exec credential plugin and return the token / client cert it yields. */
function runExecPlugin(exec: KubeExecConfig): ExecCredentialStatus {
  const proc = Bun.spawnSync([exec.command, ...(exec.args ?? [])], {
    env: execEnv(exec),
    stdout: "pipe",
    stderr: "pipe",
  });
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
): Promise<ExecCredentialStatus> {
  const proc = Bun.spawn([exec.command, ...(exec.args ?? [])], {
    env: execEnv(exec),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: timeoutMs,
    killSignal: "SIGKILL",
  });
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

function defaultKubeconfigPath(): string {
  const fromEnv = process.env.KUBECONFIG;
  if (fromEnv && fromEnv.length > 0) {
    // KUBECONFIG may be a path list; the first entry wins for our purposes.
    return fromEnv.split(":")[0] as string;
  }
  return join(homedir(), ".kube", "config");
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
