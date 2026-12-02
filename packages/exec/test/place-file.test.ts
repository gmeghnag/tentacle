/** `HostExecution.placeFile` — bytes saved, never replacing (docs/fix/image-attachment-file.md T2). */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostExecution } from "../src/index.ts";

let base: string;
let root: string;
let outside: string;
const bytes = new Uint8Array([137, 80, 78, 71, 0, 1, 2]);
const posix = process.platform !== "win32";

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "place-file-"));
  root = join(base, "ws");
  outside = join(base, "out");
  mkdirSync(root);
  mkdirSync(outside);
});
afterEach(async () => {
  chmodSync(root, 0o755);
  await rm(base, { recursive: true, force: true });
});

describe("placeFile", () => {
  test("missing → written with the exact bytes, parents created", async () => {
    const env = new HostExecution({ cwd: root });
    expect(await env.placeFile(".tentacle/attachments/a.png", bytes)).toBe("written");
    expect(new Uint8Array(readFileSync(join(root, ".tentacle/attachments/a.png")))).toEqual(bytes);
  });

  test("same bytes → same; different content → taken and untouched", async () => {
    const env = new HostExecution({ cwd: root });
    await env.placeFile("a.png", bytes);
    expect(await env.placeFile("a.png", bytes)).toBe("same");
    writeFileSync(join(root, "a.png"), "edited by the model");
    expect(await env.placeFile("a.png", bytes)).toBe("taken");
    expect(readFileSync(join(root, "a.png"), "utf8")).toBe("edited by the model");
  });

  test.skipIf(!posix)(
    "a link at the name: out of the workspace refused, inside taken",
    async () => {
      writeFileSync(join(outside, "t"), "x");
      symlinkSync(join(outside, "t"), join(root, "l.png"));
      writeFileSync(join(root, "real"), "y");
      symlinkSync(join(root, "real"), join(root, "m.png"));
      const env = new HostExecution({ cwd: root });
      await expect(env.placeFile("l.png", bytes)).rejects.toThrow();
      expect(await env.placeFile("m.png", bytes)).toBe("taken");
      expect(readFileSync(join(outside, "t"), "utf8")).toBe("x");
      expect(readFileSync(join(root, "real"), "utf8")).toBe("y");
    },
  );

  test.skipIf(!posix)("a folder that links out of the workspace is refused", async () => {
    symlinkSync(outside, join(root, ".tentacle"));
    const env = new HostExecution({ cwd: root });
    await expect(env.placeFile(".tentacle/attachments/a.png", bytes)).rejects.toThrow();
    expect(existsSync(join(outside, "attachments"))).toBe(false);
  });

  test("a path outside the workspace is refused", async () => {
    const env = new HostExecution({ cwd: root });
    await expect(env.placeFile("../out/a.png", bytes)).rejects.toThrow();
    expect(existsSync(join(outside, "a.png"))).toBe(false);
  });

  test.skipIf(!posix || process.getuid?.() === 0)("a read-only folder throws", async () => {
    chmodSync(root, 0o555);
    const env = new HostExecution({ cwd: root });
    await expect(env.placeFile("a.png", bytes)).rejects.toThrow();
  });
});
