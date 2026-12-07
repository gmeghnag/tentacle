import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSecretFile, sealForWrite, verifyWritten } from "../src/secret-file.ts";
import { type Dpapi, DpapiError, type SecretDeps, isSealed } from "../src/secret-seal.ts";

const xor: Dpapi = {
  protect: (b) => b.map((x) => x ^ 0x5a),
  unprotect: (b) => b.map((x) => x ^ 0x5a),
};
const broken: Dpapi = {
  protect: () => {
    throw new DpapiError("protect", 5);
  },
  unprotect: () => {
    throw new DpapiError("unprotect", 13);
  },
};
const win = (dpapi: Dpapi = xor): SecretDeps => ({ platform: "win32", dpapi });
const mac: SecretDeps = { platform: "darwin", dpapi: xor };
const ok = (): boolean => true;

const dirs: string[] = [];
function dir(): string {
  const d = mkdtempSync(join(tmpdir(), "seal-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { recursive: true, force: true });
  }
});

describe("readSecretFile", () => {
  test("missing is missing; a directory in the way is unreadable, not missing", () => {
    const d = dir();
    expect(readSecretFile(join(d, "nope"), win(), ok)).toEqual({ kind: "missing" });
    expect(readSecretFile(d, win(), ok).kind).toBe("unreadable");
  });

  test("win32: a legacy plain file is migrated on read and the text is unchanged", () => {
    const d = dir();
    const p = join(d, "relay.json");
    writeFileSync(p, '{"v":1}');
    const r = readSecretFile(p, win(), ok);
    expect(r).toEqual({ kind: "present", text: '{"v":1}', sealed: true });
    expect(isSealed(readFileSync(p, "utf8"))).toBe(true);
    expect(readdirSync(d)).toEqual(["relay.json"]);
    expect(readSecretFile(p, win(), ok)).toEqual({
      kind: "present",
      text: '{"v":1}',
      sealed: true,
    });
  });

  test("win32: a plain file the store's `usable` rejects is read, never sealed", () => {
    const d = dir();
    const p = join(d, "relay.json");
    writeFileSync(p, "{not json");
    const r = readSecretFile(p, win(), (t) => t.startsWith('{"'));
    expect(r).toEqual({ kind: "present", text: "{not json", sealed: false });
    expect(readFileSync(p, "utf8")).toBe("{not json");
    expect(readdirSync(d)).toEqual(["relay.json"]);
  });

  test("win32: a throwing `usable` seals nothing", () => {
    const d = dir();
    const p = join(d, "relay.json");
    writeFileSync(p, '{"v":1}');
    const r = readSecretFile(p, win(), () => {
      throw new Error("boom");
    });
    expect(r).toEqual({ kind: "present", text: '{"v":1}', sealed: false });
    expect(readFileSync(p, "utf8")).toBe('{"v":1}');
  });

  test("win32, DPAPI down: the plain file is read, left as is, with a notice", () => {
    const d = dir();
    const p = join(d, "relay.json");
    writeFileSync(p, '{"v":1}');
    const r = readSecretFile(p, win(broken), ok);
    expect(r.kind === "present" && r.text).toBe('{"v":1}');
    expect(r.kind === "present" && r.notice).toContain("plain file");
    expect(readFileSync(p, "utf8")).toBe('{"v":1}');
  });

  test("a sealed file DPAPI cannot open is unreadable and byte-for-byte untouched", () => {
    const d = dir();
    const p = join(d, "relay.json");
    const sealed = sealForWrite(p, "secret", win()).content;
    writeFileSync(p, sealed);
    const r = readSecretFile(p, win(broken), ok);
    expect(r.kind).toBe("unreadable");
    expect(r.kind === "unreadable" && r.why).toContain("not replaced");
    expect(readFileSync(p, "utf8")).toBe(sealed);
  });

  test("non-win32: identity, no migration", () => {
    const d = dir();
    const p = join(d, "relay.json");
    writeFileSync(p, '{"v":1}');
    expect(readSecretFile(p, mac, ok)).toEqual({ kind: "present", text: '{"v":1}', sealed: false });
    expect(readFileSync(p, "utf8")).toBe('{"v":1}');
  });

  test("an unreadable file (EACCES) is unreadable, never missing", () => {
    if (process.platform === "win32" || process.getuid?.() === 0) {
      return;
    }
    const d = dir();
    const p = join(d, "relay.json");
    writeFileSync(p, "x");
    chmodSync(p, 0o000);
    expect(readSecretFile(p, win(), ok).kind).toBe("unreadable");
  });
});

describe("sealForWrite / verifyWritten", () => {
  test("non-win32 writes the text as is; win32 seals; failure falls back with a notice", () => {
    expect(sealForWrite("/p", "abc", mac)).toEqual({ content: "abc", sealed: false });
    expect(sealForWrite("/p", "abc", win()).sealed).toBe(true);
    const f = sealForWrite("/p", "abc", win(broken));
    expect(f.content).toBe("abc");
    expect(f.notice).toContain("DPAPI unavailable");
  });

  test("verifyWritten: ok for the sealed copy, false for a mismatch or a missing file", () => {
    const d = dir();
    const p = join(d, "k");
    const w = sealForWrite(p, "abc", win());
    writeFileSync(p, w.content);
    expect(verifyWritten(p, "abc", w, win())).toBe(true);
    expect(verifyWritten(p, "abd", w, win())).toBe(false);
    writeFileSync(p, "tampered");
    expect(verifyWritten(p, "abc", w, win())).toBe(false);
    expect(verifyWritten(join(d, "gone"), "abc", w, win())).toBe(false);
    expect(verifyWritten(join(d, "gone"), "abc", w, mac)).toBe(true);
  });
});
