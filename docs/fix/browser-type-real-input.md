# fix/browser-type-real-input — browser_type types like a user (trusted input)

> **Status:** implementation (plan approved, gated on Step 0 — the load-bearing repro is NOT yet run)
> **Branch:** `fix/browser-type-real-input`
> **Type:** fix · **Size:** M · **Blast:** cross-module · **Suited:** DeepSeek executes + fresh-context Review
> **Changelog:** `changelog.d/browser-type-real-input.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-13*

**Problem.** In the browser A/B bench of 2026-12-13 (`.tentacle/tmp/browser-bench/REPORT-AB-1312.md`,
gitignored), every run on trenitalia.com types «Roma Termini» into «Inserisci stazione di partenza»,
gets `typed into … no navigation, new tab or dialog followed` (`packages/tools/src/browser.ts:1017`),
then reads the page up to 329 times and never sees the station suggestions — with both local models.
The model is not at fault: the field never opens its autocomplete.

**Suspected cause (code, not yet proven live).** `apps/browser-extension/src/page.js:888-917` `type()`:
focuses, assigns `el.value = msg.text` in one go (`:899`; `textContent` for contentEditable `:896`),
then dispatches synthetic `input`/`change` (`:904-905`, `isTrusted: false`). No
keydown/keypress/beforeinput/keyup ever fires, and submit is `form.requestSubmit()` or a synthetic
Enter keydown (`:906-912`). Autocomplete widgets that listen to key events, or that ignore untrusted
events, never react. `click()` is the same kind (`el.click()`, `:884`): the extension has **no
trusted-input seam today** — no `browser_key`, no coordinate click through the debugger. The only
`chrome.debugger` use is `attach()` (`ops.js:527-538`: attach + `Network.enable`), on demand for
bodies/WS/background screenshots, detached after 10 idle minutes (`DEBUGGER_IDLE_MS`, `ops.js:7`).

**Constraints.** Isolated bench only (Chrome for Testing with its own user-data-dir; the owner's Chrome
and daemon are never touched). Do not depend on the stopped `browser-keys-fields-find` branch (same
files). Keep password masking, contentEditable, shadow DOM. The daemon's permission/ask flow for
`browser_type` is untouched (`packages/tools/src/browser.ts` decides before it calls the extension).

**Repro (Step 0 — to be run by the executor before any edit).** The planner's sandbox refused to launch
the bench Chrome (twice: direct and via script), so the load-bearing assumption below is **unproven**.
The script, `.tentacle/tmp/browser-type-real-input/repro.ts`, drives the bench Chrome for Testing over raw
CDP (launch: the bench `chrome.sh` binary + `--user-data-dir=<bench chromium-udd>
--remote-debugging-port=9333`, nothing else). It opens trenitalia.com/it.html, accepts the cookie
banner, finds the input whose placeholder matches /stazione di partenza/i, types «Roma Termini» by
ONE variant, waits 3 s and dumps `{ value, aria-expanded, visible [role=option]/listbox items,
visible leaf nodes containing "Roma Termini" other than the input }`:

- `old` — page.js's exact body, in an ISOLATED world (`Page.createIsolatedWorld`, as the content script runs);
- `insertText` — focus + select, then CDP `Input.insertText`;
- `keys` — focus + select, then per-char CDP `Input.dispatchKeyEvent` keyDown(text)/keyUp;
- `exec` — isolated world: focus + `document.execCommand("insertText")` (data point only).

```ts
// core of repro.ts (full file in .tentacle/tmp/browser-type-real-input/)
const FIND = `[...document.querySelectorAll('input')].find(i => /stazione di partenza/i.test(i.placeholder || i.getAttribute('aria-label') || ''))`;
if (variant === "old") await evalIso(`(() => { const el = ${FIND}; el.focus?.(); el.value = "Roma Termini";
  el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  el.dispatchEvent(new Event("change", { bubbles: true })); })()`);
else if (variant === "exec") await evalIso(`(() => { const el = ${FIND}; el.focus(); el.select?.();
  document.execCommand("insertText", false, "Roma Termini"); })()`);
