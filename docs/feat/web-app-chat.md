# feat/web-app-chat — `apps/web`: chat with one session from a browser (S5a)

> **Status:** implementation (APPROVED — orchestrator, owner-delegated)
> **Branch:** `feat/web-app-chat`
> **Type:** feat · **Size:** L · **Blast:** cross-module · **Suited:** strong model executes; fresh-context Review is mandatory (L)
> **Changelog:** `changelog.d/web-app-chat.added.md`

## Context

*— claude-opus-5-5, 2026-12-09*

Slice **S5** of `docs/eval/web-client.md` (D6, option U2): a new `apps/web`
(React 19 DOM + Vite) so a person can chat with ONE tentacle session from
Chrome/Edge on any computer, with every approval staying on the paired phone.
Everything under it is merged and is reused here, not redone:

| Slice | What it gives this page | Where |
|---|---|---|
| S1 `web-pq-webcrypto` | `detectWebCryptoPq` + `webCryptoPq` (KEM, `sigVerify`, non-extractable ML-DSA `generateIdentity`) | `packages/transport/src/pq-webcrypto.ts:33-48`, `:145`, `:225` |
| S2 `web-grant-core` | the daemon's `web` principal, allowlist, blocking-kind strip, never-auto-accepted web turns | `packages/daemon/src/web-allowlist.ts:24-87`, `connection.ts:530`, `:1298-1306`, `:1771-1779` |
| S3 `web-grant-pairing` | phone scanner + confirm sheet + `device/web_grant` | (phone side; nothing to do here) |
| S4 `web-relay-mailbox` | the browser's pure link machine (code, QR text, mailbox leg, SAS, `granted`) | `packages/client/src/web-link.ts:41-173` |
| S6 `devices-web-grants` | list/revoke from TUI and CLI | (nothing to do here) |

What is missing: there is no browser app at all — `apps/` holds
`apps-host browser-extension mobile relay` and no `web` (Repro 1). S4's
module says so itself: "S5's page renders it and performs the effects"
(`web-link.ts:4`).

**Owner decisions this slice carries** (eval Review, 2026-12-08/09): browser
layout **4B**; conversation variant **B** «lettura larga» (prose ≤ 720 px;
tool groups / code / diff / tables / asks ≤ 1040 px; user bubbles on the right
edge) — mockup `.tentacle/mockups/web-client-chat/conversazione.inline.html`;
**all text in English**; asker line («Asked by: …») only with sub-agents;
sidebar «Agents in this session» only with sub-agents; paperclip visible but
**disabled with an inline reason** (attachments are the next slice); approvals
**phone only** («waiting on the phone»); an expiry screen; hosting **H1**
(strict CSP + SRI + a reproducible build whose hash is printed) — **code and
build only, never deployed** (deploying `app.tentacle.so` is the owner's call).
The owner is colour-blind: no meaning is carried by hue alone.

**Repro** (2026-12-09, this worktree at `b6a24ece`):

1. The capability is missing: `ls apps` → `apps-host browser-extension mobile relay`.
2. The phone's pure modules the page needs bundle for a browser with **no**
   React Native / Expo / Bun / Node import in their transitive closure (so no
   split is needed today). Script `.tentacle/tmp/web-app-chat/closure.ts`
   (`Bun.build({target:"browser"})` per entry; an `onResolve` spy records any
   `react-native|expo|@expo|bun:|node:|fs|path|os|crypto|child_process|net|tls|tentacle-pq`
   import; `@tentacle/*` resolved to `packages/*/src` by their `exports`;
   `marked`, `@noble/*`, `highlight.js` external):

   ```
   == apps/mobile/src/session-feed.ts ok=true 283KiB
   == apps/mobile/src/transcript.ts ok=true 268KiB
   == apps/mobile/src/compose-state.ts ok=true 245KiB
   == apps/mobile/src/markdown.ts ok=true 6KiB
   == apps/mobile/src/tool-summary.ts ok=true 245KiB
   == apps/mobile/src/ask-card.ts ok=true 244KiB
   == apps/mobile/src/session-view.ts ok=true 246KiB
   == apps/mobile/src/compose-controller.ts ok=true 272KiB
   == apps/mobile/src/session-controller.ts ok=true 241KiB
   == apps/mobile/src/diff-view.ts ok=true 2KiB
   == apps/mobile/src/code-block.ts ok=true 5KiB
   == apps/mobile/src/transcript-history.ts ok=true 246KiB
   == apps/mobile/src/turn-reconcile.ts ok=true 1KiB
   == apps/mobile/src/compose-queue.ts ok=true 221KiB
   == apps/mobile/src/composer.ts ok=true 2KiB
   == packages/client/src/web-link.ts ok=true 313KiB
   == packages/client/src/secure-channel.ts ok=true 323KiB
   == packages/transport/src/pq-webcrypto.ts ok=true 5KiB
   == packages/client/src/index.ts ok=true 523KiB
   ```
   (no forbidden-import line under any entry)

3. The load-bearing assumption (below), run as a throwaway test in
   `packages/daemon/test/` and deleted after the run: a real `RemoteClient`
   over a channel pair into a real `Connection` whose principal is
   `{kind:"web", sessionId:"S", scope:"chat"}`, on a `serve`-shaped
   `SessionHost` (`sharedAutoAccept`, `answersAutoAccept`) where a phone
   attachment holds session `S`. Core of it:

   ```ts
   const broker = new PermissionBroker(undefined, { holdUntilSet: true });
   broker.setRequester((req, opts) => new Promise((resolve) => {
     asks.push(req.toolName ?? "?");
     opts?.signal?.addEventListener("abort", () => resolve({ allowed: false }));
   }));
   const client = new RemoteClient(ch, broker, undefined, { onError: (e) => denied.push(e.message) });
   await client.initialize();
   const session = client.newSession(undefined, "S", undefined, { attach: {} });
   await session.open();
   for await (const ev of session.send("hi")) out.push(ev.type);          // turn 1: text
   const t2 = collect(session.send("tool please"));                        // turn 2: an "ask" tool
   /* poll until asks.length > 0 */
   await session.enqueue("queued text");
   client.cancel("S");
   ```
   Output:
   ```
   turn1 events text,turn_end
   asks seen by web broker [ "?" ]
   turn2 events tool_start,tool_result,turn_end
   errors []
   1 pass
   ```
   Attach, prompt, an ask reaching the web's broker (display only — the phone
   attachment is the one the daemon waits on), enqueue and cancel all pass the
   web allowlist; nothing was refused.

