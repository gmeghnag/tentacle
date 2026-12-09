# fix/apps-domain-tntcl — one apps domain: `apps.tntcl.dev` (apps at `<id>.apps.tntcl.dev`)

> **Status:** implementation (APPROVED)
> **Branch:** `fix/apps-domain-tntcl`
> **Type:** fix · **Size:** S · **Blast:** cross-module · **Suited:** Sonnet executes; standard Review (no §7 invariant, no wire/persisted format change)
> **Changelog:** `changelog.d/apps-domain-tntcl.changed.md` — one bullet: session apps now live at `https://<id>.apps.tntcl.dev` (the default `apps.domain` is `apps.tntcl.dev`).

## Context

*— claude-opus-5-5, 2026-12-05*

Owner, 2026-12-05: «Dovrebbero puntare ad `<app>.apps.tntcl.dev`». Today the apps
domain has three different values:

| Where | Value | Evidence |
|---|---|---|
| Client default (`apps.domain`) | `tntcl.dev` → apps at `<id>.tntcl.dev` | `packages/config/src/defaults.ts:147` |
| Repo deploy files | `tntcl.dev` | `apps/apps-host/deploy/apps-host.service:26` (`--domain tntcl.dev`), `apps/apps-host/deploy/Caddyfile.apps:15` (`*.tntcl.dev, tntcl.dev {`) |
| Production (hand-set) | `apps.tentacle.so` | the live site block, identical to `Caddyfile.apps` except the three domain lines (`diff` below); the infra script installs it as `/etc/caddy/sites/apps.tentacle.so.caddy` (`04-apps-host.sh:9`, infra repo, not this one) |

The client default and the host must agree: the client accepts a lease only if
`lease.url === https://<id>.<its domain>/` (`packages/daemon/src/apps-client.ts:180`),
dials `https://<its domain>` (`apps-client.ts:106`) and signs its domain into
every request (`apps-client.ts:233`, `host: this.domain`), which the host checks
against its own `--domain` (`apps/apps-host/src/server.ts:124`). So today a
default client cannot publish to production at all.

Decision served: ONE truth, `apps.tntcl.dev` — control/API pages at
`https://apps.tntcl.dev`, apps at `https://<id>.apps.tntcl.dev/` — in the default,
the unit, the site block, the docs, the tests; deployed together with P6
(`feat/apps-pq-publisher`, merged bae05d22).

**Repro** (2026-12-05, worktree off main c7fc824d):

```text
$ diff live-apps.tentacle.so.caddy apps/apps-host/deploy/Caddyfile.apps
1c1
< # Caddy site block for session apps — apps.tentacle.so and *.apps.tentacle.so
---
> # Caddy site block for session apps — tntcl.dev and *.tntcl.dev
6c6
< #   import /etc/caddy/apps.tentacle.so.caddy
---
> #   import /etc/caddy/tntcl.dev.caddy
15c15
< *.apps.tentacle.so, apps.tentacle.so {
---
> *.tntcl.dev, tntcl.dev {

$ rg -n 'DEFAULT_APPS_DOMAIN =' packages/config/src/defaults.ts
147:export const DEFAULT_APPS_DOMAIN = "tntcl.dev";
$ rg -n -- '--domain' apps/apps-host/deploy/apps-host.service
26:ExecStart=… --trust-proxy --domain tntcl.dev --abuse-email …
```

The executor re-runs the two `rg` lines on the branch before editing (both must
still show `tntcl.dev`).

## Implementation

*— claude-opus-5-5, 2026-12-05*

**APPROVED** (owner delegated the details 2026-12-05; decisions below).

### Load-bearing assumption

A multi-label apps domain works unchanged in the host's router: `hostRoute`
treats `name === domain` as control and `<one label>.<domain>` as an app, any
deeper name as unknown (`apps/apps-host/src/app-id.ts:38-52`: suffix match on
`.${apex}`, label `^[a-z0-9-]+$`, no dots). So with `--domain apps.tntcl.dev`:
`apps.tntcl.dev` → control, `x.apps.tntcl.dev` → app `x`, `tntcl.dev` and
`a.b.apps.tntcl.dev` → unknown. The config schema already accepts multi-label
domains (`packages/config/src/schema.ts:727-732` regex; `apps-config.test.ts:22`
passes `a.b-c.example`). No code change is needed — only values.

### Preconditions

