# fix/oneshot-image-input — the one-shot CLI reads an image file as raw bytes

> **Status:** implementation (APPROVED)
> **Branch:** `fix/oneshot-image-input`
> **Size:** S · **Blast:** cross-module · **Suited:** Sonnet/DeepSeek exec + standard Review
> **Changelog:** `changelog.d/oneshot-image-input.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-10*

**Problem.** With a vision model (`providers.<p>.models.<m>.input: ["text","image"]`),
a one-shot run (`tentacle [--profile X] -- "<prompt naming an image file>"`)
never lets the model see the picture: `fs_read` returns the PNG's bytes decoded
as text. The same model through the daemon (the assistant's `serve`) opens the
same screenshot directly and answers correctly. Found during the 2026-12-10
switch of the assistant engine to a vision build (orchestration run log
`wez-vision-switch-1012`, item 1): the first one-shot test "passed" only because
the agent fell back to OCR in the shell. `--plain` uses the same session code
(`packages/cli/src/oneshot-session.ts:1-3`), so it has the same defect.

**Spec (TODO.md, owner 2026-12-10):** the one-shot must handle images exactly as
the TUI/daemon path does — the same capability check, and the same behaviour when
the model is text-only.

**Root cause (one sentence).** The one-shot's `SessionHost` is built with no
`images` policy and its `createAgent` ignores the `AgentContext`, so the session
has no image store, `buildAgent` never swaps in the image variant of `fs_read`
nor offers `image_view`, and the plain `fs_read` reads the file as UTF-8
(`oneshot-session.ts:75-98`).

**Repro** (2026-12-10, on this branch = `main` @ 8948c572). Script in
`.tentacle/tmp/oneshot-image-input/repro.ts`, run as
`bun .tentacle/tmp/oneshot-image-input/repro.ts <repo-root>`. A mock
OpenAI-compatible server scripts the model: turn 1 calls `fs_read` on a real
4×4 PNG; turn 2 calls `image_view` with the ref, if the `fs_read` result names
one; turn 3 answers. The config is the loaded one with `images: true`.

```ts
// fix/oneshot-image-input repro: a one-shot session whose model takes images
// reads a PNG with fs_read; does the next model request carry an image part?
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";

const W = process.argv[2] ?? "";
const { loadConfig } = await import(`${W}/packages/config/src/index.ts`);
const { createOneshotSession } = await import(`${W}/packages/cli/src/oneshot-session.ts`);
const { RunUsage } = await import(`${W}/packages/cli/src/run-usage.ts`);

