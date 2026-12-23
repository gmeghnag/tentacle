/**
 * A `Bun.spawn` replacement that records the options a spawn site builds and
 * returns a harmless fake child (no process). For the windowsHide regression
 * tests: the property is what the site HANDS `Bun.spawn`, so the real binary
 * never runs. Restore in a `finally`.
 */
export interface SpawnCall {
  readonly cmd: readonly string[];
  readonly options: Record<string, unknown>;
}

/** A child with the slice of Bun's `Subprocess` the spawn sites touch. */
export function fakeChild(stdout = "", code = 0) {
  const body = (text: string): ReadableStream<Uint8Array> =>
    new Response(text).body as ReadableStream<Uint8Array>;
  return {
    pid: 4242,
    stdin: {
      write: () => {},
      flush: () => {},
      end: () => Promise.resolve(),
    },
    stdout: body(stdout),
    stderr: body(""),
    exited: Promise.resolve(code),
    signalCode: null,
    kill: () => {},
  };
}

/** Replace `Bun.spawn`; returns the restore. `stdout` feeds the fake child. */
export function recordBunSpawn(calls: SpawnCall[], stdout = "", code = 0): () => void {
  const real = Bun.spawn;
  Bun.spawn = ((cmd: readonly string[], options: Record<string, unknown>) => {
    calls.push({ cmd: [...cmd], options });
    return fakeChild(stdout, code);
  }) as never;
  return () => {
    Bun.spawn = real;
  };
}