- The default is consumed only through config: `resolve.ts:871`
  (`pick(undefined, fileConfig.apps?.domain, DEFAULT_APPS_DOMAIN)`), surfaced by
  `key-docs.ts:1365-1372`, passed to the publisher at `cli/src/wiring.ts:878` and
  `cli/src/serve.ts:968`. An explicit `apps.domain` in a config file overrides it.
- `docs/guide/configuration.md`'s config table is GENERATED from `key-docs.ts`
  and pinned by `packages/config/test/readme-config-table.test.ts:33-38`
  (`bun run docs:config`, `package.json:23`) — edit by regenerating, not by hand.
- Persisted app records check only `https://<app>.` as the url prefix
  (`packages/daemon/src/apps-records.ts:20`), so a record carrying an old-domain
  url still loads; Republish rewrites it (runbook §10, `apps-down-on-exit.md` F16).
- `apps-host` does not depend on `@tentacle/config` (`apps/apps-host/package.json`
  dependencies), so the cross-check below reads files, not imports.
- No protocol schema or `session/update` change ⇒ no `protocol.d/` note; no
  on-disk format change. The signing code of P6 is not touched.

### Design

Values only, one truth `apps.tntcl.dev`:

- `DEFAULT_APPS_DOMAIN = "apps.tntcl.dev"`; the schema doc comment says the same.
- Unit: `--domain apps.tntcl.dev`; header comment `<id>.apps.tntcl.dev`.
- `Caddyfile.apps`: site line `*.apps.tntcl.dev, apps.tntcl.dev {`; comments
  `apps.tntcl.dev and *.apps.tntcl.dev`, `import /etc/caddy/apps.tntcl.dev.caddy`.
  The `tls { dns hetzner {env.HETZNER_API_TOKEN} … }` block is unchanged (the
  token covers the `tntcl.dev` zone, where `_acme-challenge.apps.tntcl.dev` lives).
- A drift guard so the three can never disagree again (see Tests).

#### Orchestrator decisions

- **D1 — historical design docs:** the four merged design docs that carry the
  «Changed by `docs/fix/apps-down-on-exit.md`» banner
  (`docs/feat/session-apps.md:3`, `session-apps-host.md:3`,
  `session-apps-publish.md:3`, `session-apps-container-ports.md:3`) get ONE
  added banner line: «**Changed by `docs/fix/apps-domain-tntcl.md`
  (2026-12-05):** apps live at `https://<id>.apps.tntcl.dev` (control pages
  `https://apps.tntcl.dev`).» Their bodies stay as written (history).
  `docs/fix/apps-down-on-exit.md`, `docs/eval/caddy-memory.md`, `TODO.md` and
  `CHANGELOG.md` are NOT touched. *Recommended: rewriting merged plans falsifies
  their record; the banner is how this repo already marks a superseded value.*
- **D2 — `docs/feat/apps-pq-publisher.md`:** its deploy is still pending and
  rides this fix, so its domain mentions (`:68`, `:75`, `:85`, `:268`, `:279`)
  become `apps.tntcl.dev`. *Recommended: the operator follows those curl lines.*
- **D3 — apex `tntcl.dev`:** no Caddy block for it any more; nothing is served at
  the bare apex. *Recommended: smallest surface; nothing ever ran there in
  production.*
- **D4 — DNS records:** explicit `A apps.tntcl.dev` and `A *.apps.tntcl.dev`
  (runbook §0). A `*.tntcl.dev` wildcard does NOT cover `x.apps.tntcl.dev` once
  `apps.tntcl.dev` exists as a node (its own A record, or the
  `_acme-challenge.apps.tntcl.dev` TXT that DNS-01 creates — RFC 4592 closest
  encloser). *Recommended: the failure would appear only at the first app visit.*
- No choice here weakens an AGENTS §7 trust rule: apps stay on the separate
  registrable domain, same-site with each other and with the control pages
  exactly as at `<id>.tntcl.dev`; HSTS stays «this name only». If a Public Suffix
  List entry is ever submitted, it is `apps.tntcl.dev` (runbook §11 line).

### Files