else {
  await evalMain(`(() => { const el = ${FIND}; el.focus(); el.select?.(); })()`);
  if (variant === "insertText") await cdp("Input.insertText", { text: "Roma Termini" });
  else for (const ch of "Roma Termini") {
    await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: ch, text: ch, unmodifiedText: ch });
    await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: ch });
  }
}
await sleep(3000); // then dump value / aria-expanded / visible options / "Roma Termini" nodes
```

**Step 0 gate:** `old` must show NO suggestion (red), and `insertText` or `keys` must show station
options (e.g. «Roma Termini» as a visible option). Paste all four outputs here with the date. If
neither `insertText` nor `keys` opens the list, **STOP and report**: the cause is elsewhere (the
read/outline side), a different fix.

## Implementation

*— claude-opus-5-5, 2026-12-13*

**APPROVED** (owner delegated the details, 2026-12-13) — **gated on Step 0** above. No choice below
weakens an AGENTS §7 trust rule (it is extension-local; nothing new is auto-approved).

### Load-bearing assumption

On trenitalia.com the station autocomplete opens for trusted input delivered by
`chrome.debugger` (`Input.insertText` and/or `Input.dispatchKeyEvent`) into the focused field, and does
NOT open for today's `type()` (`page.js:888-917`). Proven only by Step 0; unproven at plan time.

### Preconditions

- The extension already holds the `debugger` permission (`apps/browser-extension/manifest.json`
  `permissions`), and `ops.js` owns attach/detach bookkeeping: `attached` map (`ops.js:77`),
  `attach()` (`:527-538`, also enables Network), `detach()` (`:540-548`), idle timer (`touch`, `:517-525`).
- `onDebuggerDetach` (`ops.js:577-597`) treats `canceled_by_user` as a revocation for tracing (U1,
  `docs/feat/browser-inspect.md:1165`): it must also stop typing from re-attaching silently.
- Attaching shows Chrome's **browser-wide** «started debugging this browser» infobar, which an
  extension cannot hide (`docs/feat/browser-inspect.md:1165,1180`); Q4 keeps attach time minimal (`:1197`).
- `type` and `click` share `act()` (`ops.js:269-311`, dispatched at `:707-709`): the outcome watcher is
  armed BEFORE the page message and the reply raced with `ACT_REPLY_MS`. The trusted path must run
  inside this same watcher window so navigation/new-tab/dialog outcomes still count.
- The page side resolves the element (ref or x,y, `page.js:658-690`), re-checks it with `changed()`
  (`:868-874`) and masks passwords in the reply (`isPassword`, `:589-591`; `:913-916`). The daemon prints
  `typed into <label> … : <typed>` (`packages/tools/src/browser.ts:1146-1157`) and never echoes raw text itself.
- Content script is top-frame only (`manifest.json` `all_frames: false`); shadow DOM elements are
  reachable via `resolve()`. Same-origin iframes are not handled today and stay out of scope.
- Tests: fake `chrome.debugger` in `apps/browser-extension/test/ops.test.ts:70-80` records
  `attach`/`detach`/`cmd <tab> <method>`; page tests drive `type` at `page.test.ts:212`.

### Design

`browser_type` (non-probe) becomes three steps inside `act()`'s watcher window:

1. **focus** — page message `{ kind: "type", phase: "focus" }`: resolve + `changed()` check as today,
   then `el.focus()`, select the whole current content (`el.select()` for inputs/textarea;
   a Range over the node for contentEditable) so inserted text REPLACES it. Reply
   `{ facts, focused }` where `focused` = the deep active element (walking `shadowRoot.activeElement`)
   is `el`. Not focusable / not text-taking → the existing errors.
2. **insert (trusted)** — in `ops.js`, `withInputDebugger(tab, fn)`: if the tab is already attached,
   reuse it (`touch`); else attach WITHOUT `Network.enable` and **detach right after** the type (unless
   tracing started meanwhile), so the infobar shows only for the duration of the type. Commands:
   `Input.insertText { text }` (one trusted beforeinput/input, IME-like, works for any script/emoji),
   bracketed by one `Input.dispatchKeyEvent` keyDown/keyUp pair of the LAST character so key-listening
   autocompletes fire (`keys` variant decides whether per-char keys are needed — see decision 2).
   Empty `text` → `Input.dispatchKeyEvent` Delete on the selection (clears). `submit` → a real Enter:
   `rawKeyDown`/`char`/`keyUp` with `key:"Enter"`, `code:"Enter"`, `windowsVirtualKeyCode:13`, `text:"\r"`.
3. **check** — page message `{ kind: "type", phase: "check" }`: reports `facts` and the masked `typed`
   (unchanged masking), plus `landed` = the field's current value/text equals `text`.

**Fallback** (the old value-set path, `phase: "value"` = today's body verbatim) when: the debugger
cannot attach (another debugger/DevTools attached, policy, API missing), the user cancelled the
infobar on this tab (`declined` set, filled by `onDebuggerDetach` on `canceled_by_user`, cleared when
the tab is released), or `focused` is false. The result carries `via: "keys" | "value"` (+ `why` for
`value`), and the daemon's text says it: `typed into X … (as keystrokes)` or `(value set directly —
the page may not react: <why>)`.

All branching (which path, which CDP commands, the Enter/Delete event objects, the fallback reason)
lives in a pure, chrome-free module `apps/browser-extension/src/typing.js` (AGENTS §7 "logic in pure
modules"); `ops.js` only executes the plan.

#### Orchestrator decisions

1. **Trusted path = `chrome.debugger` (CDP), not in-page tricks.** Rec (chosen): CDP — the only way to
   get `isTrusted` key + input events like a user. Rejected: native-setter + synthetic KeyboardEvents
   (still untrusted); `execCommand("insertText")` as primary (no key events; measured in Step 0 only
   as a data point).
2. **insertText vs per-char keys.** Rec (chosen): `Input.insertText` + one keyDown/keyUp pair; if Step 0
   shows `insertText` alone does NOT open the list but `keys` does, switch to per-char
   `dispatchKeyEvent` (keyDown with `text` + keyUp, no delay) and record the drift in Execution.
3. **Infobar policy.** Rec (chosen): attach for the type and detach right after unless the tab was
   already attached or is traced — extends Q4's on-demand use to typing with the shortest exposure.
   A user's Cancel on the infobar is honoured (fallback, said in the result), never re-attached silently.
4. **Version:** `manifest.json` `0.5.0` → `0.5.1`; `apps/browser-extension/package.json` `0.14.0` → `0.14.1`.

### Files

1. `apps/browser-extension/src/typing.js` (new, pure): `typePlan({ text, submit, attachable, declined, focused })`
   → `{ via, why?, commands: [{ method, params }] }`; `ENTER_EVENTS`, `DELETE_EVENTS`.
2. `apps/browser-extension/src/page.js`: `type()` gains `phase` `focus` / `check` / `value` (value = today's body).
3. `apps/browser-extension/src/ops.js`: `act()` takes a perform step; `typeTrusted(op)`;
   `attach(tab, { network })`; `declined` set fed by `onDebuggerDetach`; detach-after-type.
4. `packages/tools/src/browser.ts` (~`:1146-1157`): print `via` (and `why`); unknown/absent `via` →
   today's text (an older extension).
5. `apps/browser-extension/manifest.json`, `apps/browser-extension/package.json`: version bump.
6. `changelog.d/browser-type-real-input.fixed.md`: `- **browser_type types like a user.** …autocomplete fields (e.g. station search) now open their suggestions; reload the extension.`

### Failure modes

- **Debugger attach fails / DevTools open** → fallback `value`, `why` said; nothing left attached.
- **User cancels the infobar mid-type** → `onDebuggerDetach canceled_by_user`: the remaining commands
  fail. A partial insert may already be in the field, so NO fallback retype: reply `via:"keys"`,
  `landed:false`, «interrupted (debugger cancelled)»; the next type on that tab uses `value`.
- **Focus lands elsewhere** (overlay steals it, element not focusable) → no CDP command is sent (text
  would go to the wrong element); fallback `value`.
- **Page navigates / tab closes during type** → `act()`'s watcher already reports it; CDP errors are
  caught, the detach runs in `finally`.
- **Element changed between probe and act** → `changed()` refusal at the focus phase, nothing typed (as today).
- **Empty text** → clears via Delete; `landed` checks `""`.
- **Password** → text goes only to `Input.insertText`; never in logs/events (`onDebuggerEvent` forwards
  only traced tabs' Network events, `ops.js:571-575`); reply masked as today.
- **Hub's 30 s per-op timeout** → attach + insert + detach is sub-second; stays inside `ACT_REPLY_MS`
  budget accounting of `act()`.
- **Older daemon / newer extension** → `via` is an extra field the daemon ignores; older extension →
  daemon prints today's text.

### Tests

Red first (each shown failing on current `main`):

- `apps/browser-extension/test/typing.test.ts` (new): plan for attachable+focused → `Input.insertText`
  with the exact text + key pair; `submit` → Enter rawKeyDown/char/keyUp; empty text → Delete;
  `declined` / not attachable / not focused → `via:"value"` with the reason; never a CDP command when not focused.
- `ops.test.ts`: a `type` act sends `cmd <tab> Input.insertText` (red today: only `msg`); attach then
  detach when the tab was not attached, no detach when traced; attach throws → page `phase:"value"`,
  `via:"value"`; after `canceled_by_user` no `attach` on the next type; submit sends the Enter events.
- `page.test.ts`: `phase:"focus"` selects existing content and reports `focused` (incl. an element in a
  shadow root); `phase:"check"` masks a password; `phase:"value"` = today's behaviour.
- `packages/tools` browser test: the `via` wording, and today's text when `via` is absent.
- Non-vacuity: mutate `typePlan` to always return `value` → the ops test must fail.
- **Live (recorded in Execution):** Step 0 repro before; after, the branch's extension loaded into the
  bench Chrome (`chrome.sh` with an ext dir built from the branch) + bench daemon: `browser_type` «Roma
  Termini» on trenitalia → `browser_read` shows the station options. Live use on the owner's Chrome
  stays pending after merge (needs an extension reload by the owner).

## Execution

*— pending*

## Review

*— pending*
