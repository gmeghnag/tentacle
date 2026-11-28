# Relay load test — 2026-11-28 (production relay.tentacle.so)

*— claude-opus-5-5, 2026-11-28 (owner OK: «fai il test di carico sintetico su quel relay»; farcito was closed that day)*

## Setup
- **Server:** 142.132.169.22.
  - 1 vCPU (Skylake), 1.6 GB RAM.
  - Shared with Caddy (podman, no memory limit), apps-host, mongod and farcito.
  - The relay itself has MemoryMax 512M.
- **Generator:** `.tentacle/tmp/relay-load/load.ts`, built by an agent and validated against a local relay first: 78,600 messages delivered exactly once and in order; deliberate refusals observed. It reuses `@tentacle/protocol` frames and `relayIdOf`, and was compiled for linux-x64.
- **Path tested:** `wss://relay.tentacle.so` → Caddy TLS → relay.
- **Temporary change:** a systemd drop-in raised the per-IP limits for the test (`TENTACLE_RELAY_MAX_*`). It was removed afterwards.
- **Server-side measurements:**
  - a sampler every 5 s: `/__status`, RSS of relay and Caddy, CPU idle;
  - a RAM watchdog that killed the generator below 250 MB available.

## Results
| Scenario | Source | Peak | Result |
|---|---|---|---|
| Smoke | home (.17) | 10 daemons × 2 phones | clean |
| Idle connections | home (.17, WiFi) | ~290 daemons / 572 phones (~1,150 conns) | client-side timeouts while the server was idle → **home WiFi/router limit, not the relay** |
| **Idle connections** | **Hetzner (167.233.87.210, same DC, 0.6 ms)** | **940 daemons / 1,877 phones ≈ 4,700 TLS conns** | **0 errors, setup p99 44 ms**; stopped by the RAM watchdog (249 MB available) |
| **Streaming** | home (.17) | **250 pairs × 5 msg/s × 512 B both ways = 2,500 msg/s, 1.2 MB/s** | 0 errors/gaps/losses; e2e p50 35–43 ms (= home RTT), p99 50–300 ms; **CPU ~70 % busy**, linear |

Per-component cost:
- **relay:** about 10 KB per connection. RSS stayed at 37–48 MB throughout, so it is never the limit.
- **Caddy:** about **0.18 MB per connection** (60 → 861 MB). It does NOT give the memory back after the load: it stayed at 862 MB until the container was restarted.
- **CPU:** idle connections cost almost nothing. Streaming costs about 0.28 % CPU per pair at 5 msg/s (TLS in Caddy + relay).

## Capacity of this box (as configured on 28/11)
- **Connected but idle: ~4,500 TLS connections**, i.e. about 1,500 daemons with 1–2 phones each. RAM (Caddy) is the limit. Past it the OOM killer could hit mongod, the relay or farcito.
- **Actively streaming: ~350–400 sessions at once.** CPU is the limit.

## Cleanup (verified)
- Caddy container restarted: its RSS dropped from 862 MB to 53 MB.
- The drop-in was removed and the relay restarted. Its `apns.conf` drop-in is intact and push is on.
- The owner's daemon re-registered.
- `tentacle.so` and `/healthz` return 200; mongo and farcito are up.
- Available RAM is back to 1,081 MB (the baseline was 1,074 MB).
- The generator was deleted from both load sources.

## Follow-ups
- **Cap Caddy's memory.** Today one burst of connections can exhaust the box, and the memory is never returned. Options:
  - a podman `--memory` limit, plus a GOMEMLIMIT so Go gives memory back;
  - or a bigger box.
- Past ~1,000 active users, move to 2–4 vCPU / 4–8 GB. The relay keeps no shared state, so it can also be split across instances.

## Caddy fix applied and verified (same day, ~19:45–20:00)

*— claude-opus-5-5, 2026-11-28 (owner OK)*

Cause, per docs/eval/caddy-memory.md: there is no Caddy leak. Go releases the memory, but THP=[always] on this host keeps it resident, and each proxied WebSocket also holds two 32 KiB copy buffers.

Change applied:
- the Caddy container was recreated with `-e GODEBUG=disablethp=1 -e GOMEMLIMIT=700MiB --memory=900m --memory-swap=900m` (still `--restart=always`);
- `stream_buffer_size 4KiB` was added to the relay `reverse_proxy` block (`caddy validate` OK).

Verification: the same ramp from 167.233.87.210 up to 1,000 daemons / 2,000 phones (≈5,000 TLS connections):

| | before | after |
|---|---|---|
| Caddy at the peak | 861 MB at ~4,700 conns | **602 MB at ~5,000 conns** |
| Caddy after close | 862 MB, flat | **78 MB within ~2 min** |
| errors / refusals | 0 | 0 |

Cleanup:
- the temporary relay drop-in was removed (`apns.conf` kept, push on) and the owner's daemon re-registered;
- the generator was deleted from 167.233.87.210 (condo-saas healthy throughout);
- the stopped old container was removed (the config backups `.bak-2811` are kept);
- all four sites return 200; 1,047 MB available.

New capacity, at about 0.12 MB per connection under the 900 MB cap: roughly 6,000–7,000 idle connections before Caddy's cap. Streaming is still CPU-bound at ~350–400 sessions.
