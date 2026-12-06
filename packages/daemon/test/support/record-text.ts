import { readFileSync } from "node:fs";
import { defaultSecretDeps, openSecret } from "@tentacle/exec";

/**
 * A secret record's own text, whatever the host stored on disk: on Windows the
 * daemon seals a USABLE record with DPAPI (docs/feat/windows-secrets.md), so a
 * test that wants the JSON reads it through the same seam the stores use. Off
 * win32 it is the file's text. Throws if the file cannot be opened.
 */
export function recordText(path: string): string {
  const opened = openSecret(readFileSync(path, "utf8"), defaultSecretDeps());
  if (!opened.ok) {
    throw new Error(`cannot open ${path}: ${opened.why}`);
  }
  return opened.text;
}
