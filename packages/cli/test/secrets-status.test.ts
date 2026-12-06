import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Dpapi, DpapiError, type SecretDeps, sealSecret } from "@tentacle/exec";
import { type SecretFileFact, secretsFacts, secretsRow } from "../src/secrets-status.ts";

const f = (label: string, state: SecretFileFact["state"], looseAcl?: string): SecretFileFact => ({
  label,
  state,
  ...(looseAcl === undefined ? {} : { looseAcl }),
});
const win = (files: SecretFileFact[], literalApiKey = false) =>
  secretsRow({ platform: "win32", files, literalApiKey });

describe("secretsRow", () => {
  test("all sealed: ready, counted", () => {
    const r = win([f("a", "sealed"), f("b", "sealed")]);
    expect(r.health).toBe("ready");
    expect(r.state).toBe("ok: DPAPI (2 sealed)");
  });

  test("a plain file: warn, names the file and how to fix", () => {
    const r = win([f("devices/identity.json", "plain"), f("b", "sealed")]);
    expect(r.health).toBe("missing");
    expect(r.state).toContain("devices/identity.json");
    expect(r.next).toContain("seal");
  });

  test("unreadable: broken, says nothing was overwritten", () => {
    const r = win([f("relay.json", "unreadable"), f("b", "plain")]);
    expect(r.health).toBe("broken");
    expect(r.state).toContain("another user or machine");
    expect(r.next).toContain("nothing was overwritten");
  });

  test("a loose ACL on a sealed file warns; on a plain file it is broken", () => {
    expect(win([f("a", "sealed", "readable by Users")]).health).toBe("missing");
    const r = win([f("a", "plain", "readable by Everyone")]);
    expect(r.health).toBe("broken");
    expect(r.state).toContain("readable by Everyone");
  });

  test("a literal apiKey is mentioned, never an error by itself", () => {
    const r = win([f("a", "sealed")], true);
    expect(r.health).toBe("ready");
    expect(r.state).toContain("apiKeyCommand");
  });

  test("macOS/Linux: facts only", () => {
    expect(
      secretsRow({ platform: "darwin", files: [f("a", "plain")], literalApiKey: false }).state,
    ).toBe("ok: Keychain + 0600 files");
    expect(secretsRow({ platform: "linux", files: [], literalApiKey: false }).state).toBe(
      "ok: 0600 files",
    );
  });
});

describe("secretsFacts", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const xor: Dpapi = {
    protect: (b) => b.map((x) => x ^ 0x5a),
    unprotect: (b) => b.map((x) => x ^ 0x5a),
  };
  const downDpapi: Dpapi = {
    protect: () => {
      throw new DpapiError("protect", 5);
    },
    unprotect: () => {
      throw new DpapiError("unprotect", 13);
    },
  };
  const WIN: SecretDeps = { platform: "win32", dpapi: xor };

  test("classifies sealed / plain / unreadable and ignores absent files, without touching them", () => {
    const cfg = mkdtempSync(join(tmpdir(), "secrets-facts-"));
    dirs.push(cfg);
    mkdirSync(join(cfg, "devices", "push"), { recursive: true });
    const sealed = sealSecret("{}", WIN).content;
    writeFileSync(join(cfg, "devices", "identity.json"), sealed);
    writeFileSync(join(cfg, "devices", "identity-pq.json"), "{}");
    writeFileSync(join(cfg, "devices", "push", "0000000000000001.json"), sealed);
    const facts = secretsFacts(cfg, { secrets: WIN });
    expect(facts.files.map((x) => [x.label, x.state])).toEqual([
      ["devices/identity.json", "sealed"],
      ["devices/identity-pq.json", "plain"],
      ["devices/push/0000000000000001.json", "sealed"],
    ]);
    const bad = secretsFacts(cfg, { secrets: { platform: "win32", dpapi: downDpapi } });
    expect(bad.files.find((x) => x.label === "devices/identity.json")?.state).toBe("unreadable");
  });
});
