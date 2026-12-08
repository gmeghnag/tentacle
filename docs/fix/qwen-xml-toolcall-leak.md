# fix/qwen-xml-toolcall-leak — a Qwen/Hermes `<tool_call>` leaked as text ends the turn

> **Status:** implementation (APPROVED)
> **Branch:** `fix/qwen-xml-toolcall-leak`
> **Type:** fix · **Size:** M · **Blast:** cross-module · **Suited:** Sonnet or DeepSeek exec · fresh-context Review (it touches the agent loop's leak `catch`)
> **Changelog:** `changelog.d/qwen-xml-toolcall-leak.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-08*

**Incident (owner, 08/12).** A `serve` session on Qwen4 NVFP4 served by
wez-engine: the session log (`<configDir>/sessions/<project>/21104685-….jsonl`,
line 572) holds an assistant message of 18,034 chars with **no tool calls**
whose content is prose followed by a tool call in Qwen's XML template:

```
Ora il test principale: …<tool_call>
<function=fs_write>
<parameter=path>
…/library.test.ts
</parameter>
<parameter=content>
…
</parameter>
<parameter=path>
…/library.test.ts          ← the same parameter AGAIN
</parameter>
</function>
</tool_call>
```

wez-engine's XML parser refuses a call whose `<parameter=…>` repeats
(DuplicateParameter; its own fix is the TODO follow-up «wez-engine: accept an
identical duplicate tool-call parameter», variant B) and then returns the WHOLE
call as plain `content`. tentacle took it as the final answer, the turn ended,
the file was never written, and the owner had to type «Vai avanti» (line 577).
The same log has a second leak at line 1103 — a `<tool_call>` cut at the output
limit (no closer), which the truncation re-ask already handled (line 1104).

**The pattern exists for DeepSeek.** `docs/fix/deepseek-dsml-leak.md`: the
provider refuses a reply that is a DSML tool call in text form
(`packages/providers/src/openai-provider.ts:652-658`), the agent loop catches
the error, emits the display event `dsml_leak`, pushes a re-ask note and runs
the round again, bounded to ONE re-ask per turn
(`packages/agent/src/agent.ts:289-290`, `:1943-1967`). The DSML guard says on
purpose that it does not guess at Hermes `<tool_call>` — «adding one is a
separate decision with its own evidence» (`packages/core/src/dsml.ts:11-13`).
Line 572 is that evidence; the owner chose (08/12, «Ok e implementiamo»,
variant A) to EXTEND the DSML guard to this shape — reuse, no parallel path.

**What the user sees after the fix:** exactly what a DSML leak shows today. TUI
and phone drop the leaked round with no line (`packages/tui/src/state.ts:810-811`,
`apps/mobile/src/transcript.ts:771-772`, «D9»); `print` mode prints the note
(`packages/cli/src/render.ts:63-66`); the model gets a note naming the tool and
the reason, and the turn goes on. A second leak in the same turn fails the turn
with an error that names the tool and the reason.

**Repro** (2026-12-08, on `main` = `1d0192ed`; run from
`.tentacle/tmp/qwen-xml-toolcall-leak/`, paths neutralised):

```ts
// does OpenAIProvider accept the line-572 shape (content only, no tool_calls)?
import { OpenAIProvider } from "@tentacle/providers";

const LEAK = [
  "Ora il test principale.<tool_call>",
  "<function=fs_write>",
  "<parameter=path>",
  "app/test/library.test.ts",
  "</parameter>",
  "<parameter=content>",
  "test('x', () => {});",
  "</parameter>",
  "<parameter=path>",
  "app/test/library.test.ts",
  "</parameter>",
  "</function>",
  "</tool_call>",
].join("\n");

const frame = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
const server = Bun.serve({
  port: 0,
  fetch: () =>
    new Response(
      frame({ choices: [{ delta: { content: LEAK } }] }) +
        frame({ choices: [{ delta: {}, finish_reason: "stop" }] }) +
        "data: [DONE]\n\n",
      { headers: { "content-type": "text/event-stream" } },
    ),
});
const provider = new OpenAIProvider({ baseURL: `http://localhost:${server.port}/v1`, model: "qwen" });
const kinds: string[] = [];
try {
  for await (const e of provider.stream({
    messages: [{ role: "user", content: "go" }],
    tools: [{ name: "fs_write", description: "", parameters: {} }],
  })) {
    kinds.push(e.type === "done" ? `done:${(e as { stopReason?: string }).stopReason}` : e.type);
  }
  console.log("ACCEPTED as an answer; events:", kinds.join(","));
} catch (error) {
  console.log("REFUSED:", (error as Error).name, (error as Error).message);
}
server.stop(true);
```

```
$ bun repro.ts
ACCEPTED as an answer; events: text,done:stop
```

Expected after the fix: `REFUSED: ToolCallLeakError …` naming `fs_write` and
«parameter `path` appears more than once».

## Implementation

*— claude-opus-5-5, 2026-12-08*

**Status: APPROVED** (owner delegated the details, 08/12; no choice below
touches an AGENTS §7 trust rule — the leaked text is never executed and never
parsed into a call by tentacle, it is only refused).

### Load-bearing assumption

**A text-form tool call reaches tentacle as plain `content` with no streamed
`tool_calls`, through `OpenAIProvider`, and the refusal seam the DSML fix built
there catches it before `done`.** Proved:

- the incident's reply was recorded by the OpenAI-compatible provider: its
  reasoning record's source is `openai:…Qwen4-35B-A3B-NVFP4` (log line 572), and
  the repro above shows the shape streams as `text` then `done:stop`;
- `OpenAIProvider.stream` accumulates the visible text only while no tool call
  was seen (`openai-provider.ts:567`, `:617-623`) and checks it once, after the
  stream, only when `!sawToolCall` (`:652-658`) — the exact place a second
  detector goes;
- the agent loop already turns a thrown leak error into a bounded re-ask that
  stores nothing (`agent.ts:1948-1967`: `continue` with no history push; the
  leaked text is excluded from the "keep what was streamed" push at `:1966`).

### Preconditions

- `dsml_leak` is a **display** update (`packages/protocol/src/updates.ts:183-187`,
  `:640`) whose only payload is `text`; daemon and client map it 1:1
  (`packages/daemon/src/mapping.ts:389-390`, `packages/client/src/mapping.ts:394-396`).
  Reusing it with a different note needs NO schema change and NO
  `PROTOCOL_VERSION` bump (AGENTS §7: display kinds are free; nothing new here).
- Frontends never read the note to decide anything: TUI and phone drop the round
  (`state.ts:810-811`, mobile `transcript.ts:771-772`), CLI prints/logs the text
  (`render.ts:63-66`, `log-events.ts:448`). So a richer note is safe everywhere.
- The provider knows the request's tool names (`ModelRequest.tools`,
  `packages/core/src/model.ts:313`; `ToolDefinition.name`, `:19-20`).
- The per-turn cap is one counter, `dsmlReasks` vs `MAX_DSML_REASKS = 1`
  (`agent.ts:1747-1748`, `:289-290`).

### Design

#### Orchestrator decisions

- **D1 — wire: reuse the `dsml_leak` kind unchanged** (recommended, taken).
  Its `text` carries the new note. Alternatives rejected: a new display kind
  (`toolcall_leak`) costs schema + both mappings + TUI/phone/CLI cases + older
  clients' «unsupported», for zero behaviour difference; renaming the kind is a
  breaking change needing a `protocol.d/` note. The misnomer is fixed in the
  schema's JSDoc only (comment, no schema change): «a tool call leaked as text —
  DSML or Qwen/Hermes `<tool_call>`».
- **D2 — one error class for both formats:** rename `DsmlToolCallLeakError` →
  `ToolCallLeakError { format: "dsml" | "xml"; bytes: number; note: string }`
  (pre-public, no alias — AGENTS §7 «no compat shims»). The agent loop yields
  and pushes `error.note` instead of the `DSML_REASK_NOTE` constant; a DSML leak
  passes `DSML_REASK_NOTE` (unchanged text), so DSML behaviour is byte-identical.
- **D3 — one shared cap:** rename `MAX_DSML_REASKS`/`dsmlReasks` →
  `MAX_LEAK_REASKS = 1`/`leakReasks`, shared by both formats (owner: «same
  per-turn cap as DSML»). Never unbounded; a second leak of either format in the
  turn propagates and fails it.
- **D4 — precise trigger: the reply must END with the call.** Only a reply
  whose trimmed text ends with `</tool_call>` and whose trailing run of
  `<tool_call>…</tool_call>` blocks each holds a tool-call body is refused. Prose
  that mentions or quotes `<tool_call>` anywhere else, or inside a code fence,
  passes. (DSML matches anywhere — `dsml.ts:38-45` — because its tags never
  occur in prose; `<tool_call>` does, in docs and explanations.)
- **D5 — the Hermes JSON variant is in** (cheap: same anchor, a different body
  test).
- **D6 — the note says what went wrong when it can tell**, from three cheap
  checks: a repeated parameter name, a tool name the request did not offer, a
  JSON body that does not parse. Otherwise it names the tool only.

#### Detector — `findTrailingToolCallMarkup(text, toolNames?)` (new, pure, `@tentacle/core`)

Returns `undefined` (not a leak) or `{ calls: { name?: string; reasons: string[] }[] }`.

1. `t = text.trimEnd()`; if it does not end with `</tool_call>` → `undefined`.
   (A block cut mid-write — log line 1103 — has no closer: the truncation path
   owns it, never this one.)
2. Peel blocks from the end: the block is `t.lastIndexOf("<tool_call>", closerAt)`
   … closer; its body is the text between, trimmed. Continue with the text
   before the opener while it (trimmed) also ends with `</tool_call>`. No opener
   → `undefined`.
3. Each body must be one of (else `undefined` — the whole reply is accepted):
   - **XML:** `^<function=([^>\s]+)>([\s\S]*)</function>$`. Parameter names are
     `/<parameter=([^>\s]+)>/g` over the inner text; a name seen twice → reason
     «parameter `X` appears more than once».
   - **JSON (Hermes):** starts with `{` and ends with `}`. `JSON.parse` OK and a
     string `name` → that name. Parse fails but `/"name"\s*:\s*"([^"]+)"/`
     matches → that name + reason «its arguments are not valid JSON». No name
     at all → not a tool call → `undefined`.
