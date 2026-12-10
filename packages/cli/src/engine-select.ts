/**
 * Which engine `run`/`attach` drive, and the `EngineHost` for it
 * (docs/feat/docker-engine-cli.md). Choosing the engine is ONLY choosing the
 * host: the runtime (`engine-runtime.ts`) is the same for all three.
 *
 * Precedence (owner, 2026-10-27): `--engine` > `TENTACLE_ENGINE` > profile >
 * user config (`engine:`, already merged by `loadConfig`) > `kubernetes`. An
 * unknown value — flag or env — is a usage error, never a silent fallback to
 * another engine.
 */
import {
  constants,
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isStrictlyInside } from "@tentacle/core";
import {
  DockerClient,
  type EngineEndpoint,
  dialerFor,
  endpointLabel,
  npipeUrl,
  resolveEngineEndpoint,
  resolveHostEndpoint,
  resolvePodmanEndpoint,
} from "@tentacle/docker";
import {
  KubeClient,
  type KubeClientOptions,
  contextNamespace,
  currentKubeContext,
  kubeconfigPath,
  loadKubeClientOptions,
  loadKubeClientOptionsAsync,
  parseKubeconfig,
} from "@tentacle/k8s";
import type { HopNamespace } from "@tentacle/tui";
// Re-exported so a caller that already loads THIS module lazily (the
// `workload_shell` backend) can tell a refused exec upgrade apart without a
// static `@tentacle/k8s` import of its own — that import is what dragged the
// cleanup graph into the worker bundle (see `workload-shell-backend.ts`).
export { ExecRefusedError } from "@tentacle/k8s";
import { type DockerClientLike, dockerEngineHost } from "./engine-docker.ts";
import type { EngineHost, EngineKind } from "./engine-host.ts";
import { type PodCluster, kubeEngineHost } from "./engine-k8s.ts";
import type { KeptEntry } from "./kept.ts";
import { type Voice, createVoice } from "./say.ts";
import {
  type CaseFs,
  type HideEntry,
  type HideFileFs,
  type HideFs,
  type HidePath,
  type WorkspaceInput,
  caseAliasedFiles,
  loadHideFile,
  resolveHideFile,
} from "./workspace-mount.ts";

export const ENGINES: readonly EngineKind[] = ["kubernetes", "docker", "podman"];

export type EngineChoice =
  | { readonly ok: true; readonly kind: EngineKind }
  | { readonly ok: false; readonly error: string };

function parseEngine(value: string, source: string): EngineChoice {
  return (ENGINES as readonly string[]).includes(value)
    ? { ok: true, kind: value as EngineKind }
    : {
        ok: false,
        error: `unknown engine ${JSON.stringify(value)} (${source}): use kubernetes, docker or podman`,
      };
}

/** flag > env (`TENTACLE_ENGINE`) > configured (profile/file) > kubernetes. */
export function chooseEngine(input: {
  readonly flag?: string | undefined;
  readonly env?: string | undefined;
  readonly configured?: EngineKind | undefined;
}): EngineChoice {
  if (input.flag !== undefined) {
    return parseEngine(input.flag, "--engine");
  }
  if (input.env !== undefined && input.env !== "") {
    return parseEngine(input.env, "TENTACLE_ENGINE");
  }
  return { ok: true, kind: input.configured ?? "kubernetes" };
}

/** The workload's noun in log lines: `[pod] …` / `[container] …`. */
export function engineNoun(kind: EngineKind): "pod" | "container" {
  return kind === "kubernetes" ? "pod" : "container";
}

/**
 * `run --network`: flag > env (`TENTACLE_NETWORK`) > configured (profile/file) >
 * absent, mirroring `chooseEngine` (`""` from the env is unset, as an empty
 * `TENTACLE_ENGINE` is). No validation here: the value's SHAPE is one rule,
 * `networkValueProblem` in `@tentacle/config` (which the loader and the CLI both
 * ask) — see feat/run-network D3.
 */
