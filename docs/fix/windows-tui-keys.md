# fix/windows-tui-keys — Ctrl+Backspace on Windows, ASCII glyphs in the legacy console

> **Status:** implementation (**APPROVED**, delegated decisions below)
> **Branch:** `fix/windows-tui-keys`
> **Size:** S · **Blast:** cross-module · **Suited:** Sonnet plan, DeepSeek exec, standard review; the orchestrator re-checks on the owner's PC after merge
> **Changelog:** `changelog.d/windows-tui-keys.fixed.md`

## Context

*— claude-sonnet-5-5, 2026-11-30*

Two defects from the W10 owner checklist
(`docs/feat/windows-terminal-tui.md`, "Owner checklist — results (2026-11-30)"):

1. Windows Terminal: **Ctrl+Backspace deletes one character**, not one word.
   Alt+Backspace and Ctrl+W work (row 6, L836).
2. Legacy console (conhost, "Windows PowerShell" window, Consolas): `⏵⏵` in the
   status bar and the prompt glyph render as **tofu boxes** (L843).

Constraints: plain Backspace, Alt+Backspace and Ctrl+W behave as today on every
terminal; macOS and Linux are unchanged; no agent can run Windows.

**Repro** (Mac, 2026-11-30,
`bun .tentacle/tmp/windows-tui-keys/repro.ts` from the main checkout root). It
sends raw bytes through Ink's parser into `resolveLineInput`:

```ts
// Run on the Mac: what each Backspace byte does today, through Ink's own parser.
const tui = "/Users/gmeghnag/tentacle/.tentacle/worktrees/windows-tui-keys/packages/tui";
const { createElement: h } = await import(`${tui}/node_modules/react/index.js`);
const { Text, useInput } = await import(`${tui}/node_modules/ink/build/index.js`);
const { render } = await import(`${tui}/node_modules/ink-testing-library/build/index.js`);
const { resolveLineInput } = await import(`${tui}/src/input-actions.ts`);
const { default: width } = await import(`${tui}/node_modules/string-width/index.js`).catch(() => ({
  default: null,
}));

const seen: string[] = [];
function Probe() {
  useInput((char: string, key: Record<string, boolean>) => {
    const on = Object.keys(key).filter((k) => key[k]);
    const action = resolveLineInput(char, key, { value: "one two", cursor: 7 });
    seen.push(`${JSON.stringify(char)} keys=${on.join(",")} -> ${JSON.stringify(action)}`);
  });
  return h(Text, null, "x");
}
const app = render(h(Probe));
await Bun.sleep(50);
const cases: [string, string][] = [
  ["7f", "\x7f"],
  ["08", "\b"],
  ["1b7f", "\x1b\x7f"],
  ["1b08", "\x1b\b"],
  ["17", "\x17"],
];
for (const [name, bytes] of cases) {
  const before = seen.length;
  app.stdin.write(bytes);
  await Bun.sleep(30);
  console.log(name, seen.length > before ? seen.at(-1) : "(nothing)");
}
app.unmount();
if (width) {
  console.log("width", ["⏵⏵", ">>", "❯ ", "> "].map((s) => `${s}=${width(s)}`).join(" "));
}
process.exit(0);
```

Output:

```
7f "" keys=delete -> {"kind":"deleteBack"}
08 "" keys=backspace -> {"kind":"deleteBack"}
1b7f "" keys=delete,meta -> {"kind":"deleteWord","dir":-1}
1b08 "" keys=backspace,meta -> {"kind":"deleteWord","dir":-1}
17 "w" keys=ctrl -> {"kind":"deleteWord","dir":-1}
width ⏵⏵=2 >>=2 ❯ =2 > =2
```