## Implementation

*— claude-opus-5-5, 2026-12-09*

**APPROVED** (orchestrator, details delegated by the owner; no choice below
weakens an AGENTS §7 trust rule — the page adds no daemon method, no allowlist
entry and no approval path).

### Split (this branch = S5a)

S5 is too big for one legible branch. **S5a (this branch)** = everything the
owner listed as «Scope v1»: the shell and build hardening, the landing / QR /
compare / unsupported / expiry screens, the dial, ONE session's transcript with
the width-per-block rule, the composer (Enter sends, Shift+Enter newline,
Stop/Esc, queue while running), «waiting on the phone» asks with the asker
line, and the disabled paperclip. **S5b `feat/web-chat-polish`** (next, its
own doc) = rich renderers: syntax highlighting (`highlight.js` via
`code-block.ts`), coloured diff (`diff-view.ts`), markdown tables, the sidebar
«Agents in this session» (only with sub-agents), and visual fidelity passes
against the mockup. S5a renders code/diff/tables as plain monospace blocks in
the wide lane — correct width, plain look.

### Load-bearing assumption

**`RemoteClient`'s ordinary session path — `initialize`, `newSession(…,
{attach:{}})` + `open()`, `send`, `enqueue`, `cancel`, and asks arriving at its
broker — works unchanged for a `web` principal, inside S2's allowlist.**
Proven by Repro 3. Cited:
- the attach sends `session/open{sessionId}` only, never `create`/`messages`
  (`packages/client/src/remote-client.ts:1731-1782`), which the allowlist
  admits (`packages/daemon/src/web-allowlist.ts:61-87`);
- `prompt`, `enqueue`, `send_now`, `unqueue`, `snapshot`, `log`, `watch*` are on
  `WEB_CHAT_METHODS` (`web-allowlist.ts:24-41`); `session/cancel` is the one
  allowed notification (`web-allowlist.ts:90`, `connection.ts:1807`);
- the daemon drops a web client's blocking kinds at `initialize`
  (`connection.ts:1298-1306`), so the daemon never waits on the browser even
  though `RemoteClient` declares every known type (`remote-client.ts:4194-4196`);
- an ask still reaches the client as an update and is routed to the broker
  (`remote-client.ts:5183-5187`); a `permission_resolved` aborts it
  (`permission-router.ts:291-301`).

### Preconditions

- **One session path (§7):** the page drives the SAME `RemoteClient` the phone
  does; only the carrier differs. The phone's link is
  `webSocketCarrierFactory` → `secureChannelFactory` → `RemoteClient{channelFactory}`
  (`apps/mobile/src/connection.ts:422`, `:450-458`, `:515-538`). The browser
  `WebSocket` works as the ctor: the carrier sets `binaryType = "arraybuffer"`
  itself (`packages/client/src/ws-channel.ts:39`, `:90`, deps `:310`, `:344`).
- **Everything the dialer needs is in S4's `granted`:** `computerKey`,
  `computerPqId`, `relays` (wss relay device addresses only), `sessionId`,
  `scope`, `expiresAt`, `computerName`, `projectLabel?`
  (`packages/protocol/src/web-mailbox.ts:106-116`); the card key is the IK
  responder key (`web-link.ts:112`). The browser's keys are in the code:
  `browserPrivate`, `identity` (`web-link.ts:41-57`).
- **PQ in the browser:** `WebCryptoPq` is a `PqKem` with `sigVerify` and
  `generateIdentity()` (`pq-webcrypto.ts:33-37`); `detectWebCryptoPq` returns a
  typed refusal (`pq-webcrypto.ts:39-48`, `:225`).
- **Approvals cannot happen here:** `resolve_permission`/`answer_question` are
  not on the allowlist (`web-allowlist.ts:34-41`); hooks trust is never asked
  of a browser (`connection.ts:1793-1797`); a web turn is never "own"
  (`connection.ts:1771-1779`). The page is UX only; the daemon enforces.
- **Expiry/revocation is terminal and authenticated:** a `denied` handshake is
  `ChannelError("unauthorized")`, the only terminal kind
  (`packages/client/src/secure-channel.ts:19-29`); the link reports
  `{state:"stopped", reason}` (`link-machine.ts:63-72`).
- **The broker's own abort behaviour** a requester must mirror: on abort it
  resolves `DISMISSED` (`packages/core/src/permission.ts:477-485`).
- **The phone's pure modules are reusable as-is** (Repro 2): the feed
  `createSessionFeed` (`apps/mobile/src/session-feed.ts:95-226`, `:570`), the
  fold `apply`/`State` (`transcript.ts`, rows `transcript-rows.ts:251`),
  markdown `parse`/`createParseCache` (`markdown.ts:258-306`), `toolSummary`/
  `toolMeta` (`tool-summary.ts:182-216`), the queue (`compose-queue.ts:81-441`),
  `composerAction`/`sendSlot` (`composer.ts:75-149`), `askerLine` from
  `@tentacle/client` (as `ask-card.ts:11`).
- **QR encoder already in the repo:** `uqr` 0.1.3 (`packages/cli/package.json:28`).
- **Relay origin:** `WEB_MAILBOX_RELAY_URL = DEFAULT_RELAY_URL =
  "wss://relay.tentacle.so"` (`web-mailbox.ts:46`, `relay.ts:47`) — the CSP's
  one `connect-src`.
- **Typecheck chain** to extend: `package.json` `typecheck` (`tsc --noEmit && tsc
  -p apps/mobile … && tsc -p apps/relay … && tsc -p apps/apps-host …`); the
  root `tsconfig.json` includes `packages/*` and `scripts/` only, so `apps/web`
  needs its own project like `apps/relay/tsconfig.json` (`paths` to
  `packages/*/src`).

### Design

**Shape.** `apps/web` = pure modules (React-free, unit-tested) + dumb DOM
components + a thin effects layer. AGENTS §7 split line: every branch or
computation lives in `apps/web/src/*.ts`; a `.tsx` maps a view-model to
elements and owns colours/glyphs/spacing only.

**1. Page machine** (`page.ts`, pure). States: `detecting` →
`unsupported{reason}` | `linking{link: WebLinkState}` → `connecting{granted}` →
`session{granted}` → `ended{why}`. `ended.why ∈ {"expired-or-revoked",
"session-gone", "relay-unreachable"}`. "Start again" from `ended`/`expired`
re-enters `linking` with fresh keys (memory-only, eval D2). Linking reuses
`webLinkStart`/`webLinkStep` verbatim; this module only lifts its `linked`
into `connecting`.

**2. Effects** (`link-driver.ts`, `web-session.ts`; thin, ports injected so
tests drive them with fakes):
- `new-code`: `pq.generateIdentity()` + `crypto.getRandomValues` as `random` →
  `newWebLinkCode({origin: location.origin, label: browserLabel(…)})`;
  `open-mailbox`/`close-mailbox`: a browser `WebSocket` to `receiveUrl`, its
  `open`/`message`/`close` fed back as `WebLinkEvent`s; a 1 s ticker feeds
  `tick`.
- **Dial** (`web-session.ts`): `dialableRelays(granted.relays)` keeps only
  addresses on the CSP's relay origin (pure); none → `ended{relay-unreachable}`
  with the text in §6. `channelFactory` = `firstAnswering` over those addresses
  (as the phone, `connection.ts:485`) of `webSocketCarrierFactory(addr, {},
  {WebSocket})` then `secureChannelFactory(…, {staticKey: code.browserPrivate,
  remoteStatic: computerKey, random, kem: pq, remotePqId: computerPqId,
  identity: code.identity, verify: pq.sigVerify})`. Then
  `new RemoteClient(channel, broker, undefined, {clientInfo: {name:
  "tentacle-web", version}, channelFactory, onError})` — **no** `sharedAutoAccept`,
  `daemonWakes`, `hostDesktop`, `hostLabel`, `hooksTrust` (all trust bits off:
  fail closed; the browser is the least trusted client). Then
  `client.initialize()`, `client.newSession(undefined, granted.sessionId,
  undefined, {attach: {}})`, `open()`.
- One `PermissionBroker(undefined, {holdUntilSet: true})` per page, its
  requester set ONCE to `webAsks.requester` (single broker, §7).

**3. Asks** (`web-asks.ts`, pure store + requester). The requester records the
ask (id, tool words via `toolSummary`, `askerLine(origin, hasSubagents)` — a
line only when the session has sub-agents) and returns a promise that settles
**only** on its signal's abort, with `DISMISSED` (as the broker's own hold,
`permission.ts:477-485`). It never answers allow/deny; there is no button. The
row reads «Waiting for approval on your phone» with a phone glyph (shape, not
colour). A `question_request` is the same row («Waiting for your answer on the
phone»).

**4. Transcript.** The phone's `createSessionFeed` + `apply` fold, wired
exactly as the phone wires them (`state`/`put`/`setForeign`, own turns via
`ownTurn`, foreign ones via `activity`). The page renders `State` rows.

**5. Width per block** (`block-lane.ts`, pure — the owner's variant B as one
decision in one place):
- `PROSE_MAX_PX = 720`, `WIDE_MAX_PX = 1040`, exported once; CSS reads them
  through two classes generated from these constants (no second copy).
- `rowLane(row)`: `user` → `{lane:"wide", align:"end"}` (bubble on the right
  edge of the wide column); `tool` (a group) → `wide`; ask rows → `wide`;
  `notice`/`context` → `prose`; `assistant`/`reasoning` → per markdown block.
- `mdBlockLane(block)`: code, diff, table → `wide`; paragraph, heading, list,
  quote, rule → `prose`.
- Components only map `lane` → class.

**6. Words (English; meaning never by hue).** Pure `strings.ts`:
- Landing: "Continue in tentacle from this browser" · "On your phone open
  tentacle → Settings → Connect a browser, and scan this code." · "The code
  renews in 0:42" · footer "No key stays on this computer when you close the tab."
- Compare: "Check the code on your phone: 482 913" · "Waiting for confirmation…"
- Unsupported (per `WebPqRefusal`): base "This browser does not support the
  post-quantum cryptography tentacle needs yet. Use an up-to-date Chrome or
  Edge." + one reason line per refusal kind.
- Header: "<title> · on <computerName> · expires in 7 h 58 min" (pure
  `expiryLabel(expiresAt, now)`); banner "Approvals happen on your phone."
- Ended: "Access ended" · "This browser's access expired or was disconnected
  from the phone." · "Scan the code again to continue." · button "Start again".
  `session-gone`: "This session is no longer available on the computer."
  `relay-unreachable`: "This computer is reachable only through a relay this
  page cannot use."
- Paperclip (disabled, `aria-disabled`, inline reason under it on hover/focus
  and as `title`): "Attachments from the browser are coming in the next
  update — use the phone for now."
- Tool status words/glyphs come from `toolMeta` (`tool-summary.ts:182`), each
  tone with a glyph AND a word; link state as words ("Reconnecting…").

**7. Composer** (`composer-keys.ts`, pure): `keyAction({key, shift,
isComposing, running, text})` → `"send" | "queue" | "newline" | "stop" |
"none"`: Enter (no Shift, not IME-composing, non-blank) → `send` when idle,
`queue` when a turn runs (`session.enqueue`, rows via `compose-queue.ts`
`shownRows`/`pendingBubbles`); Shift+Enter → `newline`; Esc while running →
`stop` (`client.cancel(sessionId, turnId)`); blank Enter → `none`. The button's
slot is the phone's `sendSlot(composerAction(…))` (`composer.ts:75`, `:149`).
Pending bubbles' Edit/Cancel use `session/unqueue`, Send now `session/send_now`
(both allowed).

**8. Returned rows without `reclaim`.** `session/reclaim` is **not** on the
web allowlist (`web-allowlist.ts:34-41`; `RemoteClient` calls it at
`remote-client.ts:2449`). The page MUST NOT call it: `compose-adapter.ts` runs
`handBackStep` (`compose-queue.ts:355`), puts my returned texts back in the
field once (tracked in `handedBack`), and **drops** its reclaim list; another
device's returned rows are shown read-only (no Take — Take is a reclaim,
`compose-queue.ts:422`). Effect: the daemon keeps those rows under `returned`
until another device reclaims them; no text is lost or doubled.

**9. Expiry.** Three triggers, one screen: (a) link `stopped` whose reason is
the `unauthorized` channel error (revoked or expired, daemon-authenticated);
(b) the local clock passes `granted.expiresAt` → `client.close()` and `ended`
(presentation only — the daemon is the authority); (c) attach rejects
`UnknownSession`/`SessionArchived`/`Unauthorized` → `ended{session-gone}`. No
retry loop from `ended` (eval D5).

**10. Build (H1, code only).**
- `apps/web/index.html` + Vite (`@vitejs/plugin-react`); `vite.config.ts`
  aliases `@tentacle/*` to `packages/*/src` (same map as the tsconfig `paths`),
  `build.modulePreload.polyfill = false` (no inline script),
  `build.sourcemap = false`, content-hashed asset names.
- **Split, never shim (U2):** a Vite plugin `forbidNative` fails the build
  when any resolved id matches `react-native|expo|@expo|bun:|node:`; if a
  module the page needs trips it, it is SPLIT in `apps/mobile/src` (pure part
  out, the phone importing it back) — never aliased to a stub.
- `scripts/web-build.ts` (`bun run web:build`): runs `vite build`, then the pure
  `apps/web/build/harden.ts` on `dist/index.html`: adds
  `integrity="sha384-…" crossorigin="anonymous"` to every `<script src>` and
  `<link rel="stylesheet"|"modulepreload">`, injects the CSP `<meta>`, and
  **fails** if any inline `<script>` (no `src`) or `style=`/`<style>` remains.
  It prints `web build sha256: <hex>` — sha256 over the sorted list of
  `(relative path, sha256(file))` of `dist/` — and writes it to
  `dist/BUILD-SHA256`. `--verify` builds twice into two temp dirs and fails
  unless the digests match (the reproducibility check).
- CSP (meta): `default-src 'none'; script-src 'self'; style-src 'self';
  img-src 'self' data:; connect-src wss://relay.tentacle.so; base-uri 'none';
  form-action 'none'`. `apps/web/deploy/Caddyfile.web` (checked in, **not
  deployed**) carries the same policy as a header plus `frame-ancestors
  'none'`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`,
  `Cross-Origin-Opener-Policy: same-origin`. React's `style={…}` writes go
  through CSSOM and are allowed by `style-src 'self'`; nothing may use
  `setAttribute("style")` or `dangerouslySetInnerHTML`.