export function chooseNetwork(input: {
  readonly flag?: string | undefined;
  readonly env?: string | undefined;
  readonly configured?: string | undefined;
}): string | undefined {
  if (input.flag !== undefined) {
    return input.flag;
  }
  if (input.env !== undefined && input.env !== "") {
    return input.env;
  }
  return input.configured;
}

/**
 * A network with `--engine kubernetes` (feat/run-network D1): ALWAYS an error,
 * whatever its source — a pod's network is the cluster's, and silently ignoring
 * `network: none` would falsely claim a sandbox.
 */
export function networkOnKubernetes(kind: EngineKind, network: string | undefined): boolean {
  return kind === "kubernetes" && network !== undefined;
}

/**
 * An engine-specific flag given for the wrong engine → the usage error (the
 * strict-args rule: never silently ignored), else `null`.
 */
export function engineFlagProblem(
  kind: EngineKind,
  flags: {
    readonly namespace?: boolean;
    readonly container?: boolean;
    readonly context?: boolean;
    readonly insecureTcp?: boolean;
    readonly noMount?: boolean;
    readonly confirmMount?: boolean;
  },
): string | null {
  if (kind === "kubernetes") {
    if (flags.context) {
      return "--context is for --engine docker or podman (a docker context)";
    }
    if (flags.insecureTcp) {
      return "--insecure-docker-tcp is for --engine docker or podman";
    }
    if (flags.noMount) {
      return "--no-mount is for --engine docker or podman (a pod never mounts a laptop folder)";
    }
    if (flags.confirmMount) {
      return "--confirm-mount is for --engine docker or podman (a pod never mounts a laptop folder)";
    }
    return null;
  }
  if (flags.namespace) {
    return "--namespace is for --engine kubernetes (a container has no namespace)";
  }
  if (flags.container) {
    return "--container is for --engine kubernetes (a container has no sub-containers)";
  }
  return null;
}

/**
 * `run --rm[=true|false]`: flag > profile > user config (`rm:`) > false (kept). A
 * bare `--rm` is `bare`; `--rm=<v>` is `value`; any value but true/false is an error.
 */
export function resolveRm(input: {
  readonly bare?: boolean;
  readonly value?: string | undefined;
  readonly configured?: boolean | undefined;
}): { readonly ok: true; readonly rm: boolean } | { readonly ok: false; readonly error: string } {
  if (input.value !== undefined) {
    if (input.value === "true" || input.value === "false") {
      return { ok: true, rm: input.value === "true" };
    }
    return { ok: false, error: `--rm takes true or false, got "${input.value}"` };
  }
  return { ok: true, rm: input.bare === true || (input.configured ?? false) };
}

/** The command that re-attaches to a workload a `run` (without `--rm`) left up. */
export function attachCommand(
  kind: EngineKind,
  name: string,
  where: {
    readonly namespace?: string | undefined;
    readonly context?: string | undefined;
    readonly insecureTcp?: boolean | undefined;
    readonly binDir?: string | undefined;
  } = {},
): string {
  const scope =
    kind === "kubernetes"
      ? where.namespace !== undefined
        ? ` -n ${where.namespace}`
        : ""
      : (where.context !== undefined ? ` --context ${where.context}` : "") +
        (where.insecureTcp ? " --insecure-docker-tcp" : "");
  const bin = where.binDir !== undefined ? ` --bin-dir ${where.binDir}` : "";
  return `tentacle attach --engine ${kind}${scope}${bin} ${name}`;
}

/** The pre-runtime failure (host setup): k8s says it is the cluster's auth. */
export function setupFailureLine(
  kind: EngineKind,
  error: unknown,
  say: Voice = createVoice({ colour: false }),
): string {
  return say.error("engine.setup_failed", {
    what: kind === "kubernetes" ? "Couldn't authenticate to the cluster" : `Couldn't reach ${kind}`,
    why: error instanceof Error ? error.message : String(error),
    exit: 1,
  });
}

