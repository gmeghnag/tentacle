# feat/web-origin-name — the web client's official origin is `web.tentacle.so`

> **Status:** done
> **Branch:** `feat/web-origin-name`
> **Type:** feat · **Size:** S · **Blast:** cross-module (one protocol constant read by daemon, client, phone and web) · **Suited:** any
> **Changelog:** none — the web client is not released yet.

## Context

*— claude-opus-5-5, 2026-12-09*

Owner 2026-12-09 ~08:40 («Si passa a web»): rename the web client's origin from
`app.tentacle.so` to `web.tentacle.so`. Why: `apps.tentacle.so` already hosts
untrusted session apps, one letter away; the origin shown on the phone's
«Connect a browser» sheet is the user's QRLjacking check
(`docs/eval/web-client.md`, owner Q3), so it must not look like the untrusted host.
Cheap now: no iOS build with the sheet has shipped.

## Implementation

*— claude-opus-5-5, 2026-12-09*

- Load-bearing assumption: the official origin lives in ONE production constant,
  `WEB_OFFICIAL_ORIGIN` (`packages/protocol/src/web-payload.ts:26`); every other
  occurrence outside docs is a test fixture or the Caddy block (`rg` over the tree).
- Files: `packages/protocol/src/web-payload.ts` (constant + its doc comment),
  `apps/web/deploy/Caddyfile.web` (site name), 18 test files (fixtures/expectations).
- Failure modes: a stale QR from an older page names `app.` → the phone shows it as
  NOT official (warned), which is the intended behaviour for any other origin;
  the server keeps `app.tentacle.so` only as a redirect to `web.`.
- Tests: the existing origin tests, switched to `web.` first (red), then the constant.

## Execution

*— claude-opus-5-5, 2026-12-09*

1. Tests switched to `web.tentacle.so`: on the old constant 4 fail / 139 pass (red).
2. Constant + Caddyfile renamed: 161 pass / 0 fail across the 16 test files (green, with mobile deps installed).
3. Mutation: constant back to `app.` → 4 fail again; restored.
4. Historical docs (`web-grant-pairing.md`, `web-app-chat.md`, the eval) keep `app.` as written at the time; the eval records the rename.

## Review

*— claude-opus-5-5, 2026-12-09*

In-context (S, mechanical rename; no logic changed). Holds: `rg "app\.tentacle\.so"`
outside `docs/` is empty; the only production read is the constant; gate below.
