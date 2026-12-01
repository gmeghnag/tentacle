/**
 * The in-band handshake that guards a laptop-local socket on a host with no
 * file modes (docs/feat/windows-local-ipc.md): win32 named pipes, whose default
 * DACL lets Everyone and Anonymous connect for read. Mutual, and the token
 * itself never travels — each side proves it holds it with an HMAC over both
 * nonces (see `platform/local-endpoint.ts`):
 *
 *   1. client → `{"auth":1,"nonce":cn}`
 *   2. server → `{"auth":1,"nonce":sn,"proof":proof(server)}`
 *   3. client checks the server's proof — not ours ⇒ destroy, and nothing but the
 *      nonce was ever sent — then → `{"proof":proof(client)}`
 *   4. server checks it — wrong ⇒ destroy. Only then is the socket handed to the
 *      existing protocol code, WITH any bytes already buffered past the proof
 *      line (a coalesced first request must not be lost).
 *
 * A same-principal guarantee, exactly what POSIX 0600-in-0700 gives: whoever can
 * read the user's config dir (the user, SYSTEM, elevated administrators ≈ root)
 * can dial; nobody else, local or over SMB. Thin `node:net` glue: the decisions
 * are `platform/local-endpoint.ts`'s.
 */
import type { Socket } from "node:net";
import { type LocalIpcKind, newToken, proof, proofOk } from "@tentacle/core";

/** A handshake line is never longer: a peer that sends more is cut off. */
export const AUTH_MAX_LINE_BYTES = 512;
/** A dialler has this long to get through the whole handshake, then it is destroyed. */
export const AUTH_TIMEOUT_MS = 2000;

const NEWLINE = 0x0a;

export interface AuthOptions {
  /** The shared secret: read from a user-private file, never sent. */
  readonly token: string;
  /** Bound into the proof, so a hub token cannot open a control pipe. */
  readonly kind: LocalIpcKind;
  /** The whole handshake's deadline (default `AUTH_TIMEOUT_MS`). */
  readonly timeoutMs?: number;
  /** Nonce source (tests); default 16 random bytes, hex. */
  readonly nonce?: () => string;
}

export interface Authed {
  /**
   * Hand this socket's byte stream to `sink`: the bytes already buffered past
   * the proof line come first, then every later chunk. Called once, and only
   * after the peer has proved itself.
   */
  attach(sink: (chunk: Uint8Array) => void): void;
}

/** One handshake frame, as an object; `null` when it is not one. */
function frame(line: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** A non-empty string field: a missing or malformed one fails the handshake. */
function field(m: Record<string, unknown> | null, key: string): string | null {
  const v = m?.[key];
  return typeof v === "string" && v !== "" ? v : null;
}

interface Machine {
  /** The peer proved itself: stop reading handshake lines, keep what follows. */
  accept(): void;
  /** From here the socket's bytes are `sink`'s: the buffered remainder first. */
  handOff(sink: (chunk: Uint8Array) => void): void;
}

/**
 * Own the socket's bytes from its first chunk: the handshake's lines, then —
 * through `handOff` — the protocol's. The listener stays installed, so bytes
 * that arrive between the handshake's end and the caller's registration are
 * buffered, never dropped.
 */
function machine(socket: Socket, onLine: (line: string) => void, onViolation: () => void): Machine {
  let buffer = Buffer.alloc(0);
  let leftover: Uint8Array | null = null;
  let sink: ((chunk: Uint8Array) => void) | null = null;
  const held: Uint8Array[] = [];
  let done = false;
  socket.on("data", (chunk: Uint8Array) => {
    if (done) {
      if (sink !== null) sink(chunk);
      else held.push(chunk);
      return;
    }
    buffer =
      buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([new Uint8Array(buffer), chunk]);
    for (let at = buffer.indexOf(NEWLINE); at >= 0; at = buffer.indexOf(NEWLINE)) {
      const line = buffer.subarray(0, at).toString("utf8");
      buffer = buffer.subarray(at + 1);
      onLine(line);
      // `accept()` has already kept what followed the line, if it was the last one.
      if (done) return;
    }
    // Nothing terminated yet and past the cap: a slow-loris, or garbage.
    if (buffer.length > AUTH_MAX_LINE_BYTES) onViolation();
  });
  return {
    accept: () => {
      leftover = new Uint8Array(buffer);
      buffer = Buffer.alloc(0);
      done = true;
    },
    handOff: (consumer) => {
      sink = consumer;
      const rest = leftover;
      leftover = null;
      done = true;
      if (rest !== null && rest.length > 0) consumer(rest);
      for (const chunk of held.splice(0)) consumer(chunk);
    },
  };
}

/** The deadline, the destroy on failure, and the `Authed` shape both roles share. */
function guard(
  socket: Socket,
  options: AuthOptions,
  start: (finish: (authed: Authed) => void, fail: () => void) => void,
): Promise<Authed | null> {
  return new Promise((resolve) => {
    let settled = false;
    const fail = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(null);
    };
    const timer = setTimeout(fail, options.timeoutMs ?? AUTH_TIMEOUT_MS);
    const finish = (authed: Authed): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(authed);
    };
    socket.on("error", fail);
    socket.on("close", fail);
    start(finish, fail);
  });
}

