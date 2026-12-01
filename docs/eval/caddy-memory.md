# Caddy memory under many WebSocket connections — leak, retention, or kernel?

Type: eval · Size: S · Blast: contained (ops config, nothing applied) · Suited: any

## Context
*— claude-sonnet-5-5, 2026-11-28*

**Question.** In the 28/11 production load test ((the report is in the operator's private notes (not in the repo)))
Caddy v2.11.9 went from 60 to 861 MB RSS with ~4,700 TLS WebSocket connections (~0.18 MB/conn) and stayed at 862 MB
after every client closed. An earlier smaller run stayed at 283 MB for 10+ min. Is it a leak, is it fixable, or should
something else replace Caddy?

**Method.** Official `caddy:2.11.9` (Go 1.27.3) in Docker Desktop (Linux VM 6.12, 8 GB, 14 CPU), the production relay
site block (`apps/relay/deploy/Caddyfile.relay`, same path regexp, `header_up`, `stream_close_delay 5m`) in front of a local
relay (`host.docker.internal:47811`), `tls internal` (generator run with `NODE_TLS_REJECT_UNAUTHORIZED=0`), admin
endpoint on for `/debug/vars`, `/debug/pprof/*`. Load: `load.ts idle --daemons 1000 --legs 2 --hold 60` = 1,000 daemon
sockets + 2,000 phone legs, each phone leg spliced = **5,000 proxied WebSockets** (20,017 goroutines in Caddy = 4 per
proxied WS), closed cleanly at ~75 s. Sampler every ~8 s: process RSS (`/proc/1/status` VmRSS), cgroup `memory.current`
(what `docker/podman stats` report), `anon_thp`, Go `HeapInuse/Idle/Released`, goroutines.
Scripts and raw CSV/logs: `.tentacle/tmp/caddy-memory/` (`sample.ts`, `gcprobe.ts`, `rss.ts`, `Caddyfile.*`, `*.csv`, `*.log`).

**Caveats (read before trusting the numbers).** (1) Docker Desktop VM, not the Hetzner box: its kernel has
`transparent_hugepage=always`; the production setting is **not verified** (see Rollout). (2) The sampler itself
perturbs the heap: a goroutine profile of 20k goroutines allocates ~15 MB each call, so HeapInuse rises ~2 MB/s during
the hold; peaks below are therefore slightly pessimistic. (3) The `host.docker.internal` hop (vpnkit) sometimes times out
dialling the upstream at >50 new conn/s (`dial tcp 192.168.65.254:47811: i/o timeout` in Caddy's log): runs with
that artefact are marked and were repeated at a slower rate. (4) One run per configuration; no variance estimate.

## Q1 — Leak or retention? **Neither: Go frees it; the kernel (THP) keeps it.**

Baseline (no env, no limit, THP=always), 5,000 WS:

| t | event | process RSS | cgroup (`docker stats`) | HeapInuse | HeapReleased | goroutines |
|---|---|---|---|---|---|---|
| 39 s | all connected | 879 MB | 885 MB | 538 MB | 4 MB | 20,017 |
| 80 s | all closed | 906 MB | 874 MB | 603 MB | 5 MB | 17 |
| 144 s | 2-min forced GC | 829 MB* | 829 MB | **22 MB** | 839 MB | 17 |
| 588 s | (10 min after) | **817 MB** | **773–834 MB** | 21 MB | 927 MB | 17 |

\*Two readings differ because the first sampler used `docker stats`, the later `VmRSS`.

- **Not a leak:** goroutines drop 20,017 → 17 within seconds of the close; HeapInuse drops 603 → 22 MB at the first
  GC after it (≈2 min, Go's forced-GC period on an idle process); Go has **released** 927 of 930 MB to the OS.
- **Not Go retention either:** by Go's own accounting nothing is held. Yet the container stays at 773–834 MB for 10 min,
  reproducing production's "862 MB, never returns". `anon_thp` = 767 MB at the end, process RSS first fell to ~300 MB then
  **grew back to 817 MB with zero load**: the kernel's khugepaged re-collapses the pages Go just `MADV_DONTNEED`'d into
  huge pages, and a partly-freed 2 MB huge page stays charged to the cgroup. (Plain-HTTP run, same effect: 527 MB held,
  heap 21 MB.)
- **Control:** same ramp with `GODEBUG=disablethp=1`: `anon_thp` 0, RSS 744 → 188 MB (2 min) → **90 MB (260 s)**, cgroup 58 MB.
  Release is not instant even then: forced GC at ~2 min, then the scavenger returns the rest in steps (~2 more minutes).

| config (5,000 WS) | peak RSS | after close, 5 min | after close, 10 min |
|---|---|---|---|
| baseline (THP always) | 906 MB | ~830 MB | 773–817 MB |
| `GODEBUG=disablethp=1` | 744 MB | 90 MB | 89 MB (to 420 s) |

## Q2 — What holds the memory per connection (live, after forced GC)

`/debug/pprof/heap?gc=1` called twice, then `/debug/vars`, at peak (`gcprobe.ts`):

| config | proxied WS | live heap (HeapAlloc) | stacks | per WS: heap + stack |
|---|---|---|---|---|
| default (`stream_buffer_size` unset) | ~2,040 (8,159 gor.) | **270 MB** | 140 MB | **132 KB + 69 KB ≈ 200 KB** |
| default | ~3,960 (15,847 gor.) | 476 MB | 254 MB | 120 KB + 64 KB ≈ 184 KB |
| `stream_buffer_size 4KiB` | ~2,200 (8,824 gor.) | **117 MB** | 142 MB | **53 KB + 65 KB ≈ 118 KB** |

- The live set is real, not garbage: **~190 KB per proxied WebSocket**, which is the 0.18 MB/conn seen in production.
- **~60 % of the heap is the two 32 KiB copy buffers per WS**: `reverseproxy.switchProtocolCopier.buffer()`
  (`streaming.go:735`, v2.11.9) does `make([]byte, size)` for each direction of every upgraded connection, size
  `StreamBufferSize` or 32 KiB. `stream_buffer_size` is a documented `reverse_proxy` subdirective
  (`caddyfile.go:99,677`). 4 KiB cuts live heap per WS 132 → 53 KB (−60 %) on the same ramp, 0 errors.
- The rest is goroutine stacks: 4 goroutines per WS (2 copiers + conn serve + one more), ~16 KB each ≈ 65 KB. Not configurable.
- The pprof heap *profile* itself under-reports (it listed 10–20 MB of 270–490 MB live, even after repeated GCs; only the
  copy-buffer sites were sizeable), so the attribution above rests on the `HeapAlloc`/`StackInuse` deltas between
  the two configs, not on the profile. TLS conn state and bufio (`read_buffer`/`write_buffer`, default 4 KiB) are the small remainder.
- GC headroom adds on top: with `GOGC=100` the heap goal counts stacks, so a ramp reached 880–900 MB RSS for ~480+250 MB live.

## Q3 — Fixes, measured on the same ramp

| # | config | result |
|---|---|---|
| A | `GODEBUG=disablethp=1` | **fixes retention** (Q1). Peak unchanged (~744 MB). |
| B | `GOMEMLIMIT=400MiB` (THP on) | **GC death spiral**: live set (~480 MB) is above the limit, GC ran 150→650 times, 253 dial timeouts, only 905/1,652 sockets established. Retention not fixed: cgroup stayed 490–660 MB, `anon_thp` re-grew 10 → 184 MB. |
| C | `GOMEMLIMIT=700MiB` + disablethp | peak **543 MB** (vs 906), 0 errors, 341 GCs; released to **51 MB cgroup** by 211 s. |
| D | `--memory=400m` alone | **OOM-killed** (`OOMKilled=true`, exit 137) during the ramp: all ~3,000 sockets dropped (1006). A hard limit does not make Go collect harder (Go does not know the cgroup limit) — it just kills Caddy. |
| E | `--memory=600m` + `GOMEMLIMIT=450MiB` + disablethp | first run (cold): 0 errors, no OOM (not sampled). Second run on the same, warm container: GC thrash (~15 GC/s at 11k goroutines), 736 dial timeouts, 752/1,016 established. A limit within ~20 % of the live floor is unsafe. |
| F | `stream_buffer_size 4KiB` + disablethp + `GOMEMLIMIT=800MiB` + `--memory=1000m` | **recommended**; 5,000 WS clean (1,000/2,000, 0 errors): RSS 592 MB at hold start (≤680 MB with sampler garbage, vs 906), heap goal not hit, **58 MB cgroup at 307 s**, 150 MB at 177 s. (An earlier run of F at a too-fast connect rate lost sockets to the vpnkit dial timeouts, not to memory: 0 OOM, peak 380 MB at 2.7k WS.) |
| — | `GODEBUG=madvdontneed=1` | not run: since Go 1.16 `MADV_DONTNEED` is already the Linux default and `HeapReleased` shows Go released everything; the problem is below that layer. |
| — | `GOGC` | not run: GOMEMLIMIT (C/F) bounds the garbage headroom more directly; GOGC cannot lower the live set. |
| — | `stream_timeout`, `flush_interval`, transport `read_buffer`/`write_buffer`, `stream_close_delay` | not measured: none changes per-idle-conn memory (the live set above is copy buffers + stacks; `stream_close_delay` only delays closes on *reload*, bookkeeping is per-live-conn). `stream_buffer_size` is the one that matters. |

Rules of thumb: **GOMEMLIMIT is soft and safe only if it is ≥ ~1.3× the live set** (live ≈ N × 0.12 MB with
`stream_buffer_size 4KiB`); below that you get slowness (GC spiral, dial timeouts), never an OOM. **The cgroup limit is the
hard backstop** and kills only Caddy (restart: all sockets drop, clients reconnect), so set it above GOMEMLIMIT.

Caddy tracker/changelog: **not searched** (no web access used); the only upstream facts cited are the two source files
read at tag v2.11.9 (`streaming.go`, `caddyfile.go`).

## Q4 — Alternative, measured: HAProxy (`haproxy:lts-alpine`, TLS terminating, same ramp, same slow rate)

`mode http`, `timeout tunnel 1h`, `option forwardfor`, self-signed EC cert, same path ACL.

| proxy | peak (cgroup, 5,000 WS) | per WS | after close |
|---|---|---|---|
| Caddy default | 906 MB | ~180 KB | 773–817 MB (THP) |
| Caddy F (tuned) | ~600–680 MB | ~120 KB | 58 MB |
| **HAProxy** | **270 MB** | **~50 KB** | 87 MB at 186 s, still falling |

HAProxy is ~2.5× smaller than tuned Caddy and ~3.5× smaller than default, 0 errors. It does not remove the need to
fix THP for the box in general (it is far less exposed: no Go heap churn). **Not worth the migration now**: Caddy F already
fits the box, and HAProxy would need its own ACME/cert renewal (certbot + reload hook), a separate path for the static sites
and apps.tentacle.so, and rewriting `apps/relay/deploy/Caddyfile.relay` + its `deploy.test.ts` pin. Keep it as the
fallback if the target moves past ~8k concurrent WS on this box.

*Relay terminating TLS itself (Bun) — not measured.* It would remove the hop and its ~120 KB/WS, but: cert issuance and
renewal move into the relay (or a sidecar that writes certs and signals a reload; Bun has no ACME), it must bind 443
(CAP_NET_BIND_SERVICE or a redirect) and Caddy keeps only the static sites on the same IP, which is not possible on one
port without SNI passthrough; and TLS work lands on the relay's single event loop on a 1-vCPU box (CPU is already the
streaming limit). Net: more moving parts for a saving that Caddy F gives mostly anyway.

## Recommendation (nothing applied to production)

1. **Verify the hypothesis first (read-only, 1 min, on the host):**
   `cat /sys/kernel/mm/transparent_hugepage/enabled` (expect `[always]`),
   `grep AnonHugePages /proc/$(pgrep -x caddy)/smaps_rollup`, and during the plateau
   `grep -E 'VmRSS|RssAnon' /proc/$(pgrep -x caddy)/status` vs `podman stats`. If THP is `madvise`/`never` the
   Q1 explanation does not apply to production and only items 2b/2c matter (re-measure).
2. **Change (podman run of the Caddy container):**
   a. `-e GODEBUG=disablethp=1` — fixes the non-return (A).
   b. `-e GOMEMLIMIT=700MiB` — bounds garbage headroom; safe up to ~(0.7 GiB / 1.3) / 0.12 MB ≈ 4,500 WS;
      raise with box RAM, never set below 1.3× the expected live set.
   c. `--memory=900m --memory-swap=900m` — hard backstop so the relay and the other services on the host are never OOM-victims;
      add `--restart=always` (D: at the limit Caddy is killed, not slowed).
   d. In `Caddyfile.relay`, inside `reverse_proxy { … }`: `stream_buffer_size 4KiB` (−60 % heap per WS; frames here
      are ≤ a few KiB, a smaller buffer only costs more syscalls on big frames).
   Alternative to (a) when the host allows it: `echo madvise > /sys/kernel/mm/transparent_hugepage/enabled`
   (persist via sysctl/udev or `transparent_hugepage=madvise` on the kernel command line) — fixes it for every other
   process too; same effect, host-wide, so ask before doing it.
3. **Roll out:** the container recreate cuts every socket (daemons re-register with jitter, F1–F3), so do it at a quiet hour;
   `caddy reload` is not enough, env and limits need a new container. Keep the old run command for rollback.
4. **Verify:** (i) `podman exec caddy cat /proc/1/status | grep VmRSS` idle ~50 MB;
   (ii) re-run the load test step 2 (`ramp --axis daemons`, 940 daemons / ~4,700 conns): expect Caddy ≤ ~600 MB
   (was 861) with 0 errors; (iii) close it, expect Caddy < 150 MB at +3 min and < 100 MB at +6 min (was 862 flat);
   (iv) watch `journalctl`/Caddy log for `i/o timeout` (GC spiral signature) and `podman inspect -f '{{.State.OOMKilled}}'`.
5. **Not covered:** the 1.6 GB box still caps at ~4.5k idle WS at the new 0.12 MB/WS; past that, RAM (or HAProxy) is the answer,
   not tuning.

## Execution / Review
Evaluation only: Context + measurements above, no code. Review: not yet done by a fresh context; weak points are the
single run per config, the Docker Desktop vs Hetzner kernel difference (THP), and the unverified production THP setting.
