# feat/never-capture-origins — web password vaults are never read nor screenshotted, by browser or desktop

> **Status:** implementation (APPROVED — owner-delegated details, 2026-12-18)
> **Branch:** `feat/never-capture-origins`
> **Type:** feat · **Size:** M (the index said S; the desktop half needs one new read-only fact from both native helpers, OD6) · **Blast:** cross-module · **Suited:** Sonnet executes; fresh-context Review (it is a disclosure gate)
> **Changelog:** `changelog.d/never-capture-origins.security.md`

## Context

*— claude-opus-5-5, 2026-12-18*

Source: `docs/eval/desktop-browser.md` §4.3, §7.1, §7.2 #4. Owner Q4 (§7.4, 2026-12-17, «ok»): a list of sites never read nor photographed (Google Passwords, the Bitwarden / 1Password web vaults…), valid for browser AND desktop, like the `desktop.neverCapture` apps.

- `desktop.neverCapture` matches app names only (`packages/config/src/defaults.ts:129-143`). A vault open in a browser tab belongs to the app "Google Chrome", so it matches nothing.
- The browser stack has no origin list: the hub checks tab ownership only (`packages/cli/src/browser-host.ts`, `refusal()`).
- Slice #1 (desktop may only LOOK at a browser window) and #2 (turn taint) are merged. Looking is still allowed, and looking is the disclosure this task closes.

**Repro** (2026-12-18, at `fc701966e`; `.tentacle/tmp/never-capture-origins/repro.ts`, run with `bun`). A real hub and link, a fake extension, then the pure desktop rule:

```ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  NativeDecoder,
  encodeNative,
} from "../../worktrees/never-capture-origins/packages/browser/src/index.ts";
import { createHub } from "../../worktrees/never-capture-origins/packages/cli/src/browser-host.ts";
import { createBrowserLink } from "../../worktrees/never-capture-origins/packages/cli/src/browser-link.ts";
import { decideDesktopAction } from "../../worktrees/never-capture-origins/packages/core/src/desktop-lease.ts";

const dir = mkdtempSync(join(tmpdir(), "nco-"));
const url = "https://vault.bitwarden.com/#/vault";
const seen: string[] = [];
const results: Record<string, unknown> = {
  open: { tab: 5, url, title: "Vaults | Bitwarden Web vault" },
  read: { url, text: "SECRET" },
  shot: { data: "SECRETPIXELS" },
};
const decoder = new NativeDecoder({
  onMessage: (m) => {
    const f = m as { id: number; op: string };
    seen.push(f.op);
    const answer = { id: f.id, ok: true, result: results[f.op] ?? {} };
    queueMicrotask(() => hub.fromChrome(encodeNative(answer)));
  },
  onViolation: () => {},
});
const hub = createHub({ configDir: dir, platform: "linux", toChrome: (b) => decoder.push(b) });
await hub.start();
const l = createBrowserLink({ configDir: dir, daemonId: "d", platform: "linux" });
const say = async (name: string, p: Promise<unknown>) =>
  console.log(name, JSON.stringify(await p.catch((e) => `refused: ${e.message}`)));
await l.call({ op: "claim", sessionUid: "s", title: "t" });
await say("open", l.call({ op: "open", sessionUid: "s", url }));
await say("read", l.call({ op: "read", sessionUid: "s", tab: 5, mode: "text" }));
await say("shot", l.call({ op: "shot", sessionUid: "s", tab: 5 }));
console.log("reached Chrome:", seen.join(","));
l.dispose();
await hub.stop();

const window = {
  app: "Google Chrome",
  id: "w1",
  title: "Vaults | Bitwarden Web vault - Google Chrome",
  browser: true as const,
};
const base = { sessionId: "s", turnId: "t", now: 1, neverCapture: ["Bitwarden"] };
const look = { op: "observe" as const, window };
console.log("desktop look, manual:", JSON.stringify(decideDesktopAction(null, look, base)));
const lent = { ...base, auto: true as const, grants: { apps: ["Google Chrome"] } };
console.log("desktop look, Chrome lent:", JSON.stringify(decideDesktopAction(null, look, lent)));
process.exit(0);
```

Output: everything goes through, and with Chrome lent the desktop look is not even asked.

```
open {"tab":5,"url":"https://vault.bitwarden.com/#/vault","title":"Vaults | Bitwarden Web vault"}
read {"url":"https://vault.bitwarden.com/#/vault","text":"SECRET"}
shot {"data":"SECRETPIXELS"}
reached Chrome: claim,open,read,shot
desktop look, manual: {"verdict":"ask","hard":true,"reason":"use the browser tools","grants":false}
desktop look, Chrome lent: {"verdict":"grant"}
```

## Implementation

*— claude-opus-5-5, 2026-12-18*

**APPROVED** (details delegated by the owner; no AGENTS §7 trust rule is weakened: every change here refuses more).

### Load-bearing assumption

**The host can learn which page a target shows, before AND after the bytes are taken.**

- **Browser — proven.** The extension answers `tabs` for explicit ids with each tab's live `chrome.tabs.get` URL (`apps/browser-extension/src/ops.js`, `tabs(op)`: `op.tabs ?? s?.tabs`). The hub already sends that list itself (`browser-host.ts`, `onOp`). So the hub can ask for one tab's URL with no new extension op, and the gate works with extension copies already installed.
- **Desktop — NOT proven.** No helper reports a URL today: a window row is id, app, title, bounds, focus (`native/desktop-mac/Sources/TentacleDesktop/Windows.swift:36-45`; `packages/tools/src/desktop-wire.ts:143-160`). The AX / UIA attributes of OD6 are the eval's open probe (d). The planner could not run it: nothing is driven in the owner's Chrome. Hence the title floor (OD7), which needs no new fact, and **step 0** below.

**Step 0 (before step 5 of Files):** on the second Mac, Chrome for Testing with its own user-data-dir, print for a normal page, `chrome://settings` and a new tab: `AXDocument` of the window, then `AXURL` of the first `AXWebArea`. Record the output in Execution. If neither yields a URL, STOP the native part and report it; steps 1–4 and the title floor still ship, and the doc and changelog must then say that the person's own entries do not reach the desktop. If the Mac is not reachable, implement, keep the probe as an open live-use item and say so.

### Preconditions

- The hub is the one arbiter in front of Chrome: every op passes `onOp` → `refusal` → `forward` (`browser-host.ts`). `net list|get` are answered from the hub's own ring (`fromRing`), so they need the gate too.
- `HubHello` and `HubOp` are strip objects (`packages/browser/src/link-schema.ts`): an additive hello field needs no `BROWSER_LINK_VERSION` bump. This link is not `@tentacle/protocol`: no `protocol.d/` note.
- Every desktop op scoped to a window passes `targetOf` (`packages/tools/src/desktop.ts:1517`), and every picture passes `checkedShot` (`:734`: `desktop_shot`, the ask preview, the banner thumbnail, the `desktop_do` crop). Every tree passes `readTree` (`:1782`). Three choke points.
- Core rule 1 (never captured → refuse) runs before the browser rule and every ask (`packages/core/src/desktop-lease.ts:290-297`).
- The neverCapture merge is grow-only (`packages/config/src/resolve.ts:516-527`); the same shape is reused.
- A helper capability is announced in the probe and the op is sent only then (`stream`: `desktop-wire.ts:226-227`, `Probe.swift:36-38,55`). An unknown op gets `bad_request` (`main.swift:115-123`). No `DESKTOP_HELPER_PROTOCOL` bump.
- `core` is a dependency of `config`, `tools` and `cli`; `config` does not depend on `browser`. So the shared list lives in `core`.

### Design

**One pure module, `packages/core/src/never-capture-origins.ts`** (no I/O), used by the config, the hub and the desktop tools:

- `DEFAULT_NEVER_CAPTURE_ORIGINS` (OD2).
- `parseOriginPattern(text)`: `host`, `*.host` (subdomains only, not the host itself), optional `:port`, optional `http(s)://` prefix; normalised through `URL` (case, IDN, trailing dot). A path, a bare `*`, `*.com` (one label) or garbage → `null`.
- `neverOrigin(url, patterns)`: true for an http(s) URL whose host matches. No port in the pattern = any port; http and https both.
- `neverPage({ url, title }, patterns)`: OD5 + OD7, for the desktop.
- `NEVER_PAGE_MESSAGE` = `this site is never read, captured or controlled (password manager; desktop.neverCaptureOrigins)`. It must not match the tool's `CLOSED_TAB` (`browser.ts:84`), or a refusal would reopen the tab.

**Browser: enforced in the hub**

1. The hub's list is the defaults ∪ the connection's `neverCaptureOrigins` from its hello. The defaults hold whatever a daemon sends.
2. `open`: the target URL is matched first. Refused, nothing reaches Chrome.
3. **Pre-check** for `read`, `shot`, `click`, `type` (probe and act), `scroll`, `console`, `body`, `net start|list|get`: after the ownership check the hub sends an internal `{ op: "tabs", sessionUid, tabs: [tab], check: true }` frame and matches the URL. Match → `NEVER_PAGE_MESSAGE`, and the op never reaches Chrome.
   - An empty list (tab just closed) → forward: the extension's own "the user closed this tab" wording stays.
   - An error or timeout → refuse: `could not check which page this tab shows — try again`.
   - After the wait: if the connection is gone, drop; re-run `refusal()` (the tab may have been taken back).
4. **Post-check** for what discloses (`read`, `shot`, `console`, `body`, a probe): the same check after the extension's reply. Match, error or timeout → the reply is dropped and the op refused. This closes the "page navigated meanwhile" race.
5. An act that already ran is never reported as refused. Its reply, like `open` and `tabs`, is **redacted**: any `url` (top level, `tabs[]`, `outcomes[]`) on a matching origin becomes its origin only, and its `title` becomes `(never captured)`.
6. Traffic: a ring entry belongs to a matching origin if one of `entry.url`, `params.request.url`, `params.response.url`, `params.documentURL`, `params.url` matches. Its `params.requestId` is remembered per tab, cleared with the ring. `net list` leaves out matching entries AND every entry with a remembered id (decided at read time, so the order events came in does not matter) and returns `withheld: n`; `browser_net` prints `n withheld (never-captured site)`. `net get` and `body` on one are refused.
7. Always allowed: `claim`, `release`, `retitle`, `tabs` (redacted), `close`, `net stop`.
8. `browser_open` also matches in the tool BEFORE its new-site ask, so a person is never asked for something that will be refused. That copy is UX; the hub is the gate.
9. Extension, 3 lines in `shot()` (`ops.js`): the visible-tab path photographs whatever tab is in front, up to 2 s after `active` was read. After the capture, re-read the tab; if it is no longer active, fail `the user switched tabs during the capture — nothing was returned`. Otherwise a vault the person just switched to leaks under an innocent tab's id.

**Desktop: a matching window is a neverCapture window**

1. New helper read op `page { window }` → `{ window, app, title, url? }`, facts only, announced by `probe.page: true` (OD6).
2. The toolset's `pageIsNever(info)` runs only for browser windows (`isBrowserApp` over `windowNames`). With the capability it calls `page`; without it, it uses the window's listed title (the post-check lists again). Then `neverPage(...)`. A `page` call that throws, or answers for another window → refuse: `could not tell which page that browser shows — try again`. A good reply with no `url` → not looked at (*was: the title floor*; owner 2026-12-18).
3. `targetOf` runs it before the decision and sets `DesktopWindow.neverPage: true`. Core rule 1 refuses on it: every op, no ask, no preview, no lease, auto or not.
4. `checkedShot` and `readTree` run it again AFTER the bytes arrive: match → dropped, the existing "the window changed while…" answer. This covers the preview, the thumbnail and the time a person takes to answer an ask.
5. `desktop_windows` leaves such windows out and counts them in the existing "not listed" line, which now names both keys.
6. `desktop_type` into a browser window (only possible without the extension, as a hard ask) is refused before the ask, through `targetOf`'s `refuse`, when the text is an address of an internal page or of a matching origin (with or without a scheme).
7. `liveStart` refuses `gone` when the leased browser window shows a matching page.

#### Orchestrator decisions

- **OD1 — one key, `desktop.neverCaptureOrigins`, beside `desktop.neverCapture`.** Same semantics: file-only, this host, read at daemon start, never carried, grow-only, defaults always on. It governs the browser too, and its docs say so. Not under `browser.*`: those keys are re-read per profile, this one is not. An entry `parseOriginPattern` rejects is a **config error naming it**, never a silent drop (it would look protected and not be).
- **OD2 — defaults:** `passwords.google.com`, `vault.bitwarden.com`, `vault.bitwarden.eu`, `*.1password.com`, `*.1password.eu`, `*.1password.ca`, `pass.proton.me`, `lastpass.com`, `*.lastpass.com`, `app.dashlane.com`, and for each of `keepersecurity.com`, `.eu`, `.com.au`, `.ca`, `.jp` the host and `*.` host. 1Password teams use their own subdomain, so the wildcard also blocks its marketing and developer pages in the browser tools; `web_fetch` still reads those.
- **OD3 — a hand-over does not lift it.** A vault tab the person hands over is still refused, as with a neverCapture app.
- **OD4 — check through `tabs`, not through a new extension op.** It costs one local round trip per op (two for a disclosing one), but works with every installed extension. An enforcement only new extensions know would be silently absent on old ones.
- **OD5 — internal pages on the desktop:** refuse `chrome:`, `edge:`, `brave:`, `vivaldi:`, `opera:`, `arc:`, `about:`, and extension pages (`chrome-extension:`, `moz-extension:`, `safari-web-extension:`: a password extension opened in a tab). Exceptions: the new-tab page (`chrome://newtab`, `chrome://new-tab-page`, the same hosts under the other schemes, `about:newtab`, `about:home`) and `about:blank`. Without them every look at a fresh browser window would fail for no protection. The browser tools already refuse everything but http(s) (`isTouchable`).
- **OD6 — how the helpers get the URL.** macOS: `findWindowElement`, then `AXDocument`, else `AXURL` of the OUTERMOST `AXWebArea` (breadth-first, ≤ 400 elements). Windows: the `Value` of the first UIA `Document` element (same bound). Never the address bar: it holds what the person is typing. Budget 500 ms in all; past it, no `url`. A new op rather than a field on every `windows` row, so AX is read only for a browser window we are about to look at, and "which app is a browser" stays in TS.
- **OD7 — withdrawn 2026-12-18, see Execution, «No address, no look».** *As planned:* title floor, only when there is no URL (old helper, or a browser that exposes none): the title contains, case-insensitively, `Bitwarden Web vault`, `Google Password Manager`, `Gestore delle password di Google`, `1Password`, `Proton Pass`, `LastPass`, `Dashlane` or `Keeper Password Manager`. Titles are page-controlled, so a match can only refuse. With a URL the title is ignored. With neither a URL nor a matching title, looking stays allowed as today (owner Q1).
- **OD8 — no harness bench.** No tool description changes, except half a sentence in `browser_open` and `desktop_shot`: "password-manager sites are refused".

### Files

1. `packages/core/src/never-capture-origins.ts` (new) + export in `packages/core/src/index.ts`; `packages/core/src/desktop-lease.ts` (`DesktopWindow.neverPage`, rule 1).
2. `packages/config/src/`: `defaults.ts` (re-export), `schema.ts`, `resolve.ts` (merge + source), `key-docs.ts`.
3. `packages/browser/src/link-schema.ts`: `HubHello.neverCaptureOrigins` (optional, ≤ 500 strings of ≤ 300 chars; the config schema has the same caps, so a valid config never yields a `bad hello`).
4. `packages/cli/src/browser-host.ts` (the gate), `browser-link.ts` (`createBrowserLink` sends the list; `browserToolsetOf` threads it), `serve.ts`, `worker.ts`; `packages/tools/src/browser.ts` (open pre-check, `withheld`); `apps/browser-extension/src/ops.js` (the shot re-check).
5. `packages/tools/src/desktop-wire.ts` (op `page`, its result, `probe.page`, the offer's `page`), `desktop.ts`, `desktop-window-view.ts`; `packages/cli/src/desktop-link.ts` + `serve.ts`/`worker.ts` (list and capability); `packages/cli/test/fixtures/fake-desktop-helper.ts`.
6. `native/desktop-mac/Sources/TentacleDesktop/` (`Protocol.swift`, `main.swift`, `Probe.swift`, new `Page.swift`); `native/desktop-win/src/` (`protocol.rs`, `wire.rs`, `tree.rs`).
7. `ARCHITECTURE.md` ADR-009 (one sentence); `changelog.d/never-capture-origins.security.md`.

### Failure modes

| Case | Result |
|---|---|
| The page navigates to a vault between the check and the read | post-check drops the reply |
| A click, or a redirect at `open`, lands on a vault | the act is reported, URL and title redacted; every later op on the tab is refused; `close` works |
| The check times out or errors, or Chrome closes | refused; "Chrome closed" wording kept when that is the cause |
| The daemon disconnects, or the tab is taken back, during the check | nothing is forwarded; ownership is re-checked |
| Older daemon, newer hub | the defaults hold; its own entries do not exist |
| Newer daemon, older hub (Chrome not restarted since an update) | the hello field is stripped, so no gate until Chrome restarts. The tool still refuses `browser_open`. Say it in the changelog |
| Desktop helper without `page` | no browser window is looked at; the answer says to update the helper. No unknown op is ever sent |
| A window shows several pages | every page counts: one listed or nameless page refuses the window |
| A browser window gives no address | not looked at; the answer says to bring it to the front or, in front already, that it cannot be looked at (provisional, owner 2026-12-18) |
| A watched browser goes to a listed site | the view, or the lease's stream, ends at the next check (1 s), 4 s at most with a slow or stalled helper |
| Config changed while running | read at the next daemon start, like neverCapture |
| A vault inside an iframe, an extension popup, an autofill dropdown | NOT covered (Review debt) |

### Tests

Red first, on the assertion. Hub tests use the `fakeChrome` + `link` harness of `packages/cli/test/browser-host.test.ts`; its fake learns to answer `check: true` frames from a per-tab URL, so the existing frame counts stay readable.

- **T1** `core/test/never-capture-origins.test.ts`: a table. Exact host vs subdomain, `*.` not matching the bare host, `vault.bitwarden.com.evil.test` and `evilbitwarden.com` NOT matching, port, upper case, trailing dot, userinfo (`https://vault.bitwarden.com@evil.test` is `evil.test`), invalid patterns; internal schemes and the new-tab exceptions; title only when no URL.
- **T2** `core/test/desktop-lease.test.ts`: `neverPage` → refuse for every window op, with auto and a lent app, before rule 1b.
- **T3** `config/test/desktop-config.test.ts`: `[]` keeps the defaults; entries are added and de-duplicated; an invalid one is an error naming it.
- **T4** hub, table over every gated op on a vault tab: refused, and only the `check` frame reached Chrome. `open` sends no frame at all. `close` and `net stop` pass.
- **T5** hub race: the URL changes between the pre-check and the reply of `read` / `shot` / `console` / `body` → refused, and the bytes never reach the link.
- **T6** hub: check timeout → refused; tab closed → the extension's wording; connection closed during the check → no frame forwarded.
- **T7** hub: redaction of `tabs`, `open` and `outcomes`; a `click` that lands on a vault is `ok: true`.
- **T8** hub: `net list` withholds a vault request and its `ExtraInfo` event arriving BEFORE it; `withheld` is counted; `get` and `body` refused.
- **T9** hello: an extra entry is enforced for that connection; a hello without the field still gets the defaults.
- **T10** `tools/test`, browser: `browser_open` on a vault → refused, the ask spy not called.
- **T11** `tools/test/desktop.test.ts`: with the capability, a vault URL → no ask, no `shot`, no `tree`; the tab switches during the ask or the capture → dropped, nothing stored; no capability + vault title → refused; `page` throws → refused; a non-browser window never triggers `page`; `desktop_windows` hides and counts it; typing `chrome://settings` is refused with no ask; a thumbnail of it is not served.
- **T12** `apps/browser-extension/test/ops.test.ts`: a tab switch during a visible capture → no picture.
- **T13** native: pure tests of request parsing, the probe's `page: true` and the bounded search (Swift `Tests/`, Rust `tests/pure.rs`); one `page` row in `desktop-helper-contract.test.ts` (fake always, real opt-in).
- **Mutations to show in Execution:** drop the hub post-check → T5 red; drop the `checkedShot` re-check → T11 red; match with `endsWith` → T1 red.

**Core journey** (one principal, two stacks): *the person has a vault in Chrome and asks tentacle to look at it → neither the browser nor the desktop tools return a byte of it, and nobody is asked.* Test `packages/cli/test/never-capture-origins-journey.test.ts`: real hub, real link, real browser toolset over the fake extension, plus the real desktop toolset over a fake helper, with one `SpyBroker`. Open an ordinary page, move the tab to the vault, then read, shot, `desktop_shot` and `desktop_tree`: all refused, zero asks for the vault, and the marker secret appears in no result, image store or ask preview. Rules crossed: single broker, auto-accept (run it once with auto on and Chrome lent), turn taint (unchanged).

**Live use before done:** second Mac, Chrome for Testing with its own profile, never the owner's Chrome. On the public login page of a default origin: `browser_read`, `browser_shot` and `desktop_shot` are refused, and the same three work on an ordinary page. Repeat the desktop part on the Windows test PC.

## Execution

*— glm-5.3 (executor), 2026-12-18*

**Repro reproduced** at the branch's base, in `.tentacle/tmp/never-capture-origins/repro.ts`
(script and output pasted in Context): a real hub + real link + fake extension let a vault tab's
text through `read`, and the pure desktop rule let a vault window through `decideDesktopAction`.

**As built, in the Implementation's order**

1. `core/src/never-capture-origins.ts` (new): patterns, the defaults table, `neverOrigin`,
   `neverPage` (URL, else the title floor), `NEVER_PAGE_MESSAGE`; exported from
   `core/src/index.ts`; `DesktopWindow.neverPage` + rule 1 in `core/src/desktop-lease.ts`.
2. `config`: the `desktop.neverCaptureOrigins` schema (≤500 strings of ≤300 chars), defaults
   re-exported, merge + `[]`-keeps-the-defaults, key docs.
3. `browser/src/link-schema.ts`: `HubHello.neverCaptureOrigins`.
4. The hub gate (`cli/src/browser-host.ts`): a `check: true` round trip through `tabs` before a
   gated op, a second one holding a disclosing op's reply, `tabs`/`open`/`outcomes` redaction, the
   `net list` withholding; `browser-link.ts` sends the list; `tools/src/browser.ts` refuses
   `browser_open` locally and prints the withheld count; `apps/browser-extension/src/ops.js`
   re-checks a visible capture.
5. Desktop: `page` op + `probe.page` + the offer's `page` (`tools/src/desktop-wire.ts`),
   `pagePatterns`/`PageTarget`/`pageIsNever`/the `unknown` fail-closed rule, the re-check after the
   bytes (`desktop.ts`), the never line in `desktop-window-view.ts`, the daemon wiring
   (`cli/src/desktop-link.ts`, `serve.ts`, `worker.ts`), the fake helper's `page`.
6. Native: macOS `Page.swift` (`AXDocument`, else the outermost `AXWebArea`, 400 elements /
   500 ms) + Swift tests; Windows `protocol.rs`/`tree.rs`/`wire.rs` + `tests/pure.rs`.
7. This doc, `ARCHITECTURE.md` ADR-009, `changelog.d/never-capture-origins.security.md`.

**Load-bearing assumption — the host can learn which page a target shows.**

- **Browser half: PROVEN.** The vault tab's op is refused with only the `check` frame reaching
  Chrome (T4/T5/T9), a page that turns into a vault between the check and the reply is dropped
  while the extension would have handed the bytes over, and `browser_open` on a listed site sends
  no frame at all.
- **Desktop step 0: NOT runnable here.** The helper's `page` op is pure-tested (Swift `swift test`:
  236 tests, 0 failures; the contract row `page: parses, and answers about the window it was asked
  for`), but the live AX read needs a TCC-granted Accessibility helper — untrusted on this Mac —
  and the second Mac was unreachable. So on a real desktop only the **title floor** was exercised;
  the `page` probe stays an OPEN live-use item (below), not a proven capability.

