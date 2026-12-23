# feat/tui-tokens-per-second — Show tokens per second in the TUI?

> **Status:** implementation (awaiting approval)
> **Branch:** `feat/tui-tokens-per-second`
> **Size:** M · **Blast:** contained (TUI only; no protocol, no persistence) · **Suited:** a weaker model may execute; standard Review + the measurement gate
> **Changelog:** none (an eval carries no code; the promoted `feat` adds `changelog.d/tui-tokens-per-second.added.md`)

## Context

*— claude-sonnet-5-5, 2026-12-23*

**Question (owner, 2026-12-23).** The TUI does not show tokens per second
while the model generates. Does it make sense to show it in the TUI ONLY (not
the phone app)? Does it weigh on the software? What does it cost in
compatibility?

### Evidence

- **Where deltas arrive.** The daemon maps a model `text` event to the wire
  `agent_message_chunk`; the client maps it back to `{type:"text", delta}`
  (`packages/client/src/mapping.ts:340`). The TUI folds it in
  `applyEvent` (`packages/tui/src/state.ts:650`) into the last assistant item.
  `reasoning` events set `reasoningStartedAt` (`state.ts:655`); the turn start
  is `turnStartedAt` (`state.ts:553`).
- **Usage is end-of-round only.** The agent yields `usage` once per round, from
  the provider's `done` (`packages/agent/src/agent.ts:2336-2348`); the daemon
  maps it to `agent_usage` (`packages/daemon/src/mapping.ts:371-376`, class
  `display`, `packages/protocol/src/updates.ts:667`); the TUI only adds it to
  `sessionTokens`/`lastTurnTokens` (`state.ts:732-745`).
  - OpenAI-compatible: `stream_options.include_usage` (`openai-provider.ts:830`)
    → usage on the LAST chunk (`:628`), emitted in `done` (`:706`).
  - Anthropic: `message_start` usage + `message_delta.usage.output_tokens`
    (`anthropic-provider.ts:326`, `:412`) — the output count arrives at the end.
  - llama.cpp `timings` (prompt vs predicted ms/s): the provider does NOT read
    it (no hit in `packages/providers/src`); only `/props` for the window
    (`server-facts.ts:50`). Possible later, not needed.
  - Pods: `ProxyModelProvider` (`packages/daemon/src/proxy-model.ts:194`)
    carries `done.usage` over the wire (`protocol/src/model.ts:107,132`); the
    text deltas travel in batched `$/progress` frames (`model.ts` ~`:222`), so
    arrival times at the pod daemon are bursty.
- **Estimate.** There is already a chars-per-token counter, default 4
  (`packages/core/src/token-counter.ts:25-29`). chars/4 is honest to ±25–40 %
  on prose, worse on code/CJK/reasoning; therefore it is shown as `~42 tok/s`
  and replaced by the measured figure (`output_tokens ÷ generation time`) when
  the round's `usage` arrives.
- **What the number means.** Rate = tokens ÷ (last delta − first delta) of a
  round. Prompt processing is NOT inside it: it is the wait BEFORE the first
  delta, shown separately as "time to first token" (turn start →
  first `text`/`reasoning`, both already timestamped in `state.ts`). Tool
  execution time between rounds is excluded (a round is its own window).
  Reasoning tokens count as generation (they are generated); the summary says so.
- **Sub-agents / parallel calls.** A sub-agent's tokens arrive as
  `subagent_usage` (`state.ts:760`), already apart from the main thread's. v1
  shows the MAIN thread's rate only; a child's own rate is out of scope
  (tree rows keep their token totals).
