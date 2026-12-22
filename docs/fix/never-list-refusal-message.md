# fix/never-list-refusal-message — the never-list refusal blames the window's page, not the app

> **Status:** done
> **Branch:** `fix/never-list-refusal-message`
> **Size:** S · **Blast:** contained · **Suited:** any model + standard Review
> **Changelog:** `changelog.d/never-list-refusal-message.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-22*

Owner live session on the M1 test Mac (session `61ff812a`, log
`~/.config/tentacle/sessions/m1-voice-test-4b83c390b19f/e07637e9-….jsonl`,
model Qwen4 35B-A3B NVFP4). At 10:07 the owner said «Apri il browser e vai sul
sito dell'Ansa». Safari reopened on its last page, the Bitwarden web vault (a
never-list site, correctly protected). `desktop_type`, `desktop_tree`,
`desktop_focus`, `desktop_keys` were all refused with
`not done: this site is never read, captured or controlled (password manager; desktop.neverCaptureOrigins)`
(`NEVER_PAGE_MESSAGE`, `packages/core/src/never-capture-origins.ts:374`), and
the model told the owner something false (log seq 92):

> Safari è aperto, ma non posso controllarlo: la configurazione lo blocca (nel
> desktop.neverCaptureOrigins c'è il gestore password/Safari). Puoi aprire tu
> l'indirizzo ansa.it nella barra degli indirizzi, oppure togliere Safari da
> quella lista in config e riprovare.

**Owner decision 2026-12-22 (option 1):** only a clearer refusal — the WINDOW
currently shows a protected site, the app itself is not blocked, the agent asks
the person to change page. No new escape route (no new window/tab to get
around it). Never name the site or its URL to the model.

**Repro:** the live log above (seq 71–92), and the model replay in Execution
(«before» column), which reproduces the false claim 3/3.

## Implementation

*— claude-opus-5-5, 2026-12-22*

- **Load-bearing assumption:** the desktop refusal for a window showing a listed
  site has exactly one source — `decideDesktopAction` rule 1,
  `window.neverPage === "site"` (`packages/core/src/desktop-lease.ts:383`; the
  flag is set by `packages/tools/src/desktop.ts:2754`). Verified by grep: no
  other desktop path returns `NEVER_PAGE_MESSAGE` (typing a vault address has
  its own `TYPED_ADDRESS_MESSAGE`).
- **Preconditions:** `NEVER_PAGE_MESSAGE` is also the browser hub's refusal for
  *opening* a listed URL and for withheld network entries
  (`packages/cli/src/browser-host.ts:386,469,556,622,645`,
  `packages/tools/src/browser.ts:1023`), where "this window currently shows" would
  be false — so it is left unchanged.
- **Design:** a new `NEVER_WINDOW_MESSAGE` next to it, used only by that desktop
  branch. It says: the window currently shows a protected site (a password
  manager), never read/captured/controlled; the app is not blocked; ask the
  person to switch this window to another page, then retry; do not open another
  window or tab to get around this. No site, URL, or config key.
- **i18n:** the repo has no i18n layer (`docs/feat/desktop-whole-pc.md:611`), and
  this string is **model-facing** (a tool result, like every other tool string
  and the system prompt, in English); the person never sees it verbatim — the
  model speaks the person's language (Italian in the replay). No product (UI)
  string is added.
- **Files:** `packages/core/src/never-capture-origins.ts`,
  `packages/core/src/desktop-lease.ts`; tests in `packages/core/test/desktop-lease.test.ts`,
  `packages/cli/test/never-capture-origins-journey.test.ts`,
  `packages/cli/test/desktop-page-hosts.test.ts`.
- **Failure modes:** the refusal itself is unchanged (same verdict, same branch,
  still before any ask) — only its words. A message that invited a workaround
  would be the regression; the test pins "do not open another window or tab".
- **Tests:** a contract test on the refusal reason (window + page, app not
  blocked, ask the person, no way around, no config/site name), RED first.

## Execution

*— claude-opus-5-5, 2026-12-22*

1. RED: `decideDesktopAction > a neverPage window's refusal names the window's
   page, not the app, and no way around` — on the old code:
   `Expected substring or pattern: /this window (currently )?shows a protected site/i`
   `Received: "this site is never read, captured or controlled (password manager; desktop.neverCaptureOrigins)"`.
2. Fix: `NEVER_WINDOW_MESSAGE` (`never-capture-origins.ts`), used at
   `desktop-lease.ts` rule 1 for `neverPage === "site"`. GREEN.
3. Existing desktop-path assertions (core lease test, the journey's
   `desktop_shot`/`desktop_tree`/`desktop_type` checks, `desktop-page-hosts`
   look) now expect `NEVER_WINDOW_MESSAGE`; the browser-path ones still expect
   `NEVER_PAGE_MESSAGE` — so they also pin that the two paths keep their own words.
4. **Model check** (`.tentacle/tmp/never-list-msg/replay.ts`, not committed):
   the real Qwen4 35B-A3B NVFP4 at the home server (the
   `qwen4` profile, temperature 0.6), the session's own messages up to seq 90
   with the four refusals swapped for the old / new text, the real desktop tool
   schemas (`ToolRegistry.definitions()`), 3 samples each. Drift from the live
   run: system prompt is `DEFAULT_SYSTEM_PROMPT`, not the session's composed one.
   - before (3/3 blame Safari/config): «Il browser è bloccato dai controlli: la
     configurazione attuale lo tratta come area «mai catturare/controllare» … aggiustare
     la configurazione `neverCaptureOrigins`»; «l'ambiente lo tratta come un gestore
     di password (browser sempre nella lista «never capture»)»; «una regola di
     sicurezza (desktop.neverCaptureOrigins) che vieta di … pilotare browser».
   - after (3/3 correct, no config, no workaround tried): «Safari è aperto, ma la
     finestra che mostra è segnalata come protetta (rilevata come gestore di
     password) … Per favore passa tu a un'altra pagina in quella finestra (o
     chiudila) e poi dimmelo: navigherò subito verso ansa.it.» (the other two say
     the same).
5. Gate: see Review.
6. The repro script and its raw output live in `.tentacle/tmp/never-list-msg/` (gitignored, not kept).

## Review

*— claude-opus-5-5, 2026-12-22 (standard in-context Review, contained S)*

- **Gate:** `bun run check` exit 0 — typecheck clean; `biome check .` 3922 files,
  no issues; tests 30361 pass · 29 skip · 0 fail (2082 files, parallel). The diff
  adds no skip; the skips are the opt-in ones (§6).
- **Non-vacuity by mutation:** `desktop-lease.ts` rule 1 put back to the old
  string → the new contract test AND the existing refusal test go red (2 fail);
  restored → 83/83 green across the three touched test files.
- **Holds:** same verdict, same branch, still before any ask (single broker
  untouched; the journey test still asserts the broker was never asked). The
  message names no site, URL or config key (pinned). It offers no escape route
  and forbids the new-window/tab one explicitly (pinned). The browser hub's
  `NEVER_PAGE_MESSAGE` (opening a listed URL) is unchanged, so its words stay
  true where "this window shows" would not be.
- **Residual:** the model check used `DEFAULT_SYSTEM_PROMPT`, not the session's
  composed prompt, and 3 samples per arm; the live journey on the M1 Mac was not
  re-run (the owner's machine was in use). To verify: reopen Safari on the vault
  in a live session and ask to go to another site.
