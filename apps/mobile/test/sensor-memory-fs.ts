/**
 * An in-memory `OutboxFs` for the sensor tests (the shape of
 * `outbox-store.test.ts`'s `memoryFs`), with switchable failures and an
 * operation log so a test can see tmp + rename.
 */
import type { OutboxFs } from "../src/outbox-store.ts";

export interface MemoryFs extends OutboxFs {
  readonly files: Map<string, string>;
  readonly ops: string[];
  failRead: boolean;
  failWrite: boolean;
  failRename: boolean;
}

export function memoryFs(initial: Record<string, string> = {}): MemoryFs {
  const files = new Map(Object.entries(initial));
  const ops: string[] = [];
  const fs: MemoryFs = {
    files,
    ops,
    failRead: false,
    failWrite: false,
    failRename: false,
    async read(path) {
      ops.push(`read ${path}`);
      if (fs.failRead) throw new Error("EPERM: locked");
      return files.get(path) ?? null;
    },
    async write(path, text) {
      ops.push(`write ${path}`);
      if (fs.failWrite) throw new Error("ENOSPC");
      files.set(path, text);
    },
    async rename(from, to) {
      ops.push(`rename ${from} ${to}`);
      if (fs.failRename) throw new Error("EBUSY");
      const text = files.get(from);
      if (text === undefined) throw new Error(`ENOENT: ${from}`);
      files.delete(from);
      files.set(to, text);
    },
    async remove(path) {
      ops.push(`remove ${path}`);
      files.delete(path);
    },
    async list(dir) {
      return [...files.keys()].filter((p) => p.startsWith(`${dir}/`));
    },
  };
  return fs;
}