- **Remote / connect / pod.** The TUI can measure locally from the events it
  already receives: **no protocol change, no `PROTOCOL_VERSION` bump, no
  `protocol.d/` note**, nothing new for the daemon to send. Cost of locality:
  network/batching jitter is inside the number on `connect` and pods (the
  summary's measured `usage` rate has the same bias). Say so in the label doc,
  not on screen. (If ever wanted exact, the daemon could stamp a `display`
  update — free per AGENTS §7 — but v1 does not need it.)
- **Render cost.** Text is mutated into a ref and painted at most every
  `FRAME_MS = 33` (`App.tsx:246`, `hooks.ts:100`), explicitly decoupled from
  token rate. The spinner slot already re-renders on a clock tick for its
  elapsed figure (`spinner-slot.ts`, `AppView.tsx:180-198`). The rate rides that
  tick: a pure `token-rate.ts` keeps a few counters (first/last delta time,
  chars), a rolling window of ~3 s, and the slot reads it at ≤2 Hz. No extra
  render per token, no extra row (the slot row already exists).
- **Phone app.** TUI-only is free: nothing crosses the wire, so the phone is
  untouched. A later phone version would need its own measuring.
- **Other harnesses.** `pi` (`~/github/pi`): `rg tokens?/s|tok/s` finds no such
  display in its source. Claude Code and others: not verified here (I recall a
  token counter next to the spinner, no rate — unverified).

### Mockups

`.tentacle/mockups/tui-tokens-per-second/index.inline.html` (side by side;
append `?nuovo=1`), plus `a|b|c.inline.html`. Dark and light. Meaning is carried
by text and digits (`tok/s`, `~` = estimate), never by hue. Gitignored with
`.tentacle/*`, so the page is not versioned.

| Variant | What | Notes |
|---|---|---|
| T | today | `Working… 14s · esc/ctrl+c to stop` |
| A | live in the slot | `Working… 14s · ~42 tok/s · esc/ctrl+c to stop` |
| B | summary only, after the turn | `— 1.8k tok in 43 s · 42 tok/s · primo token 1,2 s` under the reply |
| C ★ | both | A while generating, B when it ends |

Kit gaps (reported, not patched around): the kit has no real status-bar frame,
so the slot row is composed with `K.extend` («nuovo») using only `k-tui-*`
classes; the real frame should be captured with ink-testing-library when built.

### Config

`tui.tokenRate: "live" | "summary" | "both" | "off"` in `tui` (`config/src/schema.ts:874`,
LAPTOP-ONLY display, strict object ⇒ new key declared there). Default `off` (owner
2026-12-23); `off` removes every character.

## Implementation

*— claude-sonnet-5-5, 2026-12-23*

> Owner 2026-12-23: build variant C, key `tui.tokenRate` = `live | summary | both | off`, **default `off`**. TUI only; no protocol change; phone untouched. Size M (a pure module, a state field, 5 plumbing hops, config+docs) · Blast contained (no wire/persistence/§7 invariant) · **acceptance gate: the TUI cost must not get worse (§Measurement).**

### Load-bearing assumption

**The rate is derivable from events the TUI already folds, and folding costs O(1) per delta with no extra React render.** Proof by citation:
- Deltas reach the TUI as `{type:"text"|"reasoning", delta}` (`client/src/mapping.ts:340`, `:342`) and are folded by `applyEvent` (`tui/src/state.ts:650` text, `:655` reasoning) into the ref-held `DisplayState` (`App.tsx:652`); the paint is throttled by `FRAME_MS = 33` (`App.tsx:246`, `hooks.ts:100-132`) and is not coupled to token rate. A counter bump in the same fold adds no render.
- Round end = the `usage` event (`state.ts:732`); turn end = `turn_end` (`state.ts:901`); turn start = `startTurn` (`state.ts:553`, `turnStartedAt`).
- The slot row already re-renders on a clock: `Thinking` → `useElapsed` ticks every 500 ms (`hooks.ts:30-37`) plus the shimmer timer (`SHIMMER_TICK_MS`). The rate is READ at that cadence (value quantized to a 500 ms bucket), so it adds no timer.
If this fails (a per-delta React state update was needed), the design is wrong → stop and fix the plan.

### Preconditions (verified)

- `subagent_usage` / `subagent_*` are distinct event types (`state.ts:760`+) ⇒ the main thread's fold never sees a child's tokens; v1 = main thread only.
- Config `tui` is a strict object (`config/src/schema.ts:874-890`) ⇒ the key must be declared; keys are documented in `config/src/key-docs.ts:1795-1830` (`tui.theme`, `tui.chartGlyphs` are the pattern). LAPTOP-ONLY, `carried: "no"`.
- `tui.chartGlyphs` is already plumbed config → `cli/src/main.ts:2524` and `:3712` → `connect.ts:93,187` → `run.tsx:156,289` → `app-types.ts:1100` → `App.tsx:361`. `tokenRate` takes the same road (copy it).
- `slotView` is the single decision for the slot row (`spinner-slot.ts`; `app-layout.ts` reserves the row from it, `AppView.tsx:180-198` paints it). The rate is an extra field of the view, never a new row ⇒ no layout drift.
- Display items are not persisted (they are rebuilt from the log); the summary line is display-only, so no on-disk format changes.
- `core/src/token-counter.ts:25-29`: chars→tokens, default 4 chars/token; the estimate reuses that ratio (import the constant, no second one).

### Design

**1. `packages/tui/src/token-rate.ts` — pure, React-free, no I/O** (AGENTS §7: logic in a pure module).
- `RateState` (all numbers; no arrays unbounded): `roundFirstAt | null`, `roundLastAt`, `roundChars`, a small ring of cumulative samples `(t, chars)` pushed at most every 250 ms and pruned past 3 s (≤ 12 entries), plus the turn's closed rounds: `genMs`, `tokens`, `exact` (all rounds measured?), and `firstTokenAt` (turn start → first delta, i.e. time-to-first-token).
- `foldDelta(s, kind, chars, now)`: first delta opens a round (`roundFirstAt = now`); `reasoning` counts as generation (stated in the doc). O(1).
- `foldUsage(s, completionTokens, now)`: closes the round with the REAL count: `genMs += last − first`, `tokens += completionTokens`, `exact` stays true; no `usage` for the round (provider sends none, `completionTokens` 0/absent) ⇒ closes it with the chars estimate and sets `exact=false`.
- `foldToolStart(s, now)`: closes an open round (estimate if no usage came) — tool execution time is never inside a window; the next delta opens a new round.
- `liveRate(s, now): {tokPerSec:number, estimate:true} | null` — window rate `Δchars/4 ÷ Δt` over the ring; `null` when generating < 1 s, window < 2 samples, `Δt ≤ 0` (a single batched burst, zero elapsed), or not generating. Quantized: `now` floored to 500 ms; value rounded to an integer.
- `turnSummary(s): {tokens, genMs, tokPerSec, ttftMs, estimate} | null` — `null` when there is no generation (turn with no text), `genMs ≤ 0`, or tokens = 0. `estimate = !exact` ⇒ the `~`.
- `formatLive(r)` → `~42 tok/s`; `formatSummary(x)` → `1.8k tok in 43 s · 42 tok/s · first token 1.2 s` (`~` before the figure when estimated). Pure strings, unit tested; components only paint.
- `showLive(mode)`, `showSummary(mode)`: `live|both` / `summary|both`; `off` ⇒ both false.

**2. State.** `DisplayState.rate: RateState | null` — `null` when the key is `off`, so `applyEvent` skips every fold (zero added work on the default path); `startTurn` resets it. `applyEvent` text/reasoning/usage/tool_start/turn_end call the folds (`state.ts:650,655,732,901`); `turn_end` appends the summary line (below) when `showSummary` and `turnSummary` ≠ null. Which mode is on is fixed at mount (prop), not in the event stream.

**3. Slot.** `spinner-slot.ts`: `SlotFacts` gains `rateLabel: string | null` (computed by the caller from `liveRate`, only when `showLive`); the `working`/`thinking` views carry it; `compacting` never does. `Thinking.tsx` gets an optional `rate?: string` prop painted as ` · {rate}` dim, between the elapsed figure and `esc/ctrl+c to stop`. No label ⇒ the row is byte-identical to today (pinned by a frame test).

**4. Summary line.** One dim transcript item under the reply at `turn_end` (a `command`-style system line, or a small new `rate` item kind if a `command` would be replayed by `--resume`; the executor MUST `rg` the exhaustive `item.kind` switches first and prefer the existing kind that is not persisted/replayed). Not emitted for `cancelled` turns without generation, nor with `summary`/`both` off.

**5. Config.** `tui.tokenRate: z.enum(["live","summary","both","off"]).optional()` (`schema.ts:874`), default `off` (`key-docs.ts`, `carried: "no"`, details: estimate `~`, reasoning counted, connect/pod batching bias, main thread only). Plumb like `chartGlyphs` (see Preconditions). Docs: `bun run docs:config` regenerates the config reference; add a line to the TUI section of `README.md` if it lists `tui.*`.

**6. Changelog.** `changelog.d/tui-tokens-per-second.added.md`: `- **Tokens per second in the TUI (opt-in).** …` (key, values, default off, `~` = estimate).

### Failure modes (how state converges)

| Case | Behaviour |
|---|---|
| No deltas yet / only a tool call | `liveRate` null ⇒ no label; summary null ⇒ no line |
| Window < 1 s, or Δt = 0 (one burst) | no figure (never `Infinity`/`NaN`) |
| Remote/pod batched `$/progress` frames | bursts; the 3 s window smooths; the end figure inherits the same bias (documented, not shown) |
| Provider sends no usage | round closed by estimate, summary keeps `~` |
| Usage arrives with completionTokens 0 | treated as "no usage" (estimate) |
| Multi-round turn (tool calls) | each round its own window; summary = Σtokens ÷ Σ generation ms; tool time excluded |
| Parallel tool calls / sub-agents | children's events are other types, ignored; main thread only |
| Reasoning-only round | counts as generation; label `Thinking…` also shows the rate |
| Cancel / error mid-round | `turn_end` closes the round; summary only if tokens > 0 and genMs > 0 |
| Key off | `rate: null` ⇒ no fold, no prop, row and transcript byte-identical to main |
| `/clear`, resume, compaction | `startTurn` resets; compaction slot never shows a rate |
| Clock goes backwards | `Δt ≤ 0` ⇒ null |

### Files (dependency order; protocol untouched)

`config/src/schema.ts`, `config/src/key-docs.ts` (+ regenerated config docs) → `cli/src/main.ts` (2 sites), `cli/src/connect.ts` → `tui/src/run.tsx`, `app-types.ts`, `App.tsx` → NEW `tui/src/token-rate.ts` → `tui/src/state.ts` → `spinner-slot.ts`, `AppView.tsx`, `components/Thinking.tsx` → `changelog.d/tui-tokens-per-second.added.md`. Tests below. No `protocol.d/` note, no `PROTOCOL_VERSION` change (nothing crosses the wire).

### Tests (red before green, §9)

- `tui/test/token-rate.test.ts` (pure): window maths (rolling 3 s, old samples drop); `<1 s` null; Δt=0 null; clock backwards null; reasoning counts; usage replaces estimate (`estimate:false`, figure = tokens ÷ ms); no-usage keeps `~`; multi-round summary excludes tool time; formatters (`1.8k`, `~`, TTFT); `showLive/showSummary` per mode.
- `tui/test/spinner-slot.test.ts`: `rateLabel` carried only by working/thinking, never compacting/loading.
- `tui/test/token-rate-frame.test.tsx` (ink-testing-library, pattern of `compaction-slot-frame.test.tsx`): `live` shows `~N tok/s` in the slot; `summary` shows the line only after `turn_end`; `both` both; **`off` frame is byte-identical to a frame without the prop** (the zero-cost claim); layout row count unchanged.
- State: with `rate: null` the reducer returns the same objects as before for text events (no new allocation path).
- `config/test/tui-token-rate.test.ts`: enum accepts the 4 values, rejects others, default `off`, `keyDoc` entry exists (pattern `tui-theme.test.ts`).
- **Non-vacuity by mutation:** (a) drop the `Δt ≤ 0` guard ⇒ the burst test fails; (b) let `foldUsage` ignore the real count ⇒ the `estimate:false` test fails; (c) make `off` still fold ⇒ the byte-identity/no-allocation test fails.
- Journey: not a multi-client feature (TUI-local, nothing on the wire) ⇒ one TUI-level frame test above is the journey (stream → live label → `turn_end` → summary).

### Measurement — ACCEPTANCE GATE (owner)

Question: does the feature make the TUI more expensive on the same long streamed turn? Three builds, same script: **(M) `main`** (a second worktree under `.tentacle/tmp/tui-tokens-per-second/main/`), **(OFF)** this branch with `tui.tokenRate: off`, **(BOTH)** this branch with `both` (and `live` alone).

Harness `.tentacle/tmp/tui-tokens-per-second/bench.ts` (gitignored; paste script + numbers into Execution): a real Ink instance via `render` with a counting `stdout` stub (a TTY-sized Writable that counts `write` calls and bytes) driving the real `App` through the same `RemoteClient`/fake-session seam the app tests use, fed a deterministic stream: 60 s turn, 30 deltas/s of ~14 chars (≈ 100 tok/s), plus one tool round in the middle and a `usage` per round — real wall-clock timers, no fake clock. Per run, after 3 s warm-up:
- **Render count** = number of `stdout.write` frames (Ink writes only when the output string changes) + `Thinking` commit count via a React `Profiler` `onRender` counter around the slot.
- **CPU time** = `process.cpuUsage()` (user+system) delta over the 60 s window, same process, nothing else running; plus `process.memoryUsage().heapUsed` end.
- 5 runs per build, interleaved (M, OFF, BOTH, M, …) to cancel thermal/background drift; report median and min–max.

**Pass:** OFF equals M within noise (frames identical, CPU delta ≤ the M run-to-run spread) — the default path must be free; BOTH ≤ M + 2 % CPU and frames ≤ M + 1 per 500 ms bucket of the slot (≤ ~2/s extra at most, in practice 0, since the label changes only with the elapsed tick). A failure on either ⇒ the feature does not merge until reduced (e.g. coarser quantization or dropping `live`). The one command to rerun: `bun .tentacle/tmp/tui-tokens-per-second/bench.ts <build>`.

### Notes / debt

- v1 shows the main thread only; a child's own rate, llama.cpp `timings` (exact server-side rate) and a daemon-stamped `display` update are possible later, not needed.
- Estimate is ±25–40 % on prose, worse on code/CJK; hence `~` and the replacement by `usage`.
- Open for the executor (named, not guessed): which existing transcript item kind carries the summary without being replayed by `--resume` (§Design 4).

## Execution

*— (empty until promoted)*

## Review

*— claude-sonnet-5-5, 2026-12-23*

**Verdict proposal: YES, variant C, TUI only.** Weight: negligible — it rides
the slot's existing clock and the existing 33 ms paint throttle, adds a pure
module + one optional text segment, no row, no wire field. Compatibility: none
(no protocol/persistence change). Honest limits to ship with it: live value is
an estimate (`~`) until the round's `usage` lands; on `connect`/pods arrival
batching biases it; no usage ⇒ the summary falls back to the estimate and keeps
`~`; reasoning tokens are included. Size S, blast contained. Promotion needs the
owner's decision; red/green tests would pin: pure rate maths (window, zero
elapsed, no deltas), `~` vs measured switch, `off` removes the text, no render
per token.