1. `packages/config/src/defaults.ts:147` — `"apps.tntcl.dev"`.
2. `packages/config/src/schema.ts:727` — comment default `apps.tntcl.dev`.
3. `docs/guide/configuration.md` — `bun run docs:config` (never by hand).
4. `apps/apps-host/deploy/apps-host.service:1,26` — header + `--domain apps.tntcl.dev`.
5. `apps/apps-host/deploy/Caddyfile.apps:1,6,15` — as in Design.
6. `apps/apps-host/src/main.ts:49` — help example `(e.g. apps.tntcl.dev)`.
7. Tests: `packages/config/test/apps-config.test.ts:13-14,22,26-28`;
   `apps/apps-host/test/deploy.test.ts:67,138,214`;
   `apps/apps-host/test/app-id.test.ts` (one added case);
   fixtures `packages/protocol/test/apps-publish-wire.test.ts:10`,
   `packages/protocol/test/json-schema.test.ts:1028` → `https://abcdefghijklmnop.apps.tntcl.dev/`.
8. `docs/ops/apps-host-deploy.md` — every `tntcl.dev` → `apps.tntcl.dev`
   (title; §0 records per D4 + `dig +short apps.tntcl.dev`,
   `dig +short x.apps.tntcl.dev`; §4 install path
   `/etc/caddy/apps.tntcl.dev.caddy` + import line; acme-dns fallback
   `_acme-challenge.apps.tntcl.dev`; §5 smoke URLs; `:149` `DOMAIN` default;
   `:198` report URL; `:288`, `:299-301`; §12 config example). §10 «The move to
   `tntcl.dev`» becomes «The move to `apps.tntcl.dev`» from production's
   `apps.tentacle.so`: keep the data dir, remove the old site file, deploy the
   host before the clients. §11 first bullet: no longer same-site with
   `tentacle.so`; apps are same-site with each other and with
   `apps.tntcl.dev` (a PSL entry would be `apps.tntcl.dev`).
9. `docs/guide/apps.md:4,12,14,29` — `<id>.apps.tntcl.dev`,
   `https://apps.tntcl.dev/report`, default `apps.tntcl.dev`.
10. Banners per D1; `docs/feat/apps-pq-publisher.md` per D2.
11. `changelog.d/apps-domain-tntcl.changed.md` — one bullet:
    ```md
    - **Session apps now live at `https://<id>.apps.tntcl.dev`.** The default `apps.domain` is `apps.tntcl.dev`; apps published at the old address go offline at the switch and Republish brings them back at the new one.
    ```

Done-check: `rg -n 'tntcl\.dev' --hidden -g '!.git' -g '!.tentacle' . | rg -v 'apps\.tntcl\.dev'`
prints only the files D1 leaves as history (`CHANGELOG.md`, `TODO.md`,
`docs/fix/apps-down-on-exit.md`, the bodies of the four design docs) — list the
output in Execution.

### Failure modes

| # | Case | How it converges |
|---|---|---|
| F1 | A host config sets `apps.domain` explicitly (e.g. the old `apps.tentacle.so` or `tntcl.dev`) | it overrides the default (`resolve.ts:871`); the host refuses the signature (`server.ts:124`) or the client refuses the lease url (`apps-client.ts:180`) — a loud publish error, nothing half-published. Infra step 4 below checks the owner's config. |
| F2 | Released clients (≤ 0.13.0, default `tntcl.dev`) after the switch | dial `https://tntcl.dev`, which has no site block (D3): the publish fails loudly (TLS/connection error). Fixed by upgrading or setting `apps.domain`. Pre-public, `apps.enabled` defaults to off. |
| F3 | DNS: only `*.tntcl.dev` exists | `x.apps.tntcl.dev` stops resolving once `apps.tntcl.dev` exists (D4). Converges by the explicit records in runbook §0, checked with `dig` before the cutover. |
| F4 | Apps live on `apps.tentacle.so` at the switch | the old site file is removed: their URLs stop at once. Data dir kept (`SYNC_STATE`, not a fresh dir) ⇒ ids survive; records still load (`apps-records.ts:20`); Republish brings the same id back at `<id>.apps.tntcl.dev`. |
| F5 | Old site file left in place | Caddy keeps renewing a cert for `apps.tentacle.so` and proxies its hosts to the apps host, which answers them `unknown`. Converges: infra step 2 removes it. |
| F6 | Wildcard cert not issued (DNS-01 propagation) | same `tls` block as today (90 s delay); the smoke test `https://apps.tntcl.dev/healthz` fails loudly before any client is pointed there. |
| F7 | `a.b.apps.tntcl.dev`, bare `tntcl.dev` reaching the host | `unknown` (`app-id.ts:38-52`), pinned by the new `app-id` case. |