4. If `toolNames` is given and a call's name is not in it → reason «no tool named
   `X` is available».
5. **Fence exemption:** if the FIRST block's opener sits inside a Markdown code
   fence — an odd number of fence lines (`/^\s*(```|~~~)/gm`) before it →
   `undefined` (it is quoted, not called).
6. A name or parameter shown back to the model is kept only if it matches
   `^[A-Za-z0-9_.:-]{1,64}$`; otherwise the call is described as «a tool call»
   (no arbitrary model bytes are echoed into the note or the error message).

`xmlLeakNote(leak)` builds the model-facing note, e.g.:

> Your reply was not an answer: it ended with a call to `fs_write` written as
> `<tool_call>` text, so it was NOT executed (parameter `path` appears more than
> once). Resend it as a real tool call — each parameter once — or answer in
> prose. To SHOW tool-call markup, put it in a code block.

#### Wiring

- **Provider** (`openai-provider.ts`, after the DSML check at `:656-658`):
  `if (!sawToolCall)`, run the detector with `request.tools?.map((t) => t.name)`;
  on a hit, `throw new ToolCallLeakError("xml", bytes, xmlLeakNote(leak))`.
  Same guard as DSML: a reply that ALSO streamed a real call is an answer.
- **Agent** (`agent.ts:1943-1967`): `instanceof ToolCallLeakError`, counter
  `leakReasks < MAX_LEAK_REASKS`, `yield { type: "dsml_leak", text: error.note }`,
  `messages.push({ role: "user", content: error.note })`, `budgetFrom++`,
  `continue` — unchanged otherwise. The `:1966` exclusion uses the new class.
- **Error message after the cap** (shown in the failed turn): for `xml`,
  «the model wrote a tool call to `fs_write` as text instead of calling it
  (parameter `path` appears more than once) — not executed, not accepted as an
  answer»; for `dsml`, today's message.

### Files

1. `packages/core/src/tool-call-leak.ts` (new): `ToolCallLeakError`,
   `findTrailingToolCallMarkup`, `xmlLeakNote`.
2. `packages/core/src/dsml.ts`: drop `DsmlToolCallLeakError` (moved/renamed);
   update the header's «not guessed at» paragraph (`:11-13`) to point at the new
   module. `packages/core/src/index.ts:13`: also export `./tool-call-leak.ts`.
3. `packages/providers/src/openai-provider.ts:25-26`, `:652-658`: throw
   `ToolCallLeakError("dsml", …, DSML_REASK_NOTE)` and the new XML check.
4. `packages/agent/src/agent.ts:33-34`, `:289-290`, `:600-605` (comment),
   `:1747-1748`, `:1943-1967`.
5. `packages/protocol/src/updates.ts:174-182`: JSDoc only (D1).
6. Tests (below) + renames in `packages/providers/test/dsml-leak.test.ts:11,73`
   and `packages/agent/test/dsml-leak.test.ts`.
7. `changelog.d/qwen-xml-toolcall-leak.fixed.md`: one bullet — «**A tool call a
   local model wrote as text no longer ends the turn.** When a Qwen/Hermes-style
   `<tool_call>` arrives as plain text (e.g. the engine refused a repeated
   parameter), tentacle refuses it as an answer and asks the model once to
   resend it as a real call, naming the tool and what was wrong.»

No daemon, client, TUI, mobile or protocol-schema change; no `protocol.d/` note.

### Failure modes

- **Prose quoting a call at its very end, unfenced** (false positive): refused
  once; the note tells the model to answer in prose or fence the markup, so the
  re-asked round converges. If it repeats, the turn fails with a message that
  says why — loud, never a loop (cap 1).
- **Prose mentioning `<tool_call>` mid-reply, or a fenced example, or a call
  followed by more prose:** accepted (D4, step 5) — pinned by tests.
- **A call cut at the output limit** (no closer, log line 1103): not this
  guard; the truncation re-ask handles it (`agent.ts:291-299`).
- **Mixed reply** (text with markup + a real streamed call): accepted, exactly
  as DSML (`!sawToolCall`).
- **DSML then XML in one turn:** the shared cap fails the second (D3).
- **Cancel during the re-asked round:** existing abort path first
  (`agent.ts:1938-1942`), unchanged.
- **Hostile/odd bytes in the call:** never executed, never turned into a
  `ToolCall`; only allow-listed names reach the note (step 6).
- **Persistence:** the leaked text is never pushed (`:1966`); the note is a
  user message, as for DSML today — no new on-disk shape.
- **Pod runs (`run`/`attach`) — pre-existing gap, NOT fixed here:** the laptop
  provider's error crosses `model/stream` as a generic RPC error
  (`packages/daemon/src/proxy-model.ts` has no leak-error mapping), so in a pod
  the leak FAILS the turn loudly instead of re-asking — the same as DSML today,
  and still better than today's silent "answer". A follow-up for both formats
  is for the owner to queue (not added to TODO here).

### Tests

Red first (AGENTS §4/§9): land the renamed class and a stub detector that
returns `undefined` (behaviour unchanged), write the tests, show them failing
**on their assertions**, then implement.

- `packages/core/test/tool-call-leak.test.ts` (pure):
  1. the line-572 shape (prose + `<tool_call>` + `fs_write` with `path` twice)
     → one call `fs_write`, reason names `path`;
  2. a well-formed leaked call (distinct params, no prose) → detected, no reason;
  3. Hermes JSON body → detected with its name; broken JSON with a `"name"` →
     reason «not valid JSON»; JSON with no name → `undefined`;
  4. a reply that QUOTES the markup in a fenced block (ending with the closing
     fence, and also ending right at `</tool_call>` inside an unclosed fence) →
     `undefined`;
  5. `<tool_call>` mentioned in prose, and a full block followed by a sentence
     → `undefined`;
  6. the truncated shape (line 1103: no `</tool_call>`) → `undefined`;
  7. unknown tool with `toolNames` → reason; two trailing blocks → both names;
  8. a name outside the allow-list is not echoed.
- `packages/providers/test/xml-tool-call-leak.test.ts` (copy the fake SSE server
  of `providers/test/dsml-leak.test.ts`): the line-572 shape → throws
  `ToolCallLeakError` with `format: "xml"` and a note containing `fs_write`,
  `path`, «NOT executed»; the same text plus a real `tool_calls` delta → no
  error; prose with a fenced example → no error.
- `packages/agent/test/dsml-leak.test.ts` (extend; fake model as today): an
  `xml` leak → exactly one `dsml_leak` event whose `text === error.note`, that
  note is the last user message before the next round, the leaked text is not in
  history, the turn ends with the next round's answer; a DSML leak then an XML
  leak in one turn → the second rejects (shared cap); existing DSML cases green
  after the rename.
- **Non-vacuity by mutation:** drop the fence exemption → test 4 fails; drop
  `!sawToolCall` → the mixed provider case fails; raise the cap to 2 → the
  shared-cap agent case fails. Revert each.
- Gate: `bun run check` against the clean lint baseline.

## Execution

*— claude-opus-5-5, 2026-12-08*

**Load-bearing check, re-run first:** the Context's repro, unchanged, on the
branch base (`ACCEPTED as an answer; events: text,done:stop`). After the fix the
same script prints
`REFUSED: ToolCallLeakError the model wrote a call to \`fs_write\` as text instead of calling it — not executed, not accepted as an answer`.