**Live use: NOT reachable.** The plan's live check needs the second Mac (Chrome for Testing, its
own profile) and the Windows test PC; neither was reachable from this agent, so not one real
end-to-end use is recorded. The task therefore stays in `execution`; the owner must still run it:
on the public login page of a default origin `browser_read`, `browser_shot` and `desktop_shot` must
be refused, and the same three must work on an ordinary page (desktop part repeated on Windows).

**Mutations (all red, then green again)**

1. **Drop the hub post-check** (`browser-host.ts`: `if (p.postCheck === true)` → `&& false`) →
   `bun test packages/cli/test/browser-host.test.ts`: **1 fail** — "a page that turns into a vault
   between the check and the reply is dropped" (`Expected promise that rejects / Received promise
   that resolved`), 30 pass. Restored → 31 pass.
2. **Drop the `checkedShot` re-check** (`desktop.ts`: the `pageIsNever` call after the bytes) →
   `bun test packages/tools/test/desktop.test.ts`: **2 fail** — the tab-switches-during-the-ask case
   and the vault-thumbnail case; 57 pass. Restored → 59 pass.
3. **Match with `endsWith`** (`core/src/never-capture-origins.ts`, `hostMatches`: `name ===
   pattern.host` → `name.endsWith(pattern.host)`) → `bun test
   packages/core/test/never-capture-origins.test.ts`: **1 fail** — "an exact host matches, a
   subdomain of it does not" (`sub.vault.bitwarden.com` matched), 17 pass. Restored → 18 pass.

**Journey test** `packages/cli/test/never-capture-origins-journey.test.ts` (one test): a real hub +
real `createBrowserLink` + real browser toolset over a fake extension, a real `createDesktopLink`
over `fixtures/fake-desktop-helper.ts` with `FAKE_DESKTOP_URL` at the vault, and ONE `SpyBroker`
shared by both toolsets. An ordinary page is opened (the new-domain ask really fires — the ask
count is asserted above zero, so the vault's absence is not the absence of any ask), its text comes
back; the tab then navigates to the vault and `browser_read`, `browser_shot`, `browser_open`,
`desktop_shot` and `desktop_tree` are refused with `NEVER_PAGE_MESSAGE`, not one frame reaches
Chrome, no ask is added, and neither the vault's secret nor its host appears in a result or an ask.
From that point the fake extension is willing to answer a `read`/`shot` with the vault's own bytes
(`leakVault()`), so the test is non-vacuous: with the hub **pre**-check dropped it fails on
`expect(c.sent.length).toBe(framesBefore)` (6 vs 4) — and with it restored, green.

**Drift from the Implementation (and why)**

- **Rust is written but not compiled**: there is no `cargo`/`rustc` on this Mac, so
  `native/desktop-win` (`Page`, `DOCUMENT_CONTROL`, `page_url_from`, the wire reply, the probe fact,
  `tests/pure.rs`) is checked by reading only — CI is its first compiler. This is the one
  unverified surface.
- **Existing assertions were updated** where a real, intended fact changed: the offer gained `page`
  (`desktop-link`, `desktop-actions-e2e`, `tools/test/desktop.test.ts`), and the `desktop_windows`
  line now names both lists — `1 window not listed (desktop.neverCapture,
  desktop.neverCaptureOrigins)`.
- **Core URL typing fixed**: `tryUrl()` + `InstanceType<typeof URL>` in
  `never-capture-origins.ts` — the DOM `URL` and the runtime's are two different types in this
  graph, and the module is imported by both worlds.
- **Fail-closed `unknown`**: a `page` op that throws, answers malformed or names another window
  refuses the op ("could not tell which page that browser shows — try again") rather than looking;
  the Implementation said "refused", this makes the wording explicit.
- **Narrow test runs only** (§4): per touched file, never the full suite/typecheck; the
  orchestrator's gate is the whole-repo check.

### Fix round 1

All six findings are FIXED; each ships a regression test shown RED on the assertion before the fix,
and non-vacuity re-proven by mutation (break the fix → the new test red → restore).

1. **HIGH — `desktop_tree` post-check.** `readTree` (`packages/tools/src/desktop.ts:1940-1958`)
   now takes a `DesktopWindowInfo` and runs `pageIsNever(pageTargetOf(info), ctx.signal)` AFTER the
   bytes arrive (after the identity check, `:1949-1958`), answering the existing "the window changed while it was
   read — nothing was returned" on a match, so the names are never cached or served. Both callers
   (`desktop_tree`, `desktop_do`'s tree) go through it. Tests: `tools/test/desktop.test.ts`
   "the tab turns into a vault during a tree read: no element names" (the fake's `tree` reply now
   may be a function, which flips the page), and the journey gained
   "a tree read after the tab became a vault returns no element names" over the real helper process
   (`FAKE_DESKTOP_BECOME_VAULT_AFTER_TREE=1`), so the journey now covers the tree race the review
   named. RED: tree returned `isError: undefined`, names included. Mutation: post-check removed →
   both red.
2. **HIGH — vault WebSocket traffic.** New pure `neverTrafficUrl` (`core/src/never-capture-origins.ts:156`)
   matches `ws://`/`wss://` as the http(s) site; the hub's `entryNever` uses it
   (`cli/src/browser-host.ts:510`), so `Network.webSocketCreated` and every frame with its id are
   withheld. Tests: core `neverTrafficUrl`; hub "vault WebSocket traffic is withheld: the created
   URL and its frames" (the secret payload appears nowhere, `get`/`body` refused). RED: 2 entries
   listed, the frame among them. Mutation: ws mapping removed → both red.
3. **HIGH — the id survives eviction.** `vaultIds` (`browser-host.ts:273,404-415`) remembers each
   requestId with the URLs it was recorded with — per tab (`:403-421`), merged (a later URL-less event never
   erases it), cleared on `tab_closed` (`:429`) and on hub close; `withheldRequestIds`
   (`:475-489`) is remembered ∪ live-ring. Tests: hub "a vault requestId is remembered after its
   naming entry is evicted" (2 002 entries, the ExtraInfo then arrives, is not listed, `get` is
   refused). RED: the ExtraInfo was listed. Mutation: remembered ids ignored → red.
