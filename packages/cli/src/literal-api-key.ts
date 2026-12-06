/**
 * Does the config hold a literal `apiKey`? (docs/feat/windows-secrets.md D1/D5:
 * such a key stays in the plain file the user edits, and `tentacle status` says
 * so.) Pure over the file's text; the one disk read is `hasLiteralApiKey`.
 */
import { readFileSync } from "node:fs";
import { parseConfigText, secretPathsIn } from "@tentacle/config";

/** A literal `apiKey` (not a `${VAR}` reference) anywhere in `text`: a model, a provider or a profile. */
export function literalApiKeyIn(text: string): boolean {
  const parsed = parseConfigText(text);
  return (
    parsed.ok &&
    secretPathsIn(parsed.value).some((path) => path === "apiKey" || path.endsWith(".apiKey"))
  );
}

/** `literalApiKeyIn` of the file at `configPath`; unreadable or invalid → `false`. */
export function hasLiteralApiKey(configPath: string): boolean {
  try {
    return literalApiKeyIn(readFileSync(configPath, "utf8"));
  } catch {
    return false;
  }
}