Order (as planned):

1. `packages/core/src/tool-call-leak.ts` (new): `ToolCallLeakError` (moved out
   of `dsml.ts`, `format: "dsml" | "xml"`), `findTrailingToolCallMarkup`,
   `xmlLeakNote`, and `describeToolCallLeak` (a small extra export: the
   failed-turn message needs the same call description the note uses).
   `packages/core/src/dsml.ts` keeps `hasDsmlToolCallMarkup`/`DSML_REASK_NOTE`,
   loses the class, and its header points at the new module;
   `packages/core/src/index.ts` exports it.
2. Tests first, detector stubbed to `undefined`: `packages/core/test/tool-call-leak.test.ts`
   (8 cases), `packages/providers/test/xml-tool-call-leak.test.ts` (3 cases),
   and the `packages/agent/test/dsml-leak.test.ts` extension (2 cases; its fake
   provider is now `("dsml" | "xml" | false)[]`). Red: **6 failed on their
   assertions** (5 detector cases + the provider refusal), the rest green.
3. Detector implemented; all 27 targeted tests green.
4. `packages/providers/src/openai-provider.ts:25-40`, `:652-680`: DSML throws
   `ToolCallLeakError("dsml", …, DSML_REASK_NOTE)`; the XML detector runs under
   the same `!sawToolCall` guard, with `request.tools` names.
