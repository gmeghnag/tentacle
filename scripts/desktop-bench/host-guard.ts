import { hostMarker } from "./sandbox.ts";
import type { Task } from "./types.ts";

export type HostGuard = { readonly ok: true } | { readonly ok: false; readonly message: string };

/**
 * The line between «bench on the second Mac» and «bench on the owner's Mac»
 * (docs/feat/desktop-bench-vm.md D2). ALL must hold: the marker file in the
 * sandbox root (created once, by hand, on the bench host only), the env switch,
 * and no `needs: "vm"` task unless `--vm`. A failure exits 2 before anything runs.
 */
export function hostGuard(opts: {
  readonly root: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly exists: (path: string) => boolean;
  readonly tasks: readonly Pick<Task, "id" | "needs">[];
  readonly vm: boolean;
}): HostGuard {
  if (!opts.exists(hostMarker(opts.root))) {
    return { ok: false, message: "this Mac is not a bench host (no marker in the sandbox root)" };
  }
  if (opts.env.TENTACLE_BENCH_HOST !== "1") {
    return { ok: false, message: "TENTACLE_BENCH_HOST=1 is not set" };
  }
  if (!opts.vm) {
    const needVm = opts.tasks.filter((t) => t.needs === "vm").map((t) => t.id);
    if (needVm.length > 0) {
      return { ok: false, message: `tasks need a VM (pass --vm): ${needVm.join(", ")}` };
    }
  }
  return { ok: true };
}