### Tests

Red first (run on the branch BEFORE editing the values; paste the failures in
Execution):

- `packages/config/test/apps-config.test.ts:14` — `resolve({}).apps` →
  `{ enabled: false, domain: "apps.tntcl.dev" }` (red: `tntcl.dev`). Rename the
  test «off by default, at apps.tntcl.dev».
- `apps/apps-host/test/deploy.test.ts:67` — `parsed.args.domain` →
  `"apps.tntcl.dev"`; `:138` — `/^\*\.apps\.tntcl\.dev, apps\.tntcl\.dev \{$/m`;
  `:214` — `runbook` contains `"https://apps.tntcl.dev/healthz"`. All red today.
- **Drift guard** (new, in `packages/config/test/apps-config.test.ts`; config-side
  because apps-host does not depend on config): read
  `apps/apps-host/deploy/apps-host.service` and `Caddyfile.apps` as text; assert
  the unit's `--domain (\S+)` equals `DEFAULT_APPS_DOMAIN` and the Caddy file has
  the line `*.${DEFAULT_APPS_DOMAIN}, ${DEFAULT_APPS_DOMAIN} {`. Green on main
  (both are `tntcl.dev`) — it is not the red test; prove non-vacuity by mutation:
  set the unit to `--domain x.example`, see it fail, revert.
- `apps/apps-host/test/app-id.test.ts` — one case with domain `apps.tntcl.dev`:
  `x.apps.tntcl.dev` → app `x`; `apps.tntcl.dev` → control; `tntcl.dev`,
  `x.tntcl.dev`, `a.b.apps.tntcl.dev` → unknown. Pins F7 (green on both: a
  property guard for the load-bearing assumption).
- Fixture urls in the two protocol tests: cosmetic, no assertion depends on the
  domain.
- Narrow runs: `bun test packages/config/test/apps-config.test.ts
  apps/apps-host/test packages/config/test/readme-config-table.test.ts
  packages/protocol/test`; then `bun run check`.

## Execution

*— claude-opus-5-5, 2026-12-05 (planner: infra handover only; the executor writes the as-built above it)*

### Infra handover (orchestrator; never an executor; no server touched by this task)

Order: DNS → host → verify → clients.

1. **DNS** (zone `tntcl.dev`): `A apps.tntcl.dev` and `A *.apps.tntcl.dev` → the
   apps box. Check from outside: `dig +short apps.tntcl.dev`,
   `dig +short x.apps.tntcl.dev`.
2. **`04-apps-host.sh` (infra repo), line 9** — install under the new name and
   drop the old one:
   ```sh
   put "$DEP/Caddyfile.apps" /etc/caddy/sites/apps.tntcl.dev.caddy
   on 'rm -f /etc/caddy/sites/apps.tentacle.so.caddy'
   ```
   (the `rm` before the final `systemctl reload caddy` on line 15). If the main
   Caddyfile imports the site file by NAME rather than a `sites/*` glob, rename
   that import to `apps.tntcl.dev.caddy` too. The unit (line 8) comes from the
   repo, so after the merge it carries `--domain apps.tntcl.dev`; keep the data
   dir (`/var/lib/tentacle-apps`, no fresh state).
3. **Run it with the merged main (P6 + this fix)**, then from outside:
   `curl -sS https://apps.tntcl.dev/healthz` → `{"ok":true,"v":2}`;
   `curl -sSI https://x.apps.tntcl.dev/` → an answer from the apps host (404
   page), not a TLS error.
4. **Clients:** on the owner's hosts, check the host config for an explicit
   `apps.domain` and remove it (or set `apps.tntcl.dev`) — F1; restart
   `tentacle daemon` only with the owner's OK; Republish old apps (F4).

### As-built

*— claude-sonnet-5-5, 2026-12-05*

