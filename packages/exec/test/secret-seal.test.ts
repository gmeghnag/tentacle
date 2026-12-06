import { describe, expect, test } from "bun:test";
import {
  type Dpapi,
  DpapiError,
  type MigrateFs,
  type SecretDeps,
  isSealed,
  migrateToSealed,
  openSecret,
  sealSecret,
  sealedRoundTrips,
} from "../src/secret-seal.ts";

/** Reversible fake: XOR with 0x5a; `mode` makes it fail like DPAPI would. */
function fakeDpapi(mode: { fail?: "protect" | "unprotect" | "both" } = {}): Dpapi {
  return {
    protect(b) {
      if (mode.fail === "protect" || mode.fail === "both") {
        throw new DpapiError("protect", 13);
      }
      return b.map((x) => x ^ 0x5a);
    },
    unprotect(b) {
      if (mode.fail === "unprotect" || mode.fail === "both") {
        throw new DpapiError("unprotect", 13);
      }
      return b.map((x) => x ^ 0x5a);
    },
  };
}

const win = (dpapi: Dpapi = fakeDpapi()): SecretDeps => ({ platform: "win32", dpapi });
const mac = (): SecretDeps => ({ platform: "darwin", dpapi: fakeDpapi() });

/** A fake fs that records the call order. */
function fakeFs(
  initial: Record<string, string> = {},
  hooks: { onRead?: (p: string) => void } = {},
) {
  const files = new Map(Object.entries(initial));
  const log: string[] = [];
  const ages = new Map<string, number>();
  const fs: MigrateFs = {
    writeNew(p, c) {
      log.push(`write ${p}`);
      if (files.has(p)) {
        throw new Error("EEXIST");
      }
      files.set(p, c);
    },
    read(p) {
      log.push(`read ${p}`);
      hooks.onRead?.(p);
      const v = files.get(p);
      if (v === undefined) {
        throw new Error("ENOENT");
      }
      return v;
    },
    rename(a, b) {
      log.push(`rename ${a}`);
      const v = files.get(a);
      if (v === undefined) {
        throw new Error("ENOENT");
      }
      files.delete(a);
      files.set(b, v);
    },
    remove(p) {
      log.push(`remove ${p}`);
      files.delete(p);
    },
    list(dir) {
      return [...files.keys()]
        .filter((k) => k.startsWith(`${dir}/`))
        .map((k) => k.slice(dir.length + 1));
    },
    ageMs(p) {
      return ages.get(p) ?? 0;
    },
  };
  return { fs, files, log, ages };
}

describe("sealSecret / openSecret", () => {
  test("win32 round trip: the envelope never contains the secret", () => {
    const sealed = sealSecret("s3cr3t-value", win());
    expect(sealed.sealed).toBe(true);
    expect(sealed.content.startsWith("tentacle-dpapi:1:")).toBe(true);
    expect(sealed.content.endsWith("\n")).toBe(true);
    expect(sealed.content).not.toContain("s3cr3t-value");
    const opened = openSecret(sealed.content, win());
    expect(opened).toEqual({ ok: true, text: "s3cr3t-value", sealed: true });
  });

  test("non-win32: bytes identical, no notice", () => {
    expect(sealSecret("abc", mac())).toEqual({ content: "abc", sealed: false });
    expect(openSecret("abc", mac())).toEqual({ ok: true, text: "abc", sealed: false });
  });

  test("plain text opens as is on win32 (legacy file)", () => {
    expect(openSecret('{"k":1}', win())).toEqual({ ok: true, text: '{"k":1}', sealed: false });
    expect(isSealed('{"k":1}')).toBe(false);
  });

  test("win32 with DPAPI failing at protect: plain + why (the explicit fallback)", () => {
    const r = sealSecret("abc", win(fakeDpapi({ fail: "protect" })));
    expect(r.sealed).toBe(false);
    expect(r.content).toBe("abc");
    expect(r.sealed === false && r.why).toContain("DPAPI protect failed");
  });

  test("wrong user / damaged: ok:false naming DPAPI and 'not replaced'", () => {
    const sealed = sealSecret("abc", win());
    const r = openSecret(sealed.content, win(fakeDpapi({ fail: "unprotect" })));
    expect(r.ok).toBe(false);
    expect(!r.ok && r.why).toContain("DPAPI");
    expect(!r.ok && r.why).toContain("not replaced");
  });

  test("bad base64 / missing blob → refused", () => {
    expect(openSecret("tentacle-dpapi:1:!!!not base64\n", win()).ok).toBe(false);
    expect(openSecret("tentacle-dpapi:1:\n", win()).ok).toBe(false);
    expect(openSecret("tentacle-dpapi:1\n", win()).ok).toBe(false);
    expect(openSecret("tentacle-dpapi:1:AB=\n", win()).ok).toBe(false);
  });

  test("unknown envelope version refused (never half-loaded)", () => {
    const r = openSecret("tentacle-dpapi:2:AAAA\n", win());
    expect(r.ok).toBe(false);
    expect(!r.ok && r.why).toContain("unknown format version");
  });

  test("an envelope on darwin is refused, with a clear message", () => {
    const sealed = sealSecret("abc", win());
    const r = openSecret(sealed.content, mac());
    expect(r.ok).toBe(false);
    expect(!r.ok && r.why).toContain("Windows DPAPI");
  });

  test("sealedRoundTrips compares bytes", () => {
    const sealed = sealSecret("abc", win());
    expect(sealedRoundTrips(sealed.content, "abc", win())).toBe(true);
    expect(sealedRoundTrips(sealed.content, "abd", win())).toBe(false);
    expect(sealedRoundTrips("abc", "abc", win())).toBe(false);
  });
});

