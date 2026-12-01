/**
 * `tentacle status` (docs/feat/tentacle-doctor.md): is tentacle SET UP right?
 * One table NAME · STATE · NEXT over the native integrations (`tentacle ps`
 * is what is RUNNING). Laptop-local: no daemon, no model, no Ink. Built to
 * grow: a future model/config/daemon check is one more `Check`.
 *
 * Each check runs in PARALLEL and is bounded; one that hangs or throws becomes
 * its own `broken` row, never a hung command or a missing line.
 */
import { type StatusRow, statusExit, statusTable } from "./setup-status-view.ts";

export interface Check {
  readonly name: string;
  readonly run: () => Promise<StatusRow>;
}

/** One check, bounded: a timeout or a throw is a `broken` row named after the check. */
export async function runCheck(check: Check, boundMs: number): Promise<StatusRow> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<StatusRow>((resolve) => {
    timer = setTimeout(
      () => resolve({ name: check.name, health: "broken", state: "broken: check timed out" }),
      boundMs,
    );
  });
  try {
    return await Promise.race([check.run(), timeout]);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { name: check.name, health: "broken", state: `broken: ${message}` };
  } finally {
    clearTimeout(timer);
  }
}

export async function statusCommand(
  checks: readonly Check[],
  io: { readonly out: (t: string) => void },
  boundMs = 6000,
): Promise<number> {
  const rows = await Promise.all(checks.map((c) => runCheck(c, boundMs)));
  io.out(`${statusTable(rows).join("\n")}\n`);
  if (rows.some((r) => r.health !== "ready")) {
    io.out("run `tentacle <name> status` for details\n");
  }
  return statusExit(rows);
}