/**
 * The server's half: hand the connection over only once the peer proved it holds
 * the token. `null` = refused: the socket is destroyed and no frame of the
 * protocol was ever parsed.
 */
export function acceptAuth(socket: Socket, options: AuthOptions): Promise<Authed | null> {
  const nonce = options.nonce ?? (() => newToken().slice(0, 32));
  return guard(socket, options, (finish, fail) => {
    let clientNonce: string | null = null;
    let serverNonce = "";
    let phase: "hello" | "proof" = "hello";
    const m = machine(
      socket,
      (line) => {
        if (phase === "hello") {
          const hello = frame(line);
          const theirs = field(hello, "nonce");
          if (theirs === null || hello?.auth !== 1) return fail();
          clientNonce = theirs;
          serverNonce = nonce();
          phase = "proof";
          socket.write(
            `${JSON.stringify({
              auth: 1,
              nonce: serverNonce,
              proof: proof(options.token, "server", options.kind, theirs, serverNonce),
            })}\n`,
          );
          return;
        }
        const given = field(frame(line), "proof");
        if (
          given === null ||
          clientNonce === null ||
          !proofOk(given, proof(options.token, "client", options.kind, clientNonce, serverNonce))
        ) {
          return fail();
        }
        m.accept();
        finish({ attach: (sink) => m.handOff(sink) });
      },
      fail,
    );
  });
}

/**
 * The client's half. `null` = the peer is not ours (no proof, or a wrong one):
 * the socket is destroyed and only the nonce line was sent — nothing of ours
 * ever reaches a process that does not hold the token.
 */
export function requestAuth(socket: Socket, options: AuthOptions): Promise<Authed | null> {
  const nonce = options.nonce ?? (() => newToken().slice(0, 32));
  return guard(socket, options, (finish, fail) => {
    const clientNonce = nonce();
    let phase: "hello" | "proof" = "hello";
    const m = machine(
      socket,
      (line) => {
        if (phase !== "hello") return fail();
        const hello = frame(line);
        const serverNonce = field(hello, "nonce");
        const theirProof = field(hello, "proof");
        if (
          serverNonce === null ||
          theirProof === null ||
          hello?.auth !== 1 ||
          !proofOk(
            theirProof,
            proof(options.token, "server", options.kind, clientNonce, serverNonce),
          )
        ) {
          return fail();
        }
        phase = "proof";
        m.accept();
        socket.write(
          `${JSON.stringify({
            proof: proof(options.token, "client", options.kind, clientNonce, serverNonce),
          })}\n`,
        );
        finish({ attach: (sink) => m.handOff(sink) });
      },
      fail,
    );
    socket.write(`${JSON.stringify({ auth: 1, nonce: clientNonce })}\n`);
  });
}
