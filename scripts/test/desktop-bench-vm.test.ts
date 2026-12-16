import { describe, expect, test } from "bun:test";
import { VM_PREFIX, VmLease, cleanupVms, refuseVideoInVm, withVm } from "../desktop-bench/vm.ts";

function fake() {
  const calls: string[] = [];
  let n = 0;
  return {
    calls,
    deps: {
      exec: async (argv: readonly string[]) => {
        calls.push(argv.slice(0, 3).join(" "));
        return { code: 0, out: argv[1] === "ip" ? "192.0.2.1" : "" };
      },
      startBackground: () => ({ end: () => calls.push("end") }),
      lease: new VmLease(2),
      golden: "golden",
      newId: () => {
        n += 1;
        return String(n);
      },
      sleep: async () => {},
    },
  };
}

describe("withVm", () => {
  test("a third concurrent VM waits while two run", async () => {
    const f = fake();
    const gates: (() => void)[] = [];
    let running = 0;
    let peak = 0;
    const work = async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise<void>((resolve) => gates.push(resolve));
      running -= 1;
    };
    const runs = [withVm(f.deps, work), withVm(f.deps, work), withVm(f.deps, work)];
    // let the first two reach their gates; the third must still be waiting
    await Promise.resolve();
    for (let i = 0; i < 20 && gates.length < 2; i += 1) await Bun.sleep(1);
    expect(gates.length).toBe(2);
    expect(f.calls.filter((c) => c.startsWith("tart clone")).length).toBe(2);
    gates[0]?.();
    for (let i = 0; i < 200 && gates.length < 3; i += 1) await Bun.sleep(1);
    expect(gates.length).toBe(3);
    for (const g of gates) g();
    await Promise.all(runs);
    expect(peak).toBe(2);
  });

  test("the VM is stopped and deleted when the in-VM run throws, and the lease is released", async () => {
    const f = fake();
    await expect(
      withVm(f.deps, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(f.calls).toContain(`tart stop ${VM_PREFIX}1`);
    expect(f.calls).toContain(`tart delete ${VM_PREFIX}1`);
    // released: two more can still start
    await withVm(f.deps, async () => {});
    await withVm(f.deps, async () => {});
  });

  test("a failed clone is a VmError and still releases", async () => {
    const f = fake();
    const deps = {
      ...f.deps,
      exec: async (argv: readonly string[]) => {
        f.calls.push(argv.slice(0, 3).join(" "));
        return { code: argv[1] === "clone" ? 1 : 0, out: "" };
      },
    };
    await expect(withVm(deps, async () => {})).rejects.toThrow("clone failed");
    expect(f.calls.some((c) => c.startsWith("tart delete"))).toBe(true);
  });
});

describe("cleanup and video", () => {
  test("--vm-cleanup deletes only prefixed names", async () => {
    const calls: string[] = [];
    const exec = async (argv: readonly string[]) => {
      calls.push(argv.join(" "));
      return {
        code: 0,
        out:
          argv[1] === "list"
            ? JSON.stringify([{ Name: `${VM_PREFIX}a` }, { Name: "owners-vm" }])
            : "",
      };
    };
    expect(await cleanupVms(exec)).toEqual([`${VM_PREFIX}a`]);
    expect(calls.filter((c) => c.includes("delete"))).toEqual([`tart delete ${VM_PREFIX}a`]);
  });

  test("a video-needing task under --vm is refused", () => {
    expect(() => refuseVideoInVm([{ id: "v", needsVideoEncoder: true }])).toThrow("video");
    expect(() => refuseVideoInVm([{ id: "x" }])).not.toThrow();
  });
});
