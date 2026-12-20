# feat/app-privacy-consent — The privacy policy link, and one permission before the first pairing

> **Status:** execution
> **Branch:** `feat/app-privacy-consent`
> **Size:** M · **Blast:** contained (mobile only: the `Pair` route; no protocol, no daemon) · **Suited:** strong model + fresh-context Review (it is for an App Store submission)
> **Changelog:** `changelog.d/app-privacy-consent.added.md`

## Context

*— claude-opus-5-5, 2026-12-20*

The app goes to App Store review. Two of Apple's rules are not met today:

- **5.1.1(i)**: the privacy policy must be reachable inside the app. Nothing in
  `apps/mobile` links to it.
- **5.1.2(i)**: the app must say that what a person writes goes to a third-party
  AI, and get permission first. Nothing says it, nothing asks.

The owner chose **variant C** of the mockups (`.tentacle/mockups/app-privacy-consent/`):
one step of its own before the first pairing, once for this iPhone. The model is
not known yet at that point (the QR carries none), so the text names none. That
reading of the two rules is ours, not a guarantee of the review.

**Who is asked.** The permission is asked when a person goes to pair. **A phone
paired by an earlier version is not asked until it pairs again** (another
computer, or the same one): it goes on working as before. Only testers have such
a phone (owner, 2026-12-20), so there is no second trigger for them.

**Repro** (2026-12-20, on 46b22067f): `git grep -n "tentacle.so/privacy\|Before you pair" -- apps/mobile`
prints nothing. A fresh install opens on the paste field and the scanner.

## Implementation

*— claude-opus-5-5, 2026-12-20*

### Load-bearing assumption

**Every way into pairing is the one `Pair` route, and only `PairRoute` dials.**
(Lines of `App.tsx` on 46b22067f.)

- The first start: `initialRoute` (`src/routes.ts:314`); the last computer
  removed: `:3928`. Add a computer: `:3910`, `:4109`. Pair again: `:3913`. A link:
  `:3397` (the app is up) and `:3422` (it was parked, cold start).
- The scanner and the pasted line are inside `PairRoute` (`:1167`, `:1270`).
- `runPairing` has one caller (`:1230`), and it is the only user of `phoneDial`
  (`:1234`). Reading a line only parses it and reads the Keychain (`:1189`).

So a gate around `PairRoute` covers all of them, and while it is closed the code
that can contact a computer is **not mounted**.

### Preconditions

- The link's text is a param of the route (`PairRouteParam.linkText`), so it
  outlives whatever the screen draws. `PairRoute` submits it on mount, once.
- A link that arrives under the lock is routed below the lock's cover
  (`LockGate` wraps the navigator), so the gate is what shows after the unlock.
- «Connect a browser» is not a pairing: it needs a computer already paired, and
  its scanner reads `tentacle://web` only.

### Design

- `src/pair-consent.ts` (pure): the copy, the policy's address, and the step:
  `reading → ask | pair`, `ask → pair` (Continue) `| refused` (Not now),
  `refused → ask` (Read again). Only `pair` mounts the pairing.
- `src/pair-consent-store.ts` (pure) + `-expo.ts` (wiring): `{v:1, allowed:true}`
  in the Keychain, the `photo-settings-store.ts` pattern and accessibility class.
  Anything that is not exactly that record asks again.
- `PairGate` (`App.tsx`) wires them around `PairRoute`. `PairConsentScreen`
  draws `ask` and `refused`; `ui/PrivacyLink` is the link. Reused: `ScreenHeader`,
  `Banner`, `PillButton`, `HeaderIcon`, `BandSection`, `Row`.
- A screen opened over another one keeps its Cancel (not in the mockup, which
  draws the first start, where there is nowhere to go back to).

### Files

`src/pair-consent.ts`, `src/pair-consent-store.ts`, `src/pair-consent-expo.ts`,
`src/ui/PrivacyLink.tsx`, `src/ui/Icon.tsx` (the ↗ glyph),
`src/screens/PairConsentScreen.tsx`, `src/screens/PairScreen.tsx`,
`src/screens/SettingsScreen.tsx`, `App.tsx`, the e2e flows that pair.

### Failure modes

- **Unreadable record, or a Keychain error:** asked again; never read as a yes.
- **The write fails:** the person did say yes, so this run goes on; the next
  launch asks again. One line in the app's log.
- **A newer build's record:** asks, and is left as it is (never overwritten).
- **The record is still being read:** a spinner, never the pairing and never a
  flash of the question.
- **A second link while the question is up:** the newest one wins, as today.
- **Not now:** nothing is written. The link stays in the route, so Read again →
  Continue goes on with it. Leaving the screen and coming back asks again.
- **Reinstall:** iOS keeps Keychain items, so the yes outlives a delete, exactly
  as the paired computers do.

### Tests

`test/pair-consent.test.ts` (the steps), `test/pair-consent-store.test.ts` (the
record), `test/pair-consent-wiring.test.ts` (`App.tsx` cannot be imported in Bun,
so the gate is pinned in its source: every way in, and no dial outside it). Journey,
on a real daemon: flow `64-pair-consent` (a link launches the app → continue → its
line; then, with the yes forgotten, a link under the lock → refuse → the daemon saw
no claim → read again → continue → the same line → pair → relaunch, not asked
again).

## Execution

*— claude-opus-5-5, 2026-12-20*

