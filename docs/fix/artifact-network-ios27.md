# fix/artifact-network-ios27 — flows 30 and 18 on iOS 27

> **Status:** review
> **Branch:** `fix/artifact-network-ios27`
> **Size:** S · **Blast:** contained (e2e harness + two flows; no app code) · **Suited:** any model + standard Review
> **Changelog:** none (test-only: users see no change)

## Context

*— claude-opus-5-5, 2026-12-20*

The owner's iPhone runs iOS 27.3; the simulators were on 26.5. On a new iOS 27.2
simulator (C9760137) two flows were red
(`agent-message-fold/.tentacle/tmp/e2e-mobile/1797782738291/ios27/`):

- **30-artifact-escape**, at its LAST check: «Allow network did not let the fetch
  probe through: []». The two «none» checks before it passed. The screen showed
  fetch/xhr/websocket/eventsource as «blocked» with the network ON.
- **18-lock-cold-start**: `lock-screen` never visible. The screenshot shows the
  system Face ID sheet over the locked app. The hierarchy holds only SpringBoard
  plus the text «Face ID»: on iOS 27 the sheet hides the whole app tree from Maestro.

Question 1 (owner): is 30 the app, or the test's address (plain http to the Mac's
loopback from an opaque `about:blank` origin)?

**Repro / experiment (2026-12-20, iOS 27.2, the cached Release app, flow 30 with a
temporary fixture and a logging listener, all reverted):** added to `escape.html`
a `securitypolicyviolation` reporter and `fetch` to loopback (cors and no-cors),
to the Mac's LAN address (port 18431) (a throwaway listener) and to
`https://example.com/` (no-cors and cors). Result on screen after «Allow network»:

```
origin: about:blank null sc=false
X-loop-cors: blocked (TypeError)      X-loop-nocors: ok opaque 0
X-lan: ok opaque 0                    X-https: ok opaque 0
X-https-cors: blocked (TypeError)     fetch: blocked (TypeError)
CSP: form-action http://127.0.0.1:50558/?p=form     (the only CSP violation)
```

The LAN listener logged `GET /?p=x-lan` from the WebView. The probe listener's log
for the second run shows EVERY network-on probe arriving, `fetch` included:
`17:46:37.947Z GET /?p=fetch origin:null sec-fetch-mode:cors`. The flow, however,
read the listener at `17:46:36.746` (Maestro `commands.json`), 1.2 s BEFORE. The
WebKit log agrees: TCP to 127.0.0.1, response received, `didFailLoading
isAccessControl=1`. The «blocked (TypeError)» on screen is CORS refusing the
*response* (the listener sends no `Access-Control-Allow-Origin`); the request
had already gone out. It is the same on 26.5.

**Answer: the test.** The app's «Allow network» works on iOS 27 for loopback, LAN
and https. The flow raced the reload: after «Allow» the WebView remounts, and on
27.2 its requests start ~1.5 s later. `waitForAnimationToEnd` returned after
300 ms, so it was no sync. The same race made the two «none» checks weak on 27:
the scripts-on check read the listener ~0.5 s after the reload, before the page's
timed probes (0.5 s … 3 s) could fire.

## Implementation

*— claude-opus-5-5, 2026-12-20*

### Load-bearing assumption

The listener sees the network-on fetch on iOS 27. Proven above: the logged
request at 17:46:37.947Z.

### Design

- `apps/mobile/e2e/escape-probes.ts` `settleEscapeHits(read, expect)`: answer
  once the check is DECIDED. `fetch` returns as soon as the fetch is in the hits,
  or the hits at 15 s. `none` returns as soon as ANY hit arrives (fail fast), else
  `[]` after `ESCAPE_HOLD_MS` = 4 s, longer than the fixture's last timed probe
  (the meta refresh at 3 s).
- `hooks.ts` `escape-hits?expect=none|fetch` runs it. Without `expect` it is the
  old one-shot read.
- Flow 30 syncs on the PAGE, not on time. Before the inert check: the static
  `link` is on screen (document parsed, sub-resources asked for). Before the
  scripts-on check: the page's own self-report `fetch: blocked` is on screen (the
  reloaded page's code ran; the inert page has none). Then the hold window. The
  fetch check polls.
- Flow 18 waits for the system sheet (exact text «Face ID»; the lock's button
  reads «Unlock with Face ID»). It presents a NON-matching face; iOS shows «Face
  Not Recognized · Try Face ID Again · Cancel», and the flow taps Cancel. The lock
  raises no new prompt (F5, `app-lock.ts` `onAuthResult`), so the app's tree is
  readable. It asserts `lock-screen` and `lock-unlock` visible, with
  `computers-list` and the computer row NOT visible, in that same tree. Then it
  taps Unlock, waits for the sheet and presents a match. The «nothing before the
  face» proof is now non-vacuous on both systems: the lock's own ids are visible
  next to the hidden content.

Nothing in the app changes: no ATS, local-network or CSP change.

### Failure modes

- A real escape in the window: `none` returns at once with it → the flow throws
  «ESCAPED».
- An escape scheduled later than 4 s after the page is on screen is outside the
  window. The fixture's latest is 3 s. A future probe later than that needs
  `ESCAPE_HOLD_MS` raised.
- The fetch never comes: the hook returns the hits at 15 s → the flow throws with
  them.

### Tests

`apps/mobile/test/e2e-escape-probes.test.ts`, «the escape checks wait for the
page»: the real hooks server, with a hit landing late (fetch at 300 ms, meta-refresh
at 3 s), the full 4 s hold, and the flow's order (page seen → check). Red on the
old hook (4 fail: `[]` returned at 0 ms, and the script had no `?expect=`), green
after.

## Execution

*— claude-opus-5-5, 2026-12-20*

As planned, plus one drift. Flow 18's first version expected a non-matching face
to end the prompt. On 27.2 the system keeps it up with «Try Face ID Again /
Cancel» (screenshot, run 1797788934906), so the flow taps Cancel.

- Unit: `bun test apps/mobile/test/e2e-*.test.ts` 406 pass; typecheck clean; lint clean.
- Flows on the cached Release app:
  - iOS 27.2 (C9760137): 30 ✓ (run 1797788934906), 18 ✓ (1797789228680), then
    both again after merging main db7501bb5 (run 1797789752520).
  - iOS 26.5 (a new iPhone 17 Pro sim, deleted after): 18 ✓ and 30 ✓
    (run 1797789439559).
- Not done: the three-address page on 26.5. The question was decided on 27
  (loopback, LAN and https all reach the network), and 26.5 passes the unchanged
  loopback check.

## Review

*— <model-id>, <YYYY-MM-DD>*