export interface EngineHostOptions {
  /** kubernetes: `--namespace` / `TENTACLE_POD_NAMESPACE`. */
  readonly namespace?: string | undefined;
  /** docker/podman: `--context`. */
  readonly context?: string | undefined;
  /** docker/podman: `--insecure-docker-tcp`. */
  readonly allowInsecureTcp?: boolean;
  /** docker/podman, a kept entry (slice E): this engine URL, instead of discovery / `DOCKER_HOST`. */
  readonly host?: string | undefined;
  /** kubernetes, a kept entry: this kubeconfig context instead of the current one. */
  readonly kubeContext?: string | undefined;
  /** kubernetes, a kept entry: this API server (the `TENTACLE_K8S_SERVER` it was made with). */
  readonly server?: string | undefined;
}

/** The host's surroundings, injectable for tests. */
export interface EngineHostIO {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: string;
  readonly uid?: number;
  readonly tmpdir: string;
  readonly homeDir: string;
  readonly readFile: (path: string) => string | undefined;
  readonly exists: (path: string) => boolean;
  readonly listDir: (dir: string) => readonly string[];
  readonly kubeClient: (options: KubeClientOptions) => PodCluster;
  readonly dockerClient: (endpoint: EngineEndpoint) => DockerClientLike;
  /** The kubeconfig loader; default `loadKubeClientOptions`. */
  readonly loadKube?: typeof loadKubeClientOptions;
  /** `buildEngineHostBounded`'s loader; default `loadKubeClientOptionsAsync`. */
  readonly loadKubeAsync?: typeof loadKubeClientOptionsAsync;
}

export function defaultEngineHostIO(): EngineHostIO {
  const uid = process.getuid?.();
  return {
    env: process.env,
    platform: process.platform,
    ...(uid !== undefined ? { uid } : {}),
    tmpdir: tmpdir(),
    homeDir: homedir(),
    readFile: (path) => {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return undefined;
      }
    },
    exists: (path) => existsSync(path),
    listDir: (dir) => {
      try {
        return readdirSync(dir);
      } catch {
        return [];
      }
    },
    kubeClient: (options) => new KubeClient(options),
    dockerClient: (endpoint) =>
      new DockerClient({
        // The platform words a dial error (OD11: a win32 unix ECONNREFUSED).
        dial: dialerFor(endpoint, { platform: process.platform }),
        endpointLabel: endpointLabel(endpoint),
      }),
  };
}

export interface BuiltEngineHost {
  readonly host: EngineHost;
  /** kubernetes: the resolved namespace (for the re-attach hint of a kept run). */
  readonly namespace?: string;
  /** docker/podman: the endpoint (its locality decides the workspace mount). */
  readonly endpoint?: EngineEndpoint;
  /** kubernetes: the kubeconfig context used (absent with a `server` override). */
  readonly kubeContext?: string;
  /** kubernetes: the `TENTACLE_K8S_SERVER` (or kept-entry) server used. */
  readonly server?: string;
}

/** An endpoint as a URL `resolveHostEndpoint` takes back (no TLS material, no secret). */
export function endpointUrl(endpoint: EngineEndpoint): string {
  switch (endpoint.kind) {
    case "unix":
      return `unix://${endpoint.path}`;
    case "npipe":
      // The same URL `resolveHostEndpoint` parses back (`npipe:////./pipe/<name>`).
      return npipeUrl(endpoint.path);
    case "tcp":
      return `tcp://${endpoint.host}:${endpoint.port}`;
    case "ssh":
      return `ssh://${endpoint.user ? `${endpoint.user}@` : ""}${endpoint.host}${endpoint.port ? `:${endpoint.port}` : ""}`;
  }
}

/** Where a kept workload lives, for its index entry (slice E): locators only. */
export type KeptLocation = Pick<
  KeptEntry,
  "endpoint" | "context" | "server" | "namespace" | "insecureTcp"