5. `packages/agent/src/agent.ts`: imports swapped; `MAX_LEAK_REASKS` /
   `leakReasks`; the catch yields and pushes `error.note` (so a DSML leak still
   sends `DSML_REASK_NOTE` byte-for-byte) and the streamed-text exclusion uses
   the new class.
6. `packages/protocol/src/updates.ts:174-182`: JSDoc only — no schema, no
   `protocol.json` change, no `protocol.d/` note.

**Mutations (non-vacuity), each reverted:**

- fence exemption removed (`fences % 2 === 1` → `fences < 0`): the core
  "quoted example inside a code fence" case fails;
- `!sawToolCall` dropped (`if (true)`): the provider "also streamed a real tool
  call" case fails;
- `MAX_LEAK_REASKS = 2`: the agent "shares ONE re-ask cap" case (and both DSML
  cap cases) fail.

**Drift from Implementation:** none in behaviour. One test fixture needed the
detector's own trailing-run rule: two blocks count as a run only when nothing
intervenes, so test 7 joins two bare blocks instead of putting prose before the
second (prose there legitimately ends the run — step 2).

**Acceptance:** targeted tests (core detector + core DSML + both provider leak
files + agent leak file) 27/27; `bun test packages/providers/test packages/agent/test`
1676/1676; `biome check` clean on the 10 changed files. The full
`bun run check` is the orchestrator's gate. No daemon/client/TUI/mobile change;
no `PROTOCOL_VERSION` move.