- Load-bearing check re-run: `defaults.ts:147` and the unit `--domain` both showed `tntcl.dev`; `hostRoute` (`app-id.ts:38-52`) suffix-matches, so a multi-label domain needs no code.
- Red (before values): 4 fails — `apps-config` default, `deploy.test` unit/Caddy/runbook; drift guard and the `app-id` case green on both (as planned).
- Values switched per Files 1–10 (`defaults.ts`, `schema.ts` comment, unit, `Caddyfile.apps`, `main.ts` help, two protocol fixtures, `docs/guide/apps.md`, runbook incl. §0 D4 note, §10 move from `apps.tentacle.so`, §11 same-site bullet, cookie line in §5; `apps-pq-publisher.md` per D2; four D1 banners); `docs/guide/configuration.md` regenerated by `bun run docs:config`. Changelog fragment `changelog.d/apps-domain-tntcl.changed.md`.
- Green: `bun test packages/config/test/apps-config.test.ts readme-config-table.test.ts apps/apps-host/test packages/protocol/test` → 940 pass, 0 fail. `bunx biome check packages/config apps/apps-host packages/protocol/test` clean.
- Mutations (drift guard): unit `--domain x.example` → guard FAILS; Caddy site line `*.tntcl.dev, apps…` → guard FAILS; both reverted, green.
- Done-check leftovers (`tntcl.dev` without `apps.`): `CHANGELOG.md`, the four banner lines (history), `docs/fix/apps-down-on-exit.md`, this doc, the `app-id` test's negative cases, and runbook line 14 («zone `tntcl.dev`» — the DNS zone, intentional).
- Drift: none. Full gate (`bun run check`) not run by me, per the brief.

## Review

*— claude-opus-5-5, 2026-12-05* (fresh context; the planner was the same model, but the executor was Sonnet)

**Verdict: APPROVE-WITH-NITS** (no HIGH/MEDIUM).

- **Gate (touched scope):** `bun test` on apps-config, readme-config-table, `apps/apps-host/test` and `packages/protocol/test` → 940 pass / 0 fail. `bun run lint` is clean (3207 files) and `bun run typecheck` is clean. The full `bun run check` was not run; the orchestrator runs it at merge.
- **Premises:** all TRUE. `resolve.ts:871` reads the default through `pick`. `app-id.ts:38-52` uses a suffix match and allows only one label. `apps-client.ts:180` requires the lease url to match exactly. `apps-records.ts:20` checks only the `https://<app>.` prefix. In `apps-host/src`, `domain` is only passed through and joined into strings; nothing derives an apex or registrable domain from it.
- **Mutation:** I set `DEFAULT_APPS_DOMAIN` back to `"tntcl.dev"` and changed the Caddy site line to `*.tntcl.dev, apps.tntcl.dev {`. Four tests failed: the default test, the drift guard, the deploy Caddy test and the generated config table. I reverted both edits and `git status` is clean.
- **Attacks tried:**
  1. Old domain left in code. `rg apps.tentacle.so` and the done-check `rg` find nothing outside the history the plan keeps.
  2. Host code that assumes the domain is the apex. None found.
  3. A personal IP, user, host name or key path in the diff. Only `127.0.0.1` appears.
  4. A `tntcl.dev` hard-coded in the mobile app. None found.
- **Nit:** in `docs/ops/apps-host-deploy.md` §11, `apps.tntcl.dev` is not on the Public Suffix List. So an app's script can set a cookie for `.tntcl.dev`, not only `.apps.tntcl.dev`, and Safe Browsing could list the whole `tntcl.dev`. Nothing is served at the bare `tntcl.dev` (D3), so the risk is small; the wording should say this.
- **Executor:** followed the plan exactly, showed the tests failing before the fix, and ran a real mutation on the drift guard. The report is accurate.

### Infra handover applied (2026-12-09)

*— claude-opus-5-5, 2026-12-09 (orchestrator; owner: «procedi nel migliore dei modi», single user, no back-compat needed)*

Found because publishing from the owner's daemon still failed with the EPROTO of `docs/fix/apps-publish-eproto.md`:
the server had never been switched (Caddy still served only `apps.tentacle.so`; the apps-host binary was the 01/12 build,
older than `feat/apps-pq-publisher`). Applied: backups on the box (`/root/backup-apps-tentacle-so-caddy-0912.caddy`,
`/root/backup-apps-host-service-0912`, `/root/backup-tentacle-apps-host-0112`), then the infra repo's `04-apps-host.sh`
from main `d950fde3` (binary + unit `--domain apps.tntcl.dev` + site block `apps.tntcl.dev.caddy`, old block removed).
Verified from outside: `https://apps.tntcl.dev/healthz` → `{"ok":true,"v":2}`; wildcard cert issued for `*.apps.tntcl.dev`;
the real `AppsClient` (default domain, throwaway key) create → fetch 200 → remove ok. `apps.tentacle.so` no longer
answers (apps published there are gone — single user, accepted).
