/**
 * The `secrets` row of `tentacle status` (docs/feat/windows-secrets.md D5/D6):
 * are the secret files sealed (DPAPI on Windows), plain, or unreadable? PURE —
 * the facts come from `secretsFacts` (below, the only part that touches disk).
 * The honest place to say "plain file": a sealing fallback is never silent.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  type SecretDeps,
  defaultSecretDeps,
  isSealed,
  judgePathPrivate,
  openSecret,
} from "@tentacle/exec";
import type { StatusRow } from "./setup-status-view.ts";

export interface SecretFileFact {
  /** Display name (never the secret). */
  readonly label: string;
  readonly state: "sealed" | "plain" | "unreadable";
  /** win32 only: why the ACL is not private ("readable by Users"). */
  readonly looseAcl?: string;
}

export interface SecretsFacts {
  readonly platform: NodeJS.Platform;
  /** Only the secret files that exist. */
  readonly files: readonly SecretFileFact[];
  /** A literal `apiKey:` in the config (stays a file the user edits). */
  readonly literalApiKey: boolean;
}

export function secretsRow(facts: SecretsFacts): StatusRow {
  const name = "secrets";
  const sealed = facts.files.filter((f) => f.state === "sealed").length;
  const plain = facts.files.filter((f) => f.state === "plain");
  const unreadable = facts.files.filter((f) => f.state === "unreadable");
  const loose = facts.files.filter((f) => f.looseAcl !== undefined);
  const apiKey = facts.literalApiKey
    ? " · a literal apiKey in the config stays a plain file: prefer apiKeyCommand"
    : "";
  if (facts.platform !== "win32") {
    const store = facts.platform === "darwin" ? "Keychain + 0600 files" : "0600 files";
    return {
      name,
      health: "ready",
      state: `ok: ${store}${apiKey}`,
    };
  }
  if (unreadable.length > 0) {
    return {
      name,
      health: "broken",
      state: `broken: ${unreadable.length} unreadable (${unreadable.map((f) => f.label).join(", ")}) — sealed for another user or machine?${apiKey}`,
      next: "restore them as the same Windows user, or pair/reset again; nothing was overwritten",
    };
  }
  const plainLoose = plain.filter((f) => f.looseAcl !== undefined);
  if (plainLoose.length > 0) {
    return {
      name,
      health: "broken",
      state: `broken: ${plainLoose.map((f) => `${f.label} is plain and ${f.looseAcl}`).join("; ")}${apiKey}`,
      next: "run any tentacle command to seal it, and fix the folder permissions",
    };
  }
  if (plain.length > 0 || loose.length > 0) {
    const parts = [
      ...(plain.length > 0
        ? [`${plain.length} plain (${plain.map((f) => f.label).join(", ")})`]
        : []),
      ...loose.map((f) => `${f.label} ${f.looseAcl}`),
    ];
    return {
      name,
      health: "missing",
      state: `warn: ${parts.join("; ")}${apiKey}`,
      next:
        plain.length > 0
          ? "run any tentacle command to seal them (or DPAPI is unavailable)"
          : "restrict the folder to your user",
    };
  }
  return { name, health: "ready", state: `ok: DPAPI (${sealed} sealed)${apiKey}` };
}

function listJson(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((n) => n.endsWith(".json") || n.endsWith(".key"))
      .map((n) => join(dir, n));
  } catch {
    return [];
  }
}

/** Classify the secret files that exist, WITHOUT opening for use or migrating. */
export function secretsFacts(
  configDir: string,
  options: { literalApiKey?: boolean; secrets?: SecretDeps; profile?: string } = {},
): SecretsFacts {
  const secrets = options.secrets ?? defaultSecretDeps();
  const paths = [
    join(configDir, "devices", "identity.json"),
    join(configDir, "devices", "identity-pq.json"),
    join(configDir, "apps", "publisher-v2.json"),
    ...listJson(join(configDir, "connect", "keys")),
    ...listJson(join(configDir, "devices", "push")),
    ...listJson(join(configDir, "devices", "live")),
    ...listDaemonRelay(configDir),
  ];
  const files: SecretFileFact[] = [];
  for (const path of paths) {
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      continue; // absent: not a fact
    }
    const label = path.slice(configDir.length + 1).replace(/\\/g, "/");
    const state = !isSealed(text)
      ? "plain"
      : openSecret(text, secrets).ok
        ? "sealed"
        : "unreadable";
    const verdict =
      secrets.platform === "win32" && options.profile !== undefined
        ? judgePathPrivate(path, options.profile)
        : { private: true as const };
    files.push({
      label,
      state,
      ...(verdict.private ? {} : { looseAcl: verdict.why }),
    });
  }
  return { platform: secrets.platform, files, literalApiKey: options.literalApiKey === true };
}

function listDaemonRelay(configDir: string): string[] {
  try {
    return readdirSync(join(configDir, "daemon")).map((n) =>
      join(configDir, "daemon", n, "relay.json"),
    );
  } catch {
    return [];
  }
}
