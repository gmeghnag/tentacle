// docs/fix/confinement-emfile.md: a path is resolved lexically ONLY when the
// errno says it does not exist (ENOENT / ENOTDIR). Any other failure (EMFILE,
// EACCES, EIO, an error with no code) refuses the op, naming the errno.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { posixOnly } from "../../../scripts/test/support/posix-only.ts";
import { HostExecution, WorkspaceReadError, WorkspaceWriteError } from "../src/index.ts";

const FIXTURE = join(import.meta.dir, "fixtures", "emfile-confine.ts");

interface ChildResult {
  readonly probe: string;
  readonly ok: boolean;
  readonly read?: string;
  readonly name?: string;
  readonly code?: string;
  readonly reason?: string;
  readonly message?: string;
}

/** Run the fixture under `ulimit -n 128`: one confined op with the fd table full. */
function underFdPressure(mode: "read" | "write", root: string, target: string): ChildResult {
  const p = Bun.spawnSync([
    "sh",
    "-c",
    'ulimit -n 128; exec "$0" "$@"',
    process.execPath,
    FIXTURE,
    mode,
    root,
    target,
  ]);
  const out = p.stdout.toString().trim();
  if (out === "") {
    throw new Error(`fixture printed nothing: ${p.stderr.toString().slice(0, 500)}`);
  }
  return JSON.parse(out) as ChildResult;
}

/** An error a `realpath` seam throws: `code` undefined = no errno at all. */
function errnoError(code: string | undefined): Error {
  const error = new Error(`seam ${code ?? "no code"}`) as NodeJS.ErrnoException;
  if (code !== undefined) {
    error.code = code;
  }
  return error;
}

async function caught(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (error) {
    return error;
  }
  return undefined;
}

let base: string;

beforeEach(() => {
  // Realpath'd: a lexical answer and the real one coincide (macOS `/var` → `/private/var`).
  base = realpathSync(mkdtempSync(join(tmpdir(), "confine-errno-")));
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe("a real errno under fd pressure", () => {
  posixOnly("bin")(
    "T1: an in-root link to an outside dir never leaks the outside bytes",
    () => {
      const root = join(base, "proj");
      const outside = join(base, "outside");
      mkdirSync(root);
      mkdirSync(outside);
      writeFileSync(join(outside, "notes.txt"), "OUTSIDE BYTES");
      symlinkSync(outside, join(root, "link"));
      const r = underFdPressure("read", root, join(root, "link", "notes.txt"));
      expect(r.read).not.toBe("OUTSIDE BYTES");
      expect(r.ok).toBe(false);
      if (r.probe === "realpath EMFILE") {
        expect(r.name).toBe("WorkspaceReadError");
        expect(r.reason).toBe("unresolvable");
        expect(r.message).toContain("EMFILE");
      }
    },
    20_000,
  );

  posixOnly("bin")(
    "T2: a write inside the workspace is never refused as 'outside' (root named directly or through a link)",
    () => {
      const real = join(base, "real");
      const via = join(base, "via");
      mkdirSync(real);
      symlinkSync(real, via);
      for (const root of [via, real]) {
        const target = join(root, "new.txt");
        const r = underFdPressure("write", root, target);
        if (r.ok) {
          expect(readFileSync(target, "utf8"), root).toBe("x");
          rmSync(target);
          continue;
        }
        expect(r.message ?? "", root).not.toMatch(/outside the workspace/);
        if (r.probe === "realpath EMFILE") {
          expect(r.name, root).toBe("WorkspaceWriteError");
          expect(r.code, root).toBe("EMFILE");
        }
      }
    },
    20_000,
  );
});

describe("the realpath seam stands in for the kernel (all platforms)", () => {
  for (const code of ["EMFILE", "EACCES", "EIO", undefined]) {
    const label = code ?? "an error with no code";

    test(`T3: ${label} on the target refuses the write and the read`, async () => {
      let armed = false;
      const env = new HostExecution({
        root: base,
        cwd: base,
        realpath: (p) => {
          if (armed) {
            throw errnoError(code);
          }
          return realpathSync(p);
        },
      });
      writeFileSync(join(base, "there.txt"), "in");
      armed = true;

      const w = await caught(env.writeFile(join(base, "new.txt"), "x"));
      expect(w).toBeInstanceOf(WorkspaceWriteError);
      expect({ code: (w as WorkspaceWriteError).code }).toEqual({ code });
      expect((w as Error).message).not.toMatch(/outside the workspace/);
      expect(existsSync(join(base, "new.txt"))).toBe(false);

      const r = await caught(env.readConfinedBytes(join(base, "there.txt"), { maxBytes: 100 }));
      expect(r).toBeInstanceOf(WorkspaceReadError);
      expect((r as WorkspaceReadError).reason).toBe("unresolvable");
      if (code !== undefined) {
        expect((r as Error).message).toContain(code);
      }
    });
  }

  for (const code of ["ENOENT", "ENOTDIR"]) {
    test(`T3: ${code} from the seam is "does not exist": a write into a new sub-dir succeeds`, async () => {
      let armed = false;
      const env = new HostExecution({
        root: base,
        cwd: base,
        realpath: (p) => {
          if (armed) {
            throw errnoError(code);
          }
          return realpathSync(p);
        },
      });
      armed = true;
      await env.writeFile(join(base, "fresh", "new.txt"), "x");
      expect(readFileSync(join(base, "fresh", "new.txt"), "utf8")).toBe("x");
    });
  }
});

describe("a path that does not exist yet stays lexical", () => {
  test("T4: a missing root and a missing writable dir are kept, not refused", () => {
    const env = new HostExecution({
      root: join(base, "missing", "sub"),
      cwd: base,
      writableDirs: [join(base, "missing2")],
    });
    expect(env.droppedWritableDirs).toEqual([]);
  });
});

/** Running as root defeats permission bits. */
const isRoot = process.getuid?.() === 0;

describe("EACCES on a component", () => {
  posixOnly("mode")(
    "T5: an unsearchable dir is refused as unresolvable, naming EACCES",
    async () => {
      if (isRoot) {
        return;
      }
      // 000: nothing works. 400: the dir itself resolves (readable), but `lstat`
      // of an entry in it does not (not searchable) — the `entryExists` case.
      for (const mode of [0o000, 0o400]) {
        const locked = join(base, `locked-${mode.toString(8)}`);
        mkdirSync(locked);
        writeFileSync(join(locked, "f"), "secret-ish");
        chmodSync(locked, mode);
        try {
          const env = new HostExecution({ root: base, cwd: base });
          const r = await caught(env.readConfinedBytes(join(locked, "f"), { maxBytes: 100 }));
          expect(r, mode.toString(8)).toBeInstanceOf(WorkspaceReadError);
          expect((r as WorkspaceReadError).reason, mode.toString(8)).toBe("unresolvable");
          expect((r as Error).message, mode.toString(8)).toContain("EACCES");
        } finally {
          chmodSync(locked, 0o700);
        }
      }
    },
  );
});
