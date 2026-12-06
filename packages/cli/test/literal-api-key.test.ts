import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasLiteralApiKey, literalApiKeyIn } from "../src/literal-api-key.ts";
import { secretsFacts } from "../src/secrets-status.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const cfgFile = (text: string): string => {
  const dir = mkdtempSync(join(tmpdir(), "lit-key-"));
  dirs.push(dir);
  const path = join(dir, "config.jsonc");
  writeFileSync(path, text);
  return path;
};

describe("literalApiKeyIn", () => {
  test("a literal key at the model, a provider or a profile is found", () => {
    expect(literalApiKeyIn('{ "model": { "apiKey": "sk-abc" } }')).toBe(true);
    expect(literalApiKeyIn('{ "providers": { "p": { "apiKey": "sk-abc" } } }')).toBe(true);
    expect(literalApiKeyIn('{ "profiles": { "w": { "model": { "apiKey": "sk-abc" } } } }')).toBe(
      true,
    );
  });

  test("a ${VAR} reference, apiKeyCommand, no key and invalid text are not", () => {
    expect(literalApiKeyIn('{ "model": { "apiKey": "${ANTHROPIC_KEY}" } }')).toBe(false);
    expect(literalApiKeyIn('{ "model": { "apiKeyCommand": "cat k" } }')).toBe(false);
    expect(literalApiKeyIn("// nothing\n{}")).toBe(false);
    expect(literalApiKeyIn("{ not json")).toBe(false);
  });
});

describe("production wiring", () => {
  test("`tentacle status` passes the config's literal-apiKey fact to the secrets row", () => {
    const main = readFileSync(join(import.meta.dir, "../src/main.ts"), "utf8");
    const call = main.match(/secretsFacts\(config\.configDir,[\s\S]*?\}\)/)?.[0] ?? "";
    expect(call).toContain("literalApiKey: hasLiteralApiKey(config.configPath)");
  });
});

describe("hasLiteralApiKey feeds the secrets status row", () => {
  test("a config file with a literal key reaches the facts; a missing file does not", () => {
    const path = cfgFile('{ "model": { "apiKey": "sk-abc" } }');
    const dir = mkdtempSync(join(tmpdir(), "lit-cfg-"));
    dirs.push(dir);
    expect(secretsFacts(dir, { literalApiKey: hasLiteralApiKey(path) }).literalApiKey).toBe(true);
    expect(hasLiteralApiKey(join(dir, "nope.jsonc"))).toBe(false);
  });
});
