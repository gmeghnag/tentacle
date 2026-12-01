/**
 * The platform's local-IPC vocabulary (docs/feat/windows-local-ipc.md, slice W5
 * of `docs/eval/windows-support.md`): what guards a laptop-local socket, where
 * it lives, and the in-band proof that replaces a file mode where there is none.
 *
 * Two sockets are laptop-local and both were guarded by POSIX file modes alone:
 * a detached run's control socket (`prepare`/`commit` — a hand-over that
 * disarms the relay's exit net) and the browser hub (`<configDir>/browser/
 * hub.sock`, which feeds page content to the model). On a native Windows host
 * (`process.platform === "win32"`) neither guard exists: a `node:net` named
 * pipe's default DACL grants Everyone and Anonymous read, there is no ACL seam
 * in `node:net`, and `chmod` means nothing on a pipe. So the guarantee moves to
 * the bytes — a peer is accepted only after proving it holds a 32-byte secret
 * that lives in the user's own config dir, which only the user (and the
 * root-equivalents who could read the session logs beside it) can read.
 *
 * Pure apart from `node:crypto` (no `process`, no fs): `platform` is a
 * PARAMETER, so every row is testable on any host and POSIX stays byte-for-byte
 * today's behaviour. It lives in the CLI, its only consumer: the phone bundles
 * `@tentacle/core`, whose sources may import no Node built-in.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/** Is this a native Windows host? (WSL reports `linux`, so it takes the POSIX row.) */
const isWin = (platform: string): boolean => platform === "win32";

/**
 * What stops a stranger from using a local endpoint on `platform`: the file
 * mode (POSIX: 0600 in a 0700 dir, unchanged) or, where there is no such mode,
 * a token proved in-band (win32).
 */
export type EndpointAuth = "file-mode" | "token";

export function endpointAuth(platform: string): EndpointAuth {
  return isWin(platform) ? "token" : "file-mode";
}

/** The two laptop-local endpoints. Bound into the proof, so one kind's token cannot open the other. */
export type LocalIpcKind = "control" | "hub";

/** `\\.\pipe\` — the win32 named-pipe namespace, case-insensitive. */
const PIPE_PREFIX = "\\\\.\\pipe\\";

/**
 * A fresh pipe name: `\\.\pipe\tentacle-<kind>-<32 hex>`. Random, NEVER derived
 * from the run dir: a predictable name can be created first by another local
 * user, and our `listen` then fails with EADDRINUSE (a squat, a denial of
 * service). The name is recorded in a user-private file, which is how the other
 * end finds it.
 */
export function pipeName(kind: LocalIpcKind, rand: () => Buffer = () => randomBytes(16)): string {
  return `${PIPE_PREFIX}tentacle-${kind}-${rand().toString("hex")}`;
}

/** Is `path` a win32 named pipe? (The one branch the IO code needs: no chmod, no unlink, no length cap.) */
export function isPipePath(path: string): boolean {
  return path.toLowerCase().startsWith(PIPE_PREFIX);
}

/** A fresh 32-byte secret, hex. Readable only where the config dir is (the session logs' own trust). */
export function newToken(rand: () => Buffer = () => randomBytes(32)): string {
  return rand().toString("hex");
}

export type ProofRole = "server" | "client";

/** The MAC's domain separator and version: a proof of another purpose never verifies. */
const PROOF_CONTEXT = "tentacle-local/1";

/**
 * The proof of holding `token` for one handshake: HMAC-SHA256 over the role,
 * the endpoint kind and BOTH nonces. The token itself never travels. The role
 * and kind make a captured proof useless in the other direction or on the other
 * socket, and the client's nonce (fresh per connection) makes it unreplayable.
 */
export function proof(
  token: string,
  role: ProofRole,
  kind: LocalIpcKind,
  clientNonce: string,
  serverNonce: string,
): string {
  const text = [PROOF_CONTEXT, role, kind, clientNonce, serverNonce].join("\n");
  return createHmac("sha256", token).update(text).digest("hex");
}

/** Does `given` prove what `expected` does? Constant-time, length-checked first. */
export function proofOk(given: string, expected: string): boolean {
  const a = Buffer.from(given, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(new Uint8Array(a), new Uint8Array(b));
}