>;

/** The locator of a workload created on `built` (`run`). */
export function keptLocation(
  kind: EngineKind,
  built: BuiltEngineHost,
  flags: { readonly context?: string | undefined; readonly insecureTcp?: boolean },
): KeptLocation {
  if (kind === "kubernetes") {
    return {
      namespace: built.namespace ?? "default",
      ...(built.server !== undefined
        ? { server: built.server }
        : built.kubeContext !== undefined
          ? { context: built.kubeContext }
          : {}),
    };
  }
  return {
    ...(built.endpoint ? { endpoint: endpointUrl(built.endpoint) } : {}),
    ...(flags.context !== undefined ? { context: flags.context } : {}),
    ...(flags.insecureTcp ? { insecureTcp: true } : {}),
  };
}

/** A kept entry → the `buildEngineHost` options that dial the SAME place again. */
export function hostOptionsFor(entry: Pick<KeptEntry, "engine"> & KeptLocation): EngineHostOptions {
  if (entry.engine === "kubernetes") {
    return {
      namespace: entry.namespace,
      ...(entry.server !== undefined ? { server: entry.server } : {}),
      ...(entry.server === undefined && entry.context !== undefined
        ? { kubeContext: entry.context }
        : {}),
    };
  }
  return {
    ...(entry.context !== undefined
      ? { context: entry.context }
      : entry.endpoint !== undefined
        ? { host: entry.endpoint }
        : {}),
    ...(entry.insecureTcp ? { allowInsecureTcp: true } : {}),
  };
}

/**
 * The laptop facts `planWorkspace` needs, resolved here (IO): every path the
 * masks and the danger check compare is a realpath, so a symlink cannot
 * bypass them. `~/.ssh` is passed only when it exists.
 *
 * `platform` (slice W8, OD2) decides the path vocabulary: on win32 every path
 * is resolved with `realpathSync.native` (8.3 short names, junctions and the
 * canonical CASE, which is what the mount gate compares), and the comparisons
 * and the hide-file path follow the platform. Default: this process.
 */
