import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { rename as fsRename, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { type SelfReplaceDeps, replaceExecutable, sweepAsides } from "../src/self-replace.ts";
import { asideName } from "../src/update-plan.ts";

let dir: string;
let execPath: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "tentacle-selfreplace-"));
  execPath = join(dir, process.platform === "win32" ? "tentacle.exe" : "tentacle");
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/**
 * The Windows filesystem as far as this concerns us: a rename OVER a file
 * another process runs from is `EPERM` (probe step 1); a rename of that file
 * ASIDE is fine (step 3), and so is a rename into its freed name (step 4).
 */
function windowsRename(running: string, log: [string, string][] = []) {
  const rename = async (from: string, to: string): Promise<void> => {
    if (to === running && existsSync(to)) {
      const error = new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`) as
        | NodeJS.ErrnoException
        | Error;
      (error as NodeJS.ErrnoException).code = "EPERM";
      throw error;
    }
    await fsRename(from, to);
    log.push([from, to]);
  };
  return { rename, log };
}

/** A Windows path to the "new" and "old" binaries, seeded on disk. */
async function seed(): Promise<{ temp: string; aside: string }> {
  writeFileSync(execPath, "old binary");
  await writeFile(join(dir, "new"), "new binary");
  return {
    temp: join(dir, "new"),
    aside: join(dir, asideName(basename(execPath), "0123456789ab")),
  };
}

const win = (rename: SelfReplaceDeps["rename"]): SelfReplaceDeps => ({
  platform: "win32",
  rename,
  randomHex: () => "0123456789ab",
});

describe("replaceExecutable", () => {
  test("POSIX: one rename, no aside", async () => {
    const { temp } = await seed();
    const log: [string, string][] = [];
    const rename = async (from: string, to: string): Promise<void> => {
      await fsRename(from, to);
      log.push([from, to]);
    };
    await replaceExecutable(temp, execPath, { platform: "darwin", rename });
    expect(readFileSync(execPath, "utf8")).toBe("new binary");
    expect(log).toEqual([[temp, execPath]]);
    expect(readdirSync(dir).filter((n) => n.endsWith(".old"))).toEqual([]);
  });

  // The load-bearing property (probe steps 3/4/6/7): exactly two renames, the
  // running image aside and the new one into its name.
  test("win32: the running image is renamed ASIDE, then the temp takes its name", async () => {
    const { temp, aside } = await seed();
    const { rename, log } = windowsRename(execPath);
    await replaceExecutable(temp, execPath, win(rename));
    expect(log).toEqual([
      [execPath, aside],
      [temp, execPath],
    ]);
    expect(readFileSync(execPath, "utf8")).toBe("new binary");
    expect(readFileSync(aside, "utf8")).toBe("old binary");
    expect(existsSync(temp)).toBe(false);
  });

  // RED for the old shape, pinned next to it: the plain rename the commit did
  // before (update.ts's `rename(selfTemp, execPath)`) against the SAME fake.
  test("win32: the old plain rename over the running image is EPERM, so the aside is needed", async () => {
    const { temp } = await seed();
    const { rename } = windowsRename(execPath);
    await expect(rename(temp, execPath)).rejects.toThrow(/EPERM/);
    expect(readFileSync(execPath, "utf8")).toBe("old binary");
  });

  test("win32: a failing commit renames the aside BACK; the old binary is in place", async () => {
    const { temp, aside } = await seed();
    const real = windowsRename(execPath).rename;
    let calls = 0;
    const rename = async (from: string, to: string): Promise<void> => {
      calls += 1;
      if (calls === 2) {
        throw new Error("EBUSY: antivirus is holding the new file");
      }
      await real(from, to);
    };
    await expect(replaceExecutable(temp, execPath, win(rename))).rejects.toThrow(
      /renamed back into place/,
    );
    expect(readFileSync(execPath, "utf8")).toBe("old binary");
    expect(existsSync(aside)).toBe(false);
    expect(readFileSync(temp, "utf8")).toBe("new binary"); // the caller's `finally` removes it
  });

  test("win32: if the rollback fails too, the error names both paths and the restore command", async () => {
    const { temp, aside } = await seed();
    const real = windowsRename(execPath).rename;
    let calls = 0;
    const rename = async (from: string, to: string): Promise<void> => {
      calls += 1;
      if (calls >= 2) {
        throw new Error(`EBUSY on ${to}`);
      }
      await real(from, to);
    };
    const error = (await replaceExecutable(temp, execPath, win(rename)).catch(
      (e: Error) => e,
    )) as Error;
    expect(error.message).toContain(`it is at ${aside}`);
    expect(error.message).toContain(`move "${aside}" "${execPath}"`);
    // Nothing is lost: the old binary is still on disk, under the aside name.
    expect(readFileSync(aside, "utf8")).toBe("old binary");
    expect(existsSync(execPath)).toBe(false);
  });

  // The real thing, on every host (no skip): the running child keeps running
  // after the swap. On win32 this is the native red/green of the property.
  test("a REAL running executable is replaced and its process survives", async () => {
    const exe = join(dir, process.platform === "win32" ? "t.exe" : "t");
    copyFileSync(process.execPath, exe);
    const child = Bun.spawn([exe, "-e", "setTimeout(()=>{},3000)"], { stdout: "ignore" });
    try {
      expect(child.exitCode).toBe(null);
      const temp = join(dir, process.platform === "win32" ? ".t.0123456789ab.tmp.exe" : ".t.tmp");
      writeFileSync(temp, "new binary");
      await replaceExecutable(temp, exe, {
        platform: process.platform,
        randomHex: () => "0123456789ab",
      });
      expect(readFileSync(exe, "utf8")).toBe("new binary");
      expect(child.exitCode).toBe(null); // the swap did not touch the running image
    } finally {
      child.kill();
      await child.exited;
    }
    // The aside can only go once no process runs from it (probe step 5 → 8).
    await sweepAsides(dirname(exe), basename(exe));
    expect(readdirSync(dir)).toEqual([basename(exe)]);
  }, 30_000);
});

describe("sweepAsides", () => {
  test("removes every aside it can, skips one still held, ignores other names", async () => {
    const held = join(dir, ".tentacle.exe.aaaaaaaaaaaa.old");
    const free = join(dir, ".tentacle.exe.bbbbbbbbbbbb.old");
    const temp = join(dir, ".tentacle-bun-windows-x64.cccccccccccc.tmp.exe");
    const other = join(dir, "tentacle.exe");
    for (const path of [held, free, temp, other]) {
      writeFileSync(path, "x");
    }
    const removed = await sweepAsides(dir, "tentacle.exe", {
      remove: async (path) => {
        if (path === held) {
          const error = new Error("EFAULT: the file is in use") as NodeJS.ErrnoException;
          error.code = "EFAULT";
          throw error;
        }
        await rm(path, { force: true });
      },
    });
    expect(removed).toEqual([basename(free)]);
    expect(readdirSync(dir).sort()).toEqual(
      [basename(held), basename(temp), basename(other)].sort(),
    );
  });

  test("a directory that does not exist is not an error (nothing to sweep)", async () => {
    expect(await sweepAsides(join(dir, "nope"), "tentacle.exe")).toEqual([]);
  });

  test("real fs: an aside is deleted, a temp and the binary are not", async () => {
    mkdirSync(dir, { recursive: true });
    const aside = join(dir, ".tentacle.exe.0123456789ab.old");
    for (const path of [aside, join(dir, ".tentacle.exe.0123456789ab.tmp"), execPath]) {
      writeFileSync(path, "x");
    }
    expect(await sweepAsides(dir, "tentacle.exe")).toEqual([".tentacle.exe.0123456789ab.old"]);
    expect(existsSync(aside)).toBe(false);
    expect(readdirSync(dir).sort()).toEqual(
      [basename(execPath), ".tentacle.exe.0123456789ab.tmp"].sort(),
    );
  });

  test("another exe's look-alike aside in a SHARED dir is left alone", async () => {
    mkdirSync(dir, { recursive: true });
    // The sweep runs where the user keeps other tools too: only tentacle.exe's
    // own asides may go.
    const theirs = join(dir, ".other-tool.exe.0123456789ab.old");
    const ours = join(dir, ".tentacle.exe.0123456789ab.old");
    for (const path of [theirs, ours]) {
      writeFileSync(path, "x");
    }
    expect(await sweepAsides(dir, "tentacle.exe")).toEqual([basename(ours)]);
    expect(existsSync(theirs)).toBe(true);
  });
});