- QR: `uqr` `encode(qr)` → an SVG of `<rect>`s rendered by the component.

#### Orchestrator decisions

1. **Split S5 → S5a (this) + S5b `feat/web-chat-polish`** (above). Recommended:
   S5a is already L; rich renderers are independent and low-risk.
2. **Vite, as U2 says** (not `Bun.build`): dev server + HMR for UI work;
   determinism comes from the lockfile + the digest check.
3. **No `reclaim` from the browser** (§8): keeps S2's allowlist untouched (its
   own doc: "the attachments slice adds `blob/*` … and nothing else").
   Revisit with the owner only if real use shows stale returned rows matter.
4. **Official relay only** (`dialableRelays`): CSP `connect-src` names one
   origin; a computer reachable only through a self-hosted relay gets a clear
   `ended` screen. Self-hosted relays are later work (would need a CSP per
   deployment).
5. **CSP as `<meta>` + a checked-in Caddy header snippet**; nothing deployed.
6. **No trust bits on the browser's client** (`sharedAutoAccept`, `daemonWakes`,
   `hostDesktop`, `hostLabel`, `hooksTrust` all absent).
7. **No `visibilitychange` redial logic in S5a**: `RemoteClient`'s backoff +
   fresh handshake per redial is enough for v1; a throttled background tab may
   redial once on return (debt, below).
