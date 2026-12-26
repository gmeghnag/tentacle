# fix/providers-test-ports — ECONNREFUSED to mock servers in providers tests

> **Status:** context (blocked: not reproduced)
> **Branch:** `fix/providers-test-ports`
> **Size:** S · **Blast:** contained · **Suited:** any model
> **Changelog:** none

## Context

Full-gate runs recorded in `docs/feat/tentacle-devkit.md` (S2a rounds 2–3) show 6–15 failures,
all `ECONNREFUSED` to a `localhost` mock server, in `packages/providers/test`
(`anthropic-provider`, `openai-images`, `tool-call-split-e2e`, `tool-call-stream`), passing alone,
under load average ~10. Hypothesis (AGENTS §9 port-stealing class): a `Bun.serve({ port: 0 })`
reached through `localhost` is stolen / mis-resolved (dual-stack IPv6 vs IPv4).

*— claude-sonnet-5-5, 2026-12-27*

## Implementation

Not written: the hypothesis was not proven (see Execution). Planned if proven: one shared test helper
that binds `127.0.0.1` explicitly, uses the bound server's own port, no probe-then-reuse (a closed
port is `127.0.0.1:1`), applied to all `Bun.serve` mock servers in `packages/providers/test`.

*— claude-sonnet-5-5, 2026-12-27*

## Execution

Repros in `.tentacle/tmp/providers-test-ports/` (Bun 1.4.5, macOS, load avg 7–20).

1. Facts: `Bun.serve({ port: 0 })` defaults to hostname `localhost` and listens as `*:P` over IPv6
   dual-stack (`lsof`: `IPv6 TCP *:51474 (LISTEN)`). Eight test files use this plus `http://localhost:${port}`.
2. The steal is possible in principle: while that server holds `*:P`, another process can bind
   `127.0.0.1:P` explicitly (`steal.ts`: "thief bound 127.0.0.1:51474"). The fetch still reached the real
   server that time (it resolved `::1`).
3. But the kernel does not hand out such a port to a `port: 0` bind: 3000 held `localhost` servers, then
   3000 `127.0.0.1` `port: 0` binds → 0 collisions (`overlap.ts`). So the steal needs an *explicit*
   port; `rg` finds none in the gate except re-binds of a just-closed port in `apps/relay` and
   `apps/apps-host` tests, which is not a path to a providers port.
4. Load repros, none failed: 300 serve+fetch cycles; 6 parallel × 1500 cycles with 6 `127.0.0.1`
   bind/close churners (`one.ts`, `churn.ts`); the four failing files ×24 in parallel plus 12 CPU hogs
   (load avg ~20): 24/24 runs 47 pass 0 fail, 0 `ECONNREFUSED`.

Verdict: **not reproduced, cause not proven.** No fix applied (a fix without a red repro would break
AGENTS §9). Test code unchanged.

*— claude-sonnet-5-5, 2026-12-27*

## Review

Open. To go on, one needs a failing gate log with the full error (which `localhost` address was
refused, `::1` or `127.0.0.1`) or a repro that includes the parallel gate itself (`bun test --parallel`
of the whole suite, so that the other packages' servers and processes are present). Candidate cheap
hardening, not proven to matter: hostname `127.0.0.1` in the `Bun.serve` calls and in the `baseURL`s.

*— claude-sonnet-5-5, 2026-12-27*