Glyph literals today: `⏵⏵` at `components/StatusBar.tsx:123`; `❯` at
`input-view.ts:300`, `components/CommandPalette.tsx:34`,
`components/SessionPicker.tsx:43`, `components/PermissionPrompt.tsx:97`,
`schedule-view.ts:126`, `tree-panel.ts:203`, `sessions-panel.ts:193` (all under
`packages/tui/src/`; no other package's `src` contains either glyph).

## Implementation

*— claude-sonnet-5-5, 2026-11-30* — **APPROVED**

### Load-bearing assumption

**On Windows, plain Backspace reaches Ink as `0x7f` and Ctrl+Backspace as a bare
`0x08`.** Strength of the evidence, stated honestly:

| Claim | Evidence | Level |
|---|---|---|
| Plain Backspace is `0x7f` in VT input | Microsoft, [Console Virtual Terminal Sequences](https://learn.microsoft.com/en-us/windows/console/console-virtual-terminal-sequences), Input Sequences › Numpad & Function Keys: `Backspace \| 0x7f (DEL)` (read 2026-11-30) | documented |
| Both bytes reach a Bun process through ConPTY, distinct and unchanged | S0 probe `A3 backspace-7f`, `A3 ctrl-h-08`, `A3 alt-backspace` PASS (`docs/feat/windows-terminal-tui.md` L817) | recorded; **bytes sent over ssh, not physical keys** |
| Ctrl+Backspace is `0x08` | Owner row 6: it deletes one char (L836). Only a bare `0x7f` or `0x08` does that (`input-actions.ts:136-137`), and `0x7f` is plain Backspace's | **inferred**. The cited Microsoft page does not mention Ctrl+Backspace; the Windows Terminal source could not be fetched (permission denied) |

If Ctrl+Backspace is in fact `0x7f`, the fix does nothing (no regression). The
harmful case is plain Backspace arriving as `0x08`: it would delete a word. The
documented table and the probe argue against it; **post-merge check step 1 tests
exactly that, and a failure means revert.**

### Preconditions

- Ink 5.0.1 maps `\b` / `ESC \b` to `backspace` (meta on `ESC`) and `\x7f` /
  `ESC \x7f` to `delete` (`ink/build/parse-keypress.js:158-169`;
  `ink/build/hooks/use-input.js` copies them to `key.backspace` / `key.delete`).
  So `key.backspace` means "the `0x08` byte" and never matches `0x7f`.
- All word/char delete routing is in `resolveLineInput`
  (`input-actions.ts:127-138`). It has two production callers: the main input
  (`keys/line-layer.ts:84`) and the permission reply field
  (`permission-reply.ts:196`).
- The main input's snapshot is built at `App.tsx:2548`. The reply field's
  context is built at `keys/layer-dialog.ts:55-63` from the `KeySnapshot`
  (`keys/snapshot.ts:80`), itself built at `App.tsx:2468`.
- A line effect for word delete already exists (`keys/line-layer.ts`, case
  `deleteWord` → `fieldDeleteWord`). No editor change.
- Both glyph pairs have the same cell width (repro: 2 = 2), and the status line
  gets the hint string as input (`StatusBar.tsx:143`), so layout does not move.
- `INPUT_PREFIX_WIDTH = 2` (`input-view.ts:33`) stays right.
- `WT_SESSION` was empty in the ssh probe session (A0 line of
  `.tentacle/tmp/windows-terminal-tui/out-A-win.txt`). That Windows Terminal
  sets it is the backlog item's premise; **not verified here** (post-merge 4).
- The mockup kit hashes none of the files edited here
  (`scripts/mockup-kit/sources.ts:67-84`) and runs `inputRender` on the
  generating host (Unicode on macOS/Linux).
- No §7 invariant is touched: no protocol, persistence, broker or terminal-write
  change.

### Design

**A. Ctrl+Backspace.** Add a required `readonly platform: string` to
`InputContext`. In `resolveLineInput`, extend the first word-delete branch:

```ts
const ctrlBackspace = ctx.platform === "win32" && key.backspace;
if (ctrlBackspace || (key.meta && (key.backspace || key.delete))) {
  return { kind: "deleteWord", dir: -1 };
}
```

Rewrite the comment above it to say that on win32 a bare `0x08` is
Ctrl+Backspace (VT input sends `0x7f` for Backspace), and elsewhere it deletes
one char. The pure module never reads `process.platform`.

Thread the value, required at every step so `tsc` finds a missed one:
`LineSnapshot.platform` → `resolveLineInput`; `KeySnapshot.platform` (a render
value; add its row to the table in the `snapshot.ts` header) →
`DialogContext.platform` → `resolveLineInput`. In `App`, add the test-only prop
`hostPlatform?: string` to `AppProps` (next to `voiceHost`,
`app-types.ts:751`), compute `const platform = hostPlatform ?? process.platform`
once, and pass it to both snapshot literals. Do not reuse `voiceHost`.

**B. Glyphs.** New pure module `packages/tui/src/glyphs.ts`, the only place
either glyph is written:

```ts
export interface GlyphSet { readonly autoAccept: string; readonly pointer: string }
export const UNICODE_GLYPHS: GlyphSet = { autoAccept: "⏵⏵", pointer: "❯" };
export const ASCII_GLYPHS: GlyphSet = { autoAccept: ">>", pointer: ">" };
export interface GlyphHost {
  readonly platform: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}
/** ASCII on win32 outside Windows Terminal; Unicode everywhere else. */
export function glyphSet(host: GlyphHost): GlyphSet {
  return host.platform === "win32" && !host.env.WT_SESSION ? ASCII_GLYPHS : UNICODE_GLYPHS;
}
let override: GlyphHost | null = null;
/** TEST ONLY: pretend to be another host; `null` restores the process's. */
export function setGlyphHost(host: GlyphHost | null): void { override = host; }
export function glyphs(): GlyphSet {
  return glyphSet(override ?? { platform: process.platform, env: process.env });
}
```

Every site listed in Context calls `glyphs()` **inside** its render/view
function (never a module-level constant): `` `${glyphs().pointer} ` `` for the
`"❯ "` markers, `` ` ${glyphs().autoAccept} auto-accept on ` `` (and `off`) in
`StatusBar`. Reading the process in `glyphs()` covers both Ink mounts
(`run.tsx`, `session-picker-run.tsx`) with no wiring.

#### Orchestrator decisions

Delegated by the owner; each is the recommended option, none weakens a §7 trust
rule.

1. **Rule:** on `win32`, bare `0x08` → delete word left. Gate on platform only,
   not `WT_SESSION`: the byte meaning belongs to the Windows console input, and
   the legacy console wants word delete too.
2. **Ctrl+H on Windows** sends the same byte, so it now deletes a word there.
   Accepted: the two cannot be told apart.
3. **A client that sends `^H` for plain Backspace**, ssh-ing into a Windows host,
   would delete a word per press. Accepted, no setting added.
4. **Empty input with attachment chips:** Ctrl+Backspace on win32 no longer
   removes the last chip (same as Alt+Backspace and Ctrl+W); plain Backspace
   still does.
5. **Permission reply field** gets the same rule: one editing behaviour.
6. **Glyph scope:** the two reported glyphs, at every `❯` site (one class, one
   source). `›` (`message-row.ts:23`) stays: it is a Windows-1252 character, and
   the "prompt glyph" is the input box's `❯`.
7. **Detection:** `win32 && !WT_SESSION` → ASCII. Other Windows hosts without the
   variable (VS Code terminal, ssh, possibly a default-terminal hand-off) get
   ASCII too: cosmetic and always legible.
8. **Changelog:** `fixed`.

### Files

In order, all under `packages/tui/` unless said:

1. `src/input-actions.ts` — `InputContext.platform`, the rule, the comments.
2. `src/keys/line-layer.ts` — `LineSnapshot.platform`, pass it on.
3. `src/permission-reply.ts` — `DialogContext.platform`, pass it on.
4. `src/keys/snapshot.ts`, `src/keys/layer-dialog.ts` — field and hand-over.
5. `src/app-types.ts`, `src/App.tsx` — `hostPlatform`, both literals. Keep the
   one-`useInput` structure (`test/app-line-keys-structure.test.ts`).
6. `src/glyphs.ts` (new); `src/components/{StatusBar,CommandPalette,SessionPicker,PermissionPrompt}.tsx`,
   `src/{input-view,schedule-view,tree-panel,sessions-panel}.ts`.
7. Tests: new `test/win-keys.test.tsx`, `test/glyphs.test.tsx`. Add
   `platform: "darwin"` to the existing context builders
   (`input-actions.test.ts:25`, `keys-line-layer.test.ts:33`,
   `permission-reply.test.ts:54`, `permission-question.test.ts:50`,
   `key-snapshot.ts`, `artifacts-panel.test.ts`, `panels-registry.test.ts`,
   `keys-layers.test.ts`, and whatever else `bun run typecheck` names). Existing
   expectations do not change.
8. `changelog.d/windows-tui-keys.fixed.md`: `- **Windows terminal fixes.**
   Ctrl+Backspace deletes the previous word, and the legacy console shows ASCII
   markers instead of empty boxes.`

### Failure modes

- **Not win32** (macOS, Linux, WSL even inside Windows Terminal): `0x08` still
  deletes one char; glyphs unchanged. Pinned per platform.
- **Plain Backspace is `0x08` on some Windows input path:** deletes a word. See
  the assumption; post-merge step 1, revert on failure.
- **Ctrl+Backspace is not `0x08`:** today's behaviour; post-merge step 2 fails
  and the capture decides the follow-up.
- **Key repeat delivering several `0x08` in one chunk:** Ink parses a chunk as
  one key, so it is not `backspace`; the rule changes nothing there.
- **Empty input / cursor at 0:** `deleteWord` is already a pure editor op; the
  chip case is decision 4.
- **`WT_SESSION=""`:** treated as unset (ASCII).
- **A glyph frozen at import time:** the override tests fail.
- **A new `❯` literal later:** the source scan fails.
- Protocol skew, disconnect, races: not applicable (local, synchronous).

### Tests

Red first (§9). Stub `glyphs.ts` so `glyphSet` always returns
`UNICODE_GLYPHS`; failures must be assertions, not import errors. Pass `"win32"`
as **data**; no `process.platform` conditional or skip in any test
(`scripts/test/posix-only.test.ts`).

`test/win-keys.test.tsx`:

- **Byte table** through the real Ink parser (a `useInput` probe, as in Repro),
  bytes taken from S0's A3 inputs plus `ESC 08` and `0x17`:

  | bytes | `win32` | `darwin` | `linux` |
  |---|---|---|---|
  | `7f` | deleteBack | deleteBack | deleteBack |
  | `08` | **deleteWord -1** | deleteBack | deleteBack |
  | `1b 7f` | deleteWord -1 | deleteWord -1 | deleteWord -1 |
  | `1b 08` | deleteWord -1 | deleteWord -1 | deleteWord -1 |
  | `17` | deleteWord -1 | deleteWord -1 | deleteWord -1 |

- **App wiring, main input** (pattern of `app.test.tsx`; poll the frame, no fixed
  sleep as sync): `hostPlatform="win32"`, type `one two`, send `\x7f` → `one tw`;
  send `\b` → `one`, with `tw` gone. With `"darwin"`, `\b` removes one char.
- **App wiring, reply field:** the same `\b` assertion in an open permission
  reply (copy the setup of `test/permission-reply-app.test.tsx`), so a literal
  `process.platform` in the `routeKey` snapshot is caught.

`test/glyphs.test.tsx` (reset with `setGlyphHost(null)` in `afterEach`):

- **Selection table:** win32 without `WT_SESSION` → ASCII; with `""` → ASCII;
  with a value → Unicode; darwin and linux without it → Unicode.
- **Consumers** under a win32 host: `StatusBar` shows `>> auto-accept off` (and
  `on`) and no `⏵`; `inputRender`'s first prefix is `"> "`. Under darwin: `⏵⏵`
  and `"❯ "`.
- **Class guard:** scan `packages/tui/src/**/*.{ts,tsx}` except `glyphs.ts`,
  strip block and `//` comments, expect no `❯` or `⏵`.

Mutations to confirm: drop the `platform === "win32"` condition (darwin/linux
rows fail); condition on `key.delete` instead (the `7f` row fails); pass
`process.platform` in either `App.tsx` literal (that App case fails).

Iterate on the two new files and the touched test files; `bun run check` before
done.

### Post-merge check (orchestrator, owner's PC)

1. Windows Terminal, `one two three`: **Backspace deletes one char.** If it
   deletes a word, revert.
2. Ctrl+Backspace deletes one word; Alt+Backspace and Ctrl+W still do. If step 2
   fails, capture both keys with `stdin-hex.ts` (procedure "A2" in the W10 doc).
3. Same two keys in the legacy console window.
4. Windows Terminal shows `⏵⏵` and `❯`; the legacy console shows `>>` and `>`.
5. Legacy console, run a turn: note any other tofu (see below).

### Notes / debt

Other non-ASCII glyphs (spinner braille in `components/Thinking.tsx:12`, `⎿` in
`render-lines.ts:126`, `▸`/`▾` markers) were not reported and their conhost
rendering is **unverified**. If step 5 finds tofu, add them to `GlyphSet`.

## Execution

*— <model-id>, <YYYY-MM-DD>*

## Review

*— <model-id>, <YYYY-MM-DD>*