Unverified: the 2 Hz claim is by design, not measured; the other harnesses.

## Plan review

*— claude-opus-5-5, 2026-12-23 (contesto fresco)*

**VERDICT: REQUEST-CHANGES.** Impianto giusto (modulo puro, default `off`, nessun cambio di protocollo, il gate di misura esiste), ma l'assunzione portante è citata male e mancano due modi di guasto che danno numeri sbagliati. Sei correzioni al piano, nessuna di design.

Verificato su `main` (vero): delta → `client/src/mapping.ts:340,342`; fold `state.ts:650` (text), `:732` (usage), `:901` (turn_end); `FRAME_MS` `App.tsx:246`, scheduler `hooks.ts:100-132`; `useElapsed` 500 ms `hooks.ts:30-37`; `tui` strict `config/src/schema.ts:874-890`; `chartGlyphs` `main.ts:2524,3712`, `connect.ts:93,187`, `run.tsx:156,289`, `app-types.ts:1100`, `App.tsx:361`; `key-docs.ts:1801,1814`; `docs:config` esiste. L'agente emette `usage` PRIMA dei tool (`tool_call` accumulati, `agent.ts:2336-2348`), quindi l'ordine usage → tool_start regge. Nessuna scrittura raw sul terminale, nessun `protocol.d/`: ok.