export function laptopWorkspaceInput(input: {
  readonly kind: EngineKind;
  readonly endpoint?: EngineEndpoint | undefined;
  readonly noMount: boolean;
  readonly cwd: string;
  readonly configDir: string;
  readonly binDir: string;
  /** `hideList(config.mount, keyCommandsOf(config))` — every key file, resolved here. */
  readonly hide: readonly HideEntry[];
  /** `keyFileUnknownOwners(config)`: passed through to the plan's warning. */
  readonly keyFileUnknown?: readonly string[];
  readonly homeDir?: string;
  /** The LAPTOP's platform (the mount gate's vocabulary); defaults to this process. */
  readonly platform?: string;
}): WorkspaceInput {
  const platform = input.platform ?? process.platform;
  const native = platform === "win32";
  // win32: the NATIVE realpath is the one canonical spelling (8.3 names,
  // junctions, case) the gate compares; elsewhere nothing changes.
  const realpath = native ? realpathSync.native : realpathSync;
  const real = (path: string): string => {
    try {
      return realpath(path);
    } catch {
      return path;
    }
  };
  const logicalHome = input.homeDir ?? homedir();
  const home = real(logicalHome);
  const ssh = join(logicalHome, ".ssh");
  // `~/x` → home; absolute as is; relative (the key file of `cat key`) → the cwd,
  // where `apiKeyCommand` runs. A missing entry is skipped (nothing to hide).
  const hide: HidePath[] = [];
  let statProblem: string | undefined;
  for (const entry of input.hide) {
    const tilde =
      native && entry.path.startsWith("~\\") ? join(logicalHome, entry.path.slice(2)) : undefined;
    const path =
      tilde ??
      (entry.path.startsWith("~/")
        ? join(logicalHome, entry.path.slice(2))
        : resolve(input.cwd, entry.path));
    let file: boolean;
    try {
      file = !statSync(path).isDirectory();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") continue;
      // Not "absent": we cannot tell, so fail closed rather than drop the mask.
      statProblem ??= `cannot check ${entry.label} (${path}) to hide it from the container: ${
        error instanceof Error ? error.message : String(error)
      } — fix its permissions, or remove it from the hide list`;
      continue;
    }
    hide.push({
      label: entry.label,
      path: real(path),
      file,
      ...(entry.always ? { always: true } : {}),
    });
  }
  // `<cwd>/.tentacle/hide` (owner 2026-10-27): per-project patterns that ADD to
  // the list, resolved now to existing paths. Read only when a mount will happen.
  let hideProblem: string | undefined;
  let hideWarnings: readonly string[] = [];
  let caseAliased: string[] = [];
  if (!input.noMount && input.kind !== "kubernetes" && input.endpoint?.local === true) {
    const source = real(input.cwd);
    const loaded = loadHideFile(source, nodeHideFileFs(platform), platform);
    hideProblem = loaded.problem;
    if (loaded.text !== undefined) {
      const resolved = resolveHideFile(loaded.text, source, nodeHideFs(platform), {}, platform);
      hideProblem = resolved.problem;
      hideWarnings = resolved.warnings;
      hide.push(...resolved.paths);
    }
    // Every hidden FILE inside the mount: can another spelling reach it? On
    // win32 this is a FOLD-aware question (`isStrictlyInside`), not a `/` prefix.
    caseAliased = caseAliasedFiles(
      hide.filter((h) => h.file && isStrictlyInside(h.path, source, platform)).map((h) => h.path),
      nodeCaseFs(),
      platform,
    );
  }
  const problem = statProblem ?? hideProblem;
  let entries: readonly string[] = [];
  try {
    entries = readdirSync(input.cwd);
  } catch {
    // unreadable: the probe just checks the dir itself
  }
  return {
    engine: input.kind,
    platform,
    endpointLocal: input.endpoint?.local ?? false,
    ...(input.endpoint ? { endpointLabel: endpointLabel(input.endpoint) } : {}),
    noMount: input.noMount,
    cwd: input.cwd,
    realCwd: real(input.cwd),
    home,
    configDir: real(input.configDir),
    ...(existsSync(ssh) ? { sshDir: real(ssh) } : {}),
    hide,
    ...(problem !== undefined ? { hideProblem: problem } : {}),
    ...(hideWarnings.length > 0 ? { hideWarnings } : {}),
    ...(input.keyFileUnknown ? { keyFileUnknown: input.keyFileUnknown } : {}),
    ...(caseAliased.length > 0 ? { caseAliased } : {}),
    binDir: input.binDir,
    entries,
  };
}

/** The real directory walk for `.tentacle/hide` (the pure resolver takes it injected). */
function nodeHideFs(platform: string): HideFs {
  const realpath = platform === "win32" ? realpathSync.native : realpathSync;
  return {
    list: (dir) => {
      try {
        return readdirSync(dir, { withFileTypes: true }).map((e) => ({
          name: e.name,
          dir: e.isDirectory(),
          link: e.isSymbolicLink(),
        }));
      } catch {
        return undefined; // warned by the resolver
      }
    },
    link: (path) => {
      try {
        const real = realpath(path);
        return { real, dir: statSync(real).isDirectory() };
      } catch {
        return undefined;
      }
    },
  };
}

