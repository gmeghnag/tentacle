import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { KEY_DOCS } from "@tentacle/config";

/**
 * docs/fix/voice-listen-language: the config, the TUI and the Swift helper name
 * the SAME set of languages. A value the config accepts and the helper does not
 * would be a `bad_request` at `listen`; this fails at the gate instead.
 */
test("every language the config accepts is one the Swift helper decodes", () => {
  const swift = readFileSync(
    join(import.meta.dir, "../../../native/voice-mac/Sources/TentacleVoice/Protocol.swift"),
    "utf8",
  );
  const body = /enum Language: String[^{]*\{([^}]*)\}/.exec(swift)?.[1] ?? "";
  const cases = [...body.matchAll(/case (\w+)/g)].map((m) => m[1]);
  expect(cases.length).toBeGreaterThan(0);
  expect(cases.sort()).toEqual([...(KEY_DOCS["voice.language"]?.values ?? [])].sort());
});
