import type { Exec } from "./sandbox.ts";
import type { Task } from "./types.ts";

/** Every VM the bench makes carries this prefix, so a cleanup never touches another. */
export const VM_PREFIX = "tentacle-bench-";
/** Apple's licence: at most two macOS VMs at once per Mac. */
export const MAX_VMS = 2;

/** A counting lease: a third request waits until one of the two is released. */
export class VmLease {
  private active = 0;
  private readonly waiting: (() => void)[] = [];
  constructor(private readonly max: number = MAX_VMS) {}

  async acquire(): Promise<() => void> {
    if (this.active >= this.max) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else {
      this.active += 1;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiting.shift();
      if (next) next();
      else this.active -= 1;
    };
  }
}

/** Video measurements stay on the M1: the VM may lack the hardware encoder. */
export function refuseVideoInVm(tasks: readonly Pick<Task, "id" | "needsVideoEncoder">[]): void {
  const bad = tasks.filter((t) => t.needsVideoEncoder === true).map((t) => t.id);
  if (bad.length > 0) throw new Error(`tasks need the hardware video encoder, not in a VM: ${bad}`);
}

export interface VmDeps {
  /** `tart` through the operator's PATH (injected: a fake in tests). */
  readonly exec: Exec;
  /** Starts `tart run` in the background; the handle ends it if `tart stop` is not enough. */
  readonly startBackground: (argv: readonly string[]) => { readonly end: () => void };
  readonly lease: VmLease;
  readonly golden: string;
  readonly newId: () => string;
  readonly sleep: (ms: number) => Promise<void>;
  readonly bootTries?: number;
}

/**
 * Clone a throwaway VM from the golden image, boot it, run `work(ip)`, and ALWAYS
 * stop + delete it (finally), releasing the lease. A clone/boot failure throws a
 * `VmError` so the caller can write `vm-error` rows.
 */
export class VmError extends Error {}

export async function withVm<T>(deps: VmDeps, work: (ip: string) => Promise<T>): Promise<T> {
  const release = await deps.lease.acquire();
  const name = `${VM_PREFIX}${deps.newId()}`;
  let cloned = false;
  let bg: { readonly end: () => void } | undefined;
  try {
    const clone = await deps.exec(["tart", "clone", deps.golden, name]);
    cloned = true;
    if (clone.code !== 0) throw new VmError(`tart clone failed (${clone.code})`);
    bg = deps.startBackground(["tart", "run", "--no-graphics", name]);
    let ip = "";
    for (let i = 0; i < (deps.bootTries ?? 60) && ip === ""; i += 1) {
      const r = await deps.exec(["tart", "ip", name]);
      ip = r.code === 0 ? r.out.trim() : "";
      if (ip === "") await deps.sleep(2000);
    }
    if (ip === "") throw new VmError("the VM did not boot");
    return await work(ip);
  } finally {
    try {
      if (cloned) {
        await deps.exec(["tart", "stop", name]).catch(() => {});
        bg?.end();
        await deps.exec(["tart", "delete", name]).catch(() => {});
      }
    } finally {
      release();
    }
  }
}

/** `--vm-cleanup`: delete the leftover VMs of an interrupted run — prefixed names only. */
export async function cleanupVms(exec: Exec): Promise<string[]> {
  const listed = await exec(["tart", "list", "--source", "local", "--format", "json"]);
  let names: string[] = [];
  try {
    const rows = JSON.parse(listed.out) as { Name?: unknown }[];
    names = rows.flatMap((r) => (typeof r.Name === "string" ? [r.Name] : []));
  } catch {
    return [];
  }
  const mine = names.filter((n) => n.startsWith(VM_PREFIX));
  for (const name of mine) {
    await exec(["tart", "stop", name]);
    await exec(["tart", "delete", name]);
  }
  return mine;
}
