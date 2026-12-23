/**
 * docs/feat/decision-guard.md R4.1: the switch is persisted in exactly the
 * copies P1, P2, P4, P5 and P6 (P3 is a wire seed), each with its own skew
 * rule. A static check, like the class (i)/(ii) checks: it fails when a new
 * place starts writing or reading the switch next to a file encoder, until that
 * place is listed here and given a skew rule in the plan.
 *
 * Two scans, both over source text (no import, no execution):
 * 1. every caller of a file encoder of a switch copy, across `packages/` and
 *    `apps/` sources;
 * 2. in those files and the R4.1 `rg` set, every declaration whose code (not
 *    its comments) names the switch (`autoAccept`, `guarded`, a carry `mode`);
 * 3. a NEW writer (review full-branch F3): every source whose code names the
 *    switch AND calls a file-write primitive (`writeFile*`, `appendFile*`,
 *    `writeSync`, `createWriteStream`, `Bun.write`, `fs.write*`/`fs.rename*`,
 *    `renameSync`, the repo's `writeAtomic`/`writeDurable`/`atomicWrite*`).
 *
 * Limit (declared, plan Notes/debt): a copy written under another name (the
 * switch renamed before the write, a generic helper given an opaque object
 * from another file) is not seen by text; scan 3 catches the direct shape.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dir, "..", "..", "..");

/** The encoders that put a copy of the switch into a file. */
const ENCODERS = /\b(encodeSidecar|encodeOwnerMarker|writeOwner|writeSpec|writeAutoAccept)\(/;

/** Scan 1: the files that call one, and the copy each one writes. */
const ENCODER_CALLERS: Record<string, string> = {
  "packages/daemon/src/daemon-state-file.ts": "P1 sidecar, P2 marker (the encoders themselves)",
  "packages/daemon/src/session-persister.ts": "P1 sidecar (a claim)",
  "packages/daemon/src/session-log-store.ts": "P2 marker (the laptop's hand-over)",
  "packages/cli/src/run-state.ts": "P4 word, P5 owner.json, P6 spec.json (the encoders themselves)",
  "packages/cli/src/shared-auto-accept.ts": "P4 word",
  "packages/cli/src/relay.ts": "P5 owner.json, P6 spec.json",
  "packages/cli/src/attach-run.ts": "P5 owner.json",
};

/** Scan 2: per file, the declarations that name the switch, and why. */
const SWITCH_SITES: Record<string, Record<string, string>> = {
  "packages/daemon/src/daemon-state-file.ts": {
    DaemonSidecar: "P1 type",
    sidecarOf: "P1 write: v10 only when guarded",
    encodeOwnerMarker: "P2 write: v10 only when guarded",
    diskCarry: "P2 write: the disk shape, decoupled from the wire",
    DiskCarrySchema: "P2 read",
    parseStateFile: "P1 read: guarded only in v10",
    parseOwnerMarker: "P2 read: guarded only in v10",
    rebuild: "P1 read → record",
  },
  "packages/daemon/src/session-persister.ts": {
    carryOf: "P2 write source",
    carrying: "P2 read: guarded only where the daemon can guard",
    toRecord: "P1 passthrough",
  },
  "packages/daemon/src/persisted-session.ts": {
    DaemonSessionState: "P1 type",
    DaemonSessionRecord: "P1 type",
  },
  "packages/cli/src/run-state.ts": {
    OwnerRecord: "P5 type (off-shaped)",
    RelaySpec: "P6 type (off-shaped)",
    readOwner: "P5 read",
    offShaped: "P5/P6 read: guarded beside true is refused",
    runAutoMode: "P5/P6 read → mode",
    runAutoFields: "P5/P6 write: off-shaped",
    parseAutoAccept: "P4 read",
    readSpec: "P6 read",
    statusOf: "P5 display (ps: «· auto» only for on)",
  },
  "packages/cli/src/local-runtime.ts": {
    seal: "P3 type (the controller's switch; the scan attributes it to the declaration above)",
    persistingController: "P3 passthrough",
    createLocalRuntime: "P3 seed: guarded lands off",
  },
  "packages/cli/src/session-hop.ts": {
    carryNotes: "P3 note",
  },
  "packages/cli/src/relay.ts": {
    runRelay: "P5 write from P6",
    record: "P5 write",
  },
  "packages/cli/src/attach-run.ts": {
    finish: "P5 write",
    joinRun: "P4 seed from P5",
  },
  "packages/cli/src/shared-auto-accept.ts": {},
  "packages/cli/src/control-socket.ts": {},
  "packages/protocol/src/session-log.ts": {},
  "packages/daemon/src/session-log-store.ts": {},
};

/**
 * Scan 3: the sources that name the switch next to a file write, and why each is
 * a known copy (or no copy at all).
 */
const SWITCH_WRITERS: Record<string, string> = {
  "packages/cli/src/run-state.ts": "P4 word, P5 owner.json, P6 spec.json",
  "packages/daemon/src/session-persister.ts": "P1 sidecar",
  "packages/tui/src/App.tsx": "no copy: `saveFile` exports a transcript; the switch is UI state",
};

const WRITES =
  /(?:\b(?:writeFile(?:Sync)?|appendFile(?:Sync)?|writeSync|createWriteStream|writeDurable|writeAtomic|atomicWrite\w*|renameSync)|\bBun\.write|\bfs\.(?:write|rename|appendFile)\w*)\s*\(/;

/** A source's code without its comments (rough: enough for a name search). */
function codeOf(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

const KEYWORDS = new Set(["if", "for", "while", "switch", "return", "catch", "function"]);
const DECL =
  /^(?:export\s+)?(?:async\s+)?function\s+(\w+)|^(?:export\s+)?(?:const|let)\s+(\w+)|^(?:export\s+)?(?:interface|type|class)\s+(\w+)|^ {2}(?:private\s+|readonly\s+|static\s+|async\s+|get\s+)*(\w+)\s*(?:<[^>]*>)?\(/;
const SWITCH = /\bautoAccept\b|\bguarded\b|\bcarry\??\.mode\b|\brunAuto(?:Fields|Mode)\b/;

/** The declarations of `file` whose CODE names the switch (comments and imports skipped). */
function switchSites(file: string): string[] {
  const lines = readFileSync(join(ROOT, file), "utf8").split("\n");
  let decl: string | undefined;
  let inComment = false;
  const hits = new Set<string>();
  for (const line of lines) {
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
    const name = m ? (m[1] ?? m[2] ?? m[3] ?? m[4]) : undefined;
    if (name !== undefined && !KEYWORDS.has(name)) decl = name;
    // Before the first declaration: the imports.
    if (decl !== undefined && SWITCH.test(line.replace(/\/\/.*$/, ""))) hits.add(decl);
  }
  return [...hits].sort();
}

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "test" || name.startsWith(".")) continue;
    const path = join(dir, name);
    // A dangling link (a vendored native folder) is no source.
    const stat = statSync(path, { throwIfNoEntry: false });
    if (stat === undefined) continue;
    if (stat.isDirectory()) sources(path, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

describe("R4.1 every persisted copy of the switch is a known one", () => {
  test("scan 1: the file encoders' callers are exactly the listed ones", () => {
    const callers = [join(ROOT, "packages"), join(ROOT, "apps")]
      .flatMap((dir) => sources(dir))
      .filter((path) => ENCODERS.test(readFileSync(path, "utf8")))
      .map((path) => relative(ROOT, path))
      .sort();
    expect(callers).toEqual(Object.keys(ENCODER_CALLERS).sort());
  });

  test("scan 3: a source naming the switch next to a file write is a listed one", () => {
    const writers = [join(ROOT, "packages"), join(ROOT, "apps")]
      .flatMap((dir) => sources(dir))
      .filter((path) => {
        const code = codeOf(readFileSync(path, "utf8"));
        return SWITCH.test(code) && WRITES.test(code);
      })
      .map((path) => relative(ROOT, path))
      .sort();
    expect(writers).toEqual(Object.keys(SWITCH_WRITERS).sort());
  });

  test("scan 2: in those files, only the listed declarations name the switch", () => {
    for (const [file, sites] of Object.entries(SWITCH_SITES)) {
      expect({ file, sites: switchSites(file) }).toEqual({
        file,
        sites: Object.keys(sites).sort(),
      });
    }
    // Every encoder caller is scanned.
    for (const file of Object.keys(ENCODER_CALLERS)) {
      expect(Object.keys(SWITCH_SITES)).toContain(file);
    }
  });
});
