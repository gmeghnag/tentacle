/**
 * The child-process edge both HEIC decoders share (docs/feat/image-heic.md D3,
 * docs/fix/heic-linux.md D3): one spawn shape, one timeout with SIGKILL, one
 * untrusted-output read, and ONE FIFO gate of two conversions per process —
 * macOS's `sips` and a Linux host's decoder queue together.
 */
import { constants, open } from "node:fs/promises";
import { type HeicRefusal, MAX_IMAGE_BYTES, imageOverCapReason } from "@tentacle/core";

/** What is kept of each of the child's pipes. */
export const PIPE_BYTES = 64 * 1024;
/** How much of its first error line a refusal quotes. */
export const REASON_CHARS = 120;
/** Conversions alive at once in this process. */
export const MAX_CONVERSIONS = 2;

export interface HeicSpawnOptions {
  readonly cwd: string;
  readonly env: Record<string, string>;
  /** Never `inherit`: Ink may own the terminal. */
  readonly stdin: "ignore";
  readonly stdout: "pipe";
  readonly stderr: "pipe";
}

export interface HeicChild {
  readonly exited: Promise<number>;
  readonly stdout: ReadableStream<Uint8Array>;
  readonly stderr: ReadableStream<Uint8Array>;
  kill(signal: "SIGKILL"): void;
}

export type HeicSpawn = (argv: string[], options: HeicSpawnOptions) => HeicChild;

/** The one method `drain` needs: the two `ReadableStream` typings disagree on the rest. */
interface PipeReader {
  read(): Promise<{ readonly done: boolean; readonly value?: Uint8Array | undefined }>;
}

/** Drain a pipe to its end, keeping its first `PIPE_BYTES`. */
async function drain(reader: PipeReader): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  let kept = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done || value === undefined) {
      return text;
    }
    const part = value.subarray(0, PIPE_BYTES - kept);
    kept += part.length;
    text += decoder.decode(part, { stream: true });
  }
}

/** A child's error as a few printable characters: it may end up on a terminal. */
export function errorLine(text: string): string {
  const line = text.trim().split("\n")[0] ?? "";
  return line.replace(/\p{Cc}/gu, "").slice(0, REASON_CHARS);
}

export const undecodable = (why: string): HeicRefusal => ({
  refused: `the HEIC could not be decoded (${why})`,
});

/**
 * One child run in `dir`: what it printed and how it exited, or `undefined`
 * when it had to be killed at the timeout. Its pipes are cancelled, so a
 * decoder that hangs or leaks a pipe cannot keep us waiting; nothing of its
 * environment is inherited.
 */
export interface RanChild {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number;
}

export async function runChildRaw(
  spawn: HeicSpawn,
  argv: readonly string[],
  dir: string,
  timeoutMs: number,
): Promise<RanChild | undefined> {
  const child = spawn([...argv], {
    cwd: dir,
    env: {},
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const out = child.stdout.getReader();
  const err = child.stderr.getReader();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill("SIGKILL");
    // A pipe something else still holds must not keep us waiting.
    void out.cancel().catch(() => {});
    void err.cancel().catch(() => {});
  }, timeoutMs);
  try {
    const [stdout, stderr, code] = await Promise.all([drain(out), drain(err), child.exited]);
    return timedOut ? undefined : { stdout, stderr, code };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * One child run in `dir`: its stdout, or why there is none. It is killed at
 * the timeout; nothing of its environment is inherited.
 */
export async function runChild(
  spawn: HeicSpawn,
  argv: readonly string[],
  dir: string,
  timeoutMs: number,
): Promise<{ readonly stdout: string } | HeicRefusal> {
  const ran = await runChildRaw(spawn, argv, dir, timeoutMs);
  if (ran === undefined) {
    return { refused: `the HEIC took over ${timeoutMs / 1000} s to decode` };
  }
  if (ran.code !== 0) {
    return undecodable(errorLine(ran.stderr) || errorLine(ran.stdout) || `exit ${ran.code}`);
  }
  return { stdout: ran.stdout };
}

/**
 * The child's output, read as untrusted: never through a symlink it may have
 * left (we are not confined, it is), only a regular file, only within the bound.
 */
export async function readOutput(path: string): Promise<Uint8Array | HeicRefusal> {
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return undecodable("no output");
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) {
      return undecodable("no output");
    }
    if (info.size > MAX_IMAGE_BYTES) {
      return { refused: imageOverCapReason(info.size, MAX_IMAGE_BYTES) };
    }
    const buffer = new Uint8Array(info.size);
    let filled = 0;
    while (filled < buffer.length) {
      const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, filled);
      if (bytesRead === 0) {
        break;
      }
      filled += bytesRead;
    }
    return buffer.subarray(0, filled);
  } finally {
    await handle.close();
  }
}

let converting = 0;
const waiting: (() => void)[] = [];

/** FIFO, `MAX_CONVERSIONS` at a time: a batch of HEICs cannot fill the host's memory. */
export async function gated<T>(work: () => Promise<T>): Promise<T> {
  if (converting < MAX_CONVERSIONS) {
    converting += 1;
  } else {
    // The one who finishes hands its slot over.
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next === undefined) {
      converting -= 1;
    } else {
      next();
    }
  }
}
