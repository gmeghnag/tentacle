import { appendFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import type { TraceSink } from "@tentacle/core";

/** Where the latency trace lands: next to the helper's own log (never the terminal). */
export function desktopTracePath(configDir: string): string {
  return resolve(configDir, "desktop", "desktop-trace.jsonl");
}

/**
 * The dev-only latency sink (docs/feat/desktop-latency-trace.md): on only when
 * `TENTACLE_DESKTOP_TRACE=1`, one JSON line `{t, phase, ms, bytes?, ok}` per span
 * appended to `desktop-trace.jsonl`. It writes ONLY those fields — no window
 * title, app name, tree text, coordinate or typed text — and never to
 * stdout/stderr (Ink owns the terminal). No rotation (dev-only, debt).
 */
export function desktopTraceSinkOf(
  env: Readonly<Record<string, string | undefined>>,
  configDir: string,
  now: () => number = Date.now,
): TraceSink | undefined {
  if (env.TENTACLE_DESKTOP_TRACE !== "1") return undefined;
  const path = desktopTracePath(configDir);
  let ready = false;
  return (span) => {
    if (!ready) {
      mkdirSync(resolve(configDir, "desktop"), { recursive: true });
      ready = true;
    }
    const line = {
      t: now(),
      phase: span.phase,
      ms: span.ms,
      ...(span.bytes === undefined ? {} : { bytes: span.bytes }),
      ok: span.ok,
    };
    appendFileSync(path, `${JSON.stringify(line)}\n`);
  };
}

/** `{ trace }` to spread into an options object, or `{}` when tracing is off. */
export function desktopTraceOf(configDir: string): { trace?: TraceSink } {
  const trace = desktopTraceSinkOf(process.env, configDir);
  return trace === undefined ? {} : { trace };
}