/** The real `.tentacle/hide` reads: ENOENT/ENOTDIR = absent; a FIFO is never opened blocking. */
function nodeHideFileFs(platform: string): HideFileFs {
  const realpath = platform === "win32" ? realpathSync.native : realpathSync;
  return {
    lstat: (path) => {
      let stat: ReturnType<typeof lstatSync>;
      try {
        stat = lstatSync(path);
      } catch (error) {
        const code = (error as { code?: unknown }).code;
        if (code === "ENOENT" || code === "ENOTDIR") {
          return undefined;
        }
        throw error;
      }
      return {
        kind: stat.isFile() ? "file" : stat.isSymbolicLink() ? "link" : "other",
        size: stat.size,
      };
    },
    realpath: (path) => realpath(path),
    read: (path, max) => {
      // Re-checked on the open fd: the path may have been swapped since `lstat`.
      const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
      try {
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.size > max) {
          throw new Error("changed while being read");
        }
        return readFileSync(fd, "utf8");
      } finally {
        closeSync(fd);
      }
    },
  };
}

/** `lstat` identity for the case check (`caseAliasedFiles`). */
function nodeCaseFs(): CaseFs {
  return {
    id: (path) => {
      try {
        const stat = lstatSync(path, { bigint: true });
        return `${stat.dev}:${stat.ino}`;
      } catch {
        return undefined;
      }
    },
  };
}

/**
 * Where a k8s namespace came from: the one fact a hop's live row and prompt
 * repeat, so a live test can answer "why THAT namespace" from the transcript
 * (docs/feat/session-hop-ux design 1, OD3).
 */
/**
 * THE namespace rule's answer, with its provenance (OD3). The shape lives in
 * `@tentacle/tui` (`HopNamespace`) because it rides the hop's TUI-facing
 * plumbing too (`HopProposalView` → `HopFeed.start` → the build); this is the
 * same type under the cli's own name, never a second copy.
 */
export type KubeNamespace = HopNamespace;

/**
 * THE namespace rule for kubernetes (docs/feat/session-hop-ux OD2): explicit >
 * `TENTACLE_POD_NAMESPACE` > (`TENTACLE_K8S_SERVER` ? `"default"` : the context's,
 * else `"default"`). One function, so `run`, `attach` and every hop agree — the
 * hop's `buildEngineHost(engine, {})` used to ignore the env entirely, which is
 * the difference the OpenShift live test could not see.
 *
 * `"server"` answers `"default"` because a server override has no kubeconfig
 * context to take a namespace from (the existing behaviour, named). Resolved per
 * call: nothing is cached (the kubeconfig is re-read, as `loadKubeClientOptions`
 * always does), so `oc project` between two hops is visible — and the trace says
 * which fact decided it, which is what makes that visible in the transcript.
 */
export function kubeNamespace(
  options: Pick<EngineHostOptions, "namespace" | "kubeContext" | "server">,
  io: EngineHostIO = defaultEngineHostIO(),
): KubeNamespace {
  const { namespace, kubeContext } = options;
  if (namespace !== undefined && namespace !== "") {
    return { namespace, source: "explicit" };
  }
  const env = io.env.TENTACLE_POD_NAMESPACE;
  if (env !== undefined && env !== "") {
    return { namespace: env, source: "env" };
  }
  const server =
    options.server ?? (kubeContext === undefined ? io.env.TENTACLE_K8S_SERVER : undefined);
  if (server !== undefined) {
    return { namespace: "default", source: "server" };
  }
  const path = kubeconfigPath(io.env, io.homeDir, io.platform);
  const text = io.readFile(path);
  if (text === undefined) {
    // The message `contextNamespace` itself throws, plus the path: a hop and
    // `run` must say the same thing about a kubeconfig nobody can read, and the
    // path is the fact a live test needs (failure mode 1).
    throw new Error(
      `kubeconfig has no current-context and none was requested — no kubeconfig at ${path}`,
    );
  }
  const named = contextNamespace(parseKubeconfig(text), kubeContext);
  return {
    namespace: named.namespace,
    source: named.source,
    kubeconfig: path,
    context: named.context,
  };
}

/**
 * WHERE a kubernetes host dials: the server override, or what to ask the
 * kubeconfig loader for. One rule for both builders below.
 */
