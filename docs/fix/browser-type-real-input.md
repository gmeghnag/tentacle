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

*— deepseek-v4.1-flash, 2026-12-13*

**Load-bearing check, re-run first** (bench Chrome for Testing, `.tentacle/tmp/browser-type-real-input/repro.ts`,
raw CDP, on `main`'s code): `old` → `{"value":"Roma Termini","expanded":null,"options":[],"romaNodes":[]}`;
`keys` → `{"value":"Roma Termini","expanded":null,"options":["Roma Termini"],"romaNodes":[]}`.
The Step 0 hypothesis holds: the value path never opens the list, per-char keys do.

**As built**, in the plan's order.

1. `apps/browser-extension/src/typing.js` (new, pure): `typePlan({text,submit,attachable,declined,focused})`
   → `{via:"keys", bulk?, commands}` or `{via:"value", why}`; `keyEvents(ch)` (keyDown with
   `text`+`unmodifiedText`, then keyUp), `ENTER_EVENTS` (rawKeyDown/char/keyUp), `DELETE_EVENTS`
   (empty text clears the selection), `KEYS_MAX=256`, `KEYS_TAIL=16`, and `typeBudgetMs(text, base)`
   = `base + 10 ms × key pairs` (the act's reply budget for a type). `why` precedence: declined →
   not attachable → not focused.
2. `apps/browser-extension/src/page.js`: `typeRefusal` (disabled / readOnly / 0×0-or-no-rect),
   `focusForTyping` (+ `deepActive`, through open shadow roots; selects inputs, a range for
   contentEditable), `fieldText`; `type()` runs the refusal right after `resolve()` and BEFORE the
   probe return, and gains `phase` `focus` / `check` / `value`. No `phase` = `value` = today's body.
3. `apps/browser-extension/src/ops.js`: `declined` set (fed by `onDebuggerDetach canceled_by_user`,
   cleared on `release` / `takeBack`); `attach(tab, {network})` (a type attaches without
   `Network.enable`); `typeTrusted(op)` (focus → keys → check, detach in a `finally` before the
   check); `act(op, perform)` so the watcher's reply budget covers the whole perform.
4. `packages/tools/src/browser.ts`: `howTyped(r)` appended to the `typed` line — `(as keystrokes)`,
   `(as keystrokes; a long text: …)`, `(as keystrokes — interrupted …)`, or
   `(value set directly — the page may not react: <why>)`; no `via` (an older extension) → today's
   text.
5. `manifest.json` 0.5.0 → 0.5.1, `package.json` 0.14.0 → 0.14.1 (`bun install --frozen-lockfile`
   still passes, lock untouched); `changelog.d/browser-type-real-input.fixed.md`.

**Drift from the Implementation** (and why).

- `typeBudgetMs` lives in `typing.js` (the plan's own arithmetic is a pure decision) rather than a
  literal in `ops.js`; `typePlan` is built AFTER the focus probe and the attach attempt, so a tab
  that will not take keys is never attached (the plan's U1/intent, cheaper than a second plan).
- A CDP command failing mid-type replies `via:"keys"`, `landed:false`,
  `interrupted:"interrupted (debugger cancelled): part of the text may already be there"` and never
  retypes — the plan's failure mode, surfaced instead of a silent `landed:false`.
- `phase:"check"` masks a password's `typed` with the same helper as the value path (the plan named
  the mask for the password case; reusing the path's `shown()` is the same code, not a new rule).
- The `check` reply's `landed` also drops to `false` when the type was interrupted.
- The `check` phase is sent WITHOUT `expect`: after the keys a widget rewrites its own field
  (autocomplete text, a date mask), and the probe's approved-facts guard would refuse a type that
  already succeeded. The guard still runs on the action (`focus` / `value`). Test + mutation:
  re-attaching `expect` to the check → the test fails.

**Evidence.** Every slice was RED first on its property (10 ops assertions, 6 page assertions, 2 tools
assertions; `typing.test.ts` is a new module, so its red is the missing import — the real reds are the
three above, run on unchanged code). Mutations, each reverted immediately (§9):

- `typePlan` forced to `{via:"value"}` → 4 ops tests fail (keys order, submit, traced tab, bulk).
- `readOnly` line dropped from `typeRefusal` → the page refusal test fails.
- the detach-after-type removed → the keys/detach ops test fails.
- `howTyped(r)` dropped from the result → both tools tests fail.
- `expect` put back on the check phase → the read-back test fails.

Real-page probe of the refusal (same bench Chrome, `refusal.ts`): `#partenzaTab` and `#arrivoTab` on
trenitalia are `readOnly:true`, `getClientRects().length:0`, box `[0,0]` — both predicates of
`typeRefusal` fire, so the hidden twin the model used to target is refused.

`bun test apps/browser-extension/test packages/tools/test/browser-actions.test.ts` → 200 pass, 0
fail. `bunx biome check` on the 8 changed files → clean. Full `bun run check` is the orchestrator's
gate run (not run here).

**Not done here.** The plan's live bullet: the branch's extension loaded into the bench Chrome (a
directory build) + bench daemon + `repro.ts` v2 on the branch — the execution note says the
orchestrator re-runs it and the executor need not launch Chrome (this machine's Chrome carries no
branch extension). Live use on the owner's Chrome still needs the extension reload after merge.

### Fix round 1

*— claude-code_2-1-332_agent, 2026-12-13*

Review round 1's HIGH and MEDIUM, red first (each run on the unchanged code, failure on the intended
assertion):

- 7 red: `no newline drop` (typing ×2), `no multiline` (page ×2 + ops ×1), the navigation read-back
  (ops ×1), the dropped-break wording (tools ×1).

**HIGH — a `\n` submitted a single-line form.** `page.js` `type()`'s `focus` reply now reports
`multiline` (a `textarea`, or `el.isContentEditable`); `typing.js` `typePlan` takes it: on a
multiline target CRLF/CR is normalised and `\n` is Enter as before, on a single-line target every
`\n`/`\r` is DROPPED (counted in `droppedBreaks`, never a key) — only an explicit `submit` presses
Enter. `ops.js` passes the reply's `multiline` and puts `droppedBreaks` in the result;
`packages/tools/src/browser.ts` `howTyped` says it («a line break was dropped: a single-line field
cannot hold one»), never silently. The drop happens before the head/tail split, so a long text's
newlines go too.
**MEDIUM — a navigating submit read back as an error.** `ops.js` `typeTrusted`: a failing `check`
after the keys were sent returns the keys result (`facts` from the focus reply, `via:"keys"`,
`landed` absent = unknown, `interrupted`/`bulk`/`droppedBreaks` kept) instead of the check's error;
`act()` then reports the watcher's outcomes (the navigation) — no resubmit bait.

Mutations, each reverted immediately, tree clean after:

- drop the single-line filter (`: raw`) → 3 fail (typing ×2, ops ×1).
- `if (!check.ok) return check;` → the navigation test fails.
- `multiline: focus.result?.multiline === false` → the single/multiline ops test fails (wiring).
- `multiline: tag === "NEVER"` in `page.js` → the page focus test fails.
- a CRLF on a multiline target (normalised, not dropped) is pinned: no `droppedBreaks`, one Enter.

Gate: `bun test apps/browser-extension/test/{typing,page,ops}.test.ts packages/tools/test/browser-actions.test.ts`
→ 186 pass / 0 fail; `bunx biome check` on the 8 changed files clean. Full `bun run check` is the
orchestrator's run.

## Review

*— claude-opus-5-5, 2026-12-13* (fresh context; same model family as the plan author, not the executor)

**Verdict: REQUEST-CHANGES**

1. **HIGH — a `\n` in `text` submits a form with no ask.** `typing.js:119-121` maps every `\n` to
   `ENTER_EVENTS` for ANY target, not only a textarea (the plan said textarea). Typing `"foo\n"` into
   a plain `<input>` (verdict: no `submit`, so `classify.ts:232` never adds «submits a form» and no ask
   is raised) now fires a trusted Enter → implicit form submission, possibly a cross-domain POST.
   Before: the value setter stripped the newline, nothing submitted. Fix: Enter only for a
   textarea/contentEditable (the focus phase can report the kind), else drop/refuse `\n`/`\r`; a test.
2. **MEDIUM — `submit` that navigates can return an error.** `ops.js:363-364`: the `check` read-back
   runs AFTER the trusted Enter. If the page has already navigated, `pageOp` hits `NO_RECEIVER`
   (`ops.js:116-120`), injects page.js into the NEW page, and `resolve(ref)` fails → a non-port-closed
   error → `act()` returns it (`ops.js:295`) although the form WAS submitted; the model may resubmit.
   The old path replied before the submit. Fix: on a check failure after keys were sent, return the
   keys result (landed unknown) and let the watcher's outcomes speak; a test with navigation.

Gate (touched files): 200 pass / 0 fail (`apps/browser-extension/test`, `browser-actions.test.ts`);
`bun run lint` clean; `bun run typecheck` clean. Full `bun run test` not run.
Mutation: `typePlan` always `value` → ops.test 5 fail; drop `readOnly` refusal → page.test 1 fail;
both reverted, tree byte-identical.
Attacks with no finding: password leak (keys only to CDP, reply masked); `declined` set/cleared on
cancel/release; detach-after-type skips traced/pre-attached tabs; privacy scan of the diff (only a
loopback port). Nit: `typeRefusal`'s `Array.isArray(getClientRects())` is always false on a real
`DOMRectList` (the 0×0 rect check still covers `display:none`).

### Round 2

*— claude-opus-5-5, 2026-12-13*

**Verdict: APPROVE-WITH-NITS.** Both round-1 findings are fixed; mutation confirms the new tests are not vacuous.
- HIGH (newline) fixed: `typing.js:117-127` drops `\n`/`\r` unless the focus phase reports
  `multiline` (`page.js:967`, textarea/contentEditable); it is said via `droppedBreaks` (`browser.ts`).
  Mutation: no filter → typing.test 2 fail + ops.test 1 fail; `multiline` always true → page.test 1 fail.
- MEDIUM (submit then navigate) fixed: `ops.js:369-380` returns the keys result when the check
  read-back fails. Mutation: `return check` → ops.test «read-back cannot run on the NEW page» fails.
- `browser-extension-assets.ts` now ships `src/typing.js` (without it, the installed extension could not load `typing.js`).
- Nit: the check-failure reply has no `typed`, so the daemon omits the `(as keystrokes)` wording
  (`browser.ts` prints `typed` only when present); the outcomes still say what happened.
- Gate: extension + tools browser + cli tests 4230 pass / 14 skip / 0 fail; lint clean; typecheck clean.
  Mutations reverted, `git status` clean. Full `bun run test` not run.