1. **Assunzione portante sbagliata: l'etichetta non segue il tick dello slot.** `useElapsed` vive DENTRO `Thinking` (`components/Thinking.tsx:18`) e ri-renderizza solo lui; `slotView` lo calcola `frameLayout` (`app-layout.ts:347`) nel render di App, che gira solo a ogni paint. Quindi `rateLabel` come prop calcolata dal chiamante si aggiorna alla cadenza di paint (≤30 Hz in streaming, quantizzata a 500 ms: il costo va bene) ma **si blocca quando lo stream si ferma** (il modello va in stallo a metà round, rete lenta su `connect`/pod): nessun paint ⇒ resta visibile l'ultimo `~N tok/s`. Correzione: `Thinking` riceve un getter puro `rateAt?: (now: number) => string | null` (che chiude su `liveRate` + `formatLive` sul ref) e lo chiama al suo tick; `liveRate` restituisce `null` quando `now − roundLastAt > ~1.5 s`. Correggere il testo dell'assunzione portante e aggiungere la riga «stream in stallo» alla tabella dei modi di guasto, con il relativo test.
2. **Reset solo in `startTurn`: insufficiente.** Anche i turni di continuazione/hop e i turni avviati da un ALTRO dispositivo partono da `startContinuation` (`state.ts:563`, `startHopWake` `:580`; `useSessionLink.ts:456`, `useTurnDriver.ts:616,1080,1233`). Senza reset il riepilogo somma il turno precedente. Va resettato in tutti e tre (o nell'helper comune).
3. **I token degli argomenti dei tool gonfiano la velocità misurata.** `completionTokens` include gli argomenti dei tool (es. un `fs_write` da 2k token), che NON arrivano come delta di testo; la finestra `last delta − first delta` copre solo il testo ⇒ tok/s assurdi a fine round. Correzione: la finestra misurata di un round va dal primo delta all'**arrivo di `usage`** (= `done`), non all'ultimo delta; un round senza delta (solo tool) non ha un inizio ⇒ escluso sia dai token sia dal tempo (mai token senza tempo). Specificare anche `foldUsage` senza un round aperto (`usage` `final:true` del report forzato `agent.ts:2804`, resume a metà turno) ⇒ ignorato. Ognuno con un test.
4. **Larghezza della riga.** La riga di `Thinking` non ha `wrap="truncate-end"` (`Thinking.tsx:29-45`); ` · ~42 tok/s` in più può andare a capo in un terminale stretto mentre `app-layout` riserva 1 riga ⇒ frame sfasato di una riga (proprio la deriva che `spinner-slot.ts` esiste per evitare). Aggiungere troncamento (o lasciar cadere l'etichetta sotto una larghezza) + un test di frame a ~40 colonne che fissi il numero di righe.
5. **Gate di misura: renderlo decisivo.** «frame identici» con timer reali non è deterministico, e «≤ M + 2 % CPU» sta sotto il rumore tipico. Regola: confrontare le mediane; OFF passa se la sua mediana sta dentro il min–max di M (frame e CPU); BOTH passa se CPU ≤ mediana M + max(2 %, spread di M) e frame ≤ M + 2/s; se lo spread di M supera il 5 %, salire a 10 run prima di decidere. Il `Profiler` avvolge la radice di `App` (non si raggiunge `Thinking` senza toccare il sorgente): dirlo. Il bench include uno stallo di 5 s (punto 1) e un round con un tool call grande (punto 3).
6. **Minore:** decidere già nel piano il tipo di item del riepilogo (gli item display non sono nel log: verificare che un item `command` non venga ricostruito da `--resume` e scriverlo con file:line), invece di lasciarlo all'esecutore.

Dopo queste correzioni: APPROVE senza un altro giro, se il diff tocca solo questo.