function kubeTarget(
  options: EngineHostOptions,
  io: EngineHostIO,
): {
  readonly server: string | undefined;
  readonly namespace: string;
  readonly load: { readonly namespace?: string; readonly context?: string };
} {
  const { kubeContext } = options;
  // A kept entry's server wins over today's env: it re-dials where it was made.
  const server =
    options.server ?? (kubeContext === undefined ? io.env.TENTACLE_K8S_SERVER : undefined);
  // THE rule (OD2), applied before anything is dialled: `options.namespace`
  // already holds a kept entry's place, so the env never overrides THAT.
  const namespace = kubeNamespace(options, io).namespace;
  return {
    server,
    namespace,
    load: {
      ...(namespace ? { namespace } : {}),
      ...(kubeContext ? { context: kubeContext } : {}),
    },
  };
}

/**
 * `buildEngineHost` for a caller on a time budget (plain `tentacle ps`): a
 * kubeconfig exec plugin runs without blocking the event loop and is killed past
 * `execTimeoutMs`. docker/podman and a server override run no plugin.
 */
export async function buildEngineHostBounded(
  kind: EngineKind,
  options: EngineHostOptions,
  execTimeoutMs: number,
  io: EngineHostIO = defaultEngineHostIO(),
): Promise<BuiltEngineHost> {
  if (kind !== "kubernetes") {
    return buildEngineHost(kind, options, io);
  }
  const target = kubeTarget(options, io);
  if (target.server) {
    return buildEngineHost(kind, options, io);
  }
  const load = io.loadKubeAsync ?? loadKubeClientOptionsAsync;
  const auth = await load({ ...target.load, execTimeoutMs });
  return buildEngineHost(kind, options, { ...io, loadKube: () => auth });
}

/**
 * Build the `EngineHost` for `kind`, or throw (the caller prints
 * `setupFailureLine`). kubernetes: kubeconfig (current context), or
 * `TENTACLE_K8S_SERVER`/`_TOKEN` as an explicit override. docker: the docker
 * CLI's endpoint precedence. podman: socket discovery.
 */
export function buildEngineHost(
  kind: EngineKind,
  options: EngineHostOptions,
  io: EngineHostIO = defaultEngineHostIO(),
): BuiltEngineHost {
  if (kind === "kubernetes") {
    const { kubeContext } = options;
    const { server, namespace, load } = kubeTarget(options, io);
    let auth: KubeClientOptions;
    if (server) {
      const token = io.env.TENTACLE_K8S_TOKEN;
      auth = {
        server,
        namespace,
        ...(token ? { token } : {}),
      } as KubeClientOptions;
    } else {
      auth = (io.loadKube ?? loadKubeClientOptions)(load);
    }
    const context = server ? undefined : (kubeContext ?? currentKubeContext());
    return {
      host: kubeEngineHost(io.kubeClient(auth), auth.namespace),
      namespace: auth.namespace,
      ...(server ? { server } : {}),
      ...(context !== undefined ? { kubeContext: context } : {}),
    };
  }
  const shared = {
    ...(options.context !== undefined ? { context: options.context } : {}),
    ...(options.allowInsecureTcp ? { allowInsecureTcp: true } : {}),
    readFile: io.readFile,
  };
  const endpoint = options.host
    ? resolveHostEndpoint(options.host, "the kept workload's engine", {
        ...(options.allowInsecureTcp ? { allowInsecureTcp: true } : {}),
      })
    : kind === "docker"
      ? resolveEngineEndpoint({
          env: io.env,
          platform: io.platform,
          homeDir: io.homeDir,
          ...shared,
        })
      : resolvePodmanEndpoint({
          env: io.env,
          platform: io.platform,
          ...(io.uid !== undefined ? { uid: io.uid } : {}),
          tmpdir: io.tmpdir,
          homeDir: io.homeDir,
          exists: io.exists,
          listDir: io.listDir,
          ...shared,
        });
  return {
    host: dockerEngineHost({ client: io.dockerClient(endpoint), endpoint, kind }),
    endpoint,
  };
}