8. **React 19.3.0** (the phone's pin, `apps/mobile/package.json:35`), `marked`
   12.0.2 and `uqr` 0.1.3 at the repo's existing pins; Vite + plugin pinned
   exact at their current stable versions.

### Files

Dependency order (no protocol, daemon or client change):

1. `apps/web/package.json` — `@tentacle/web`, private, `"type": "module"`;
   deps `react`, `react-dom` 19.3.0, `marked` 12.0.2, `uqr` 0.1.3, workspace
   `@tentacle/{protocol,transport,client,core}`; devDeps `vite`,
   `@vitejs/plugin-react`, `@types/react`, `@types/react-dom` (exact pins).
   `bun.lock` updated by `bun install`.
2. `apps/web/tsconfig.json` — extends `../../tsconfig.base.json`; `lib`
   `["ES2023","DOM","DOM.Iterable"]`, `jsx: "react-jsx"`, `paths` to
   `packages/*/src` (as `apps/relay/tsconfig.json`); include `src`, `test`,
   `build`, `vite.config.ts`.
3. `package.json` (root) — `typecheck` gains `&& tsc -p apps/web --noEmit`;
   scripts `web:dev` (`vite apps/web`), `web:build` (`bun scripts/web-build.ts`).
4. `apps/web/index.html`, `apps/web/vite.config.ts` (aliases, `forbidNative`,
   build options).
5. Pure modules, `apps/web/src/`: `page.ts`, `block-lane.ts`,
   `composer-keys.ts`, `compose-adapter.ts`, `web-asks.ts`, `expiry.ts`,
   `strings.ts`, `browser-label.ts`, `relays.ts` (`dialableRelays`).
6. Effects: `apps/web/src/link-driver.ts`, `apps/web/src/web-session.ts`.
7. Components: `apps/web/src/main.tsx`, `App.tsx`, `screens/{Landing,Compare,
   Unsupported,Ended,Session}.tsx`, `transcript/{UserBubble,Prose,ToolRow,
   NoticeRow,AskWaiting}.tsx`, `Composer.tsx`, `Qr.tsx`, `styles.css`.
8. Build: `apps/web/build/harden.ts` (pure), `scripts/web-build.ts`,
   `apps/web/deploy/Caddyfile.web`.
9. Tests: `apps/web/test/*.test.ts` (below).
10. `changelog.d/web-app-chat.added.md` — one bullet: "**Chat from a browser.**
    A new web page (Chrome/Edge) lets you continue one tentacle session from
    any computer after scanning its code with your phone; approvals stay on
    the phone."

If the executor finds a needed `apps/mobile/src` module that imports RN, the
split adds that module and its new pure half here, in this order, before (5).

### Failure modes

| Case | Convergence |
|---|---|
| Browser lacks WebCrypto PQ / ignores `context` / exportable key | `unsupported{reason}` before any QR or socket (S1 detection). Test. |
| Mailbox leg drops / `rv` expires / relay restarts | S4's machine: rotate in `showing`, `expired` in `comparing` → "Start again". Driver test with a fake socket. |
| `granted` with no address on the CSP's relay | `ended{relay-unreachable}`; no dial attempted. Test. |
| Handshake `denied` (grant expired/revoked, or wrong keys) | `unauthorized` → link `stopped` → `ended{expired-or-revoked}`; no retry loop. Test with a fake client status. |
| Transient drop (Wi-Fi, laptop sleep) | `RemoteClient` redials with a fresh handshake (`channelFactory`); header shows "Reconnecting…" in words; re-attach resyncs the fold (`reset`). |
| Local clock passes `expiresAt` | `client.close()`, `ended`. The daemon's expiry is the authority; a skewed clock only moves the screen. Test with an injected clock. |
| Attach rejected (`UnknownSession`, `SessionArchived`, `Unauthorized`) | `ended{session-gone}`; the daemon refused `create`/`reopen` anyway (`web-allowlist.ts:79-85`). Test. |
| Daemon lost the session mid-link (recreate path) | `RemoteClient.recreate` sends `create`/`messages` (`remote-client.ts:4951-4955`) → `Unauthorized` → error surfaced → `ended{session-gone}`; never browser-supplied history in the daemon. Test via a refusing fake. |
| An ask arrives | Row "Waiting for approval on your phone"; requester never resolves allow/deny; on `permission_resolved` the router aborts → `DISMISSED` → row removed. **No `session/resolve_permission` ever leaves the page.** Test (spy). |
| Ask while no phone is attached | Daemon-side no-client fallback (blocking kinds stripped for web, `connection.ts:1298-1306`); the page just shows the row until resolved. |
| Enter while running | `enqueue` (queue row); refusal → text back in the field (`onReject`, `compose-queue.ts:126`). Test. |
| Returned rows | Mine back in the field once, never reclaimed (§8); others read-only. Test: no `session/reclaim` frame. |
| IME composition Enter | `none` (never sends a half-composed word). Test. |
| Two tabs on one grant | Both dial the same keys? No — each tab has its own keys and needs its own grant (memory-only, eval D2). |
| A needed phone module pulls RN | `forbidNative` fails the build; fix = split (never shim). Test of the plugin's matcher. |
| Inline script/style sneaks into `index.html` | `harden` fails the build. Test. |
| Non-reproducible output (timestamps, absolute paths) | `web:build --verify` fails; executor pastes a passing run in Execution. |
| React 19 added to the workspace disturbs the TUI's React 18 | TUI keeps its own `packages/tui/node_modules/react` (AGENTS §6); the full `bun run test` (TUI suites) and `typecheck` prove it. |
| Version skew page ↔ daemon | `initialize` `VersionMismatch` → `ended`-style screen "Update tentacle on the computer" (reuse the `stopped` reason). |

### Tests

All in `apps/web/test/` (discovered by `bun test`; pure modules, no DOM).
**Red first:** create each pure module as a stub exporting the names with
wrong values (e.g. `rowLane` → always `prose`; `keyAction` → always `none`;
`harden` → identity), show each test failing on its **assertion**, then
implement (AGENTS-core §4). Mutation checks noted per item (§9).

1. `block-lane.test.ts` — every `Row` kind and every `MdBlock` kind maps to
   the lane in §5; user rows align `end`; constants 720/1040. Mutation: map
   `table` to `prose` → fails.
2. `composer-keys.test.ts` — Enter idle → send; Enter running → queue;
   Shift+Enter → newline; Esc running → stop; Esc idle → none; blank → none;
   `isComposing` → none.
3. `web-asks.test.ts` — a request adds a row with the asker line only when the
   session has sub-agents; abort → resolves `DISMISSED` and removes the row; the
   promise never resolves otherwise (bounded check with `until`, never a
   sleep).
4. `web-session.test.ts` — the boundary contract, **real `Connection` with a
   `web` principal** (the Repro 3 harness, made permanent): attach + send +
   ask + enqueue + cancel succeed; a spy on the daemon side records **zero**
   `session/resolve_permission`, `session/answer_question`, `session/reclaim`
   frames and zero `Unauthorized` errors across the run, including a returned
   row and an ask resolved by the phone attachment. Mutation: make the
   requester resolve `{allowed:true}` → the spy sees `resolve_permission` →
   fails. Mutation: let `compose-adapter` forward reclaims → fails.
5. `web-session-dial.test.ts` — `dialableRelays` filters; the client is built
   with none of the trust options (assert the options object); a `denied`
   handshake (fake channel factory rejecting `ChannelError("unauthorized")`)
   → page `ended{expired-or-revoked}` with no further dial; recreate refused →
   `session-gone`.
6. `page.test.ts` — the machine: detection refusal → `unsupported`; S4
   `linked` → `connecting`; clock past `expiresAt` → `ended`; "Start again" →
   `linking` with a `new-code` effect.
7. `compose-adapter.test.ts` — my returned rows back in the field once across
   repeated `queued` states; another device's rows offered no Take; no reclaim
   action emitted.
8. `strings.test.ts` — every user-visible string is English (no Italian
   mockup leftovers: a small denylist `scadenza|telefono|Collega|In attesa`);
   every tool tone and link state has a non-empty word or glyph (meaning never
   by hue alone).
9. `harden.test.ts` — on a fixture `index.html`: integrity added to each
   script/link with the right sha384; CSP meta present; an inline `<script>`
   or `style=` → throws; the digest is stable for the same files and changes
   when one byte does.
10. `forbid-native.test.ts` — the matcher rejects `react-native`,
    `expo-crypto`, `@expo/x`, `bun:ffi`, `node:fs`; admits `@tentacle/client`,
    `marked`.
11. Typecheck/lint: `tsc -p apps/web` in `bun run typecheck`; Biome covers
    `apps/web` by default.

Evidence the executor pastes in Execution (not gate tests): `bun run
web:build --verify` output (two equal digests), the CSP of the built
`index.html`, and a manual Chrome run against a local daemon + relay showing
landing → compare → session → send → ask «waiting on the phone» → revoke from
the phone → «Access ended» (screenshots or a short note; no deploy).

## Execution

*— claude-opus-5-5, 2026-12-09*

**Load-bearing check re-run first** (throwaway test, a real `RemoteClient` over a
real web-principal `Connection`, deleted afterwards — now made permanent as
`apps/web/test/web-session.test.ts`):
```
turn1 text,turn_end
asks ["?"]
turn2 tool_start,tool_result,turn_end
errors []
methods initialize,session/open,session/snapshot,session/prompt,session/enqueue,session/cancel
 1 pass
```
Holds. Repro 1 also still holds (`apps/` had no `web`).

**As built, in order.** `apps/web/package.json` + `bun install` (`bun.lock`);
`apps/web/tsconfig.json`; root `package.json` (`typecheck` gains
`tsc -p apps/web --noEmit`, `web:dev`, `web:build`). Pure modules, each first as
a stub with wrong values, its test shown red on the assertions, then
implemented: `block-lane.ts` (4/4 red), `composer-keys.ts` (3 red; the
"→ none" cases pass trivially on a stub that always says `none`),
`web-asks.ts` (5/5), `page.ts` + `relays.ts` (8/8), `compose-adapter.ts` (5/6;
the structural "no reclaim key" check passes on the stub too), `strings.ts` +
`expiry.ts` + `browser-label.ts` (6/6), `build/harden.ts` (6/6),
`build/forbid-native.ts` (1/2). Effects: `web-session.ts`, `link-driver.ts`
(non-vacuity shown by mutation, below). Components, `index.html`,
`vite.config.ts`, `styles.css`, `scripts/web-build.ts`,
`apps/web/deploy/Caddyfile.web`, `changelog.d/web-app-chat.added.md`.

**Mutations (§9), each reverted after:**
- M1, the requester resolves `{allowed:true}`: `web-asks.test` 4 fail;
  `web-session.test` fails ON the property (`session/resolve_permission`
  appears in the sent frames, checked right after the phone sees the ask).
- M2, the page subscribes `onReturned` (which reclaims): `web-session.test`
  fails at its final check (`session/reclaim` appears).
- M3, `table` → `prose`: `block-lane.test` fails with `"table:prose"`.

**Evidence.**
`bun run web:build --verify`:
```
web build sha256 (run 1): 949c06c446fb323f40cb10c68090654233c8ce80095f599d519b9a4bab6d4b48
web build sha256 (run 2): 949c06c446fb323f40cb10c68090654233c8ce80095f599d519b9a4bab6d4b48
web build reproducible: OK
```
The built `index.html` head (`forbidNative` did not trip: no RN/Expo/Bun/Node
in the bundle):
```html
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src wss://relay.tentacle.so; base-uri 'none'; form-action 'none'">
<script type="module" src="/assets/index-BRcp2p3S.js" integrity="sha384-LblHmSPsf5p1hVznXRMn4fcLGM0u06mqJATDHGt8zUqYiGQx5o0+z1UR5mIsV1bq" crossorigin="anonymous"></script>
<link rel="stylesheet" href="/assets/style-C-DxVDI-.css" integrity="sha384-+vvmTdxl54haQ9z+C51Do8rZ5bvQAfYivDkde2Np+tw7hIuhZGFW+HXSjuPtLotq" crossorigin="anonymous">
```
Narrow checks: `bun test apps/web/test` 55 pass / 0 fail (12 files);
`tsc -p apps/web --noEmit` clean; `biome check` on every changed file clean.

**Drift from Implementation (and why):**
1. **The refused recreate surfaces only through `onError`, as a plain `Error`.**
   `RemoteClient.failSession` calls `onError(new Error("session S: recovery
   failed: …"))` (`remote-client.ts:5088`): the RPC code is lost, the link
   stays `up`, and no activity reaches `watch`. So `endedWhy` also maps the
   client's own wording `session <id>: recovery failed:` → `session-gone`
   (it already classifies the client's `terminalReason` text the same way).
   Proven over the real daemon: the redial lands on a host that lost `S`, the
   allowlist refuses the recreate's `create`/`messages` (`-32001` seen), the
   page ends `session-gone`, and the second host has no session `S`.
2. `EndedWhy` gained `version-mismatch` (the plan's version-skew row:
   "Update tentacle on the computer") and `disconnected` (any other stop).
3. Component files merged, not split: `transcript/Rows.tsx` (UserBubble,
   PendingRow, ToolRow, NoticeRow, AskWaiting) and `screens/Screens.tsx`
   (Detecting, Unsupported, Linking = Landing + Compare, Ended); plus
   `screens/Session.tsx`, `transcript/Prose.tsx`, `src/virtual.d.ts`.
4. Added `safe-href.ts` (+ test): a markdown link from model output becomes a
   link only for `https:`/`http:`/`mailto:` (`javascript:`/`data:` stay text).
5. Added `link-driver.test.ts` (the failure-modes table names a driver test
   with a fake socket; the Tests list did not). The recreate test lives in
   `web-session.test.ts` (it needs the real daemon), not in the dial test.
6. `apps/web` devDeps add `@tentacle/{daemon,agent,tools}` and `zod` for the
   boundary tests, as `apps/mobile` does. Pins: `vite` 8.4.2,
   `@vitejs/plugin-react` 6.3.1, `@types/react-dom` 19.3.0.
7. `web:dev` is `bun run --cwd apps/web dev` (the `vite` binary lives in
   `apps/web/node_modules`). The lane CSS is a virtual stylesheet
   (`virtual:lanes.css`) generated from `block-lane.ts`'s constants.
8. `vite.config.ts` `resolve.dedupe: ["marked", …]`: the phone's
   `markdown.ts` imports `marked` from `apps/mobile`; the page bundles its own
   pinned copy.

**Not verified here:** the manual Chrome run (landing → compare → session →
ask «waiting on the phone» → revoke → «Access ended») against a local daemon,
relay and the paired phone was NOT done in this run: it needs Chrome with
WebCrypto ML-KEM/ML-DSA and the phone. How: `bun run web:dev`, open it in an
up-to-date Chrome, scan with the phone (Settings → Connect a browser).
Full `bun run check`: left to the orchestrator's gate.

**Debt seen:** the bundle is 653 KB (the `@tentacle/client` index pulls
everything; Vite warns about chunk size) — a subpath-only import set would
cut it. Plus the deliberate debt listed under Review.

### Fix round 1

*— claude-opus-5-5, 2026-12-09*

**Review 1 MEDIUM (Edit loses the text) — FIXED.** The bubble routing moved
out of the screen into the session: `WebSession.act(action, id)`
(`apps/web/src/web-session.ts`, `act`): `send-now` → `sendNow`; otherwise
`withdraw`, and only `edit` hands the withdrawn text to `give` (the Composer's
`giveBack`). `Session.tsx` now only calls `session.act`; `Rows.tsx` types the
action as `BubbleAction`. `withdraw`/`sendNow` became locals (same bodies).

**Red → green:** new test `web-session.test.ts` «Edit on my pending row
withdraws it INTO the field; Cancel withdraws it and gives nothing back» (real
web-principal `Connection`, a turn held on a phone ask). Red with the screen's
old routing moved verbatim into `act`:
`expect(giveBack).toEqual({seq:1,text:"fix the tests"})` → received
`{seq:0,text:""}`. Green after the fix: `bun test apps/web` 56 pass / 0 fail.

**Mutation:** Cancel also gives the text back (`if (text !== null)`) → red
(`giveBack.seq` expected 1, received 2); reverted.

## Review

*(empty until reviewed — mandatory fresh-context, L)*

**Debt left deliberately (for the reviewer to weigh):** no `visibilitychange`
redial (decision 7); no `reclaim` from the browser (decision 3); official
relay only (decision 4); the X25519 static key is JS bytes (eval D2, moot
while keys are memory-only); `sha256Bytes` not wired (only `attachImage`
needs it — the attachments slice adds it with `blob/*`).

### Review round 1

*— claude-opus-5-5, 2026-12-09* (fresh context; same model family as the
planner, different from the executor deepseek)

**Verdict: REQUEST-CHANGES** (one MEDIUM).

1. **MEDIUM — Edit on a pending bubble loses the text.**
   `apps/web/src/screens/Session.tsx:77-80` routes every action that is not
   `send-now` to `void session.withdraw(id)` and throws its result away, so
   Edit behaves as Cancel. `withdraw` (`web-session.ts:346-357`) returns the
   text precisely so Edit can put it in the field. Scenario: a turn runs, the
   user queues "fix the tests", taps Edit → `session/unqueue` removes the row
   from the daemon, the field stays empty: the message is gone. Also a §7
   split breach: the action routing is branching inside a `.tsx`, which is why
   no test caught it. Fix: an `edit` path in the session/adapter (pure, tested)
   that feeds the withdrawn text to `giveBack`.

**Gate:** `bun test apps/web` 55 pass / 0 fail (12 files); `bun run lint`
clean; `bun run typecheck` exit 0; `bun run web:build --verify` two equal
digests (`68f0f435…`), built CSP as planned, one `<script src>`, no inline.
Full `bun run test` not run. Mobile e2e not run: the diff changes no file
under `apps/mobile` (imports only).

**Mutations (reverted, tree clean):** requester answers `{allowed:true}` at
request → `web-session.test.ts` fails (spy sees `session/resolve_permission`);
`handedBack` reset each step → `compose-adapter.test.ts` fails. Note: the
same allow answer given only on abort is NOT caught by `web-session.test.ts`
(only by `web-asks.test.ts`) — harmless, the router has settled by then.

**Attacks tried:** (a) DISMISSED after `permission_resolved` → router sends
nothing (`permission-router.ts:388`) — holds. (b) a stale session's late
`onEnded` after Start again → `close()` sets `ended`, `.then` closes a session
that attaches outside `connecting` — holds. (c) `dialableRelays` with
`ws:`/other host/garbage → filtered — holds. (d) markdown links → `safeHref`
allows only http(s)/mailto; no `innerHTML`/`dangerouslySetInnerHTML` in
`apps/web/src` — holds. (e) privacy scan of the diff (IPs, user/host names,
key paths) — none.

**Executor behaviour:** plan followed closely; the Edit slip is the kind the
§7 pure-module rule exists to prevent.

### Round 2

*— claude-opus-5-5, 2026-12-09*

**Verdict: APPROVE.** Finding 1 fixed (`7c1f5826`): the bubble's routing moved
out of the `.tsx` into `WebSession.act` (`web-session.ts:375-386`); Edit hands
the withdrawn text to `giveBack`, Cancel does not; `Rows.tsx` now types the
action as `BubbleAction`. `withdraw`/`sendNow` moved verbatim (no behaviour
change). New boundary test (real web-principal `Connection`) pins both Edit
and Cancel. **Mutation:** Edit's give-back disabled → that test fails;
reverted, tree clean. **Gate:** `bun test apps/web` 56 pass / 0 fail; lint
clean; typecheck (incl. `tsc -p apps/web`) clean. No new finding.
