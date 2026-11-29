# fix/mobile-log-token-field — the push trace logged `token=true`, which reads as a leaked token

> **Type:** fix · **Size:** S · **Blast:** contained (two log field names + tests; no wire, no persistence) · **Suited:** any model, standard review

## Context

TestFlight build 3's e2e gate (main bc2001bd) failed flow `21-export-logs` 3 times out of 4 (one pass on retry). Its canary script (`apps/mobile/e2e/flows/21-log-canaries.js:26`) refuses any `token=` in the exported app log, and the log had:

```
info push step=token ms=9 token=<…>
info push step=facts ms=11 token=<…>
```

The value is a boolean (`token=true`: «a token exists»), never the token — but the field NAME `token` makes the line read `token=…`, which the canary (rightly) and a person reading a shared log both take as a leaked query parameter. The fields came with fix/mobile-push-permission-never-asked (`push-trace.ts:114`, `push-expo.ts:170`). Intermittent because the lines appear only when the simulator's push registration reaches `facts`/`token` before the export.

*— claude-opus-5-5, 2026-11-29*

## Implementation

- **Load-bearing assumption:** the only `token`-named log fields are the two `describe` callbacks (verified: `rg '"token"|token:' apps/mobile/src/push*.ts apps/mobile/src/notifications*.ts` → `push-trace.ts:114`, `push-expo.ts:170`; the rest are types/variables).
- **Design:** rename the field to `hasToken` at both sites (`hasToken=true` does not match `\btoken=`). The canary stays strict.
- **Failure modes:** a future step naming a field `token` → pinned by a source-text test (push-expo.ts runs only on a device).
- **Tests:** `push-trace.test.ts`: the sync trace contains `hasToken=true` and no `\btoken=`; a source pin that no `describe` in `push-expo.ts`/`push-trace.ts` emits a `token` key.

*— claude-opus-5-5, 2026-11-29*

## Execution

As planned. Red first: the new `not.toMatch(/\btoken=/i)` failed on main (1 fail of 5), green after the rename. Non-vacuity of the source pin by mutation: putting `token: true` back in `push-expo.ts` → the pin fails (1 fail), reverted. Flow 21 itself is re-run by the build-3 e2e gate.

*— claude-opus-5-5, 2026-11-29*

## Review

In-context (contained, S). Holds: the value logged is unchanged (a yes/no), only its name; the redaction in `app-log.ts` is untouched; the canary is not weakened. Gate: see the merge commit's `bun run check`. Not verified here: flow 21 on the simulator (the build-3 gate runs it).

*— claude-opus-5-5, 2026-11-29*
