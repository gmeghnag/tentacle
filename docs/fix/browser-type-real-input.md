# fix/browser-type-real-input — browser_type types like a user (trusted input)

> **Status:** implementation (plan APPROVED; Step 0 run by the orchestrator 2026-12-13 — hypothesis holds; plan revised to per-char keys + a target refusal)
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

**Repro (Step 0 — run by the orchestrator, 2026-12-13 20:50).** Bench Chrome for Testing 156 with its
own user-data-dir, CDP on 127.0.0.1:9333 (the owner's Chrome and daemon untouched). Script
`.tentacle/tmp/browser-type-real-input/repro.ts` (gitignored; core below). It opens
trenitalia.com/it.html, accepts the cookie banner, finds the departure-station input, types «Roma
Termini» by ONE variant, waits 3 s and dumps `{ value, aria-expanded, visible [role=option]/listbox
items, visible leaf nodes containing "Roma Termini" other than the input }`:

- `old` — page.js's exact body, in an ISOLATED world (`Page.createIsolatedWorld`, as the content script runs);
- `insertText` — focus + select, then CDP `Input.insertText`;
- `keys` — focus + select, then per-char CDP `Input.dispatchKeyEvent` keyDown(text)/keyUp;
- `exec` — isolated world: focus + `document.execCommand("insertText")` (data point only).

```ts
// core of repro.ts — v2: only the VISIBLE, writable match (see Finding 1)
const FIND = `[...document.querySelectorAll('input')].find(i =>
  /stazione di partenza/i.test(i.placeholder || i.getAttribute('aria-label') || '')
  && !i.readOnly && i.getBoundingClientRect().width > 0)`;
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

**Finding 1 — a second bug (repro v1, `repro-v1.ts`, took the FIRST placeholder match).** The page has
FOUR inputs matching «stazione di partenza/arrivo»: hidden template inputs `#partenzaTab` /
`#arrivoTab` (`readonly`, `tabindex=-1`, `type="@@typeInput"`, 0×0) and the real visible `#partenza` /
`#arrivo` (`role=combobox`, `autocomplete=off`). On the hidden readonly one, `old` WROTE «Roma Termini»
into a readonly, invisible input and would have reported success; every trusted variant correctly left
it empty. Today's `type()` (`page.js:888-917`) checks neither `readOnly`/`disabled` nor visibility (no
`readOnly` test anywhere in `apps/browser-extension/src/`) → `browser_type` must REFUSE such a target.

**Finding 2 — the load-bearing result (repro v2, visible `#partenza`), options 3 s after typing:**

| variant | suggestion options | verdict |
|---|---|---|
| `old` (today's `type()`) | `[]` | red — no suggestions |
| `exec` (`execCommand`) | `[]` | no |
| `insertText` | `["-"]` | list opens, never filled |
| `keys` (per-char `dispatchKeyEvent`) | `["Roma Termini"]` | ✅ |

⇒ The hypothesis holds: trusted per-char keys open AND fill the autocomplete; `Input.insertText` alone
is not sufficient; today's path is red. The fix's primary path is `keys`.

## Implementation

*— claude-opus-5-5, 2026-12-13*

**APPROVED** (owner delegated the details, 2026-12-13; revised after Step 0 the same day). No choice
below weakens an AGENTS §7 trust rule: it is extension-local, nothing new is auto-approved, and the new
refusal only removes a silent wrong success.

### Load-bearing assumption

On trenitalia.com the station autocomplete opens and fills for trusted per-char keys delivered by
`chrome.debugger` (`Input.dispatchKeyEvent` keyDown(text)/keyUp) into the focused field, and does NOT
for today's `type()` (`page.js:888-917`). **PROVEN** by Step 0 (Context, Finding 2): `keys` →
`["Roma Termini"]`, `old` → `[]`, `insertText` → `["-"]`.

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
   per CODE POINT of `text` (surrogate pairs/emoji stay whole), `Input.dispatchKeyEvent`
   `{ type:"keyDown", key:ch, text:ch, unmodifiedText:ch }` then `{ type:"keyUp", key:ch }` — the exact
   shape Step 0 proved. A `\n` in a textarea → the Enter events below. Long text: up to
   `KEYS_MAX = 256` code points go as keys; a longer text sends its head with ONE `Input.insertText`
   and its last `KEYS_TAIL = 16` code points as keys (key-listening widgets still fire; a 64 KB `text`,
   `packages/tools/src/browser.ts:1109`, stays bounded; facts say `bulk: true`).
   Empty `text` → `Input.dispatchKeyEvent` Delete on the selection (clears). `submit` → a real Enter:
   `rawKeyDown`/`char`/`keyUp` with `key:"Enter"`, `code:"Enter"`, `windowsVirtualKeyCode:13`, `text:"\r"`.
3. **check** — page message `{ kind: "type", phase: "check" }`: reports `facts` and the masked `typed`
   (unchanged masking), plus `landed` = the field's current value/text equals `text` (a widget that
   reformats, e.g. a masked date, gives `landed:false` — reported, never retried).