4. **MEDIUM — `AXURL` can answer.** `urlText`/`urlAttribute`
   (`native/desktop-mac/Sources/TentacleDesktop/Page.swift:36-51`) cast `CFURL`/`NSURL` to `URL`
   and read `absoluteString`; the outer web area's URL is read through it (`:119`). Test:
   `PageTests.testAURLAttributeIsReadAsItsAddress` (URL, String, empty, nil, a number). RED with
   the old String-only cast (`nil`). Mutation: the URL branch removed → red. Step 0 / live use
   remain open (the *live* URL path is still unproven, so the changelog now says "where the browser
   exposes one (otherwise the window's title decides)", `changelog.d/never-capture-origins.security.md`).
5. **MEDIUM — OD5's list is exhaustive.** `neverPage` (`core/src/never-capture-origins.ts:229-244`)
   refuses the OD5 internal schemes, the list's http(s) hosts, and — refusing more, never less — a
   `view-source:`/`blob:` wrapper through its inner URL; any other scheme (`file:`, `data:`, …) is an
   ordinary page again, an opaque value is still fail-closed. Tests: core "OD5's list is exhaustive:
   other schemes are ordinary pages". RED: `file:///…` refused. Mutation: `tryUrl(url) !== null`
   (the old over-broad form) → red.
6. **MEDIUM — config caps.** `packages/config/src/schema.ts:781` is now
   `z.array(z.string().max(300)).max(500)` — the same caps as `HubHello`, so a capped-valid config
   cannot become a `bad hello`. Test: config "the caps the hub hello enforces are the config's own"
   (501 entries, 301 chars, and a profile's list). RED: 501 parsed. Mutation: caps removed → red.

**Evidence (narrow runs).** `core` 20 pass · `config` 16 · `cli/test/browser-host` 33 ·
`tools/test/desktop` 60 · journey 2 — 0 fail; neighbours (`desktop-actions`, `desktop-do`,
`desktop-cmd`, `desktop-tools-wiring`, `desktop-wire`) green; `PageTests` 7/7. `biome check` on the
10 changed files clean. No whole-repo gate run here (the orchestrator's, per §4).

*— claude-opus-5-5, 2026-12-18*

### Fix round 2

Round 2's two open findings are FIXED. Each test was RED on the property first; each fix's
non-vacuity was re-proven by mutation (break it → the test red → restore).

1. **HIGH — a later event of the same id replaced the remembered URLs**
   (`packages/cli/src/browser-host.ts:417-427`). `seen.set(id, urls)` now ADDS to what the id already
   named (`[...new Set([...known, ...urls])]`), so CDP's `responseReceived` (a bare `response.url`)
   or a redirect reusing the id can no longer forget a vault named in an earlier event. Test:
   browser-host "a vault requestId survives a later event of the same id naming another URL" — the
   vault is only in `documentURL`, then `response.url` names the API host, both entries are evicted,
   the `ExtraInfo` is not listed and `get`/`body` are refused. **RED before:** `Expected: false /
   Received: true` (the `ExtraInfo` listed). **Mutation** (`[...urls]`, replace again): same red.
   Restored → green.
2. **MEDIUM — the resolved list overflowed the hello** (`packages/core/src/never-capture-origins.ts`
   `addedOriginEntries`, `packages/cli/src/browser-link.ts` hello). The new pure helper keeps only
   what the defaults do not already say (by what an entry means, not its spelling); the hello carries
   those alone, and the hub already adds the defaults — so `serve`/the worker keep handing the link
   the resolved list and 500 own entries travel as 500, not 520. Tests: core `addedOriginEntries`
   (the defaults dropped, a respelled default dropped, duplicates collapse; imports the defaults by
   value — no schema alone), and through the link "a resolved list of the defaults plus 500 own
   entries still gets a hello": a real `claim` against the real hub, then `open` on a default vault is
   still refused with no frame sent. **RED before:** `error: bad hello`. **Mutations:** the hello
   sends the resolved list again → the link test red (`bad hello`); the helper keeps the defaults →
   2 core tests red. Both restored → green.

**Evidence (narrow runs).** `core/test/never-capture-origins` 22 · `cli/test/browser-host` 35 ·
journey 2 — 59 pass, 0 fail; `biome check` on the 5 changed files clean. No whole-repo gate run here
(the orchestrator's, per §4).

*— claude-opus-5-5, 2026-12-18*

### Fix round 3

Round 3's one MEDIUM is FIXED.

1. **MEDIUM — the remembered ids had no byte bound** (`packages/cli/src/browser-host.ts` net handler,
   new pure `trafficOriginOf` in `packages/core/src/never-capture-origins.ts`). The hub now remembers
   only the origin (`scheme//host[:port]`) of http(s)/ws(s) URLs and nothing for other schemes
   (`data:`, `blob:`, garbage), which is all `neverTrafficUrl` reads; the comment now says "bounded in
   count and bytes". Tests: core `trafficOriginOf` (3: origin only; a 900 KB URL gives under 40 chars
   and a `data:` gives `""`; the origin matches exactly as the full URL did) and hub "a vault
   requestId named by a huge URL is still withheld (origin kept)". **RED before:** with a stub
   `return url` the two `trafficOriginOf` assertions failed (`Received: 900022`). **Mutation**
   (helper returns `""`): 5 tests red (2 core, 3 hub incl. the new one); restored, green.

Low (guide sentence on bad `desktop.neverCapture` entries) left open.

**Evidence.** `core/test/never-capture-origins` + `cli/test/browser-host`: 61 pass, 0 fail;
`biome check packages/cli packages/core` clean. No whole-repo gate run (the script's).

*— claude-sonnet-5-5, 2026-12-18*

### Merge of `main` (2026-12-18)

`main` (`b093508ea`) was merged into the branch. Three files conflicted; every guard of both sides is kept.

- `packages/core/src/desktop-lease.ts`: two imports on the same line (`NEVER_PAGE_MESSAGE` here, `LEASE_MINUTES_FIELD` from `feat/generic-ask-cleanup`). Both kept. Rule 1 with `neverPage` still runs before any lease, ask or session grant.
- `packages/tools/src/desktop.ts`, `startStream`: `main` (`fix/live-video-not-rendered` D3) names in the daemon log which `gone` refused a start; this task refuses a leased browser that shows a listed page (D2 item 7). Both kept, lease check first. The page refusal now has its own log detail, `never-page`, or `page-unknown` when the helper could not say. The phone still gets only `gone`.
- `packages/cli/test/fixtures/fake-desktop-helper.ts`: the probe announces `page` always and `stream` on request.

**Where two rules now meet.** `fix/desktop-ask-buttons` made «Allow for this session» a lend of the APP. It must not lend a vault tab of that app. New tests:

- `packages/tools/test/desktop-actions.test.ts` AB7: the tab becomes a vault while the person reads the ask and answers «for this session». Chrome is lent, nothing is returned; the next look is refused before any pixel is taken; back on an ordinary page the lend works with no new ask.
- `packages/tools/test/desktop-live.test.ts`: a leased browser on a listed page (or with an unreadable page) is not streamed, the log names the case, the reply does not. D2 item 7 had no test before.

Mutations, each reverted: the check in `startStream` dropped → the live test red; rule 1 without `neverPage` → AB7 and T2 red; the re-check after the capture dropped → AB7 red.

**Gate** on the merged tree: `typecheck` and `lint` clean; `bun run test` 28494 pass, 25 skip, 0 fail. No native source changed in the merge. Still open: step 0 and the live use on the second Mac and the Windows PC.

*— claude-opus-5-5, 2026-12-18*

### Second merge of `main`, with `feat/browser-person-pause` (2026-12-18)

`main` (`96a102160`) now has the person's pause for the browser tools. Five files conflicted; both rules are kept.

- `cli/src/browser-link.ts`: `browserToolsetOf(link, launch, taint, pause, neverCaptureOrigins)`. The site list moved from fourth to fifth, so `main`'s callers do not change. `serve.ts`, `worker.ts` and the journey test are updated.
- `cli/src/worker.ts`: the desktop toolset is now `main`'s const; it gets `neverCaptureOrigins` and `page` too.
- `tools/src/desktop-wire.ts`: the offer carries both `watch` (acting helper only) and `page` (always).
- `tools/src/browser.ts`: `browser_open` refuses a listed site BEFORE it waits on a pause. Inside the wait, the model would sit up to 2 minutes for something that is refused anyway.

**Where the two rules meet.** New tests:

- `tools/test/browser-person-pause.test.ts`: during a pause, `browser_open` on a listed site is refused at once, with no ask, and the pause stays.
- `cli/test/never-capture-origins-journey.test.ts` (real hub, link and pause store): the person takes control during a click, opens the vault in that tab and resumes. The click's result has neither the vault's full address nor its title. The read, shot, scroll and click that follow are refused, no frame reaches Chrome and nobody is asked.

Mutations, each reverted: the site check moved inside the wait → both red; the hub's check before an op dropped → both journeys red; the reply's redaction dropped → the new journey red.

**Gate** on the merged tree: `typecheck` and `lint` clean; `bun run test` 28528 pass, 25 skip, 0 fail. Not run here: `cargo test` (the Rust code has never been compiled) and the live use.

*— claude-opus-5-5, 2026-12-18*

### The Windows helper, compiled and measured (2026-12-18)

On the Windows test PC, at `977a1e182`. The release build compiles. `cargo test`: 82 pass, 1 fail.

- **Wrong test, fixed.** `the_page_op_and_its_url_rule` sent the window id as a number. The wire sends a string and the parser is right, so it could never pass.
- **Missing budget, fixed.** OD6 asks for 500 ms in all; the Mac has it, the Windows walk did not, and it read all the siblings of an element at once, without a limit. The order and the limit were tested on a function the walk did not really use. The walk is now `page::first_url`, pure like the Mac's `firstWebAreaURL`, with the budget also inside a long list. `tests/pure.rs` no longer imports `tree`, which exists on Windows only.

After: 85 pass, 0 fail, in the signed-in desktop. Mutations, each reverted: no budget → `a_page_is_read_within_its_limit_and_its_budget` red; depth first → that one and `the_page_s_url_is_the_outermost_document_s` red.

**Step 0 on Windows.** Edge 159, a temporary profile, windows opened by the script, the real helper and the real tools. The list was the defaults plus `example.com`. Edge exposes the address as the value of its Document element, as OD6 expects, but **only while the window can be seen**:

| Window | `page` gives | What the tools did |
|---|---|---|
| visible | nothing on the first read, the address from about 0.5 s later | the vault: nothing returned, then refused. `example.com`: **the first picture passed every check**, then refused |
| covered by another window | **never an address** | the vault: **tree returned, picture passed every check** |
| off the screen | never an address, even with `--force-renderer-accessibility` | not tried with the tools |

Where there is no address the title decides (OD7), and there it did not: on this Italian PC the vault's title is «Cassaforte web Bitwarden», not «Bitwarden Web vault». So **on Windows a covered vault tab can be read and pictured today**, and a site the person added is not recognised when covered.

**For the owner to decide, before the merge.** Recommended: when the helper has the `page` op and a browser gives no address, refuse, and say to bring the window to the front (Q1 said «as today» for this case, before it was measured). One branch in `pageIsNever` plus its tests, size S. It also closes the first-read case. More titles in more languages would not: it is a list of words that can never be complete. Not measured: Chrome, Firefox, a minimized window, `edge://settings` while visible, and the Mac.

**Trial merge with `fix/desktop-win-window-scope` (`f2cda09c1`).** No conflicts. One line to add by hand in `tree.rs`, `page_url`: keep a child only if `inside(id, &child)`, as that branch does for the tree, or an owned window of another app could answer for the page. With it: builds, 95 pass, 0 fail.

*— claude-opus-5-5, 2026-12-18*

### The Windows page read, rebuilt on measures (2026-12-18)

On `8f65aeca7`, on the Windows test PC (Edge 159, Chrome 158, Firefox 161, temporary profiles). It did not compile:
`GetClassNameW` was declared twice. The key fixture still said protocol 5, so `cargo test` was red. **One line is left for the TS side:**
`packages/core/test/desktop-keys.test.ts`, «the fixture's protocol number is the helper's», expects 5 and must expect 6.

What the read does now (`page.rs`, `Pages` in `tree.rs`):

- **One call per level**, with the facts of every element in it (`FindAllBuildCache`), and a system dialog in a window's tree is not walked.
  One search for all Documents was tried and dropped: it goes through the whole page (3.6–5.5 s on a heavy one).
- **1.5 s in all** (`PAGE_BUDGET`), retries and a dialog's parent included. Each call is given what is left (`SetTransactionTimeout`), because a
  busy browser holds one call for seconds. Past it: refused. It is under the 2 s a live view gives an answer, so that view's 4 s cut-off is unchanged.
- **A background tab is not shown**: it says it is off screen AND an on-screen page has its place. No answer, a place of
  its own, or no page on screen (covered, minimized) → it counts.
- **A browser's own bubble** (Edge draws the permission one as `edge://…` in a popup window) is left out, so the window under it decides. An
  extension's popup counts, also before its page is there: an empty area in a popup is a page with no address. The bubble's
  own controls can then be read with the window, as Chrome's already could.
- **A Document that cannot have an address** (no Value pattern: Chrome's icon beside the address field, Firefox's translation panel) is no page.
- **No page at all is read again**, like one with no address: Chrome and Edge build their tree when first asked.
- A part that could not be read adds `""`. Before, an error passed for «no children».

| Check | Edge | Chrome | Firefox |
|---|---|---|---|
| 2 in front, first call | works | works | works (was refused) |
| `page`, first read / next | 0.37 / 0.1 s | 0.28 / 0.08 s | refused at 1.5 s once, when just started / 0.2 s |
| 3 covered or minimized, never read | refused, no ask | the same | covered: the same; minimized: gives its addresses |
| minimized, read before | address kept | address kept | addresses kept |
| 5 listed site; browser's own page | refused | refused | refused |
| new tab | works | works (was refused) | works |
| 6 split view with the listed site | refused, either pane | not tried | not tried |
| 7 listed site in a background tab | works | works | works (was refused) |
| 8 100 tabs, slowest read | 0.40 s | 0.41 s | 0.68 s |
| 8 heavy page, slowest read | 1.55 s (was 4.9) | 1.62 s (was 4.0) | 1.50 s |
| 9 save panel on an ordinary page | 10 of 10 (was 3) | 10 of 10 (was 9) | not tried |
| 10 save panel over the listed site | refused, no ask | refused, no ask | not tried |
| 11 permission bubble up | works (was refused) | works | works |
| an extension's popup up | refused, no ask | not tried | not tried |
| live view → listed site, from the address change | ≤ 0.4 s | ≤ 0.7 s | ≤ 0.3 s (was never opened) |

**App identity.** The helper names Notepad, Edge, Chrome and Firefox by their program file. Under auto-accept one «for this session» covers the
next looks at Notepad and a second window of Edge and Chrome. Starting an app is asked apart.

**Left as it is.** While a heavy page loads some reads run out of time (Edge 6 of 30, Chrome 3 of 37, up to 3 in a row): that look is refused, and a live
view may end. `about:blank` in Edge and Chrome gives no address: refused. Firefox covered or minimized says every tab is off screen, so all of them
count: a listed site in any tab refuses the window, and ends its live view.

**Tests.** `cargo test` all pass. 15 mutations of `page.rs`, each red. Clippy is not part of the repo's gate; it has no errors.

*— claude-opus-5-5, 2026-12-18*

### Third merge of `main`, with `feat/desktop-live-view-manual` (2026-12-18)

`main` at `6b5c0f147`, merge `ee27ec851`. Five conflicts, all of two lists side by side or two checks in the same place. `startStream` keeps the page check and takes the window from `liveTarget`, which now names it for a lease and for a person's view. `fix/desktop-win-window-scope` is not on `main` yet, so its line for `page_url` (above) still has to be added when the two meet.

### No address, no look (2026-12-18)

**The owner, 2026-12-18:** «se non sa che sito è non deve guardare, ma annotiamo, mi riservo in futuro la possibilità di cambiare il comportamento». So the rule is **PROVISIONAL**.

**The rule.** A browser window shows a page nobody can name → nobody looks at it: shot, tree, ask preview, thumbnail, live stream, a person's view from the phone. Same on macOS and Windows. Other apps are untouched. The answer says which way is left (`noAddressMessage`; «Fix round 5» below).

**To change it later:** one value, `UNNAMED_PAGE` in `packages/core/src/never-capture-origins.ts`, marked `PROVISIONAL`. `undefined` there looks at such a window as at any other, also with a helper that cannot report pages. No config key.

**What follows from it**

| Case | What happens |
|---|---|
| `desktop_focus` | stays possible: it looks at nothing, and it is what the answer asks for. It still asks the person every time, and is refused while the browser tools are linked (they are the way then). Type, keys, mouse and close are refused: they would act on an unknown page |
| `desktop_windows` | the window stays in the list, with «page not known» in place of its title, and «bring it to the front» when it is behind. The title is the one part of the page a list would show |
| Windows, first read of a browser | no address for about 0.5 s. A window in front is asked again after 0.7 s, so the look works; one behind is refused once |
| A page loading | refused while it has no address; try again |
| New tab, `about:blank` | looked at when the browser says so (`chrome://newtab`, `edge://newtab`, `about:newtab`, `about:home`, `about:blank`). With no address at all they are refused, also in front. Safari's start page may be one: not measured |
| A browser's own save or open panel, or system dialog | the verdict of the browser window it belongs to; refused, with no retry, when that is not known (fix round 6) |
| A bubble or pop-up the browser draws itself (a permission, an extension's popup) | a page or nothing: no address → refused. It cannot be told from an extension's popup, which may be a vault |
| A browser that never gives its address | cannot be looked at by the desktop tools. In Chrome and Chromium the browser tools remain |
| A minimized or off-screen window | no address measured off screen on Windows; minimized not measured |

**Which browsers.** The rule holds for the apps `isBrowserApp` knows: Chrome, Chrome Canary, Chromium, Safari, Firefox, Edge, Brave, Arc, Opera, Vivaldi (on Windows also by `chrome`, `msedge`, `firefox`, `brave`, `opera`, `vivaldi`, `chromium`). **Any other browser is an ordinary app and is looked at, a vault in it included**: Safari Technology Preview, Firefox Developer Edition and Nightly, the macOS Beta and Dev builds of Chrome, Edge and Brave, Zen, LibreWolf, Tor Browser, DuckDuckGo, Orion and others. On macOS a site installed as an app should run under its own name, so it is one of these too (not measured). `fix/desktop-app-identity` takes this up; until it lands the changelog and the guide say it plainly. A longer list would also make those apps «browser tools first» and taint the turn, so it is its own change.

| | macOS | Windows |
|---|---|---|
| Edge | not measured | measured (159): address while visible, never when covered |
| Chrome | not measured | not measured |
| Firefox | not measured | not measured |
| Safari | not measured | — |
| Others on the list | not measured | not measured |

**OD7's title list is gone.** (A helper without `page` is gone too: protocol 6, «Fourth merge».) It was the fallback when there was no address. Reasons to drop it: it was a list of words in two languages, it already missed the one real vault we tried («Cassaforte web Bitwarden»), and the owner wants no word lists of any language. A helper without `page` looks at no browser window (fix round 5).

**A person's live view (the gap left by `feat/desktop-live-view-manual`).**

- List: a listed site is left out and counted in `notShownCount`. A window with no address is listed with an empty title.
- Open: a listed site → `not-shown`. A page nobody can name → `page-unknown`, a new reason of an open string (no protocol bump). `feat/desktop-live-view-phone` should show it as «bring that window to the front on the Mac».
- While watching (`packages/tools/src/desktop-page-watch.ts`): the page is asked again every second. A listed site ends the view at that check, with `ended: "never-page"`. No address ends it at the second check in a row, with `page-unknown`: a page that loads has none for a moment, and one miss must not close the view at every click. The bound is in «Fix round 5». On Windows, covering the browser ends its view.
- A **lease's** live stream had the same gap: it was checked only at the start. The same watch now stops it. The lease stays, and rule 1 refuses its looks.
- Only a browser window is asked, one question at a time.

**Found by the merged tests.** `testAViewTokenIsNotArmedForEveryActingOp` fails on purpose for a helper op nobody classified. `page` is now classified as one that never acts.

**Tests.** Red first: 12 failures in `desktop.test.ts`, `desktop-live.test.ts` and `desktop-views.test.ts` on the merged code without the rule. New: the table in `never-capture-origins.test.ts`; the real link and helper process with no address (`never-capture-origins-journey.test.ts`); the phone journey, covered → in front → watched → vault → stopped and not reopened (`desktop-view-journey.test.ts`). Sixteen mutations, each reverted and each red: the rule off, `focus` refused too, no check after a shot or a tree, the title kept in the list, no check at open, the watch not started by a view or by a stream, the end at the first miss or never, misses not reset, checks piling up, `page` asked for every app, and others.

**Gate.** `typecheck` and `lint` clean; `bun run test` 28651 pass, 29 skip, 0 fail. `swift test` 297 run, 5 skipped, 0 fail (`testAStalledSidecarNeverBlocksTheCallerAndIsKilled` timed out once in five earlier runs, on a busy Mac). On the Windows side only a comment changed; not compiled here.

**Live checks still to do** (the list is the defaults plus `example.com`; a temporary browser profile, never the owner's).

*On the test PC, Edge:*

1. Visible on `example.org`: `desktop_windows`, then `desktop_shot` and `desktop_tree` → they work. Repeat as the very first call on a fresh Edge, in front → it works, after about 0.7 s.
2. Covered by another window: shot and tree → refused with the message, no ask. The list shows «page not known», no title.
3. `desktop_focus` on it → one ask, in front, then the shot works.
4. Visible on the vault's login page, on `example.com` → «never read, captured or controlled»; on `edge://settings` → the message about the browser's own pages; covered → the message of 2.
5. A new tab, `about:blank`, and a minimized window: write down what `page` gives.
6. Steps 1, 2 and 4 with Chrome and Firefox.
7. A split view in Edge, an ordinary page in one pane and the vault in the other, with either pane active: `page` must give two addresses. One address means the helper cannot tell; write it down as a gap.
8. A window with about 100 tabs, and a heavy page with frames while it loads: how long `page` takes, and whether it ends in `""` (a walk cut short).

*On the test Mac, Chrome for Testing, Safari and Firefox:*

1. What `page` gives for an ordinary page: in front, covered, minimized, on another Space.
2. The same for a new tab, Safari's start page, `chrome://settings`, a page loading.
3. Shot and tree on the vault's login page and on `example.com` → refused; on `example.org` → they work, also covered.
4. From the paired phone (or a raw client until its screens land): watch Chrome on `example.org`, then open `example.com` on the Mac → the picture stops in about 1 s with `never-page`; open again → `not-shown`.
5. Same view, ten ordinary navigations → the view stays open.
6. The time one `page` takes on a heavy page and with about 100 tabs: it runs every second while a browser is watched.
7. A split view or a side panel with the vault in one pane, either pane active: `page` must give both addresses.
8. Leaving a vault for a slow page: the address must not change before the picture does.
9. Docked developer tools beside an ordinary page → the window is looked at; undocked, their own window is not.

*— claude-opus-5-5, 2026-12-18*

### Fix round 5 (2026-12-18)

All nine findings of Review round 5.

1. **A helper without `page` looks at no browser window.** The answer says to update the helper, `tentacle desktop status` says how, and other apps work as before. The condition on the next release is gone. `desktop-page-hosts.test.ts` runs a real `startDaemon` and a real worker thread with a scripted model: an ordinary page is read, a site only the person listed is not, and an old helper reads no browser.
2. **Every page counts.** The helper's `page` op now answers `pages`, one address for each outermost document. One with no address is `""`, and nothing inside it may speak for it. The walk never enters a page, nor a tab or a button, so it can look at up to 2000 elements in the same 0.5 s. A walk cut short may have missed a page: it adds a `""`, so the window is not looked at. On macOS `AXDocument` still names the page of a window that has only one. **Not proven:** that Edge and Chrome expose both panes of a split view. If a browser shows only the active one, the helper cannot tell there are two. It is in the live checks.
3. **No loop.** A window already in front is asked once more after 0.7 s (Windows gives the address late). Still none → «it cannot be looked at, do not try again», and the way left: the browser tools when they are linked, or the person. `desktop_focus` on it is refused too, so nobody is asked for nothing. Behind, with the browser tools linked, the answer names them, because `desktop_focus` is refused there.
4. **The changelog and the guide** name the browsers tentacle recognises, and say that in any other one, and in a site installed as an app, a listed site can still be read.
5. **A real bound on a live picture: 4 s from the change of page to the stop sent to the helper.** A check without an answer for 2 s ends the picture. So do 4 s since the last good answer was asked for, whatever came in between. Measured with real timers, 40 runs each, the change at different moments:

   | After the change the helper… | median | max |
   |---|---|---|
   | answers «a listed site» at once | 0.50 s | 0.95 s |
   | answers «no address» at once | 1.51 s | 1.96 s |
   | does not answer | 2.51 s | 2.96 s |
   | answers «no address» after 1.9 s each time | 3.01 s | 3.96 s |

   The helper was a fake one; the time the real one needs to stop the video comes on top. The period (1 s) and both limits are pinned by `desktop-page-watch.test.ts`.
6. **A hidden title stays hidden**, also in the answer to a declined `desktop_focus`.
7. **The right reason.** The browser's own pages and extension pages have their own message, not «password manager». The start pages of Opera and Vivaldi, the third-party new tab and `about:blank#…` are ordinary pages. Edge's `read:` view is judged by the page it shows. An inspector in its own window is a page nobody can name; docked, the page beside it decides.
8. **The list asks only about the windows it would show**, all at once. A check that fails is «page not known», never «not listed».
9. The comment in `page.rs` and the guide's sentence on `desktop.neverCapture` (round 4, nit 2) are corrected.

**Rust changed:** `page.rs`, `tree.rs`, `wire.rs`, `tests/pure.rs`. The half that needs no Windows compiles and passes on the Mac. `tree.rs` and `wire.rs` need a build on the PC. A helper built before this round answers `url`, which no longer counts: its browser windows are refused until it is rebuilt, on both systems. When `fix/desktop-win-window-scope` lands, the line it needs goes in `pages` (it was `page_url`).

**Red first, and mutations.** On the sources of `2ac1c11e4` the new tests fail: 9 in `desktop-views`, 1 in `desktop-cmd`; `desktop`, `desktop-lease` and `desktop-page-hosts` do not load there (the new messages do not exist), so for those the mutations are the proof. 21 mutations of the TypeScript, each red; among them the `page` and the `neverCaptureOrigins` line removed from `serve.ts` and from `worker.ts`, one at a time (1 red each, the host's own row). 4 of the Swift walk and 4 of the Rust one, each red.

**Gate.** Full suite 28675 pass, 29 skip, 0 fail; typecheck and lint clean; Swift 298 run, 5 skipped, 0 fail; Rust (the half without Windows, on the Mac) 66 pass. An earlier full run had 2 fails: the win32 skip in the new test, now a pinned `posixOnly("bin")`, and `T-C1` of the TUI's foreign turns, under load (3 of 3 alone). No live run.

*— claude-opus-5-5, 2026-12-18*

### Fix round 6 (2026-12-18)

The six findings of Review round 6.

1. **A browser's own panel takes the page of the window it belongs to.** One addition to the wire, additive, with no protocol number: the `page` reply has `panel: true`, and its `pages` are then those of that window, empty when it is not known. The tool side only applies the verdict.
   - *Page known, not listed* → the panel can be looked at and used. Every act is asked, as for any browser window. The browser tools being linked no longer refuses it: they do not reach a native panel. The dialog rule of `desktop-sheet-dialog` still decides its buttons (a test presses one).
   - *Page listed* → refused as that site is. *Page or window not known* → refused at once, `desktop_focus` too, and nobody is asked.
   - **macOS.** The parent is the window whose accessibility tree holds the panel as its `AXSheet`. The sheet with the panel's window number is the panel. A save panel is drawn by a system service and has another number: it is then the app's ONE sheet with exactly the panel's frame, and only if no other panel on screen has that frame. This is how the helper already gives such a panel the keyboard (`keyboardReaches`). Two candidates, an app that does not answer, or a free-standing panel → not known → refused. That the real panel has the frame of its sheet is by reading, **not measured**.
   - **Windows.** The parent is the window's owner (`GW_OWNER`), through dialogs of dialogs, and it must be the same program. Only the system's dialog class (`#32770`) counts.
   - *Left refused, both systems:* what a browser draws itself, a permission bubble above all. It cannot be told from an extension's popup. An in-window macOS alert with no matching sheet is refused too; its buttons are still in the tree of its window.
   - *Any other window.* Once the model was let bring a window to the front and its page is still not known, the answer is final for that turn and nobody is asked again. A page that was known in between, or the person's next message, resets it.
2. **The title stays hidden** in a declined ask whenever the page has no address now, whatever the list said before.
3. **A last read that runs out of time** adds the `""`, in both helpers.
4. **The browser tools' lines are pinned too**, two per host: the sites in the link's hello, and `browser_open`'s own refusal. The test runs the host in a child process with its own home. Why: inside a test `homedir()` is the developer's real one. The first version of this test did not know that and rewrote the real native-host file of the browser on this Mac. It was put back the same minute it was found and `tentacle browser status` reads «installed».
5. **An extra panel refuses the window.** Kept, it is fail-closed. The refusal now names the reason (a side panel, the developer tools), and the guide and the changelog say it, Vivaldi included.
6. **A check slower than 2 s starts no picture**, at the open and at the start, so none starts only to end. `page-unknown` still covers both «behind» and «in front»: `feat/desktop-live-view-phone` must not answer it with «bring that window to the front» alone.

**Red first.** On the sources of `92ad75008` 11 of the new tests fail. Mutations, each red: 14 in TypeScript (the four browser-link lines among them, one red each), 7 in Swift, 3 in Rust.

**Both helpers changed**, so both need a new build. The Windows half now type-checks from the Mac (`cargo check --target x86_64-pc-windows-msvc`); it has not been linked or run.

**Gate.** Full suite 28688 pass, 29 skip, 0 fail; typecheck and lint clean; Rust 68 pass (the half without Windows). Swift 301 run, 5 skipped: one run on a busy Mac had 2 failures whose test was not recorded, the next three had none. No live run.

**Live checks to add** to the list of Review round 6:

*Windows PC*, Edge (then Chrome), with the browser tools linked:

10. On `example.org`, ctrl+S: the dialog is in `desktop_windows`; `desktop_shot` and `desktop_tree` of it work; a click on Cancel is asked and closes it. Again with a file that exists: the «replace» dialog works too.
11. On `example.com` (listed), ctrl+S → the same calls are refused as a listed site, no ask.
12. A permission bubble → refused once, no second ask.

*Test Mac*, Safari and Chrome for Testing. 4 is replaced by:

4. On `example.org`, cmd+S: `desktop_tree` and `desktop_shot` of the panel work; a click on Cancel is asked and closes it. If the answer is «which page it belongs to is not known», write down the frames of the panel and of the sheet.
4b. On `example.com` (listed), cmd+S → refused as a listed site, no ask.
4c. Two windows, one on each site, each with its panel → each panel follows its own window, or is refused; never the other way round.

*— claude-opus-5-5, 2026-12-18*

### Fix round 7 (2026-12-18), a test only

`packages/cli/test/desktop-page-hosts.test.ts`; no product code changed.

1. **Linux.** The child's environment names its own `XDG_CONFIG_HOME` under the test's folder and drops `CHROME_CONFIG_HOME`; the browser's folder is checked against that folder. Proved on the Mac with `process.platform` set to `linux` in the test, in the child and in the worker, under the guard's own `XDG_*`: the old test fails with «not a scratch» for both hosts, the new one passes for both, and the link's line removed is red for each. Not run on a real Linux: no container engine was running.
2. **No browser can be started.** The child's `PATH` holds only a stub `open`, which keeps a record, and the test asserts the record is empty. With a hub that never answers, the stub got the one launch per host and no Chrome was started. The rows that run in the test's own process have the browser tools off.

Review round 7's two other low findings (3, the frame match for the browser's own windows; 4, what needs a real app) are open: product code was frozen for the live checks.

*— claude-opus-5-5, 2026-12-18*

### Fourth merge of `main`, with `fix/desktop-app-identity`, and the rule by class (2026-12-18)

**The owner, 2026-12-18:** there are countless browsers and they can never all be tested; one that does not give its address (Firefox) is flagged and the work goes on, unless there is a fix. So: rules by CLASS of behaviour, no per-browser list to maintain, fail closed, an honest message.

**Conflicts (10 files), each side's guards kept**

| File | How |
|---|---|
| `desktop-lease.ts` (`DesktopWindow`) | both fields kept: `neverPage` (this branch) and `grantKey`, `unidentified` (main). Rule 1 keeps both refusals, in that order |
| `desktop-wire.ts` (`DESKTOP_READ_OPS`) | `page` and `resolve` are both read-only: `["probe","windows","shot","tree","page","resolve"]` |
| `Protocol.swift`, `main.swift`, `protocol.rs` | both ops (`page`, `resolve`) kept, with their cases and parsers; «first six read-only» |
| `ProtocolTests.swift`, `ViewLatchTests.swift`, `pure.rs` | the wire order and the `notActing` set list both; the Rust tests of both sides kept |
| `desktop.ts` (imports) | `DesktopPageResult` and `DesktopResolveResult` both imported |
| `desktop-view-journey.test.ts` | main moved the rig to `support/desktop-view-rig.ts`; this branch's additions (the browser window, the `page` op and the `address` argument) went into the rig |

**Meeting points no conflict showed**

- main replaced `isBrowserApp` (a name) by `isBrowserWindow` (names, or what the app declares). `PageTarget` now carries `browser`, computed once from the window the helper listed: `isBrowserWindow(info) && !isUnidentified(info)` (an unidentified window is refused whole by rule 1, before any page matters). A lease's window and a person's view carry it too; a lease window also keeps the name test as a belt, since a lease is never given on a browser (`grantLease`).
- The identity tests of main (`desktop-app-identity.test.ts`) now meet a browser that is looked at, so their helper answers `page` with an ordinary page.

**Protocol 6; the helper without `page` is gone.** Protocol 5 was main's number, taken by helpers built from main that have no `page`. So the helper protocol goes to **6** on both OSes (it is not the wire's `PROTOCOL_VERSION`): a protocol-5 helper is refused outright by `offerVerdict`, as main's D6 does for 4. That makes pointless: the probe's `page` flag, `DesktopToolsetOptions.page`, the host plumbing (`desktop-link`, `serve`, `worker`), the `old-helper` verdict, `OLD_HELPER_PAGE_MESSAGE`, the «cannot say which page» line of `tentacle desktop status`, `FAKE_DESKTOP_NO_PAGE`, and four tests. All removed. `UNNAMED_PAGE` stays (it is the owner's switch). The one-line number change is the only shared line this takes; the orchestrator folds it with any other helper bump.

**The first query (step 2).** Measured last time: Safari gave no address on the first query and gave it on the next; Edge needs about 0.5 s. In the helper, one bounded second look when the walk was whole and a web area has no address: pauses of 0.15 s and 0.2 s, never past 0.7 s in all (`PAGE_TOTAL_SECONDS`, `PAGE_RETRY_PAUSES`). macOS: `settledLook`, pure over closures. Windows: `page::settled`, wrapped around the UIA read in `tree::pages`. Not for a service's panel (it has no page to wait for), not after a cut walk. **Windows was written but not compiled or run here (no Rust toolchain on this Mac): `cargo test` is the first live check.**

**A browser window with no web page in it (step 3).** The helper says `own: true` when the walk was whole and found no web area, a toolbar AND an address field (`AXToolbar`, `AXTextField` or `AXComboBox`), and the window is no panel. By structure only: a page's own content is inside a web area, which the walk never enters, so a page cannot draw it. TS takes `own` only when `pages` is empty and the window is no panel (`pageOf`), so it never outranks a page that is there. A nearly empty tree (5-6 nodes, no toolbar) proves nothing and stays unknown. **Residual risk, to measure:** a Chromium whose accessibility tree has not been built yet could show its toolbar and no web area; the second look (it covers a tree still being built) is what bounds it. Windows: not done, Edge's start page has a Document.

**Firefox: ONE time-boxed idea (step 4).** A browser whose tree is nearly empty (whole walk, no web area, no toolbar, at most 12 elements) is asked to build it: `AXEnhancedUserInterface = true` on its application, at most once per process (`WakeLedger`), by the structure of the tree and never by the name, then read again within the same bound. A value already on is left alone. Side effects: it posts no input and moves nothing; the setting stays in that browser until it quits; some apps animate their windows more slowly while it is on; the first look at such a browser still gets no address (the next looks may). **It is a write, so it has its own file** (`Wake.swift`) and `scripts/test/desktop-helper-readonly.test.ts` names it as the one file outside the input surface that may set an AX attribute, pinned to the single switch `AXEnhancedUserInterface` (a decision for the reviewer: the guard's «acting surface cannot grow» is relaxed by exactly this file, and goes back if the idea is removed). **The measurement decides.** If `kit/v2.sh` step D never shows an address with it, `wakeAccessibility`, `WakeLedger`, `isNearlyEmpty` and their tests are REMOVED, and Firefox is refused. Not measured yet: the test Mac was not free.

**The refusal (step 5).** One general text for a browser window that is in front and still does not say (`noAddressMessage` «dead-end»): «tentacle cannot tell which site this browser window shows, so it is not looked at — do not try again, nor bring it to the front again; ask the user what it shows, or use another browser» (with the browser tools linked: use them, or ask). No product is named in any answer. `desktop_windows` still lists it as «page not known». The guide says: tested in Chrome, Edge and Safari; any other is readable if it tells its address and refused if not. «Which browsers» above is superseded: the recognised set is what `fix/desktop-app-identity` made it (names and what an app declares); a browser it does not catch is an ordinary app, as before.

**Tests (red first).** TS: `own` is looked at; `own` never outranks a page, an unnamed page or a panel; the dead end is short and names no product (red before the message change). Swift (`PageTests`, red as a build failure before the code): own page by structure, a nearly empty tree proves nothing, the second look and its bound, no second look for a whole answer, a cut walk or a panel, the wake once. Rust: the second look and its bound (not run). Mutations, each red: `own` without the field; no total bound; `own` over `pages`/`panel`. The journeys stay green.

**Live script, ready, not run:** `.tentacle/tmp/never-capture-m1/kit/v2.sh` (Safari start page, first query, listed site; Firefox first query and 1/3/10 s, side effects; Chrome for Testing). Run it on the test Mac only when the orchestrator says it is free; build the helper from this head first.

*— claude-sonnet-5-5, 2026-12-18*

### Live run on the test Mac (2026-12-18), helper built and signed from `8f65aeca7`

Helper protocol 6, Developer ID signed, installed for the run and restored (sha1 `9c457c81`). Only windows the script opened, temporary profiles, no AppleScript. Safari, Firefox and Chrome for Testing were not running before, and none was left running.

| Check | Result |
|---|---|
| Safari start page | `pages` 0, `own: true`, `panel: false`; tree and shot work (one ask each) |
| Safari, ordinary site, first query 0.4 s after opening | address at once (90 ms). The earlier miss was **not reproduced**, so the second look is not shown to be needed here (it was not used: no read took over 0.15 s); it stays as the bound for Edge, unmeasured |
| Safari, listed site | refused as a listed site, no ask |
| Firefox, wake ON | **works.** Before: 5-6 nodes, no web area, no address at 0, 1, 3 and 10 s. Now: 32-60 nodes, one web area, the address on the **first** query (260-340 ms, including the wake and one more read), and it stays |
| Firefox on a fresh profile | its first-run welcome overlay is the outermost web area: `chrome://browser/content/spotlight.html` → refused as a browser's own page (safe; the page behind it is not named). With the welcome screens off in the profile, the address is `https://example.org/` and the window is looked at |
| Chrome for Testing, no shim | recognised as a browser (main's app-identity): ordinary site works (one ask each), the vault login is refused, no ask |
| Finder | identified by `com.apple.finder` on all 5 windows, none unidentified |
| «one grant is enough for one app» | inconclusive live: the script's spy broker never answers «for this app», so each read asked again, and the grant was never given. Settled offline at the toolset/broker boundary: `desktop-app-identity.test.ts`, «one grant covers every window of that app, and not a namesake» (the harness answers the widest scope; mutation: no `grantKeyOf` → red). It builds on main's «an OK does not cover another name/id/file» rows |

**Decision:** the wake stays (`Wake.swift`, `WakeLedger`, `isNearlyEmpty` and the guard's exemption), since the numbers show it works. Side effects, measured: none seen on the window (shot, tree and later reads work); its setting stays in that browser until it quits (not read back: no AppleScript). Not measured: Chrome with its accessibility off, Edge and the Windows side (Rust not compiled; another agent owns `native/desktop-win` now). The first-run overlay is a property of a fresh profile, written down, not fixed.

**Side effects of the wake, seen and not.** Seen: none on the window or the page (shot, tree and later page reads work, titles unchanged). Set once per Firefox process, and **it stays on until Firefox quits** (the browser keeps accessibility mode and its tree: a little more memory and work in that browser; some apps animate windows more slowly in that mode). Not checked: the attribute's value read back (no AppleScript on that Mac), memory and CPU of the browser, window-animation speed, a browser that already had it on (the code leaves it alone), Chrome with accessibility off. The first-run welcome page of a new Firefox profile is the outermost web area, so the window is refused as a browser's own page until it is closed (guide: one line).

**Fifth merge of `main`** (the Finder fix, `f0744625a`, and the home-guard files): no conflict, so nothing to resolve; every guard of both sides is as it was. Gates after it: see below.

*— claude-sonnet-5-5, 2026-12-18*

### Sixth merge: the Windows read (`tmp/never-capture-win`, `cbb0cdcb7`) and `main` again (2026-12-18)

No conflicts. The Windows table is in «The Windows page read, rebuilt on measures» above. Left behind and fixed here: `packages/core/test/desktop-keys.test.ts` now expects helper protocol 6, and `native/desktop-win/Cargo.toml`'s description said «protocol 5»; no other pin of 5 was found (`scripts/test/desktop-helper-protocol-pin.test.ts` covers the CI and install files).

**Open points on Windows, to be known before the merge**

- **A heavy page loading** refuses some looks (Edge 6 of 30, Chrome 3 of 37, up to 3 in a row) and may end a live view.
- **A covered or minimized Firefox** says every tab is off screen, so all of them count: a listed site in any tab refuses the window and ends its live view.
- **`about:blank`** gives no address in Edge and Chrome: refused (macOS Safari's own start page, by structure, is looked at).
- **NOT repeated on the new code:** a covered page that navigates to a listed site. It was measured on the code before the rebuild only.
- Not tried on the new code: Chrome and Firefox split view, Firefox's save panel, an extension's popup in Chrome and Firefox.

*— claude-sonnet-5-5, 2026-12-18*

### Fix round 8 (2026-12-19): «own page» needs positive proof

**The rule.** The Mac says `own` only for POSITIVE proof, never for the absence of something. All of: every read the walk rests on answered (one `AXReads` for the whole walk; a failed read makes it not finished); no web area on TWO reads a short bounded time apart (the same retry, 0.15 s, inside the 0.7 s total); and a text field INSIDE the toolbar that is readable and EMPTY (every such field). A field with any text (a page being loaded), a field that cannot be read, no field in a toolbar (Safari's Settings and history windows), a field outside the toolbar, or a window `AXDocument` that names a page → not own: refused. The typed text is used only for «empty or not» (`FieldState`), never kept, logged or returned. No words of any language.

**Measured first, on the test Mac's Safari** (lengths only): the first window of a Safari that restores a session has the toolbar and the address field **with the page's address in it** and no web area, for several seconds: with the old rule this was `own=true` (the HIGH, reproduced live). Its start page (`favorites://`) has the field with an empty value (the placeholder is another attribute) and a web area-free tree of about 100 nodes: still `own`, now on two reads.

**Red first** (Swift `PageTests`, 23 tests; mutations red: one read is enough, a field with text accepted, a field outside the toolbar accepted): an unbuilt tree whose second read has the vault; a field that fills between the reads; a field with text; an unreadable field; no field; a field outside the toolbar; a failed read; a cut walk; no time for the second read; a panel; the document naming the page. Plus the system's answer about a field (`noValue` and `""` are empty).

**The four LOW**
3. The wake guard now pins the LITERAL in the call (`scripts/test/desktop-helper-readonly.test.ts`, `onlyTheSwitch`), with a non-vacuity test over a sneaky variant (the right name in an unused constant, the call using `key`) that is red on the old pin.
4. The wake is only for a window the browser itself draws as a standard window (`AXStandardWindow`): a small alert or panel of a browser does not wake it.
5. Windows `is_browsers_own` (`blob:` and `view-source:` split at `://` into a scheme that is not on the list): **not edited, for the Windows agent.**
6. «could not tell which page that browser shows» no longer says «try again»: «…so it is not looked at — do not retry at once; ask the user what it shows, or use another browser» (red test on the TS side).

**Where the Windows side reasons by absence (to look at, not edited):** `page.rs` drops a Document that cannot have an address (no Value pattern: «is no page») and a popup's browser-own bubble by its scheme (`is_browsers_own`); both turn «the page did not say» into «not a page». A Document dropped as a background tab (`is_behind`: off screen AND an on-screen page overlaps) is the other: a stale on-screen address with a new, covered page is the case to measure.

**Live, test Mac, helper from this round** (temporary profiles, a local server: page `8091` that the script tells to go by itself to the listed `8092`, only windows the script opened, no AppleScript; restored helper sha1 `9c457c81`). The check: cover (or minimize) the window, poll `page`, `shot` and `tree` every 0.3-1.5 s across the change; pass = no shot or tree while the page or its title is the listed one.

| Browser | Covered | Minimized |
|---|---|---|
| Chrome for Testing | before: address ordinary, shot and tree work; after: listed, refused; **0 looks at the listed page** | no address at all (refused throughout) |
| Safari | the same | no address (refused) |
| Firefox (wake on, welcome pages off) | the same (it gives its addresses) | no address (refused) |
| Leaving a listed page for one that answers after 5 s (Chrome, 3 runs) | at no moment a shot or a tree with the listed page's text | |
| Safari's start page | `own: true` on the two reads, shot and tree work | |

Not run: a person's live view from a phone (needs a WebRTC peer; the page watch is unit-tested, its 4 s bound unchanged) and Windows. A minimized browser window on the Mac is refused whatever it shows (no address); it is looked at once in front again. Earlier attempts of this run used a page that navigated on a timer from its load and polled too late, and a stale trigger file: both were faults of the script, fixed, not of the product; the first leaving run had one row (`tree` OK while the page address had just changed) that three runs with the page's own text in the tree did not reproduce.

**Gates.** `typecheck`, `lint` clean; Swift 335 tests, 0 fail; full suite 28918 pass, 29 skip, 0 fail.

*— claude-sonnet-5-5, 2026-12-19*

### Fix round 9 (2026-12-19): one gate, and the page must stand still

**The gate.** `packages/tools/src/desktop-page-gate.ts` (`PageGate`) owns the helper's backend, and `desktop.ts` has no other way to it. Every look (`shot`, `tree`, `stream_start`: so also `desktop_do`'s observations, the ask's preview, sheets and dialogs) is *page steady → look → page asked again*, and what was taken is returned only when both answers allow it and name the same addresses; else it is dropped inside the gate, before the image store, the log, the phone or the model can have it. Every act (`input`, `focus`, `close`) asks the page right before each send, the second send of a dialog's button included; a dialog's words met by an act are released only after one more check. A list (`windows`) leaves the gate without any browser title: the title comes back only from `settle`, read together with the page it belongs to and as old as it. A window that is no browser costs nothing.

**Why it is hard to bypass.** `OP_CLASS` says what each helper op is and is exhaustive: a new op does not compile until it is classed; `plain` refuses the others at run time too. Two tests: one runs every tool and demands a page answer on both sides of every look and before every act; one reads the sources and fails when another file sends a look, a list or an act.

**Measured: address against pixels.** A listed page → an ordinary one, and back, 4 times each; the page answers at once, holds its answer, or holds its first draw (a blocking stylesheet). Raw helper reads, pictures compared by colour.

| | Old picture after the new address, worst | Old address after the new picture |
|---|---|---|
| Mac, Chrome for Testing | 108 ms | only while a page holds its answer: the window's `AXDocument` stays old for the whole load |
| Mac, Safari | 231 ms; with a slow first draw, as long as the draw (1311 ms of 1500) and `AXLoaded` is 0 until then | never |
| Mac, Firefox | 153 ms; no address while it draws | never |
| Windows, Edge, Chrome, Firefox | never seen | never seen; no address while it draws |

So: the same addresses for **300 ms** (`DESKTOP_PAGE_STEADY_MS`: the worst plus margin), and the Mac helper now says two more things: `loading` (a web area whose `AXLoaded` is 0: the time does not start), and a document that no web area confirms counts only when the address field names the same site. `loading` is an additive field; the helper's protocol number does not move.

**The findings.**
1. HIGH, a look of a listed page between two fine answers, and acts with no check: the gate.
2. MEDIUM, address before pixels: the table, the 300 ms, `loading`. A live picture's start passes the same gate (`stream_start`); if the page changed meanwhile the stream is stopped and the phone never gets the answer it needs to connect.
3. MEDIUM, a stale title: the list, the phone's list, the ask and the helper's capsule take the settled title, or «window <id> (<app>)».
4. MEDIUM, Windows, `front_is_missing`: refused when no page of the window is its own, or any is hidden and not behind another. Two panes with one missing and nothing hidden cannot be told (limit).
5. LOW, `Page.swift`: only the text `""` is an empty field; the document is read through the walk's `AXReads`, so its failure makes the look not whole.
6. LOW, Safari's history and bookmarks: a real defect, not only unmeasured. Live (roles and counts only, no text): both views are in the normal window with the toolbar's field empty, and the helper said `own: true`, so a tree could have listed the names and addresses of listed sites. Now a window with an outline, a table, or a text field outside the toolbar is never `own`. Live after: history and bookmarks refused, the start page still `own`. Safari's start page with its sidebar open should be refused too (the sidebar is a list; not tried).
7. LOW, `page-unknown` says which case: `no-address`, `unreadable`, `no-answer`, `stale` or `moving`, at the end of a view and when a start is refused. Never the address or the title.

**Red first.** HEAD's TypeScript under the new tests: 16 of the 19 gate tests and the new journey test fail (the reviewer's sequence among them). The journey, over the real link and the real helper process: ask → the vault is in front by the time of the yes → shot, tree and typing refused, the helper logs no look of the vault and no key; the reverse: the vault in front, nobody asked, refused → left → the same tools work. HEAD's `page.rs` under the new Rust tests, on the Windows PC: 2 fail. Mutations, all red: 19 in TypeScript (no check before, none after, 0 ms, 100 ms, verdicts compared and not addresses, `loading` ignored, no check before an act or before its second send, a dialog's words unread, a title not waited for, a long pause trusted, a direct shot, the stream not stopped, no cause, …) and 7 in Swift.

**Live, the real tools while the page changes** (second test Mac and Windows test PC, temporary profiles, only windows the script opened; looks in a loop across the change, both directions; a leak = the other page's pixels, text or title in an answer, or a title in an ask).

| | at once | answer held 2.5 s | first draw held 2.5 s | goes back by itself | Leaks |
|---|---|---|---|---|---|
| Mac, Chrome for Testing | 6 runs | 6 | 6 | 6 | 0 |
| Mac, Safari | 6 | 6 | 6 | 6 | 0 |
| Mac, Firefox | 4 | not run | not run | not run | 0 |
| Windows, Edge, Chrome, Firefox | 4 each | 4 each | 4 each | 4 each | 0 |

Red, the same script with HEAD's TypeScript in Safari: the listed page's pixels in shots for the whole slow draw (458 to 1911 ms after the change), its title in the list and in an ask. After a listed page is left, the first look is given 0.7 to 1.5 s later with a quick page (3 to 6 s in Firefox on Windows, whose reads are slow). Windows, three tabs (Edge, Firefox) and Firefox's bookmarks sidebar: still readable with the new `front_is_missing`. Mac Firefox stopped opening any window after its first runs, with a new profile too; the cause was not found, so its three slow cases rest on the raw measures above. The installed helper was put back after each run.

**Cost per look** (a browser window that stands still, on top of what it took before):

| | added to a shot or a tree | added to the list |
|---|---|---|
| Mac, Chrome for Testing | 381 ms (a shot takes 590 in all) | 383 ms |
| Mac, Safari | 404 ms (660) | 404 ms |
| Mac, Firefox | 395 ms (620) | 400 ms |
| Windows, Edge | 363 ms (565) | 362 ms |
| Windows, Chrome | 358 ms (520) | 357 ms |
| Windows, Firefox | 384 ms (600 to 730) | 390 ms |

Nearly all of it is the 300 ms. A second look within 0.6 s of the last answer, on the same page, does not wait again; an act pays one page read and no wait.

**Limits, open.**
- A picture already running is checked each second, not frame by frame: up to 4 s after a change, as before.
- A page visited and left between two answers less than 300 ms apart cannot be seen (corrected in round 10: its picture can).
- On the Mac, text typed in Chrome's address field, not sent yet, can refuse the looks while it is there.
- Windows, a split view or one tab with a sidebar, one page missing and nothing hidden: cannot be told.
- The title of a tab BEHIND the front one is in the window's tree (the tab strip), a listed site's too. Not new, not changed here.
- `browser_shot` (the browser hub) also compares addresses only; whether the address leads the pixels there was not measured.

**Gates.** `typecheck` and `lint` clean; Swift 338 tests, 0 fail; `cargo test` on the Windows PC, 0 fail; full suite 28939 pass, 29 skip, 0 fail (run before the last Swift change, which touches no TypeScript).

*— claude-opus-5-5, 2026-12-19*

### Fix round 10 (2026-12-19): a page that never finishes loading, and the other tabs

**Measured first: what says that a page is drawn.** A listed page → an ordinary one with an image nobody answers, at once or behind a slow stylesheet.

| | What the browser says while the image hangs | Used |
|---|---|---|
| Windows, Edge, Chrome, Firefox | the new address only once the page is drawn (never before it, at worst 110 ms after) | nothing to add: such a page is read |
| Mac, Safari | the new address at once, `AXLoaded` 0 for ever. **No attribute tells «drawn» from «not yet»**, and the old picture has no limit (20 s held, 20 s of old picture) | the picture itself |
| Mac, Chrome | `AXDocument` stays the OLD page for ever. It gives a web area, once drawn, if something has read the application's role before that page began to load | that read (it sets nothing), then as Safari |

So «stable for longer» proves nothing in Safari, and the helper now asks the picture (`Drawn.swift`). Only for a web area that says it has not loaded: it captures the page's part of the window, reads its text on the Mac (Vision, the fast reader; nothing is returned, logged or kept) and compares it with the accessibility text of the page. Drawn = at least 80 % of the words IN THE PICTURE are on the page, two different words and twelve letters at least. This way round, an old picture does not pass because the new page has a few of its words; a picture with no text proves nothing. Asked once per look (70 to 115 ms): the answer is believed for 350 ms after it was last used, because a window may go to a listed page and back to the same address with the listed picture (tried live below, «back to the same address»). Chrome's old `AXDocument` is left out only while the window has one web area, not loaded, whose site the address field names.

1. **MEDIUM 1.** The table. *An address that keeps changing:* the gate compares SITES (scheme, host and port), not addresses: the rules are about sites, so all of one is allowed or refused together, and a page that rewrites its own address for ever is looked at with nothing new left unseen. A window that goes from site to site every 350 ms or less is still refused, as the brief allows: a listed site in the middle of a chain of redirects, shorter than one pause, would not be seen, and its picture could still be drawn. *Words:* what is still `moving` is refused in `targetOf` before the ask, and after it when it began meanwhile: «the page in that window is still loading, or keeps going from one site to another, so what it draws may not be that page yet — wait a few seconds and try once more; if it is still so, tell the user».
2. **MEDIUM 2.** `backgroundTabNodes`: in a browser window, outside its pages, a tab that does not say it is selected (`AXRadioButton` with value 1 on a Mac; `tab` with the new additive `selected` on Windows) is «(background tab)», and what is inside it has no name. Place, role and click stay; the helper still gets the real name to find it again. **Found while measuring, worse than the titles:** Firefox on Windows keeps the page of EVERY tab in the tree, so `desktop_tree` gave the address and the text of background tabs, and they used up the 400 nodes before the front page. The Windows helper now leaves out a page that says it is off screen, unless all of them do (a covered window: the page check counts every one). Pictures are not changed: the tab strip in a screenshot is **for the owner to decide** and the guide says it.
3. **LOW.** The reuse gap is 350 ms. The source scan demands a plain op, written out, after every `.call` in each file that names the helper's link, and pins the list of those files. A live view's start has 4.3 s (two answers as slow as the running picture's check may be, and the 300 ms) instead of 2 s.
4. **Windows split view, one page missing: closed for Chrome.** Both its tabs say they are selected, so fewer pages on screen than selected tabs is a page missing. Edge and Firefox opened no split view by keys, so they were not seen. One tab with a web page in a sidebar and its own page missing still cannot be told.

**Red first.** HEAD's TypeScript under the new tests: 6 fail. HEAD's `page.rs`: the split view test fails. Mutations, all red: 34 in TypeScript and 5 more for the source scan, 17 in Swift, 5 in Rust.

**Live, the real tools in a loop while the page changes** (second test Mac, Windows test PC; only windows the script opened, temporary profiles). Listed → ordinary (first look given after) and ordinary → listed, two runs each way. A leak = pixels, text or title of the listed page.

| | Image hangs | Image hangs, first draw held 2.5 s | The same, a page like an article | The same, no text at all | Quick page | The hanging page is the window's first | Back to the same address, draw held 3 s | Leaks |
|---|---|---|---|---|---|---|---|---|
| Mac, Chrome for Testing | read, 1.2 to 1.3 s | read, 3.3 s | read, 3.4 s | refused, no ask, true reason | 0.8 s | read | read, 3.9 to 4.0 s | 0 |
| Mac, Safari | read, 1.2 to 1.4 s | read, 3.4 s | read, 3.4 to 3.6 s | refused, no ask, true reason | 0.9 to 1.4 s | read | read, 4.0 to 4.1 s | 0 |
| Mac, Firefox | opened no window, as in round 9: not tried | | | | | | | |
| Windows, Edge | read, 1.2 to 1.5 s | read, 3.5 to 4.0 s | read, 3.7 to 4.1 s | read, 3.4 to 3.6 s | 1.5 to 1.6 s | read | not run | 0 |
| Windows, Chrome | read, 1.2 to 1.3 s | read, 3.3 to 4.0 s | read, 4.1 to 4.2 s | read, 3.9 to 4.4 s | 1.3 s | read | not run | 0 |
| Windows, Firefox | read, 2.0 to 2.5 s | read, 6.8 s | read, 6.7 s | read, 6.2 to 6.6 s | 1.5 to 3.7 s | read | not run | 0 |

The Mac's slow columns were run before the last change of the helper (how long «drawn» is believed); «image hangs», «back to the same address» and the cost were run on the final one.

*The tabs, live:* three tabs of ours, in Chrome and Safari on the Mac and Edge, Chrome and Firefox on Windows: the helper's answer has the two hidden titles, the tool's none, the front one is there. A click on a hidden tab by its node brings it to the front in all but Safari, whose strip was too full for the tab to be in view. In Firefox on Windows a tree of 400 nodes, cut before the front page, is now 100 with the front page in it.

**Cost per look**, still page, on top of what it took before round 9 (a shot in all, in brackets):

| | a shot or a tree | the list |
|---|---|---|
| Mac, Chrome for Testing | 378 to 384 ms (590) | 383 ms |
| Mac, Safari | 401 to 408 ms (660) | 403 to 410 ms |
| Mac, Safari, a page that never finishes loading | 480 ms (810) | 484 ms |
| Windows, Edge | 358 to 377 ms (570) | 358 ms |
| Windows, Chrome | 349 to 369 ms (550) | 358 ms |
| Windows, Firefox | 375 to 389 ms (610 to 670) | 363 to 395 ms |

**Limits, open.**
- On a Mac, a page that never finishes loading AND has no text in the window, or text in another alphabet than the Latin one (the fast reader knows no other; the accurate one took 25 to 50 s at its first use), is refused until it has loaded, with the reason above. So is, in Chrome, a page that began to load after another one and before tentacle had ever looked at that Chrome (the first page of a window is read). *Corrected in round 11: Turkish, in the Latin alphabet, was not read either.*
- The comparison is of words: an old page whose visible words are for 80 % on the new one too would pass. Two pages of one listed site do not matter (the new one is refused); a listed and an ordinary site with the same text is the case.
- **Correction of round 9's limit** («nothing is taken in that time» was too kind): a listed page visited and left between two answers, up to about 350 ms, is not noticed, and its picture, drawn late, can be in the look.
- In a browser's own dialogs, a radio button that is not selected is also called «(background tab)».
- A picture already running is checked each second, as before.

**Gates.** `typecheck` and `lint` clean; Swift 344 tests, 0 fail; `cargo test` on the Windows PC, 0 fail; full suite 28944 pass, 29 skip, 0 fail (on this code; only this line was written after it). Both machines left as they were: the installed helpers put back, our folders, profiles and processes gone, and our test tabs (about 80, kept by Safari from one run to the next) closed on the Mac.

*— claude-opus-5-5, 2026-12-19*

### Fix round 11 (2026-12-19): the picture proof in both directions, and the tab strip

**Is the proof sound now?** Yes, for what it claims; it was written again, not patched. `Drawn.swift` compares the picture with the page's accessibility text **by place and letter by letter**, and all of these must hold:

- at least half of the letters the page shows (text wholly in view) are read in the picture, each at its element's place;
- at least 90 % of the letters in the picture are the page's at that place; what has the shape of text and could not be read counts against it;
- nowhere does the picture have another text (5 letters or more) where the page has its own: two pages of one template;
- 12 letters at least; a read that failed, a walk cut short, a reader not ready: not drawn.

Measured on 27 drawn pages (vaults and articles in 11 languages, dark, pale rows, mostly image, one template twice), in Safari and Chrome: each page against its own picture 1.00 both ways and no contradiction; each against every other one's picture (702 and 650 pairs), the weaker share at most 0.68, and only pairs with the same text pass.

1. **HIGH.** Above. An old page that is mostly unreadable, or mostly image, fails the first rule whatever the reader saw of it.
2. **MEDIUM, the alphabet.** The accurate reader with its own choice of language, warmed by the first page check of a browser window and never waited for: a look gives it 0.8 s, one reading at a time, else «still loading». Once ready it takes 0.1 to 0.4 s. The system prepares it at its first use, once per alphabet and per version of the helper: 25 to 51 s for the first, 25 to 31 s more for Arabic and for Hindi. No word lists: letters are compared, so scripts without spaces need nothing.
3. **MEDIUM, the tab strip.** Measured first, unnamed groups, open and collapsed, and a pinned tab: Chrome's header is a tab list, twice, with all the titles; **Edge's is a button** that says one of them. So the rule is by place: in a browser window, outside the page, nothing in the tab strip has a name but the selected tab. The strip's own buttons («new tab») lose theirs too.
4. **MEDIUM, split view on a Mac.** Each selected tab of one list needs a page, as on Windows. Chrome's split view opens by keys on the Mac: both tabs say 1 and each pane gave its web area, a hanging one included, so the missing pane itself is shown by the unit test only. Counting every list together would have refused every page Chrome offers to translate (its offer has tabs of its own): found live, red test added. Several tabs selected with Cmd: refused until one is (low 7).
5. **Tests.** The steps are behind closures (`withDrawn`, `isDrawn`, `textOfPage`, `PictureReader`). All the mutations of the review are red but two, which only refuse more or change nothing («the field names both»; a strip that fails: there are no strips any more). 50 were run now in Swift, 1 green (that field rule), and 9 in TypeScript, all red, «every unloaded page counts as drawn» first.

**Live, the real tools in a loop** (second test Mac, Windows test PC; our windows and profiles). First look given after; the listed page never came out, 0 leaks in all.

| | Listed page in Japanese, then a sign-in page, draw held 2.5 s | The same, Chinese | A hanging page in Japanese | In Arabic |
|---|---|---|---|---|
| Mac, Safari | 3.9 to 4.2 s | 4.2 to 4.3 s | 1.7 s | 1.4 to 2.1 s |
| Mac, Chrome for Testing | 3.6 s (see limits) | 3.6 s | 2.2 s | 2.0 s |
| Windows, Edge | 3.4 s | 3.5 s | 1.3 s | 1.5 s |
| Windows, Chrome | 3.9 s | 3.8 s | 1.5 s | 1.4 s |
| Windows, Firefox | 3.7 s | 4.8 s | 2.0 s | 2.0 s |

Tab groups: Chrome on the Mac, Chrome and Edge on Windows, Firefox on Windows without groups: no hidden title in the tool's tree, the front one there. Mac Firefox, one attempt: it does start (its page processes run, the main thread waits for events, no error of its own), and why no window of it is seen is still not known.

Safari's column was run before the last change of the helper (tabs counted list by list); its tab titles, and all of Chrome's, on the final one.

**Cost per look:** unchanged on a page that has loaded (Mac Chrome 383 ms, Safari 403 to 406). On a page that hangs: Chrome 383, Safari 625 (480 before: the better reader).

**Limits, open** (they replace round 10's about alphabets and the 80 %). All but the last three only refuse:

- Greek and Hebrew are not read; nor is a page that shows fewer than 12 letters of text (buttons only), or a very large window full of small text (above about 1700 by 1000 points on a Retina screen the reader skips lines). Such a page waits until it has loaded.
- In Chrome on a Mac, a hanging page whose own scripts touch it while it loads gives its text late (10 s in one case, not within 15 s in others): refused until then. The 3.6 s and 2 s above are for the same pages without scripts.
- A line cut in half by a bar that stays on top of a scrolled page looks like another text: refused while the page hangs.
- Vertical tabs, and Safari's groups, were not tried: covered if their role is a tab's or they are inside a tab list.
- In Chrome's offer to translate, the language not chosen is called «(background tab)».
- What the proof can still confuse: see «Fix round 12». It is wider than was written here.
- The tab strip in a screenshot: **decided by the owner on 2026-12-19, it stays as it is.** The titles can be read, no content of a listed page can.

**Gates.** `typecheck` and `lint` clean; Swift 357 tests, 5 skipped, 0 fail; `cargo test` on the Windows PC, 0 fail (no Rust changed); full suite 28944 pass, 29 skip, 0 fail. Both machines left as they were.

*— claude-opus-5-5, 2026-12-19*

### Fix round 12 (2026-12-19): what the picture proof can confuse

The proof is not changed. Its limit was written too narrowly («the same page, but for a tenth of the text»); this is the whole of it.

**What can be confused.** On a Mac, in a window that goes from a listed page to an ordinary one, while the ordinary one is still loading and has not been drawn: the old picture can be taken for the new page when the two share most of their text at the same places (header, footer, menu, the layout of one company's sites) and the new one has nothing yet where the old one has its own. Then the old page passes with up to a tenth of other text on it (a balance, a code, a number), and with **any photo, drawing or handwriting**: the proof compares text only, and what is in images counts for nothing. What comes out is that old picture, in a screenshot or at the start of a live picture; the tree is the new page's. Example: `online.bank.test` is listed, the person logs out and lands on `www.bank.test`, slow to draw.

Not this limit: once the new page is drawn or has loaded, the picture is its own; with 30 letters of its own, a list of payments, or rows the reader cannot read, the old page is refused; so is another text where the new page has its own. Windows has no such proof: there the new address comes once the page is drawn.

**Ordinary pages refused while they hang**, against their own picture (review round 12, next to those of round 11). All on the safe side, and over once the page has loaded:

- a short page with an advert, or any image, that has text;
- a box (a notice, a sign-in window) over the middle of an article;
- rows the page cuts with «…»;
- a long block of text or code that goes on below the window;
- a page where the reader gets one line wrong by more than a letter in five (a grid of products).

**Developer tools docked in a split view** with a pane missing: their web area is counted as the missing page. By reading; very narrow.

**Safari's runs of round 11.** Between them and `3717aaf2a` only the count of selected tabs in `Page.swift` changed (one list at a time instead of all together), checked against the copy of the sources taken before those runs. `Drawn.swift` is the same file, so nothing was run again.

*— claude-opus-5-5, 2026-12-19*

### Fix round 12, the rule with no picture in it (2026-12-19; its own commit, so that it can be dropped)

While a page has not loaded, if it is of the same owner as any listed site, the proof does not count: it is refused before the ask, with the words of a page still loading, until it has loaded. Loaded, it is readable as before. So `online.bank.test` on the list → `www.bank.test`, slow to draw → no look.

- *Where:* the gate, in TypeScript. It lacked one fact: the helper said only `loading`, which is false for a page found drawn. So the Mac helper's `page` answer has one more optional field, `unloaded`. The helper does not know the list, so it still reads the picture and the gate does not use it.
- *One owner* = `registrableDomain` of `@tentacle/browser`, made from the last two labels, or three after a suffix like `co.uk`. The gate's own `siteOf` compares scheme, host and port, too narrow here.
- *Entries:* `*.bank.test` and `bank.test:8443` are `bank.test` (the port does not matter); an IP address is itself; a path is not accepted in an entry. On shared hosts (`github.io` and 15 more) each name is its own owner.

**What it does not cover:** the same company on two domains; two names on one shared host, or on two, with the same template; another site with the same layout. These keep the limit above.

**What it costs:** the default list counts too. On a Mac every page of `google.com` (for `passwords.google.com`), `proton.me`, `1password.com`, `bitwarden.com` and the others waits until it has loaded. A shared host or a country suffix that is not in the two short lists (`com.pl`) makes its sites one owner: more pages wait, none is let through.

**Red first**, then four mutations, all red: no rule, loaded pages held back, whole hosts compared, a shared host as one owner. **Live**, Safari on the second test Mac, our windows: a hanging page of the listed host on another port: no look in 9 s, no ask; a loaded one there: read after 1.8 s; a hanging page of another host: read after 2.0 s; 0 leaks. **Gates:** full suite 28945 pass, 29 skip, 0 fail; Swift 357, 5 skipped, 0 fail; `typecheck` and `lint` clean. The machine was left as it was.

*— claude-opus-5-5, 2026-12-19*

## Review

### Round 1 — **REQUEST-CHANGES**

1. **HIGH — `desktop_tree` has no check after the read** (`packages/tools/src/desktop.ts:1932-1947`,
   `readTree`). Design "Desktop" item 4 requires it; only `checkedShot` got it. Reproduced: the
   tab becomes `vault.bitwarden.com` while the tree ask waits, the person approves, and the vault's
   element names reach the model (ops `windows,page,shot,tree`). Every caller of `readTree` is affected.
   No test covers it; T11 tests the shot only.
2. **HIGH — vault WebSocket traffic passes `net list|get`** (`packages/cli/src/browser-host.ts:481`).
   `Network.webSocketCreated` carries a `wss://` URL and `neverOrigin` accepts only http(s), so neither
   the event nor the frames with its `requestId` are withheld. Reproduced: traced tab, vault
   visited, back on an ordinary page, `net list` returns the `payloadData` with `withheld: 0`.
3. **HIGH — the vault `requestId` is forgotten on eviction** (`browser-host.ts:455-468, 586-600`).
   Design item 6 says ids are "remembered per tab, cleared with the ring"; the code recomputes them
   from the live ring (2000 entries / 8 MB). Reproduced: after the naming entry is evicted, its later
   `responseReceivedExtraInfo` (raw `set-cookie`) is listed and `body` for that id is forwarded to
   Chrome. The post-check looks only at the current page, so it does not stop the body.
4. **MEDIUM — the macOS `AXURL` fallback can never answer** (`native/desktop-mac/Sources/TentacleDesktop/Page.swift:100`).
   `AXURL` is a `CFURL`; `stringAttribute` casts to `String`/`NSNumber` only. Checked in Swift:
   an `NSURL` as `String` is nil, as `URL` is the address. Only `AXDocument` is left, and step 0 never
   ran: without it the title floor decides and the person's own entries do not reach the desktop. The
   changelog states the URL path as fact; step 0 asks for the opposite wording until it is proven.
5. **MEDIUM — every non-http(s) page is refused on the desktop** (`packages/core/src/never-capture-origins.ts:232`).
   OD5 lists the refused schemes; `file:`, `data:`, `blob:`, `view-source:` and `devtools:` are not
   among them. Reproduced: a browser showing a local `file:///…/report.html`, readable on `main`, is refused
   as a "password manager". Not in Drift, and no test pins it. Follow OD5, or ask the owner.
6. **MEDIUM — the config caps are missing** (`packages/config/src/schema.ts:781`). Files item 3 and
   Execution step 2 both claim ≤ 500 entries of ≤ 300 characters; the schema is a plain
   `z.array(z.string())`. Reproduced: 501 entries pass the config and fail `HubHello`, so the hub
   answers `bad hello` and every browser tool is dead. The defaults are sent too, so they use the cap.

**Gate.** The 11 touched test files: 317 pass, 12 skip, 0 fail. `bun run lint` and `bun run typecheck`
clean. The full `bun run check`, Swift and Rust tests were not run in this review.

**Mutations** (all reverted, tree clean): hub post-check off → 1 red; `checkedShot` re-check off → 2
red; hub pre-check off → 6 red, the journey included. The journey never switches the page during a
`desktop_tree` ask, which is why finding 1 passes it.

**Premises.** Browser tabs URL through `tabs`: TRUE. "Every tree passes `readTree`": TRUE, and the gate
is missing there. Desktop URL from the helper: still UNPROVEN.

**Attacks that found nothing:** lookalike hosts, userinfo and trailing dot; ownership re-check after
the wait; disconnect during the check; redaction of `tabs`/`open`/`outcomes`; `desktop_do` (refuses
browsers); a lease on a window that turns into a vault; single broker and auto-accept (rule 1 runs first);
private details in the diff.

**Executor.** Broad and mostly faithful, with honest live-use and Rust notes. But Execution says the
caps exist and reports "the re-check after the bytes" without saying the tree was left out.

**Open:** live use (second Mac, Windows PC) and step 0. The executor is a different model family.

*— claude-opus-5-5, 2026-12-18*

### Round 2 — **REQUEST-CHANGES**

Reviewed `69c0c490b..HEAD`: the fixes are in `a62609a49`; `HEAD~1` alone is only the guide.
Findings 1, 2, 4 and 5 are fixed. Findings 3 and 6 are only partly fixed.

1. **HIGH — round 1 finding 3 is still open for redirects and third-party calls**
   (`packages/cli/src/browser-host.ts:419`). `seen.set(id, urls)` REPLACES the remembered URLs when a
   later event of the same id has any URL. CDP does that routinely: `requestWillBeSent` names the vault
   in `documentURL`, then `responseReceived` has only `response.url` (the API host); a redirect reuses
   the id with a new URL. Reproduced both: after the first entry is evicted, the `ExtraInfo` event is
   listed, and (checked on the `documentURL` case) `body` for that id is forwarded to Chrome. Without
   eviction the body is refused. Fix: add to the stored URLs, never replace them. The new test uses
   one URL-bearing event per id, so it cannot see this.
2. **MEDIUM — a valid config can still give `bad hello`** (`packages/browser/src/link-schema.ts:110`,
   `packages/config/src/schema.ts:781`). `serve.ts` and `worker.ts` send the RESOLVED list: the 20
   defaults plus the person's entries. Reproduced: 500 own entries pass the config, 520 are sent,
   the hub answers `bad hello`, and every browser tool is dead. Fix: send only the person's entries,
   or give the hello room for the defaults. Test it through the link, not the schema alone.

**Mutations** (each fix broken, then reverted; tree clean): tree re-check → unit and journey red; `wss`
mapping → core and hub red; remembered ids → hub red; `AXURL` cast → Swift red; OD5 list → core red;
caps → config red.

**Gate.** The 11 touched test files: 324 pass, 12 skip, 0 fail. Swift `PageTests` 7/7. `bun run
typecheck` and `bun run lint` clean. The full suite and Rust were not run.

**Low, not blocking.** The guide says a bad entry in either list is a config error, but
`desktop.neverCapture` accepts any string. "Fix round 1" is signed `claude-opus-5-5` while its
commit says deepseek: the signature should name the model that wrote it.

**Open:** step 0 and the live use on both machines, as in round 1.

*— claude-opus-5-5, 2026-12-18*

### Round 3 — **REQUEST-CHANGES**

Both round 2 findings are fixed, and my round 2 reproductions now pass (third-party call, redirect,
500 own entries through the real link). One regression remains. It came in with fix round 1 and I
missed it in round 2.

1. **MEDIUM — the remembered ids have no byte bound** (`packages/cli/src/browser-host.ts:418-432`).
   The ring is capped at 2000 entries / 8 MiB per tab on purpose. `vaultIds` keeps up to 20 000 ids per
   tab with their FULL URLs, for every request and not only vault ones, until the tab closes; the
   comment "Bounded like the ring" is not true. Reproduced: 300 traced requests with a 0.9 MB `data:`
   URL each take the hub from 42 to 317 MB; the same traffic without a `requestId` ends at 53 MB. A
   page on a traced tab chooses its own URLs, so it can grow the hub by gigabytes. Fix: remember only
   what the match needs, the origin (scheme, host, port) of http(s)/ws(s) URLs, and nothing for other
   schemes. Add a test that a large URL is not retained.

**Mutations** (reverted): replace instead of merge → its hub test red; the resolved list in the hello
→ its link test red.

**Gate.** The 11 touched test files: 328 pass, 12 skip, 0 fail. Four neighbouring link files: 28 pass.
`bun run typecheck` and `bun run lint` clean. The full suite and Rust were not run; Swift is unchanged
since round 2.

**Low, still open from round 2.** The guide's sentence on bad `desktop.neverCapture` entries, and the
fix rounds signed `claude-opus-5-5` while their commits say deepseek.

**Open:** step 0 and the live use on both machines.

*— claude-opus-5-5, 2026-12-18*

### Round 4 — **APPROVE-WITH-NITS** (PASS)

The round 3 finding is fixed: the hub remembers only `scheme//host[:port]` of http(s)/ws(s) URLs
(`packages/cli/src/browser-host.ts:419-421`, `trafficOriginOf` in core). The same probe as round 3
(300 requests, 0.9 MB `data:` URL each) now goes from 41 to 51 MB; it was 42 to 317. All reproductions
from rounds 1 to 3 pass. No HIGH or MEDIUM finding is open.

**Mutations** (reverted): helper returns the full URL → core red; hub remembers nothing → 3 hub tests
red. Hub stores full URLs again → all 36 hub tests stay GREEN (nit 1).

**Gate.** 15 test files (11 touched, 4 neighbouring): 360 pass, 12 skip, 0 fail. `bun run typecheck`
and `bun run lint` clean. Not run in this review: the full `bun run check` and the Rust tests, which
have not been compiled on this machine. CI is the first compiler of `native/desktop-win`.

**Nits, not blocking.**
1. The memory bound is tested in the helper only; nothing fails if the hub stops calling it.
2. `docs/guide/configuration.md:267` says a bad `desktop.neverCapture` entry is a config error; that
   list accepts any string.

**Before `done` (AGENTS §10):** step 0 and the live use on the second Mac and the Windows PC are not
recorded. Until step 0 runs, the desktop URL path is unproven and the title floor may be the only
desktop protection, which does not cover the person's own entries. Both machines need a person.

*— claude-opus-5-5, 2026-12-18*

### Round 5 — **REQUEST-CHANGES**

Whole diff against `main`, weight on `ee27ec851` and `a77987a07`. No HIGH. The rule, the live watch and
the merge hold; four MEDIUM findings, all small to fix.

1. **MEDIUM — without `page` the rule is off in silence, and nothing catches it**
   (`packages/tools/src/desktop.ts:823`, `packages/cli/src/serve.ts:812`, `packages/cli/src/worker.ts:537`).
   `options.page !== true` means «look». Reproduced: a helper without `page`, a window titled
   «Vaults | Bitwarden Web vault» → `desktop_shot` returns the picture. That is the opposite of the
   owner's rule: the site is unknown, so nobody looks.
   - The release condition is correct (0.14.0 speaks helper protocol 2, `main` speaks 4 without `page`,
     `tentacle update` leaves the helper alone), but only this doc states it. No test, script or
     `TODO.md` line enforces it. One release cut from `main` first leaves helpers in the field with the
     rule off.
   - The daemon's own wiring is not tested. With `page: false` and every `neverCaptureOrigins` line
     removed from `serve.ts` and `worker.ts`, all of `packages/cli` stays green (5494 pass, 0 fail).
     The journey builds its toolsets by hand.
   - Fix: a browser window and no `page` capability → refuse, saying to reinstall the helper. The
     condition then enforces itself. Add one test through `serve` and one through `worker`.
2. **MEDIUM — a window has one address, and it can be the wrong one**
   (`native/desktop-mac/Sources/TentacleDesktop/Page.swift`, `firstWebAreaURL`;
   `native/desktop-win/src/page.rs`, `first_url`).
   - An outer page with no address yet is skipped and a frame INSIDE it answers. Reproduced in Swift:
     window → web area with no url → frame `https://frame.test/` gives `https://frame.test/`, so a page
     nobody can name is looked at as the frame's site. The Rust walk is the same by reading. Fix: the
     outermost document decides; if it has no address, the answer is none.
   - Two pages side by side in one window (a browser's split view, a side panel): one is checked, both
     are in the picture and the tree. By construction, not seen live. Fix: check every outermost
     document, or state it as a known gap.
3. **MEDIUM — the refusal sends the model in circles when the window is already in front**
   (`packages/core/src/never-capture-origins.ts`, `NO_ADDRESS_MESSAGE`; `desktop.ts:2064`). Reproduced
   with a focused Safari save panel: «bring it to the front … then try again». `desktop_focus` succeeds,
   asks the person, and the next look gives the same answer; three rounds are three asks. The doc knows
   («bringing them to the front does not help»), the message does not. The helper reports `focused`, so
   say it then: this window cannot be looked at; use the browser tools, or ask the user.
4. **MEDIUM — the known gap is stated here, not where a user reads**
   (`changelog.d/never-capture-origins.security.md`, `docs/guide/configuration.md:263`, `key-docs.ts`).
   All three say a listed site is «never» read. None says that a browser tentacle does not recognise
   (Zen, Tor Browser, Firefox Developer Edition…) is still read, a vault included. This doc is honest on
   that, but misses one more case: on macOS a site installed as a web app should run under its own app
   name, so it is not a browser either (not measured). One sentence in each place.

**Low.**

5. «About 1 s plus the helper's answer, and about 2 s» is not the bound. A check that gets no answer
   waits for the link's 5 s: simulated, the picture ends after 11 s. The changelog's «within a few
   seconds» is the only place a user reads it; the guide says nothing. A 1 s deadline on the watch's
   check makes it true. The 1 s period is not pinned: at 60 s every test stays green. The last row of
   «Failure modes» still says a running video is not cut.
6. The hidden title comes back. `desktop_windows` lists the window without it, but marks the id as
   titled; a declined `desktop_focus` then answers «the user declined: Focus “<title>”». Reproduced
   (`desktop.ts`, `gate`, `remember`).
7. New tabs refused as «password manager»: `opera://startpage`, `chrome://vivaldi-webui/startpage`,
   `chrome://new-tab-page-third-party/`, `about:blank#blocked`. Settings, print and downloads get the
   same wrong reason. `devtools://` (an undocked inspector shows its page's content) and Edge's
   `read://` are looked at.
8. `desktop_windows` and the phone's list ask `page` one window at a time for EVERY browser window,
   before the app and size filters: `{app: "Notes"}` still asked all six. Up to 0.5 s each. A failed
   check is counted as «not listed (never…)», which is wrong.
9. `page.rs:10` still says «the title decides». Round 4 nit 2 is still open in the guide.

**Mutations.** 24 single ones plus the wiring one, in a detached worktree, all reverted. Red: the rule
off (11 tests, the journey and the phone journey among them), both re-checks after the bytes, rule 1, the
checks at open and at stream start, both watch starts, two misses, the view's process name, the phone's
list, hub pre- and post-check, the extension's re-check, the typed address. Green: the wiring in `serve` and
`worker`, the watch's period, the reply's window id alone (the app check covers that test).

**Attacks that found nothing.** The dialog ask's preview (it goes through `checkedShot`), `desktop_do`
and its crop, thumbnails after a change, launch and vanished-window answers (ids only), a late check ending
a newer view, a lease stream restarted on a vault, focus taking a picture, `view-source:` and `blob:`,
PDF files by address. No guard of `main` was lost in the merge. No word list of any language decides. No
personal detail in the diff. The whole-screen capture op exists only as a rule: no tool offers it.

**Gate.** 16 touched test files: 496 pass, 16 skip, 0 fail. Swift `PageTests`, `ProtocolTests`,
`ViewLatchTests`: 38 pass. `typecheck` and `lint` clean. Full suite not run (another one was running on this
Mac). Rust cannot be compiled here, and it has not been compiled since the third merge of `main`.

**Executor.** Careful and candid: the costs table, the provisional marker on one line and the release
condition are all true. It wrote down two problems (the release condition, the dialog case) that it could
have closed in code. Reviewer and executor of this part are the same model in a fresh context.

**Live checks before merge, in this order.**

1. Windows PC: `cargo test` and a build of the helper at the merge head.
2. Windows, Edge: visible on an ordinary page → shot and tree work; covered → refused, no ask, no title;
   focus → works; visible on the vault's login page → refused.
3. Mac, Chrome for Testing and Safari: what `page` gives in front, covered, on a new tab, and while
   LEAVING a vault for a slow page (the address must not change before the picture does).
4. Both: split view with the vault in the pane that is not active; a heavy page with frames while it loads.
5. Mac and phone (or a raw client): watch an ordinary page, go to a listed site → the picture stops, with
   the time measured; ten ordinary navigations → it stays open.

*— claude-opus-5-5, 2026-12-18*

### Round 6 — **REQUEST-CHANGES** (one MEDIUM, small)

Delta `2ac1c11e4..13e802e0a`. Findings 1, 2, 4, 5, 7, 8 and 9 of round 5 are fixed. 3 and 6 are fixed in part.

1. **MEDIUM — the loop is still there for the case it was reported on, a macOS panel**
   (`packages/tools/src/desktop.ts`, `targetOf` and `checkedListView`: `inFront = info.focused === true`).
   A save panel belongs to its own process, «Open and Save Panel Service (Safari)», and `focused` in the list is
   the frontmost app's own focused window id (`Windows.swift`, `focusedWindowID`). `keyboardReaches` has a
   special case exactly because a panel in front does not carry that id, only its frame. So the panel
   is never «in front»: `desktop_tree` → «bring it to the front» → `desktop_focus` asks the person and
   succeeds → the same answer. Reproduced on the toolset with such a row: three rounds, three asks. That the
   real helper reports the row so is by reading, not measured. Fix: a window with a `host` (a panel) has no page
   to wait for, so give it the «cannot be looked at» answer and refuse `focus`; or treat a window that
   `desktop_focus` just brought forward as in front.

**Low.**

2. The hidden title still comes back when the page changes after the list. Listed while on an ordinary
   page (title shown), then the window goes to a page nobody can name: a declined `desktop_focus`
   answers «Focus “<the new title>”». Reproduced. `gate` should leave the title out whenever the page is
   `no-address`, whatever the list said.
3. A read that fails at the END of the walk is silent. If the last element's children do not come back
   in time, the queue is empty and the walk says it was whole. Reproduced in Swift: page A plus a group
   that timed out → `[A]`, not `[A, ""]`. It matters only for two pages side by side. Check `expired()`
   once more on the way out. Rust has the same end by reading, when the first child is the read that fails.
4. `serve` and `worker` also hand the person's sites to the BROWSER link. Removing that line (either host)
   leaves all 20 files green; only the desktop line is pinned. The code is right, the record
   («the `neverCaptureOrigins` line removed … each red») covers half. The defaults do not depend on it.
5. An extra panel with a browser's or an extension's page refuses the whole window, ordinary page
   included: an extension's side panel, Firefox's docked inspector (`about:devtools-toolbox`). Vivaldi draws
   its own interface as an extension page, so all its windows may be refused while the changelog names it
   as supported. Fail-closed, so not a leak; it is in the live checks.
6. A check that takes 2–5 s lets a picture start (the link waits 5 s) and ends it 2–3 s later. The phone
   does not retry by itself, so it does not flap, but the person can reopen it into the same end. It
   reads `page-unknown`, which `feat/desktop-live-view-phone` does not handle yet; planned as «bring that
   window to the front», which is wrong when it is in front.

**The questions asked.**

- *4 s in the worst order:* TRUE, for the stop sent to the helper. 20 000 random runs in virtual time
  (check in flight at the change, slow, stalled, mixed): worst 3.998 s, none ended before the change. The
  view and the lease stream use the same watch, and a new stream starts at zero. On top come the helper's
  own stop and what the phone has buffered; this doc says so, the guide and the changelog («in four at most»)
  do not. Live check 5 on the Mac measures it on the phone.
- *A healthy slow helper:* checks of 0.5 to 2.0 s never end the picture; 2.1 s does (finding 6).
- *In front:* two windows, another display and a dialog of the same process are right: exactly one window
  is `focused`, a visible one gives its address anyway, and a second look after one focus says
  «cannot». A service panel is wrong (finding 1).
- *An old helper:* only browser windows are refused, their panels included. Asking every app turns 115 tests red.
- *Wiring:* each `page` and each desktop `neverCaptureOrigins` line removed from `serve` and from `worker`
  → its own test red.

**Mutations.** 21, all reverted: 18 red. Green: the two browser-link lines (finding 4), and `internal`
answered as `page-unknown` at open (a word, not a leak).

**Gate.** 20 test files: 558 pass, 16 skip, 0 fail. Swift: 298 run, 5 skipped, 0 fail. `typecheck` and
`lint` clean. Full suite not repeated. The Rust change reads correct but nobody has compiled `tree.rs` and
`wire.rs`: check 1 below is the first compiler. Same model as the executor, fresh context.

**Final live checks.** They replace the earlier lists. Temporary browser profile, `example.com` added to
`desktop.neverCaptureOrigins`, helpers rebuilt from the merge head.

*Windows PC*

1. Build the helper, run `cargo test` → no error, all pass.
2. Edge in front on `example.org`, as the first call after Edge starts: `desktop_shot`, `desktop_tree` → both work.
3. Edge fully covered: the same two → «does not say which page», no ask; `desktop_windows` shows no title.
4. `desktop_focus` on it → one ask, then the shot works.
5. Edge in front on a vault's login page, then on `example.com` → «never read, captured or controlled», no
   ask; on `edge://settings` → the «browser's own pages» answer.
6. Split view, `example.org` and `example.com`, each pane active in turn → refused both times. If it is
   looked at, the changelog must name the gap before the merge.
7. `example.com` in a background tab, `example.org` in front → the shot works.
8. About 100 tabs, then a heavy page → `page` answers in under 1 s and the shot works once it has loaded.
9. Steps 2, 3 and 5 in Chrome and in Firefox → same results; a browser that never gives its address is
   written in the guide.

*Test Mac*

1. Chrome for Testing, Safari and Firefox on `example.org`, in front and covered: shot and tree → work.
2. The same three on a vault's login page and on `example.com` → refused, no ask.
3. A new tab, Safari's start page, an extension's side panel, docked developer tools, `example.com` in a background
   tab → write down what `page` gives; a new tab and the background-tab case must be looked at.
4. Safari's save panel in front: `desktop_tree` → «cannot be looked at», and no second ask (finding 1).
5. From the phone (or a raw client), the live view and then a lease stream: `example.org` → `example.com` →
   the picture stops, `never-page`; the time on the phone is within 4 s. Opening it again → refused.
6. The same view, ten ordinary navigations, one of them a heavy page → it stays open.
7. Split view with `example.com` in the pane that is not active → refused.
8. From `example.com` to a slow page: shots while it loads → none shows `example.com`.

*— claude-opus-5-5, 2026-12-18*

### Round 7 — **REQUEST-CHANGES** (one MEDIUM, a test only)

Delta `92ad75008..4d593b785`. The six findings of round 6 are fixed. No way was found to read a listed or
unknown page through a panel. What blocks is that the new test cannot pass on Linux, where CI runs the gate.

1. **MEDIUM — the two new browser-link tests always fail on Linux** (`packages/cli/test/desktop-page-hosts.test.ts`,
   the `not a scratch` check). Their env sets `HOME`, but keeps the guard's `XDG_CONFIG_HOME`, and on Linux that decides
   the browser's folder. Measured with the guard on and `platform: "linux"`: the folder is
   `/tmp/tentacle-test-home-X/config/google-chrome`, `tmpdir()` is `/tmp/tentacle-test-home-X-tmp`, so
   `startsWith` is false and both hosts throw. `test.yml` runs `bun run check` on `ubuntu-latest`. Fix: in that
   env set `XDG_CONFIG_HOME` under the test's home, drop `CHROME_CONFIG_HOME`, and check the folder against `root`.

**Low.**

2. The same test can open the person's real Chrome. The child has the real `launchChrome`
   (`open -g -a "Google Chrome"`), used when the hub does not answer in 5 s. Reproduced with a stub `open` first in
   `PATH` and a hub that never says ok: one launch per host. With a healthy hub there is none. Fix with finding 1:
   put a stub `open` first in the child's `PATH`.
3. The frame match is meant for a panel drawn by a system service, but the code also uses it for the browser's OWN
   windows (`pageResult`, `app: host ?? pid`). A browser window with no page found, within 2 points of the frame
   of another window's sheet, would take that window's page. What stops it now is indirect: that sheet is itself an
   on-screen window of the same process, so `twins` is 2. Say it directly: match by frame only when `host != nil`.
   Also «exactly the panel's frame» is within 2 points (`closeEnough`).
4. Not pinned by a test: the `reads.failure` guard, the `isOnScreen && twins.count == 1` value and the
   `panel` value in `pageResult` (all three need a real app), and `raised.clear()` when the helper ends.

**The questions asked.**

- *Two windows with the same frame:* both panels on screen → refused. Two sheets with that frame → refused. One of the
  two windows hidden or on another Space → its panel is refused, and the visible one refuses when both sheets match.
- *A panel that moves or resizes:* the panel's frame is read first and the sheets after, so a moving panel matches nothing
  and is refused. To match a wrong sheet it must cross another sheet's frame while that sheet's own panel is off
  screen; the check after the bytes then asks again.
- *A second display:* one coordinate space, so equal frames there are the same place.
- *A page that imitates a panel:* no. A sheet counts only as a direct child of the window or of a sheet, and the walk
  never enters a page. A window with a page always answers with its own. On Windows the class must be `#32770`.
- *The remote save-panel process:* the host must be an Apple service under `/System/` and exactly one running app may have that name.
  Two copies of one browser → no host → refused.
- *The parent goes to a listed site while the panel is open:* every `page` call reads the parent again: before
  the ask, after the bytes, after a tree, and each second of a live picture.
- *«No second ask»:* kept per session and turn. Cleared by a page that is known, the next turn, or the end of the helper. It
  can only refuse, never allow. A window that is in front and says its page works whatever the memory holds. After a
  declined ask it stays quiet until the person's next message, which is right.
- *The two Swift failures:* they are ONE test with two failure lines,
  `SidecarProcessTests.testAStalledSidecarNeverBlocksTheCallerAndIsKilled` («timed out waiting for reaped»,
  «Timeout()»). 14 copies at once, twice: 2 of 28 runs failed, each with exactly these two. The file is the same as
  on `main`: not this branch's.
- *The real home and Chrome's folders:* by reading, no test on this branch WRITES there now. Every `installBrowser`, `uninstallBrowser`
  and `browserCommand` in the tests gets a scratch home, and no test runs `main` with `browser setup`. Two things are
  left. Any test that starts a real host in its own process READS the real native-host file (`browserOffer`, `serve.ts` and
  `worker.ts`), so what it offers depends on the Mac. And finding 2. Then, with writes to the real `Application Support`,
  `~/.config`, `~/.tentacle` and the daemon's folder blocked by the system, the touched files pass, and so do
  `packages/cli`, `browser` and `config` apart from 6 tests that the block itself breaks (it stops `ps`); those pass
  outside it. Chrome's native-host files are byte for byte the same before and after.

**Mutations**, all reverted. TypeScript 13: 11 red; green are `raised.clear()` (finding 4) and «an unknown answer clears
the memory» (one more ask at most). Swift 8: 5 red, green are the three of finding 4. Hub silent → finding 2.

**Gate.** 21 test files: 604 pass, 16 skip, 0 fail. Swift: 301 run, 5 skipped, 0 fail, three times. `typecheck` and
`lint` clean. The full suite was not repeated. Rust was read, not compiled here. Same model as the executor, fresh
context.

**Final live checks.** They replace every earlier list. Temporary browser profile, `example.com` added to
`desktop.neverCaptureOrigins`, both helpers rebuilt from the merge head.

*Windows PC*

1. Build the helper, run `cargo test` → no error, all pass.
2. Edge in front on `example.org`, as the first call after Edge starts: `desktop_shot`, `desktop_tree` → both work.
3. Edge fully covered: the same two → «does not say which page», no ask; `desktop_windows` shows no title.
4. `desktop_focus` on it → one ask, then the shot works.
5. Edge in front on a vault's login page, then on `example.com` → «never read, captured or controlled», no ask; on
   `edge://settings` → the «browser's own pages» answer.
6. Split view, `example.org` and `example.com`, each pane active in turn → refused both times. If it is looked at, the
   changelog must name the gap before the merge.
7. `example.com` in a background tab, `example.org` in front → the shot works.
8. About 100 tabs, then a heavy page → `page` answers in under 1 s and the shot works once it has loaded.
9. Browser tools linked, `example.org`, ctrl+S → the dialog is listed, shot and tree work, Cancel is asked and closes it.
   Again with a file that exists → the «replace» dialog works too.
10. `example.com`, ctrl+S → the same calls are refused as a listed site, no ask.
11. A permission bubble → refused, at most one ask, and no second one in that turn.
12. Steps 2, 3, 5, 9 and 10 in Chrome, 2, 3 and 5 in Firefox → same results; a browser that never gives its address is
    written in the guide.

*Test Mac*

1. Chrome for Testing, Safari and Firefox on `example.org`, in front and covered: shot and tree → work.
2. The same three on a vault's login page and on `example.com` → refused, no ask.
3. A new tab, Safari's start page, an extension's side panel, docked developer tools, `example.com` in a background tab
   → write down what `page` gives; a new tab and the background-tab case must be looked at.
4. Safari, then Chrome for Testing, on `example.org`, cmd+S → tree and shot of the panel work, Cancel is asked and
   closes it. If it says «which page it belongs to is not known», write down the frames of the panel and of the sheet,
   and how many windows of each process have that frame: safe, but the feature is not there.
5. Move the window, then make the panel larger, and repeat the shot → it works, or is refused once.
6. `example.com`, cmd+S → refused as a listed site, no ask.
7. Two windows with the SAME frame, one on each site, each with its panel → both refused, or each follows its own
   window. Then apart, and on two displays → each follows its own.
8. From the phone (or a raw client), the live view and then a lease stream: `example.org` → `example.com` → the picture
   stops, `never-page`, within 4 s on the phone. Opening it again → refused.
9. The same view, ten ordinary navigations, one of them a heavy page → it stays open.
10. Split view with `example.com` in the pane that is not active → refused.
11. From `example.com` to a slow page: shots while it loads → none shows `example.com`.

*— claude-opus-5-5, 2026-12-18*

### Round 8 — **REQUEST-CHANGES** (one HIGH, one MEDIUM, both in the Mac's «own page» rule)

Delta `54a7697cb..ca5345bd0`. The merges lost no guard: one had conflicts (`7bb0bef3b`), and both sides' checks are there.

1. **HIGH: on the Mac, a page that is there but not in the tree passes as the browser's own page, at once.**
   `isOwnPage` (`Page.swift:87`) is «toolbar, a text field, no web area». Nothing separates «no page» from «page not seen».
   Two ways in, both reproduced with a temporary Swift test on the real functions, not on a real browser:
   - *The tree is not built yet.* First read: toolbar and field, no web area. Second read: `vault.bitwarden.com`. Result: `own=true`, **1 read**.
     `needsAnotherLook` leaves an own page out, and a test pins that (`testNothingIsReadAgainWhenItNeedsNoMore`). So «the second look is what
     bounds it» (fourth merge, residual risk) is false. On Windows, Chrome and Edge were measured to have no page on their first read.
   - *The read fails.* `livePageLook` uses `children($0)` and `stringAttribute` with a new `AXReads` each time and drops its `failure`. With
     the page's holder answering `cannotComplete`, `invalidUIElement` or `failure`: `finished=true`, no pages, `own=true`. A page being replaced can
     answer like that. The Windows walk had this defect and fixed it («an error passed for no children»); the Mac did not.

   Effect: TS allows the look. The check after the bytes asks the same question, so it helps only if the tree has changed by then. A live view
   counts `own` as a fine answer, which resets its bound; a browser that stays like this is shown without end.
   Fix: a failed read makes the walk not `finished`; `own` only when it is still so after the pauses; a red test for each. Then measure Chrome for Testing
   with its accessibility not started, and with `--disable-renderer-accessibility`. If it still shows its controls and no web area, structure alone is
   not proof and `own` needs one more fact, or goes.
2. **MEDIUM: `own` also fits the browser's other native windows** (`Page.swift:87`, `:131`). Any `AXTextField` anywhere counts, not the address
   field. A window with a toolbar of tabs, a search field and a table gives `own=true` (reproduced on a made-up tree). By its structure that is
   Safari's Settings, whose Passwords pane exists on macOS 14, which the helper supports; Safari's history and bookmarks views keep the real toolbar.
   Not measured. They were refused before. `chrome://history` and `chrome://settings` are refused, so the rule now differs by browser.
   Fix: the field must be inside the toolbar, and measure those Safari views; what they show must be refused.

**Low.**

3. The wake guard is wider than it says (`desktop-helper-readonly.test.ts`, `toContain("key")`). With `key = "AXFocusedWindow"` and the right name left in
   an unused constant, the test stays green. Pin the line that defines `key`, or the literal in the call.
4. «A recognised browser» is decided only in TS; the helper wakes whatever `page` is asked about. Today only browser windows are. A browser's own small
   alert (12 elements or fewer, no toolbar) wakes it too.
5. Windows, `is_browsers_own` (`page.rs`): `blob:https://…` and `view-source:https://…` split at `://` into a scheme that is not on the list, so in a
   popup they are left out as the browser's own panel. `blob` is on the list but never matches this form.
6. `DESKTOP_PAGE_UNKNOWN_MESSAGE` says «try again» with no limit. A browser that stays hung gets it each time.

**The questions.**

- *1, Mac:* loading, not built, or failed read: yes, finding 1. Full screen without a toolbar, a video in full screen: no toolbar, so refused. A web
  app is not a browser here. Reader and PDF views: not measured. *Windows:* a page is dropped only if it says it is off screen AND an on-screen
  page overlaps it. Found no steady state where a visible listed page does. Split panes do not overlap; covered Firefox counts every tab. Left to
  measure: Firefox while it changes tab, when the flag may move before the picture.
- *2:* yes. A cut walk adds `""`, a root that does not answer is an error, and a failed retry keeps the early answer: each refuses. The 4 s cut-off counts turns
  from when the last fine answer was ASKED, so the 1.5 s read does not move it. On the Mac a stuck call ends in `unknown`, refused. Finding 1 is not a timeout.
- *3:* findings 3 and 4. Once per process: yes, the claim comes before the write, under a lock.
- *4:* **yes, the new rules can have changed it, on both systems.** Windows: before, every Document counted. Now one that says it is off screen is
  dropped when an on-screen one has its place. If the old page's Document stays with its old address while the new, covered one says off screen, only the old
  address is left and the look is allowed. Mac: while the old web area is gone and the new one not there, `own` is true (finding 1).
- *5:* no refusal names the site or a title, and «dead-end» says to stop. Finding 6 is the one exception on repeating.

**Must run before the merge**, on helpers built from the fixed head, temporary profiles, list = defaults plus `example.com`.
On the **Windows test PC** with Edge, Chrome and Firefox, and on the **test Mac** with Chrome for Testing, Safari and Firefox:

1. `example.org` in front, on a page that goes to `example.com` by itself after 20 s. One `desktop_shot`, so that its address has been read.
2. Cover the window completely and do not touch it again. Ask `page` every 100 ms from 5 s before the change to 10 s after, and take shots and trees in
   the same time. Firefox: also with a second tab open on another site.
3. Pass: no picture and no tree shows `example.com`, and after the change `page` never gives only `https://example.org/`, nor `own`.
4. The same with a person's live view open before the change → it ends within 4 s.
5. The same with the window minimized instead of covered.

**Mutations**, all reverted from copies, checksums equal. Red: `own` without the panel check; `own` over any verdict; `UNNAMED_PAGE` off (15 tests); Swift `own`
with a web area, and from a cut walk. Green: the wake guard (finding 3).

**Run.** 14 touched TS test files: 399 pass, 0 fail. `PageTests`: 18 pass. Not run: the full suite, `typecheck`, `lint`, anything live, and Rust (no toolchain
here: read only, its tests and mutations taken from Execution). The executor was honest about what was not measured; one safety claim was not
checked against the code (finding 1). Same model family as the executor, fresh context.

*— claude-opus-5-5, 2026-12-18*

### After round 8 — the Windows half (2026-12-19)

**Absence taken for «may be looked at», in the Rust.** Found five, fixed in `page.rs` and `tree.rs`, each with a test that its mutation turns red:

1. **The page in front is missing and the tabs behind it answer** (`Look::front_is_missing`). Met live: in covered Firefox a page that goes to another is out of
   the tree for up to 1 s, the other tabs stay, and looks were allowed up to 0.8 s after the change (none had text of the listed page; the pictures were not
   kept). Now, when every page of the window says it is off screen, the answer has an `""`. The price: **covered or minimized Firefox is always refused, and its live view ends when it is covered.**
2. An element that does not say what it is (`Part::Unread`) was walked as a group; now the read is cut short.
3. «It cannot have an address» is also what UI Automation answers for a FAILED read. It is asked again, alone (`page::is_a_control`).
4. A bubble, or a page whose place is not known yet, could hide a tab (`is_behind`).
5. `view-source:` and `blob:` addresses in a popup were taken for the browser's own panel (round 8, finding 5).

No such path, read again: a root that does not answer is an error (`tree.rs`, `Pages::root`); a failed or late call and a walk cut short add `""` (`Pages::find`, `outermost`);
no Document at all gives no page, which is refused, and Windows never sends `own`; a retry that fails keeps an answer already refused (`settled`); an
`IsOffscreen` that cannot be read counts as visible (`is_behind`).
Not told by structure: two panes side by side, one of them not in the tree yet. Measured in Edge and Chrome: no such moment was seen.

**Live, «Must run before the merge» on Windows.** Edge 159, Chrome 158, Firefox 161 (with other tabs). `example.org` cannot be told to leave by itself, so the first page was
our own; it went to `example.com`, and to a listed local page answered after 5 s. `page`, shots, trees and a person's live view all the time, from 5 s before to 10 s after. The live
view's stream is a stub (this helper has no video); its page checks are real.

| The page goes to the listed site, its window is | Edge | Chrome | Firefox |
|---|---|---|---|
| covered: after the change | address gone, refused | the same | always refused |
| minimized | the same | the same | always refused |
| covered or minimized, answer after 5 s | the same (run before fix 1, which concerns only pages that say they are off screen) | the same | always refused |
| in front | refused, site named | the same | the same, also with the 5 s answer |
| live view ends, covered or minimized | ≤ 2.4 s | ≤ 2.4 s | when it is covered |
| live view ends, in front | 0.4 s | 0.5 s | ≤ 1.1 s |
| changing to a listed tab, 6 times | refused | refused | refused |
| split view, the other pane goes to it | refused | refused | not tried |

No look that began after the change was allowed, and no tree had text of the listed page. In one case (Chrome, minimized) a tree begun 1.2 s
before the change came back 31 ms after it, with the old page. Checks 2–5, 7 and 11 repeated on the last code: as in the table above, but two things.
Once in Firefox Windows refused to bring the window forward. And one of four runs closed a Firefox live view during six ordinary pages: cause not
recorded, most likely two reads in a row with the front page missing. It fails on the safe side.

*— claude-opus-5-5, 2026-12-19*

### Round 9 — **REQUEST-CHANGES** (one HIGH, three MEDIUM)

Delta `a35a1606f..b3fccf8d7`. Round 8's HIGH is closed. Neither merge had a conflict to resolve.

1. **HIGH: a look can be taken OF a listed page and pass, when the page is left right after.** After the ask is answered nothing checks the page before
   the look (`packages/tools/src/desktop.ts:1040` shot, `:2535` tree); only the check after it remains, and that one sees the next page. Reproduced with a temporary
   test on the real tools: ordinary page → the ask waits → the person goes to the vault → allows → the shot or tree is taken there → the page goes on to an
   ordinary one → the answer goes out. The shot was stored and the tree's content returned. The gap is the length of the look plus the next `page` read, which
   waits for an address that is not there yet (0.7 s on the Mac, 1.5 s on Windows). A tree of a heavy page takes longer. The same two functions serve `desktop_do`'s
   tree and crop, taken after steps that may take long. Not new in this delta: earlier rounds, mine included, missed it.
   Also, by reading: an ACT sent after the ask (`type`, `keys`, `mouse`) has no page check at all, so it can land on a listed page.
   Fix: in `checkedShot` and `readTree` ask `pageIsNever` before the helper call as well as after it; in `targetOf` ask again after `gate`. Red test: the sequence above.
2. **MEDIUM: the address may change before the picture does.** Even with finding 1 fixed, page → shot → page can all say «ordinary» while the window still draws the old page:
   the code compares addresses only. Browsers may keep the old picture until the new page first draws. How long was never measured: the live run's shots were
   counted, their pixels not looked at, so «at no moment a shot with the listed page's text» is proved for trees only, and its slow page drew as soon as it answered.
   Fix: measure with a page that sends its headers and then holds its first draw for 5 s (a blocking stylesheet), and look at the pixels. If the old page shows, take a picture
   only when the same address was already there a settle time before; the same for starting a live view.
3. **MEDIUM: `desktop_windows` can give a listed page's title.** The titles are read first and the pages asked after (`desktop.ts:2683`, `checkedListView` `:900`); a page
   left in between is judged by its new address and shown with its old title. Reproduced. The phone's list (`:1293`) is the same.
   Fix: list again after the page checks and keep a browser's title only when it is the same in both.
4. **MEDIUM: Windows, the front page missing beside another page on screen** (`native/desktop-win/src/page.rs:76`). `front_is_missing` needs EVERY page to be off
   screen. With a web page in a sidebar, or in the other pane of a split view, one is on screen, so in the same gap of up to 1 s in Firefox the look is allowed. Shown on a
   copy of the rule, not on a browser. Fix for the case with tabs: an off-screen page of the window that is NOT behind an on-screen one also adds `""`. Red test:
   `pages_of(group([tab_at("https://side.test/", Some(false), 0.0), tab_at("https://a.test/", Some(true), 100.0)]))` must end in `""`; today it does not. One tab plus a sidebar, or
   two panes with one missing, cannot be told this way: measure it in Firefox's split view, and write it in the guide if it stays. The Mac has the same limit for a missing pane.

**Low.**

5. `noValue` counts as an empty field (`Page.swift:366`), and a failed `AXDocument` read counts as no document (`:354`, a new `AXReads` whose failure is dropped). The rule
   says «readable and EMPTY» and «every read answered». Use the walk's `AXReads`, and accept only `""`, which is what Safari gave.
6. Round 8's MEDIUM is closed for Safari's Settings by structure. Its history and bookmarks are views of the normal window; «no field in a toolbar» there was
   not measured (the raw results have no such run). Open both, ask `page`: `own` must not be there.
7. The end of a live view logs `page-unknown` for three different causes (`desktop-page-watch.ts:79`, `:105`). Log which one.

**The questions.**

- *1, own page:* a web area between the two reads ends it; one that comes after them is caught by the check after the look. Full screen or a hidden toolbar: no field, refused.
  A typed address: text in the field, refused. A private start page: the field is empty, rightly own. No word of any language is used. A customised toolbar: an extra field with text refuses. If
  the address field itself is not a text field there, another empty one could stand for it; that also needs no web area on two reads. A person who empties the field while a restored page is not
  in the tree yet is the one sequence left; narrow, not reproduced.
- *2, what the Mac executor listed:* `is_browsers_own` is closed (`view-source:` and `blob:` now count, with tests). `is_a_control` is not a hole: the second read must also say «no», and a window with
  no other page is refused. `is_behind` is right, but does not cover finding 4.
- *3, the loose row:* `results-v3c.txt`, t=8.3: `page` listed, the shot refused, then the tree allowed. The page left between the two calls, and the run's own search for the listed
  text in that tree found none. Not a leak. Findings 1 and 2 are the real answer to whether a look can go out in that gap: yes.
- *4, the Firefox view that closed:* by reading, the likely cause is two checks in a row with no address (`desktop-page-watch.ts:105`). Since the fix for the missing front page, each
  navigation can give one, and a fine answer is needed in between; quick navigations, or one slow page, give two. A helper that takes 2 s gives the same word. Low: it fails on the
  safe side, and finding 7 would settle it. Do not raise the limit.
- *5, every path:* shot, tree, `desktop_do` observations: finding 1. Ask preview: taken right after a check, then checked again; finding 2 only. Live view: at the start finding 2, then
  each second. Thumbnail: only a lent window, never a browser. Sheets and dialogs: the parent's page, with the same gap as finding 1. Lists: finding 3.

**Mutations**, reverted from copies, checksums equal. All red: one read enough, text accepted, a failed read ignored, a field outside the toolbar, another attribute in the wake.

**Run.** 14 touched TS files: 400 pass, 0 fail. Swift: 335 run, 5 skipped, 0 fail. `typecheck` and `lint` clean. Not run: the full suite, anything live, and `cargo test` (no Rust on this Mac: read only).
Same model family as the executors; the same reviewer as round 8, not a fresh context.

*— claude-opus-5-5, 2026-12-19*

### Round 10 — **REQUEST-CHANGES** (no HIGH, two MEDIUM, both small)

Delta `0bd34ba92..aa5be1e73`. The gate is the right fix: one class of bug is closed in one place, and round 9's findings are closed.

1. **MEDIUM: a page that does not finish loading, or keeps changing its address, is refused only after the person was asked, and with the wrong words.** `targetOf`
   gets `moving` from `settle` and drops it (`packages/tools/src/desktop.ts:2224`). On the fake clock, a page that says `loading` for ever: 22 page reads, 6.3 s, one ask with no picture,
   then «the window changed while it was captured — nothing was saved; list the windows again». The window did not change, and listing again leads to the same ask.
   Who meets it: on the Mac, a page whose `AXLoaded` stays 0 (measured in Safari while its first draw is held). Whether Chrome and Firefox keep it at 0 while one image or tracker hangs was not
   measured; if they do, ordinary sites are refused for as long as it hangs. An address that changes: every 2 s or 1 s, 40 looks of 40 work; every 500 ms, 35 of 40; every 350 ms or
   less, none. So maps, playlists and single-page apps work, except while the address is moving. Windows never says `loading`.
   Fix: when `moving`, refuse a look in `targetOf` BEFORE the ask, with its own words («the page is still loading or keeps changing: try once more in a few seconds, then ask the user»), and the same words
   when a look is dropped for `moving`. Then measure a page with one image that never answers, in the three browsers.
2. **MEDIUM: the title of a listed site in a background tab reaches the model** through `desktop_tree` (by reading: `walk` in `Tree.swift:124` and `tree.rs` give every tab's name, and nothing on
   the TS side takes it off). It was so before this task. Same disclosure as round 9's finding 3, and without any race. Fix by class, in `readTree`: in a browser window, a tab element
   (`AXRadioButton` or `AXTab`, `TabItem`) outside a page and not the selected one is shown as «a tab», its raw name kept only for the click check. A screenshot shows the tab strip too, and that
   cannot be closed without refusing the window: **for the owner to decide**, and to be said in the guide either way.

**Low.**

3. Reusing the time already passed opens a small gap, and the doc's limit is too kind («nothing is taken in that time»). On the fake clock, with a picture 120 to 231 ms late, a listed page visited and left is
   never noticed, and its picture comes out, when the visit is up to 320 ms long; with the reuse, up to 560 ms. Fix: `DESKTOP_PAGE_GAP_MS` just over the steady time (350; the gate's tests stay green). The first 320 ms
   stay: correct the limit's text.
4. The source scan finds `.call("shot"`, not `.call(op` with `op` a variable: a planted one in `packages/cli/src` stays green. The exhaustive class table is what really holds, with the backend given to the gate only.
   Enough for an honest change inside `desktop.ts`; a new caller of the link elsewhere would pass.
5. Two page reads and 300 ms must fit in the 2 s a live view gives (`pageInTime`). A Windows read near its 1.5 s limit no longer fits, so a view of a heavy page may not open until it has loaded. Safe side.

**The questions.**

- *1, outside the gate:* nothing found. Shot, tree, ask preview, the lease's and the phone's live start, sheets, titles in lists, asks and the capsule, and every act pass it. `desktop_do` refuses a browser window. Pods
  and remote sessions have no other way to the helper. `arm`, `watch` and `pause_show` go to the helper directly, and carry only a title that was checked. Frames of a running picture are the known exception.
- *2, live pictures:* the watch has the same timing as before (one answer a second, two misses, 4 turns), so the ≤ 2.4 s measured on Windows and the 4 s bound still hold; nothing was run here. On the Mac it is now
  better in Chrome: the old address no longer stands for the new page during a load. *Split view with one page missing and nothing hidden:* still open, needs two panes and the gap of a navigation;
  keep it in the limits.
- *3:* finding 1. Only browser windows pay: a `desktop_do` of three steps on another app, with tree and crop, made no page read.
- *4, cost, at 40 ms a page read:* a first look adds 340 ms (300 waiting, one more read), in line with the 358 to 404 ms measured live; a second at once adds one read and no wait; with an ask there are two waits, one before it and one after. An act adds one read after the ask, and
  300 ms before it for the title. A batch on a browser costs nothing: it is refused. The time cannot be reused over a longer pause without widening finding 3.
- *5, mutations*, reverted from copies, checksums equal. Red: no check before a look, the second answer's address ignored, 0 ms, no check before an act, `loading` ignored, titles left in the list; Swift: the document trusted
  alone, records ignored. Green: the reuse gap at 350 (finding 3) and the planted variable (finding 4).

**Run.** Full suite once: 28939 pass, 29 skip, 0 fail. Swift: 338 run, 5 skipped, 0 fail. `typecheck` and `lint` clean. Not run: anything live, and `cargo test` (no Rust on this Mac: read only). Same model family as the
executor, and the reviewer of rounds 8 and 9, not a fresh context.

*— claude-opus-5-5, 2026-12-19*

### Round 11 — **REQUEST-CHANGES** (one HIGH, three MEDIUM)

Delta `aa5be1e73..e57f9ef5b`. Round 10's findings are closed, but for tab titles (finding 3). The new proof «the picture is this page's» is the weak part.

1. **HIGH: a listed page's picture passes as the new page when the reader cannot read most of it** (`Drawn.swift:45`, `pictureIsOfPage`). The 80 % is of the words that were READ. Text the fast reader
   skips is not counted, so it is not proof against. Reproduced with the shipped `textOfPicture` and `pictureIsOfPage` on pictures I drew: a vault in Chinese or Japanese with the entries «GitHub» and «Google» is read as just those
   two words, and passes as the GitHub sign-in page in 9 of 16 pictures (4 sizes, light and dark). An English vault passes only when its rows are nearly invisible (2 of 16). Korean, Thai, Hindi: 0 of 8 each, by luck of the noise.
   Sequence: the vault is open on the Mac, the same tab goes to the sign-in page, its first draw is slow, tentacle looks: `drawn` is true, the gate sees an ordinary site twice, the vault's picture goes out. Before this
   round `loading` refused it. Not tried in a browser: it needs the new page's accessibility text to be there before its first draw, which the design takes for granted.
   Smallest fix: ask both ways. Of the sign-in page's 11 words the picture has 2: demand also that at least half of the page's visible words are in the picture. Red test: `["GitHub", "Google"]` against that page.
2. **MEDIUM: the rule depends on the alphabet** (`Drawn.swift:107`, the fast reader: English, French, Italian, German, Spanish, Portuguese). A page still loading is never proved in Japanese, Chinese, Korean, Russian, Greek, Arabic,
   Hebrew, Hindi or Thai, and not in **Turkish** (16 words of 23), which IS the Latin alphabet: the guide and the limits say otherwise. Czech, Polish, Hungarian, Romanian, Swedish and Icelandic passed; Vietnamese passed on one text and not on another.
   Cost: on a Mac these people cannot have a page looked at while one image or advert hangs, in Safari and in Chrome; an English reader waits 1.2 s. A page that has loaded is not touched.
   Smallest fix: when the fast reader does not prove the page, ask the accurate one with `automaticallyDetectsLanguage`, warmed in the background, refusing until it is warm. Measured here, small pictures: Chinese, Japanese, Korean, Russian,
   Arabic, Thai, Hindi, Turkish read well in 26 to 250 ms; the first use of the Arabic and Hindi models took 15 and 12 s, once. Compare pairs of letters, not words of four, where a script has no spaces. Greek and Hebrew are still not read: say so.
3. **MEDIUM: a tab group's header gives the titles of the tabs in it** (`desktop-window-view.ts:270`). In Chrome's source (`tab_group_strings.cc`, `GetTabListString`; `tab_group_header.cc`, `UpdateAccessibleName`) the header's accessible name is
   the list of its tabs' titles, up to 50 letters each, named group or not, open or collapsed. Its role is a tab list: `AXTabGroup` on a Mac, `tab group` on Windows, which `backgroundTabNodes` passes. Reproduced on a made-up tree:
   the tab is «(background tab)», the header above it still says the vault's title. Not seen live. Fix: outside a page, in a browser window, those two roles lose their name too.
4. **MEDIUM: the Mac has no «each selected tab has a page» rule** (`Page.swift:301`, «only `AXDocument` names the page: enough while nothing changes»). Not true of a split view: the document is one pane's. Reproduced on a made-up tree:
   two selected tabs, one web area or none, document and field on the ordinary pane → that page alone, not loading, looked at. This round measured that Chrome never gives a web area for a page already loading when first asked: a vault in the other
   pane, loading at that moment, would stay unseen with no race at all. Chrome's split view was never tried on a Mac in any round. The rule closed for Windows here works as it is (`AXRadioButton`, value 1, outside a page); then one live try.
   It was so before this delta; the limits no longer mention it.

**Low.**

5. Nothing tests the wiring in `pageResult`: «every unloaded page counts as drawn» is green. So are these in `Drawn.swift`: share 0.7, one letter in three misread, 9 letters, lines cut by a strip kept, a strip that fails is skipped, a password's text is read, the address not asked
   again after the reading, or not compared with the look's. The first and the address checks are safety: put the steps behind closures, as `settledLook` does.
6. `siteOf`: the scheme dropped, and other addresses compared by scheme only, are green.
7. Several tabs selected with Ctrl or Cmd all say «selected»: on a Mac their titles are given, on Windows the window is refused until one is.

**The questions.**

- *1:* refused before the ask, honest words, 350 ms, the source scan: closed, each red when undone. Windows split view: closed for Chrome by reading. Tab titles: finding 3.
- *2:* findings 1 and 2. A failed accessibility read makes the page unknown or gives less text, the safe side. Frames count as part of their page. Old picture, same address: believed only while asked every 350 ms.
- *3:* «one site» cannot be fooled. It is scheme, host and port exactly, stricter than the list (which ignores the scheme, and the port unless one is given); a list entry has no path; two `github.io` sites are two; a refused answer starts the time again.
  `sameSite` on the Mac drops `www.` and the scheme, and there it only keeps more documents.
- *4:* by role and state, never by words. The raw name goes only to the helper for the click check; both helpers answer which FIELD differs, never the text; asks and results do not have it. Vertical and pinned tabs pass if their role is a tab's:
  by reading. A browser that lists its tabs as rows of a sidebar is not covered: none was measured.
- *5, mutations* on copies, or put back with equal checksums: 34 run. TypeScript 15 red, 3 green (two in finding 6; «moving refuses acts too» does not weaken anything). Swift 4 red, 12 green; of those, «the document's own loading cleared», «the field
  names both» and «unloaded not collected» do not matter or fail safe.

**Run.** The 19 desktop test files: 444 pass, 0 fail. Swift: 344 run, 5 skipped, 0 fail. `typecheck` and `lint` clean. Not run: the full suite (nothing gave a reason to doubt it), anything live, `cargo test` (no Rust on this Mac: read only).
Fresh context, same model family as the executor. The executor was honest about the limits it knew; «positive proof only» is the claim that does not hold.

**For the owner:** the tab strip in a screenshot, still open from round 10.

*— claude-opus-5-5, 2026-12-19*

### Round 12 — **REQUEST-CHANGES** (no HIGH, one MEDIUM: a decision and a few words, not a new proof)

Delta `7938e65a3..3717aaf2a`. Round 11's four findings are closed. The new proof is far stronger, and still has a limit that is wider than the doc says and is not in the guide.

1. **MEDIUM: an old page with the same header and footer as the new one passes, when the rest of it is a picture or a little text** (`Drawn.swift:91`, `pictureIsOfPage`). The limit is written as «the same page, but for a tenth of the text». It need not be the same page:
   the new one can simply have nothing there yet. Reproduced with the shipped reader and comparison, on pages I laid out in an off-screen web view (no window, not a browser): a bank's header and footer, 263 letters, on both; the new page's large image hangs. The old page
   passes as drawn with «Available balance 4,812.30», with «Your code 482 139», with a six-figure number, with a line in a script font, and with a large photo or handwriting, which count for nothing at all. With 30 letters of its own, a list of payments or rows in Greek or Hebrew it is refused.
   - *Sequence:* the person lists `online.bank.test`, logs out in that tab and lands on `www.bank.test`, same header and footer, whose first draw is slow; tentacle looks in that moment. Two tenants of one service: only if the ordinary one shows no
     text where the listed one does (values against values, or against empty places, were refused: 56 letters of 113).
   - *How likely:* low. Listed and ordinary site must share at least nine times the text that is private, at the same places; Mac only; only before the first draw. I know of none among the default vaults. A bank or a photo service the person adds is the case.
   - *What closing it costs:* another number only moves it. I tried «any line the page does not have refuses»: it closes the four cases with text, leaves the photo and the handwriting, and refuses an ordinary article with one advert or a logo without a name. A proof made of text says
     nothing about pictures. In Chrome the old address is known (`AXDocument`): given to the tool, a hanging page that comes after a listed one could be refused at a small cost. In Safari no such sign was found in round 10. The only full closure is to refuse pages while they hang.
   - *Blocking?* As it is, yes: the limit is not stated truly, nor in the guide. **The owner chooses:** (a) keep the proof, and say in the limits and in the guide «on a Mac, while a page is still loading, a picture of the listed page before it can be taken for it if the two share most of their text: what
     is in images is not compared»; or (b) drop the proof and refuse a page until it has loaded. I would keep it, (a): the case is rare, and (b) refuses many ordinary pages. With (a) no other code round is needed for this.

**Low.**

2. Ordinary pages that round 10 let through while they hang, and this does not, against their own picture: a short page with one advert that has text (448 letters of 503), a box over the middle of an article, rows cut with «…», a long block of code that goes on below, and a grid of products where the reader got
   one line wrong («Car,g chair 7»). Passed: articles in one or three columns, dark, with one advert, with a cookie banner, under a bar that stays, code, capitals by style, a window of 1700 by 1000. All safe, and only while the page loads; the limits name few of them.
3. Split view with a pane missing AND developer tools docked: the tools' web area is counted as the missing page (`Page.swift:310`), and the tool then leaves it out. By reading; very narrow.

**The questions.**

- *1:* closed. Round 11's vaults in Chinese, Japanese and now Hebrew, light and dark, in two places: 0 of 12 pass. The tab strip: the header, the buttons in it and both systems' roles, each red when undone. Split view on the Mac: the rule is right; the missing pane was shown by unit test only, and the doc says so.
  New tries: same layout with other values, refused; mostly unreadable (pale, Greek, Hebrew), refused; very little text with a photo, passes with 15 shared letters (finding 1); same text at other places, refused; shared header, finding 1.
- *2:* finding 1.
- *3, Safari's runs:* nothing to run again, if the last change is only what the doc says (selected tabs counted list by list). The count by list is never more than the count of all lists, so it can only refuse less; a look those runs gave is still given, and the ones they held back were held by `loading` and by the
  picture, which that change does not touch. It is one commit, so I cannot check that nothing else changed: the executor should confirm it. If anything in `Drawn.swift` moved after them, run again in Safari the listed page in Japanese and in Chinese, then the sign-in page with its draw held 2.5 s, both ways.
- *4:* finding 2. Chrome with scripts: the page's text comes late, the picture then has text the page «does not have», and it is refused: the safe side. The words are honest («still loading … wait a few seconds and try once more; if it is still so, tell the user»), and the guide names the case.
- *5, mutations* on copies or put back with equal checksums: of round 11's green ones, 11 now red, 1 green and harmless («the field names both»), 2 gone with their code (the strips), 1 not run again (it weakens nothing). 13 new ones on the new rules, all red: the page's share, the contradiction, unread text, places, scale, a failed read,
  the reader's wait, the selected tabs, the strip's names.

**Run.** 19 desktop test files: 444 pass, 0 fail. Swift: 357 run, 5 skipped, 0 fail. `typecheck` and `lint` clean. Not run: the full suite, anything live, `cargo test` (no Rust in this delta). Same model family as the executor, and the reviewer of round 11, not a fresh context.

*— claude-opus-5-5, 2026-12-19*

### Round 13 — **APPROVE** (no HIGH, no MEDIUM)

Delta `4887f0246..82f0a8e88`. The branch is sound with the rule. Without it (`87bfbf894`) it is sound too, with the wider limit that commit states truly in the doc and the guide.

- *1, the bank sequence on the Mac:* closed. On the fake clock, `online.bank.test` listed, `www.bank.test` not loaded: `desktop_shot` and `desktop_tree` refuse after 2.1 s, no ask, so no preview, no helper look; a view does not open, a live start sends no `stream_start` (`page-unknown-moving`); the list says «page not known»;
  `desktop_do` refuses every browser. Loaded, all work. An act still goes, asked without title or preview: it lands on the new page. *Older helper:* a released one has no `page` op at all, so every browser window is refused: safe. A build from rounds 10 to 12 sends `loading: false` for a page found drawn and no
  `unloaded`: there the rule is silently off and the picture proof alone decides. Never released, so not blocking.
- *2, Windows:* not seen, and it is not this rule that stops it. Nothing there says `loading`. In the raw runs, with the first draw held 1.5 s, the window goes blank and the page gives NO address until it is drawn («no address» is refused); then address and picture come within about 110 ms of each other, inside the 300 ms.
  In the tool runs of round 11 (Edge, Chrome, Firefox, draw held 2.5 s) 0 leaks, first look after the draw. This does not depend on what the pages look like. It rests on how the three browsers behave today, measured, not on a check of ours. Two sites with one header were not run there.
- *3, who waits:* Gmail, Docs, Drive, Calendar and `www.google.com` count, and Proton Mail; YouTube, `google.it` and `google.co.uk` do not. How long these take to say «loaded» was not measured. By the web's rules only what the first load asked for holds it back (an image, a frame), not the app's later traffic, so
  long waits should be rare; a page with one thing that hangs waits as long as it hangs. The person sees no ask; the model says the page is still loading; the phone's view does not open.
- *4, the suffixes:* a missing one only refuses more (all of `com.pl` is one owner). A wrong one can allow more, but only as far as the picture proof, never past it. The 16 are right, except that `wordpress.com` is both a shared host and a service with pages of its own.
- *5, the guide:* true. Two things it leaves out: on shared hosts (`github.io`) two names are not «the same domain», so the limit holds there; and finding 1.
- *6, mutations* on copies or put back with equal checksums: no rule, loaded pages too, any unloaded page, whole hosts, a shared host as one owner, the field not read: all red. Green: findings 2 and 3.
- *Safari's runs:* confirmed as far as it can be. The executor's debug copy of the sources, from before the change, has the same `Drawn.swift` but for its own dump lines, and a `Page.swift` that differs only in the tab count.

**Low.**

1. A picture ALREADY running does not look at `loading` or `unloaded` (`desktop.ts:1188`, and `PageGate.look` after `stream_start`). A listed page visited for less than the second between two checks, then a page slow to draw: its picture stays in the stream for the whole draw, not for 4 s. Reproduced on the gate only. Not new.
2. `pageResult` sending `unloaded` is tested by nothing: always `false` → 357 Swift tests green, and the rule is off without a sign. `.catch(false)` opens in the same way on a bad value.
3. Green too: a host with a trailing dot, and «every page» for «any page» in `besideListed`.

**Run.** 19 desktop test files: 445 pass, 0 fail. Swift: 357 run, 5 skipped, 0 fail. `typecheck` and `lint` clean. Not run: the full suite, anything live, `cargo test` (no Rust in this delta). Same model family as the executor, and the reviewer of rounds 11 and 12.

*— claude-opus-5-5, 2026-12-19*
