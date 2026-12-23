/**
 * docs/feat/decision-guard.md R3.3: the places that act without asking because
 * the auto-accept switch is on are two CLOSED classes, and the guard sits at
 * the one point each class reads its rule. A static check over source text (no
 * import, no execution): a new reader fails here with its declaration's name,
 * and making it pass means adding it to the table below, which a reviewer sees.
 *
 * - Class (i), answering an eligible ask: every reader of `autoVerdict(`,
 *   `autoApproves(` or a request's `.scopeAllowed`.
 *
 * A match is named by its ENCLOSING declaration, never by a line number, so a
 * harmless edit does not churn it.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");

/** Class (i): per file, the declarations that read the auto rule, and their role. */
const CLASS_I: Record<string, Record<string, string>> = {
  "packages/core/src/permission.ts": {
    autoVerdict: "the rule: eligibility first, then the mode",
    wireHuman: "not a decider: the wire's `human` marker",
  },
  "packages/daemon/src/hosted-session.ts": {
    autoRuleOrGuard:
      "every daemon-side yes (emit sites 1 and 2, the sweeps); `guard` → its guard first (D8)",
  },
  "packages/tui/src/permission-ui.ts": {
    applyAuto: "TUI: the switch flipped with an ask on screen",
    setRequester: "TUI: the requester",
  },
  "packages/cli/src/relay-policy.ts": {
    verdict: "the detached relay's rule, read live (also re-run by `thaw`)",
  },
  "packages/cli/src/acp.ts": {
    requester: "the ACP editor's requester (no guard: `guard` → person)",
  },
  "apps/mobile/src/permission-sheet.ts": {
    eligible: "the phone (no guard: `guard` → person)",
  },
};

const READS_RULE = /\bautoVerdict\(|\bautoApproves\(|\.scopeAllowed\b/;

const KEYWORDS = new Set(["if", "for", "while", "switch", "return", "catch", "function"]);
const DECL =
  /^\s*(?:export\s+)?(?:async\s+)?function\s+(\w+)|^\s*(?:export\s+)?(?:const|let)\s+(\w+)\s*(?::[^=]*)?=\s*(?:async\s+)?(?:useCallback\(|\(|function\b|\w+\s*=>)|^(?:export\s+)?(?:const|let|interface|type|class)\s+(\w+)|^ {2,4}(?:private\s+|readonly\s+|static\s+|async\s+|get\s+)*(\w+)\s*(?:<[^>]*>)?\(|\.(setRequester)\(/;

/** The declarations of `text` whose CODE matches `pattern` (comments skipped). */
function readers(text: string, pattern: RegExp): string[] {
  let decl: string | undefined;
  let inComment = false;
  const hits = new Set<string>();
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (inComment) {
      if (t.includes("*/")) inComment = false;
      continue;
    }
    if (t.startsWith("/*")) {
      if (!t.includes("*/")) inComment = true;
      continue;
    }
    if (t.startsWith("//") || t.startsWith("*")) continue;
    const m = DECL.exec(line);
    const name = m ? (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5]) : undefined;
    if (name !== undefined && !KEYWORDS.has(name)) decl = name;
    // A declaration's own name is no read of it.
    const code = line.replace(/\/\/.*$/, "").replace(/\bfunction\s+\w+\(/, "");
    if (pattern.test(code)) hits.add(decl ?? "<top>");
  }
  return [...hits].sort();
}

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "test" || name.startsWith(".")) continue;
    const path = join(dir, name);
    const stat = statSync(path, { throwIfNoEntry: false });
    if (stat === undefined) continue;
    if (stat.isDirectory()) sources(path, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

/** file → its readers of `pattern`, over every `packages/` and `apps/` source. */
function scan(pattern: RegExp): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const path of [join(ROOT, "packages"), join(ROOT, "apps")].flatMap((d) => sources(d))) {
    const text = readFileSync(path, "utf8");
    if (!pattern.test(text)) continue;
    const found = readers(text, pattern);
    if (found.length > 0) out[relative(ROOT, path)] = found;
  }
  return out;
}

const expected = (table: Record<string, Record<string, string>>): Record<string, string[]> =>
  Object.fromEntries(
    Object.entries(table).map(([file, sites]) => [file, Object.keys(sites).sort()]),
  );

describe("decision-guard R3.3: the self-deciding sites are a closed set", () => {
  test("class (i): every reader of the auto rule is a listed decider", () => {
    expect(scan(READS_RULE)).toEqual(expected(CLASS_I));
  });

  test("class (i): plain `autoApproves(` is read only behind `autoVerdict` (no decider bypasses the mode)", () => {
    // A decider that reads `autoApproves` itself reads `guarded` as `on` (review
    // S1+S2 F2: the ACP requester mutated to `autoAcceptOn(…) && autoApproves(…)`).
    expect(scan(/\bautoApproves\(/)).toEqual({
      "packages/core/src/permission.ts": ["autoVerdict", "wireHuman"],
    });
  });

  test("the scan is not vacuous: a new reader in a new declaration is named", () => {
    const scratch = [
      "export function quietYes(req: PermissionRequest): boolean {",
      "  return autoAcceptOn(current()) && autoApproves(req);",
      "}",
      "const other = () => req.scopeAllowed === true;",
    ].join("\n");
    expect(readers(scratch, READS_RULE)).toEqual(["other", "quietYes"]);
  });
});