**Target refusal (Finding 1).** In `page.js` `type()`, right after `resolve()` and BEFORE the `probe`
return (`:893`) — so the daemon's probe (`browser.ts:929`) fails and no ask is raised — a helper
`typeRefusal(el)` refuses: `el.disabled` → «that field is disabled: nothing typed»; `el.readOnly` on a
non-contentEditable → «that field is read-only: nothing typed»; no layout box (`getClientRects().length
=== 0` or a 0×0 `getBoundingClientRect()`) → «that field is not visible (0×0, likely a hidden
template): nothing typed — read the tab again and pick the visible one». It guards BOTH paths (the old
value path is the one that wrote into the hidden readonly input).

**Timing.** `act()` races only the page reply against `ACT_REPLY_MS = 3000` (`ops.js:14`, `:280-284`).
For `type` the raced promise becomes the whole perform (focus → keys → check), budget
`ACT_REPLY_MS + 10 ms × key pairs` (≤ 272 pairs → < 6 s, inside the hub's 30 s op timeout). A dialog
opened by a keydown blocks the page: the watcher sees it and `act()` returns that outcome as today;
the perform's pending CDP calls are abandoned and its `finally` still detaches.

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
2. **insertText vs per-char keys.** Decided by Step 0: per-char `dispatchKeyEvent` (keyDown with `text`
   + keyUp, no delay) is primary — `insertText` opened the list but never filled it. Rec (chosen):
   `insertText` only for the head of a text longer than `KEYS_MAX`; the tail always as keys.
3. **Infobar policy.** Rec (chosen): attach for the type and detach right after unless the tab was
   already attached or is traced — extends Q4's on-demand use to typing with the shortest exposure.
   A user's Cancel on the infobar is honoured (fallback, said in the result), never re-attached silently.
4. **Target refusal.** Rec (chosen): refuse a readonly/disabled/invisible target at the probe, for both
   paths, with an error telling the model to read again. Rejected: silently retargeting another
   matching element (the ref/x,y is what the ask showed the user; switching it bypasses that).
5. **Version:** `manifest.json` `0.5.0` → `0.5.1`; `apps/browser-extension/package.json` `0.14.0` → `0.14.1`.

### Files

1. `apps/browser-extension/src/typing.js` (new, pure): `typePlan({ text, submit, attachable, declined, focused })`
   → `{ via, why?, bulk?, commands: [{ method, params }] }`; `keyEvents(ch)`, `ENTER_EVENTS`,
   `DELETE_EVENTS`, `KEYS_MAX`, `KEYS_TAIL`.
2. `apps/browser-extension/src/page.js`: `type()` gains `typeRefusal(el)` before the probe return and
   `phase` `focus` / `check` / `value` (value = today's body).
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
- **Hidden / readonly / disabled target** (trenitalia's `#partenzaTab`) → refused at the probe, nothing
  typed, no ask raised (today: a silent wrong success).
- **Non-BMP / accented text** → one key pair per code point; `landed:false` if a widget dropped any.
- **Very long text** → head by `insertText`, tail by keys; bounded time; `bulk:true` in facts.
- **Password** → text goes only to `Input.dispatchKeyEvent`/`insertText`; never in logs/events (`onDebuggerEvent` forwards
  only traced tabs' Network events, `ops.js:571-575`); reply masked as today.
- **Hub's 30 s per-op timeout** → attach + insert + detach is sub-second; stays inside `ACT_REPLY_MS`
  budget accounting of `act()`.
- **Older daemon / newer extension** → `via` is an extra field the daemon ignores; older extension →
  daemon prints today's text.

### Tests

Red first (each shown failing on current `main`):

- `apps/browser-extension/test/typing.test.ts` (new): attachable+focused «Roma Termini» → exactly 12
  keyDown(text)/keyUp pairs in order and NO `Input.insertText`; an emoji = one pair; text over
  `KEYS_MAX` → one `insertText` head + `KEYS_TAIL` pairs, `bulk:true`; `submit` → Enter rawKeyDown/char/keyUp; empty text → Delete;
  `declined` / not attachable / not focused → `via:"value"` with the reason; never a CDP command when not focused.
- `ops.test.ts`: a `type` act sends `cmd <tab> Input.dispatchKeyEvent` per char (red today: only `msg`); attach then
  detach when the tab was not attached, no detach when traced; attach throws → page `phase:"value"`,
  `via:"value"`; after `canceled_by_user` no `attach` on the next type; submit sends the Enter events.
- `page.test.ts`: readonly, disabled and 0×0 inputs → the refusal error on the PROBE and on the act,
  value untouched (red today: the value is written); a visible writable twin is accepted.
  `phase:"focus"` selects existing content and reports `focused` (incl. an element in a
  shadow root); `phase:"check"` masks a password; `phase:"value"` = today's behaviour.
- `packages/tools` browser test: the `via` wording, and today's text when `via` is absent.
- Non-vacuity: mutate `typePlan` to always return `value` → the ops test must fail; drop the
  `readOnly` check in `typeRefusal` → the page refusal test must fail.
- **Live (recorded in Execution):** Step 0 repro before; after, the branch's extension loaded into the
  bench Chrome (`chrome.sh` with an ext dir built from the branch) + bench daemon: `browser_type` «Roma
  Termini» on trenitalia → `browser_read` shows the station options. The orchestrator re-runs
  `repro.ts` (v2) against the branch build (the executor need not launch Chrome); typing into the
  hidden `#partenzaTab` ref must return the refusal. Live use on the owner's Chrome
  stays pending after merge (needs an extension reload by the owner).

## Execution

*— pending*

## Review

*— pending*