Built as planned. Red first: the wiring tests failed on the app without the gate
(4 of 4 that need it). Then 20 mutations, each red: the gate open or bypassed, a
dial or the camera outside the pairing, every way in sent elsewhere, the link's
line dropped, «Not now» storing a yes, Continue not stored, each way of reading a
bad record as a yes, and each link removed.

**E2e** (iPhone 17 Pro, 402 pt, iOS 26.5), 14 flows pass: 64, 19, 12, 13, 14,
18-camera-denied, 20-camera-close, 22-relay-only, 24, 49, 01, 16, 17-persisted,
37. Three were red on the first run, all in the flows, not in the app:

- `18-camera-denied` and `20-camera-close`: Maestro's `hideKeyboard` makes a small
  drag from the middle of the screen. With the keyboard up the new link is there,
  and the browser opened. They now tap the form's Continue with the keyboard up,
  as `_pair` does.
- `64`: the link was sent about 150 ms before the app's JS ran, and React Native
  has no listener yet (it was so before this task; no person is that fast). The
  flow now covers the two real cases: the link launches the app, and the link
  arrives with the lock on screen.

Every flow that pairs goes through the new `_pair-consent`. `android-pq` was
changed the same way and **not run** (no emulator here).

**Against the mockup** (`.tentacle/mockups/app-privacy-consent/built/`, light and
dark, side by side): the same, except that «Read again» is not underlined, because
the app's `Banner` draws all its actions so.

**Gate:** lint and typecheck clean; full `bun run test` green. On a loaded Mac a few
socket/timeout tests of other packages failed, different ones at each run; those
files pass alone.

**Not done:** the live use on the owner's iPhone (a fresh install, the link from
the real Camera). The task stays in `execution` until then.

**After the review** (its three nits): each step starts at its own top, VoiceOver
announces the new title both ways (queued), and a policy link that cannot be opened
shows an alert with the address and «Copy address». Seen on a
second Mac's iPhone 17 Pro simulator (402 pt): flow 64 passes (155 s), and at the
largest text size both states start at their title and reach their buttons. That
look found one defect, now fixed: the second paragraph lost its last word. At 3x,
Yoga can round a tall text one pixel short, and iOS then drops its last line; 0.1 pt
of bottom padding makes it round up. Any other long text of the app can meet the
same rounding at the larger sizes: not looked at here. Flow 64 also failed once by its
own race (a stop sent before the app was up); it now waits for the app.

## Review

*— claude-opus-5-5, 2026-12-20. A fresh context, but the same model as the executor: shared blind spots are possible.*

**Verdict: APPROVE-WITH-NITS.** No way to pair or to contact a computer before
Continue was found, and no pairing line is lost or used twice. The nits do not
block the submission.

**Findings (all nits)**

1. `src/screens/PairConsentScreen.tsx:43`: `ask` and `refused` share one
   `ScrollView`, so the scroll position is kept. At the largest text size (iPhone
   SE, seen live), «Not now» lands with the screen's title out of view and
   «Pairing is off» under the status bar, and «Read again» opens the question past
   its title. Nobody is stuck: everything is reached by scrolling. A `key={step}`
   would fix it.
2. `src/screens/PairConsentScreen.tsx:91`: the same swap moves no VoiceOver focus
   and announces nothing (on iOS `Banner`'s `alert` role does not announce by
   itself). Every control has a role and a label. From the code; VoiceOver itself
   was not run.
3. `src/ui/PrivacyLink.tsx:13`: a refused `openURL` is an unhandled rejection and
   the tap does nothing visible. The app's other links do the same.

**Gate.** Typecheck 0; lint 0 (3920 files). Full `bun run test`, two runs: the
first 30262 pass, 29 skip, **3 fail**; the second 30265 pass, 29 skip, 0 fail. The
three were two steering tests of `packages/tui/test/queue.test.tsx` and one of
"the helper's log"; those files pass alone, and the branch touches nothing in
`packages/`.

**Mutations**, each red, then reverted (tree clean): the gate starts open; the
route mounts `PairRoute`; «Not now» pairs; a bad record is a yes; the parked
line dropped; a newer record overwritten.

**Premises.** The `App.tsx` lines cited on 46b22067f: all TRUE. `runPairing` and
`phoneDial` have one use each, inside `PairRoute`.

**Attacks tried**, on this branch's built app, on a new iPhone SE simulator with a
local listener as the computer:

- A link launches the app under the lock, a second one comes during the question,
  a third after «Not now»: still the question, then still «Pairing is off»;
  Read again → Continue shows the review of the THIRD. The listener saw nothing
  until the review's own confirm, then one connection, to the third.
- Scanner and paste: inside `PairRoute`, not mounted before the yes (code, wiring
  test). A push routes only to `Computers` or a session, never to pairing.
- A phone that already has computers: the gate is only on `Pair`, its store is
  not touched, and the new Keychain key is separate.
- A record that is garbage, newer or unreadable: asks; Continue always goes on.
- The largest text: all the words, the link and both buttons are reachable, and
  none is cut (finding 1 apart).

**Text.** True against the code and the live policy (`https://tentacle.so/privacy`
answers 200 and says the same: the computer, then the AI model configured).

**Pictures against variant C:** the same in light and dark, but for the declared
«Read again» without underline, and the Cancel on the form, opened there from
Computers.

**Not verified:** the executor's 14 e2e flows were not run again; Android; the
live use on the owner's iPhone, which is still open.

**The executor:** built to the plan, and its report matches what was found; it did
not mention the largest text size or VoiceOver.