describe("migrateToSealed", () => {
  const P = "/cfg/relay.json";

  test("plain → sealed only after the read-back, in order: tmp write, tmp read, path re-read, rename", () => {
    const { fs, files, log } = fakeFs({ [P]: "PLAIN" });
    const r = migrateToSealed(P, "PLAIN", win(), fs, "t1");
    expect(r).toEqual({ migrated: true });
    const steps = log.filter((l) => !l.startsWith("remove"));
    expect(steps).toEqual([
      `write ${P}.t1.seal`,
      `read ${P}.t1.seal`,
      `read ${P}`,
      `rename ${P}.t1.seal`,
    ]);
    expect(files.get(P)?.startsWith("tentacle-dpapi:1:")).toBe(true);
    expect(files.has(`${P}.t1.seal`)).toBe(false);
  });

  test("read-back mismatch keeps the plain file and drops the tmp", () => {
    // unprotect succeeds but yields different bytes
    const lying: Dpapi = {
      protect: (b) => b.map((x) => x ^ 0x5a),
      unprotect: (b) => b.map((x) => x ^ 0x11),
    };
    const { fs, files } = fakeFs({ [P]: "PLAIN" });
    const r = migrateToSealed(P, "PLAIN", win(lying), fs, "t1");
    expect(r.migrated).toBe(false);
    expect(files.get(P)).toBe("PLAIN");
    expect(files.has(`${P}.t1.seal`)).toBe(false);
  });

  test("unprotect throwing on the read-back keeps the plain file", () => {
    const flaky: Dpapi = {
      protect: (b) => b.map((x) => x ^ 0x5a),
      unprotect: () => {
        throw new DpapiError("unprotect", 13);
      },
    };
    const { fs, files } = fakeFs({ [P]: "PLAIN" });
    expect(migrateToSealed(P, "PLAIN", win(flaky), fs, "t1").migrated).toBe(false);
    expect(files.get(P)).toBe("PLAIN");
    expect(files.has(`${P}.t1.seal`)).toBe(false);
  });

  test("step-3 conflict: path changed meanwhile → tmp dropped, theirs wins", () => {
    const { fs, files } = fakeFs(
      { [P]: "PLAIN" },
      {
        onRead: (p) => {
          if (p === P) {
            files.set(P, "THEIRS");
          }
        },
      },
    );
    const r = migrateToSealed(P, "PLAIN", win(), fs, "t1");
    expect(r.migrated).toBe(false);
    expect(files.get(P)).toBe("THEIRS");
    expect(files.has(`${P}.t1.seal`)).toBe(false);
  });

  test("two interleaved migrators end with one valid sealed file", () => {
    // B runs entirely inside A's re-read of `path` (after A's tmp read-back).
    let inner: ReturnType<typeof migrateToSealed> | undefined;
    const a = fakeFs({ [P]: "PLAIN" });
    const orig = a.fs.read;
    let once = false;
    a.fs.read = (p) => {
      if (p === P && !once) {
        once = true;
        inner = migrateToSealed(P, "PLAIN", win(), a.fs, "B");
      }
      return orig(p);
    };
    const outer = migrateToSealed(P, "PLAIN", win(), a.fs, "A");
    expect(inner).toEqual({ migrated: true });
    expect(outer.migrated).toBe(false); // A saw B's sealed bytes
    expect(openSecret(a.files.get(P) ?? "", win())).toEqual({
      ok: true,
      text: "PLAIN",
      sealed: true,
    });
    expect([...a.files.keys()]).toEqual([P]);
  });

  test("DPAPI failing at protect: plain kept, why reported, no tmp", () => {
    const { fs, files, log } = fakeFs({ [P]: "PLAIN" });
    const r = migrateToSealed(P, "PLAIN", win(fakeDpapi({ fail: "protect" })), fs, "t1");
    expect(r.migrated).toBe(false);
    expect(files.get(P)).toBe("PLAIN");
    expect(log.some((l) => l.startsWith("write"))).toBe(false);
  });

  test("rename refused: tmp deleted, plain kept", () => {
    const { fs, files } = fakeFs({ [P]: "PLAIN" });
    fs.rename = () => {
      throw new Error("EPERM");
    };
    const r = migrateToSealed(P, "PLAIN", win(), fs, "t1");
    expect(r).toEqual({ migrated: false, why: "EPERM" });
    expect(files.get(P)).toBe("PLAIN");
    expect(files.has(`${P}.t1.seal`)).toBe(false);
  });

  test("a stale tmp from a crashed migration is swept; a fresh one (a live migrator) is not", () => {
    const { fs, files, ages } = fakeFs({
      [P]: "PLAIN",
      [`${P}.dead.seal`]: "x",
      [`${P}.live.seal`]: "y",
      "/cfg/other.json.old.seal": "z",
    });
    ages.set(`${P}.dead.seal`, 120_000);
    ages.set("/cfg/other.json.old.seal", 120_000);
    ages.set(`${P}.live.seal`, 1_000);
    expect(migrateToSealed(P, "PLAIN", win(), fs, "t1")).toEqual({ migrated: true });
    expect(files.has(`${P}.dead.seal`)).toBe(false);
    expect(files.has(`${P}.live.seal`)).toBe(true);
    expect(files.has("/cfg/other.json.old.seal")).toBe(true); // another file's tmp is not ours
  });

  test("never migrates off win32", () => {
    const { fs, files } = fakeFs({ [P]: "PLAIN" });
    expect(migrateToSealed(P, "PLAIN", mac(), fs, "t1").migrated).toBe(false);
    expect(files.get(P)).toBe("PLAIN");
  });
});