// A real 4×4 RGB PNG (signature, IHDR, IDAT, IEND with real CRCs).
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (b: Uint8Array) => {
  let c = 0xffffffff;
  for (const x of b) c = (crcTable[(c ^ x) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type: string, data: Uint8Array) => {
  const td = new Uint8Array([...new TextEncoder().encode(type), ...data]);
  const out = new Uint8Array(12 + data.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  out.set(td, 4);
  v.setUint32(8 + data.length, crc(td));
  return out;
};
const ihdr = new Uint8Array(13);
new DataView(ihdr.buffer).setUint32(0, 4);
new DataView(ihdr.buffer).setUint32(4, 4);
ihdr.set([8, 2, 0, 0, 0], 8);
const rows = new Uint8Array(4 * 13);
const png = new Uint8Array([
  ...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  ...chunk("IHDR", ihdr),
  ...chunk("IDAT", deflateSync(rows)),
  ...chunk("IEND", new Uint8Array()),
]);
const work = `${import.meta.dir}/work`;
mkdirSync(work, { recursive: true });
writeFileSync(`${work}/shot.png`, png);

const sse = (ev: unknown[]) =>
  `${ev.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("")}data: [DONE]\n\n`;
const call = { index: 0, id: "c1", function: { name: "fs_read", arguments: JSON.stringify({ path: "shot.png" }) } };
const toolTurn = (c: unknown) =>
  sse([{ choices: [{ delta: { tool_calls: [c] } }] }, { choices: [{ delta: {}, finish_reason: "tool_calls" }] }]);
const answer = sse([{ choices: [{ delta: { content: "ok" } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] }]);
// Turn 2: when the fs_read result names a ref, the model looks at it (image_view).
const queue: Array<() => string> = [
  () => toolTurn(call),
  () => {
    const ref = /ref ([0-9a-f]{12})/.exec(JSON.stringify(bodies.at(-1)?.messages ?? []))?.[1];
    return ref === undefined
      ? answer
      : toolTurn({ index: 0, id: "c2", function: { name: "image_view", arguments: JSON.stringify({ ref }) } });
  },
  () => answer,
];
const bodies: Array<{ messages?: Array<{ role: string; content: unknown }>; tools?: Array<{ function: { name: string } }> }> = [];
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    if (req.method !== "POST") return new Response("not found", { status: 404 });
    bodies.push(await req.json());
    const next = queue.shift()?.();
    return next === undefined
      ? new Response("boom", { status: 400 })
      : new Response(next, { headers: { "content-type": "text/event-stream" } });
  },
});
process.chdir(work);
process.env.TENTACLE_CONFIG_DIR = `${work}/config`;
process.env.TENTACLE_MODEL_BASE_URL = `http://localhost:${server.port}/v1`;
process.env.TENTACLE_MODEL = "test";
const config = { ...(await loadConfig()), images: true };
const s = await createOneshotSession({ config, err: () => {}, usage: new RunUsage() });
for await (const _ of s.send("look at shot.png")) {
  // drain
}
await s.finish();
server.stop(true);
const names = (bodies[0]?.tools ?? []).map((t) => t.function.name);
console.log("image_view offered:", names.includes("image_view"));
console.log("requests:", bodies.length);
console.log(
  "last request carries a data:image/png image_url part:",
  JSON.stringify(bodies.at(-1)?.messages ?? []).includes('"url":"data:image/png;base64,'),
);
const tool = (bodies[1]?.messages ?? []).find((m) => m.role === "tool");
console.log("fs_read result head:", JSON.stringify(String(tool?.content).slice(0, 40)));
```

Output — RED, the branch as is:

```
image_view offered: false
requests: 2
last request carries a data:image/png image_url part: false
fs_read result head: "�PNG\r\n\u001a\n\u0000\u0000\u0000\rIHDR\u0000\u0000\u0000\u0004\u0000\u0000\u0000\u0004\b\u0002\u0000\u0000\u0000&�\t)\u0000\u0000\u0000\fIDA"
```

Output — GREEN, a scratch copy of `createOneshotSession` with exactly the
Design below applied (host `images` from `daemonImagePolicy(config)`; the
factory forwards `ctx.attachments` and `ctx.toolImages`):

```
image_view offered: true
requests: 3
last request carries a data:image/png image_url part: true
fs_read result head: "[image shot.png · 4×4 · PNG · 69 B · ref"
```

So the fix is proven end to end through the real `SessionHost` →
`Connection` → `createLocalRuntime` stack and the real OpenAI provider; only
its placement in the real file remains.

## Implementation

*— claude-opus-5-5, 2026-12-10*

**APPROVED** (orchestrator, delegated by the owner — see «Orchestrator
decisions»; no AGENTS §7 trust rule is weakened, see Preconditions P4).

### Load-bearing assumption

**A session's image handling is decided entirely by two inputs the host and
factory already carry — the host's `images` policy and the factory forwarding
`ctx.attachments` + `ctx.toolImages` — so giving the one-shot the worker's
two lines gives it the worker's behaviour, with no new code path.** Proven:

- The store exists only under `images.source === "store"`: the host passes
  `attachments: uploads, toolImages: uploads` to `createAgent` only then
  (`packages/daemon/src/session-host.ts:2168-2170`).
- `buildAgent` swaps `fs_read` for its image variant and registers
  `image_view` only when `options.toolImages` is set AND the model has vision
  (`packages/cli/src/wiring.ts:1598-1620`); `options.attachments` is the
  provider's read side for an image ref (`wiring.ts:741-747`, passed on at
  `wiring.ts:1746`); `toolImages` reaches every tool call as `ctx.images`
  (`packages/agent/src/agent.ts:1917`).
- Without that variant, `createFsReadTool` returns the plain tool
  (`packages/tools/src/builtins.ts:206-208`), whose image branch needs
  `ctx.images` (`builtins.ts:173`) and otherwise falls to
  `ctx.env.readFile` — text (`builtins.ts:180`). That is the raw-bytes symptom.
- The worker does exactly these two things: `daemonImagePolicy(config)` →
  `images` (`packages/cli/src/worker.ts:227`, `:263-265`) and forwards both
  (`worker.ts:131-135`).
- The repro's GREEN run above is the execution proof.

### Preconditions

- **P1 — the one-shot builds neither input today.** `new SessionHost({...})`
  has no `images` key (`packages/cli/src/oneshot-session.ts:75-98`) and
  `createAgent: () => …` takes no `ctx` (`oneshot-session.ts:83`).
- **P2 — one capability check, shared.** `daemonImagePolicy` is the single
  caller of `imageLimits()` on this side (`packages/cli/src/image-policy.ts:12-13`,
  `:35-44`): vision → `{source:"store", maxBytes}`, else `undefined`. The
  `buildAgent` gate re-reads the same `imageLimits` (`wiring.ts:1598-1600`), so a
  text-only model gets no store AND no image tools — the worker's text-only
  behaviour, unchanged.
- **P3 — the default test model has no vision.** `imageLimits` defaults
  `vision` to `provider === "anthropic"` (`packages/providers/src/images.ts:293`);
  the one-shot test file runs an OpenAI-compatible mock with `TENTACLE_MODEL=test`
  (`packages/cli/test/oneshot-session.test.ts:76-80`), so its test 5 ("exactly
  today's tools", `:203-229`) keeps its tool list.
- **P4 — §7 trust: not touched.** The one-shot runs the laptop's own model in
  this process (`modelScope: "laptop"`, `oneshot-session.ts:125`; header
  `:1-13`), the same trust as the in-process worker that already holds the
  store. No pod path changes: the pod factory still forwards no `toolImages`
  (pinned by `packages/cli/test/image-view-wiring.test.ts:76-80`). No laptop→pod
  byte push, no protocol change, no on-disk format change. The comment that
  lists the one-shot among the builds that never get the store
  (`wiring.ts:764-769`) dates from before the one-shot hosted a session (it
  then had no store to forward); it is a fail-closed note, not a trust rule.
- **P5 — single broker unaffected.** The one-shot keeps its one
  `PermissionBroker` (`oneshot-session.ts:119`); nothing here builds another.

### Orchestrator decisions

- **D1 — scope: parity wiring only (recommended, chosen).** Give the one-shot
  host the worker's image policy and forward the store. *Rejected:* (B) a new
  `--image <file>` flag that attaches a picture to the prompt — new CLI surface
  the evidence does not need (the daemon path the owner compared against also
  read the file through `fs_read`); (C) making the plain `fs_read` refuse image
  bytes for a text-only model — it changes the shared tool for every session
  kind, not this path. B and C are possible follow-ups, NOT added to `TODO.md`
  (proposing a new TODO item is the owner's call).
- **D2 — "same refusal when text-only" = the worker's text-only behaviour.**
  The one-shot calls the same `daemonImagePolicy`; a text-only model gets no
  store, no `image_view`, the plain `fs_read` — byte-for-byte what a text-only
  daemon/worker session does today. Pinned by a test (T2).
- **D3 — no `documents` policy.** The worker also sets
  `documents: daemonDocumentPolicy("host")` (`worker.ts:266`), but documents
  only arrive as prompt attachments and the one-shot has no attach path.
  Smallest diff: leave it out.

### Design

In `createOneshotSession` (`packages/cli/src/oneshot-session.ts`):

1. `const images = daemonImagePolicy(config);` (import from `./image-policy.ts`)
   and spread `...(images ? { images } : {})` into the `SessionHost` options —
   the worker's line (`worker.ts:263-265`).
2. `createAgent: (_cwd, ctx) => …` and pass to `buildAgent`'s options
   `...(ctx.attachments ? { attachments: ctx.attachments } : {})` and
   `...(ctx.toolImages ? { toolImages: ctx.toolImages } : {})` — the worker's
   lines (`worker.ts:131-135`). Nothing else from `ctx` (no `artifacts`: the
   one-shot never offers `present`, `wiring.ts:757-760`).
3. Update the stale comments: `wiring.ts:764-769` (the one-shot now forwards
   the store when its model has vision), and add one line to the
   `oneshot-session.ts` header saying images follow the worker's policy.

Shared source of truth: `daemonImagePolicy` + `imageLimits`; no new decision.

### Files

1. `packages/cli/src/oneshot-session.ts` — the two wiring changes + header line.
2. `packages/cli/src/wiring.ts` — comment only (`:764-769`).
3. `packages/cli/test/oneshot-session.test.ts` — T1, T2.
4. `changelog.d/oneshot-image-input.fixed.md` — one bullet, e.g.
   `- **One-shot runs can see images.** With a vision model, \`tentacle -- "<prompt>"\` and \`--plain\` now read an image file the way an interactive session does, instead of passing its bytes as text.`

### Failure modes

- **Text-only model** — no store, plain `fs_read`, no `image_view`: identical to
  a text-only worker/daemon session (D2). T2.
- **Image over the model's byte cap / over the side bound** — `readImageFile`
  answers with the omitted-image text, as for the worker (pinned already,
  `image-view-wiring.test.ts:199-201`); same code, no new case.
- **HEIC off macOS** — no decoder, same as the worker (`wiring.ts:1611`).
- **`--plain` (several prompts)** — one session, one store for the process:
  later prompts can `image_view` an earlier ref, as in a TUI session.
- **Resuming a one-shot session in the TUI** — the transcript holds image refs
  whose bytes lived in the one-shot's in-memory store; the same as resuming a
  worker session today (its store is memory-only too). Not changed here;
  unverified in this plan which placeholder the resumed model sees — verify
  with the T1 session file + `tentacle --resume <uid>` if Review wants it.
- **Error / disconnect / race / version skew** — in-process channel pair, no
  protocol or on-disk change: none new.
- **Silent drop guard** — forgetting either forwarded field turns the feature
  off (fail-closed), and T1 goes red (mutations below).

### Tests

In `packages/cli/test/oneshot-session.test.ts`, reusing its mock server, `sse`
helpers and `createOneshotSession` (already imported, `:11`):

- **T1 (red before green).** "a vision model reads an image file: `fs_read`
  keeps it, `image_view` sends it." Config = `{ ...(await loadConfig()), images: true }`;
  write a real PNG into the run dir (reuse the PNG builder pattern of
  `image-view-wiring.test.ts:122-160` or the repro's); script turn 1 `fs_read`
  on it, turn 2 `image_view{ref}` with the ref read from the previous request's
  tool message (the queue must accept a function, as in the repro — extend the
  file's `queue` to `Array<string | (() => string)>`), turn 3 the answer.
  **Property:** the third request's messages contain an `image_url` part whose
  url starts `data:image/png;base64,`; also assert the `fs_read` tool result
  starts `[image ` (not PNG bytes). Must be shown RED on the unchanged file (on
  the `image_url` assertion, not an import or timeout error).
  **Mutations (each must turn T1 red, then revert):** (a) drop the `images`
  spread on the host; (b) drop the `toolImages` forward; (c) drop the
  `attachments` forward — this one is load-bearing for the provider reading the
  ref's bytes and was NOT run by the planner; record its outcome in Execution.
- **T2 (guard, text-only parity).** Same script with `images: false` (and with
  the default config): the first request offers no `image_view` and the
  `fs_read` tool description does not mention `image_view`. Green on both old
  and new code by design — it pins D2 against a future "always store" change;
  its mutation: pass `images: { source: "store", maxBytes: … }` unconditionally
  AND drop the vision gate in `wiring.ts:1599-1600` → red.
- Existing test 5 (`:203`) must stay green unchanged (P3).

Iterate with `bun test packages/cli/test/oneshot-session.test.ts`; before done,
`bun run check` against the clean lint baseline.

## Execution

*— claude-sonnet-5-5, 2026-12-10*

1. Load-bearing check re-run (repro on the branch): RED as in Context (`image_view offered: false`, 2 requests, no image part, raw PNG bytes).
2. Tests first (`oneshot-session.test.ts`): `queue` now accepts functions; real-PNG builder; `imageRun` helper; T1, T2. T1 RED on the unchanged code on the `image_url` assertion (`Expected to contain "url":"data:image/png;base64,"`); T2 green on both by design.
3. Fix: `oneshot-session.ts` — `daemonImagePolicy(config)` spread into the host, `createAgent: (_cwd, ctx)` forwards `ctx.attachments` / `ctx.toolImages`; header line; `wiring.ts` comment (`toolImages` doc) updated. No drift from Design.
4. Green: `oneshot-session.test.ts` 14 pass; with `image-view-wiring.test.ts` 24 pass. Biome clean on the touched files; `tsc --noEmit` shows no error in them. Changelog fragment `changelog.d/oneshot-image-input.fixed.md`.
5. Mutations (each reverted): (a) drop `images` spread → T1 red; (b) drop `toolImages` forward → T1 red; (c) drop `attachments` forward → T1 red (it is load-bearing: the provider cannot read the ref); T2 mutation (unconditional store + no vision gate in `wiring.ts`) → T2 red (`image_view` offered).
6. Not run: full gate (the orchestrator's script). Unverified: resuming a one-shot session with image refs in the TUI (plan left it open).

## Review

*— claude-opus-5-5, 2026-12-10* (fresh context; same model as the planner,
same family as the executor — shared blind spots possible)

**Verdict: APPROVE.** No HIGH/MEDIUM findings.

**Gate (run here):** `bun run test` 26722 pass / 24 skip / 0 fail (1873
files; the diff adds no skip); `bun run typecheck` clean; `bun run lint` clean
(3554 files). Touched files: `oneshot-session.test.ts` + `image-view-wiring.test.ts`
24 pass.

**Premises:** TRUE — `session-host.ts:2168-2170` (store only under
`source:"store"`), `worker.ts:227/263-265/131-135` (the same two lines),
`image-policy.ts` `daemonImagePolicy` (vision → store, else `undefined`),
oneshot call sites `main.ts:3332/3761` are local only (no pod/`--model-proxy` path).

**Mutation:** dropped the `toolImages` forward → T1 RED on the `image_url`
assertion (the tool message holds raw PNG bytes = the original symptom);
reverted, `git status` empty, 14/14 green.

**Attacks tried:**
1. §7 persistence — does the one-shot's saved `<uid>.jsonl` now carry image
   bytes? Probed the T1 session file: no `base64,`, no PNG magic. Holds.
2. §7 pod trust — can the store reach a pod? `createOneshotSession` is only
   called from the laptop's one-shot and `--plain`; the pod factory is untouched. Holds.
3. Privacy scan of the diff (IPs, user/host names, key paths): none.
4. Text-only parity (D2): T2 checks both `images:false` and the default; the
   vision gate in `buildAgent` is unchanged. Holds.

**Low (not blocking):** resuming a one-shot session with image refs is still
unverified (same as a worker session; plan states it).

**Executor:** followed the plan with no drift, showed red-before-green and ran
all three planned mutations; did not run the full gate (done here).