## Review

*— claude-opus-5-5, 2026-12-08* (fresh context; SAME model as the planner — shared blind spots possible; executor was DeepSeek)

**Verdict: APPROVE-WITH-NITS.** No HIGH/MEDIUM.

**Gate:** `bun run test` 25754 pass / 24 skip / 0 fail (1781 files); `bun run lint` clean
(3345 files); `bun run typecheck` clean (all four tsc). Touched files: 27/27. Mobile
e2e not run — the diff touches no mobile/daemon/client/TUI code.

**Premises:** `openai-provider.ts` accumulates `answer` only while `!sawToolCall`
and checks after the stream — TRUE (`:624-627`, `:662-674`). Agent catch re-asks
with no history push — TRUE (`agent.ts:1950-1962`). Pod path is the only
`ProxyModelProvider` user (`serve.ts:1616` `tunnelledAgent`, only from the pod
host `:1796`) — TRUE, so the stated pod gap is the only one; host daemon and
worker get the re-ask.

**Mutations (each reverted, `git status` clean after):** note → constant: 2 agent
tests fail; fence exemption off: core fence test fails; `!sawToolCall` → `true`:
provider "mixed" test fails; leaked-text exclusion (`agent.ts:1968`) removed:
**survives** (nit 1).

**Attacks tried** (scratch `.tentacle/tmp/qwen-xml-toolcall-leak/review-probe.ts`):
- inline `` `<tool_call>` `` in prose, a closed fence earlier, CRLF tail, no-newline
  Hermes JSON → detected correctly; block + prose + block → only the trailing block.
- tools-withheld round (`tools: []`) → refused with «no tool named … is available»
  (note still offers «answer in prose», converges).
- hostile name with a backtick → not echoed.
- pathological sizes: 1e5 fences 1.7 ms; 1e5 duplicate params 5 ms; 1e5 empty
  blocks (2.3 MB reply) 728 ms — superlinear, but only on an absurd reply; no ReDoS.

**Nits (not blocking):**
1. `agent.ts:1968` — no test pins "a SECOND leak stores no assistant text": the
   DSML "never leaves the leaked text" test reads `seen[1]`, which is before the
   second leak. Pre-existing (DSML), mutation survives.
2. `tool-call-leak.ts:71` — false negatives (status quo, not regressions): an
   `fs_write` whose content contains `<tool_call>` (lastIndexOf picks the inner
   opener), and a 4-backtick fence holding a ``` line (fence count goes odd).

**Executor:** followed the plan in order, red shown on assertions, one honest
fixture drift recorded; a small extra export (`describeToolCallLeak`) justified.
