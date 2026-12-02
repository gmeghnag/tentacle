# fix/image-attachment-file — An attached photo is also a file the model can open

> **Status:** context · implementation (slice A APPROVED, slice B waits for the owner)
> **Branch:** `fix/image-attachment-file`
> **Type:** fix · **Size:** M · **Blast:** load-bearing · **Suited:** strong model + mandatory fresh-context Review
> **Changelog:** `changelog.d/image-attachment-file.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-02*

**What went wrong.** The owner attached a photo from the phone and asked for an
outline of the face (owner, 2026-12-02 01:19; `serve` in `~/assistant`, Qwen).
The model could see the photo but had no file to run PIL or ffmpeg on. It
searched the whole home folder and opened another photo.

**Why.** An image reaches the model only as something to look at. The user
message keeps a short reference to it (id, type, size, name:
`agent/src/session.ts:230-239`). The bytes stay in the daemon's store, outside
the workspace and with no extension (`daemon/src/session-blobs.ts:3`). Nothing
tells the model a path.

**What the owner approved** (09:30, «fix foto allegate»): also save a copy in the
workspace, tell the model where it is, and do the same in pods.

**One fact in the brief is wrong.** It says other attached files already go into
the pod's workspace. They do not:

- The plan to copy files into the workspace was never built: it is still an open
  eval (`docs/feat/attachments.md:57`).
- A PDF becomes text. In a pod, its bytes are refused
  (`daemon/src/prompt-documents.ts:122-128`).
- Image bytes are kept out of `--model-proxy` pods by an earlier owner answer,
  "Q2 (a) no bytes in a pod" (`docs/feat/attachments-upload.md:660`).

So there is no seam to reuse for this, and the pod half needs one answer (see
*Owner questions*).

**Repro** (2026-12-02, `.tentacle/tmp/image-attachment-file/repro.ts`): a real
`Agent` with a real `HostExecution` on an empty folder, one turn, one attached
image. The model is a fake that records each request. The script:

```ts
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { Agent } from "../../worktrees/image-attachment-file/packages/agent/src/agent.ts";
import { Session } from "../../worktrees/image-attachment-file/packages/agent/src/session.ts";
import { HostExecution } from "../../worktrees/image-attachment-file/packages/exec/src/host-execution.ts";
import { ToolRegistry } from "../../worktrees/image-attachment-file/packages/tools/src/index.ts";

const cwd = mkdtempSync(join(import.meta.dir, "ws-"));
const bytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
const id = createHash("sha256").update(bytes).digest("hex");
const ref = { id, mimeType: "image/png", size: bytes.length, name: "../me.png" };
const requests: any[] = [];
const model: any = {
  id: "spy",
  async *stream(r: any) {
    requests.push(r);
    yield { type: "text", delta: "ok" };
    yield { type: "done" };
  },
};
const agent = new Agent({
  model,
  tools: new ToolRegistry(),
  env: new HostExecution({ cwd, root: cwd }),
  systemPrompt: "sys",
  attachments: { read: async () => bytes },
});
const turn = new Session(agent, "s").send("outline my face", undefined, { attachments: [ref] });
for await (const _ of turn) {
  // drain
}
const user = requests[0].messages.find((m: any) => m.role === "user");
console.log("text sent:", JSON.stringify(user.content));
console.log("images sent:", user.attachments?.length);
console.log("folder exists:", existsSync(join(cwd, ".tentacle", "attachments")));
```

Output: the image is sent, but there is no path and no file.

```
text sent: "outline my face"
images sent: 1
folder exists: false
```

## Implementation

*— claude-opus-5-5, 2026-12-02*

The work is split in two:

- **Slice A: wherever the daemon already holds the image.** That is `serve`
  (Mac and phone), the local worker, and a pod that runs its own model. It fixes
  the reported bug. **APPROVED.**
- **Slice B: `--model-proxy` pods**, where the laptop runs the model. **NOT
  APPROVED**: it waits for the owner question below.

### Load-bearing assumption

**The agent already has both things it needs: the image bytes and the workspace.**

- Bytes: `AgentConfig.attachments` (`agent/src/agent.ts:719`), set when the daemon
  holds them (`daemon/src/session-host.ts:1986-1988`) and forwarded by the worker
  (`cli/src/worker.ts:104`), `serve` (`cli/src/serve.ts:309`) and the own-model
  pod (`cli/src/serve.ts:1639`).
- Workspace: `AgentConfig.env` (`agent/src/agent.ts:683`), a `HostExecution` whose
  root is the session's folder (`cli/src/wiring.ts:979-981`).

So the fix lives in the agent, once, for every runtime. There is no new send path
and no protocol change.

### Preconditions

1. **There is a safe place to wait.** The loop already awaits before each round's
   steering drain (`agent/src/agent.ts:1739`). Our wait goes just before the loop
   (`:1730`), so the drain-to-request stretch stays synchronous. The prompt is
   already in the history by then (`agent/src/session.ts:230`).
2. **What the model is sent can differ from what is stored.** `requestHistory`
   (`agent/src/agent.ts:1222-1231`) builds the model's copy for normal rounds,
   the final report and token counts. `projectOldImages` already edits only that
   copy.
3. **Writes are already confined.** `HostExecution.writeFile` refuses paths outside
   the workspace and replaces files atomically
   (`exec/src/host-execution.ts:744-808`). `readConfinedBytes` refuses symlinks
   out, FIFOs and files that are too big (`:624-685`).
4. **A missing file has its own error reason**, `"missing"` (`:637`).
5. **Sizes are bounded:** 15 MiB per image, 5 per message
   (`protocol/src/attachment.ts:30,38`), 100 MiB per session
   (`daemon/src/attachment-store.ts:44`).
6. **Resume gives bytes back.** `serve` reloads them from disk
   (`daemon/src/session-host.ts:1963-1964`). The worker re-uploads the newest 5
   before the first turn (`cli/src/local-runtime.ts:878-904`,
   `client/src/restore-images.ts:15`).
7. **The token anchor compares object identity**
   (`agent/src/context-awareness.ts:154`, set at `agent/src/agent.ts:2337-2341`).
   Changing the newest message naively would break it; see step 5.

### Design

**Slice A**

1. **File name.** A pure function in `core`, `attachmentFileName(ref)`, returns
   `<first 12 hex of id>-<clean name>.<ext>`.
   - Extension from the MIME type: `png`, `jpg`, `gif`, `webp`. Any other type: no
     file.
   - Clean name: drop a known image extension; replace every character outside
     `[A-Za-z0-9._-]` with `-`; collapse repeats of `-` or `.`; trim both from the
     ends; cut at 64 characters. If nothing is left: `<12 hex>.<ext>`.
   - The result never has a separator or `..`, and always starts with the hash.
2. **Writing.** A new optional method on `ExecutionEnvironment`:
   `placeFile?(path, bytes): Promise<"written" | "same" | "taken">`.
   - File missing → write it, with the same checks as `writeFile`.
   - Same bytes already there → `same`.
   - Anything else there → `taken`, and it is left untouched.
   - Optional, so environments without it simply give no line.
3. **When.** Just before the round loop, the agent looks at every image on a `user`
   message it has not handled yet (tool pictures are not included). For each:
   1. Read the bytes from `config.attachments` and check the size and sha256.
   2. Place `.tentacle/attachments/.gitignore` (content `*`) if it is missing. A
      `.gitignore` already there is kept. If this step throws, skip the image: a
      photo must not become committable.
   3. Place the image. `written` and `same` count as saved.

   The outcome is remembered per image id for this agent's life, so a line never
   appears or disappears between turns. An aborted turn leaves the rest for the
   next turn. Same id twice → one file, named after the first reference.
4. **The line.** For each saved image, the model's copy of that message starts with
   `[image saved at .tentacle/attachments/<file>]`. The stored message, the log and
   the screens do not change. It is added before `projectOldImages`, so the path
   survives when an old image is no longer resent.
5. **The token anchor.** The edited copy is cached per stored message (`WeakMap`),
   and the anchor records that same copy. Both sides of the comparison then match.

**Slice B (only after the owner's yes)**

1. Client: in `laptop` mode, `attachImage` keeps the bytes as today and then also
   uploads them with the existing `upload()` (`blob/open`). A failed upload never
   blocks the message; the pod just has no file.
2. Daemon: a second source, `attachmentFiles`, passed to the agent for `client`
   pods too. The agent uses `attachmentFiles ?? attachments` **for files only**;
   the model's images still come from the laptop.
3. `tunnelledAgent` forwards it. The pod computes the path itself; the laptop never
   opens a path sent by the pod. The laptop's refusal of a pod that claims
   `upload` while the laptop runs the model (`client/src/image-input.ts`) stays.

### Files

Slice A, in order:

1. `packages/core/src/project-paths.ts` — `PROJECT_PATHS.attachments`
2. `packages/core/src/attachments.ts` — `attachmentFileName`
3. `packages/core/src/execution.ts` — `placeFile?`
4. `packages/exec/src/host-execution.ts` — `placeFile`; `writeFile`'s body becomes a
   private helper taking `string | Uint8Array`
5. `packages/agent/src/saved-images.ts` (new, pure) — adds the lines to the model's copy
6. `packages/agent/src/agent.ts` — the step before the loop, `requestHistory`,
   `anchorContext`
7. `changelog.d/image-attachment-file.fixed.md`

Slice B, if approved: `daemon/src/session-host.ts` (both agent builds: `:1986`,
`:2152`), `agent/src/agent.ts`, `cli/src/wiring.ts`, `cli/src/serve.ts`,
`client/src/remote-client.ts` (`attachImage`), the "bytes never leave" comments, and
`docs/feat/attachments-upload.md` (a note that Q2 changed).

### Failure modes

| Case | What happens |
|---|---|
| Name with `/`, `\`, `..`, control or non-ASCII characters | Cleaned; the file stays in the folder |
| Image over the limit | Refused before the turn, as today |
| Same image twice, or two sessions at once | One file; the write is atomic and the bytes are equal |
| Read-only or full disk, or no `placeFile` | No line; the turn runs normally |
| `.tentacle` or `attachments` is a link out of the workspace | Write refused; no line |
| A different file already has that name (for example, the model edited it) | Never overwritten; no line after a resume |
| Resumed session, file gone | Written again from the stored bytes |
| Resumed session, bytes gone too | No line |
| Bytes do not match the id | Not written; no line |
| File deleted mid-session | The line stays; opening it gives a clear "no such file" (debt below) |
| Cancel while saving | The loop's first check ends the turn; the rest is tried next turn |
| Slice B: upload fails or the pod restarts | No line; the model still sees the image |

**§7 check, slice A:** no pod input reaches the laptop, no credentials move, the
broker is untouched, nothing new is logged, and no protocol change.

### Tests

Red first. A red must fail on its assertion, not on a missing import.

| # | File | What it proves |
|---|---|---|
| T1 | `core/test/attachment-file-name.test.ts` (new) | Hostile names stay one safe name; extension from MIME; empty and 255-character names |
| T2 | `exec/test/place-file.test.ts` (new) | `written` / `same` / `taken` (content untouched); link out refused; read-only folder throws |
| T3 | `agent/test/saved-images.test.ts` (new) | First request has the line and the file has the exact bytes; stored message unchanged |
| T4 | same | Null bytes, wrong hash, throwing or missing `placeFile`, `.gitignore` failure: no line, turn ends normally |
| T5 | same | Later rounds and turns send identical earlier bytes; an aged image keeps its path line |
| T6 | same | After a one-round image turn the next count still uses the anchor (red without step 5) |
| T7 | same | New agent: file deleted → back; bytes gone → no line; edited file → untouched, no line |
| T8 | `cli/test/image-hosts.test.ts` | Worker and `serve` factories: a real turn writes the file in the session's folder |
| T9 (B) | `client/test/attach-image.test.ts`, `client/test/pod-attachments-e2e.test.ts` | The pod gets bytes only on attach; a failed upload does not block. Replaces "no frame at all" (`attach-image.test.ts:219`) and "no `blob/open`" (`pod-attachments-e2e.test.ts:224`) |

Non-vacuity checks: drop the hash check (T4), make `placeFile` overwrite (T2, T7),
drop the cache (T6). Each must turn a test red.

#### Orchestrator decisions

Delegated by the owner; the recommended option was taken.

1. **Line on the model's copy, not in the stored text.** Nothing new is saved, and
   screens and titles stay clean.
2. **In the agent, not in the prompt handler.** One place for every runtime, and
   resume works by itself.
3. **Own `.gitignore` inside `.tentacle/attachments/`.** The user's own
   `.gitignore` is never edited.
4. **Never overwrite an existing file.** The model may have edited it.
5. **No new permission prompt.** The user attached the photo, and the write is
   limited to this one folder.

**Slice A: Implementation APPROVED.**

### Owner questions

**Q1. May a photo you attach be copied into a `--model-proxy` pod?**
You said yes at 09:30, but the reason given was wrong: no attached file enters
these pods today. A yes reverses your 2026-11-12 answer, "no bytes in a pod", and
weakens the code's "a pod is not trusted" rule.
*What a yes means:* anyone who controls the pod can read the photo, and it stays
there until it is deleted or the pod is removed.

- **(a) Yes, always** (recommended: it matches your 09:30 answer, and only photos
  you attach yourself are copied).
- (b) No: in these pods the model keeps seeing the photo but gets no file.

**OWNER ANSWER Q1 (2026-12-02 ~10:05): (a) Yes, always** — told explicitly that it reverses the 2026-11-12 «no bytes in a pod» answer and that whoever controls the pod can read the photo until it is deleted or the pod is removed. **Slice B: APPROVED** → built as `fix/image-attachment-pod` (photos only; PDFs not part of it).

~~Slice B: NOT APPROVED until Q1 is answered.~~ PDFs are not part of this question.

### Notes / debt

- A file deleted mid-session is not written again until the agent is rebuilt.
- After a compaction the path is known only if the summary kept it.
- Copies are not removed with the session; they stay in the workspace.

## Execution

*— claude-sonnet-5-5, 2026-12-02*

**Load-bearing check re-run: holds.** `AgentConfig.attachments` (`agent.ts:719`) and `AgentConfig.env` are both there; `requestHistory` is the one place the model's copy is built. Slice A only; slice B not started (waits for Q1).

**As built, in order**
1. `core/project-paths.ts`: `PROJECT_PATHS.attachments`.
2. `core/attachments.ts`: `attachmentFileName`. `core/execution.ts`: optional `placeFile`.
3. `exec/host-execution.ts`: `placeFile`; `writeFile`'s body moved to private `writeContents(string | Uint8Array)`.
4. `agent/saved-images.ts` (new): `withSavedImageLines` (pure, cached copy per stored message) and `saveImages` (hash + size check, `.gitignore` first, then the file; every failure records `null`).
5. `agent/agent.ts`: `saveImages` before the round loop; `requestHistory` adds the lines before `projectOldImages`; `anchorContext` records the cached copy.
6. Tests T1, T2, T3–T7, T8 (worker + serve). Fragment `changelog.d/image-attachment-file.fixed.md`.

**Drift**
- A link at the final name that points OUT of the workspace makes `placeFile` throw (the confinement of `writeFile` refuses it first); a link that stays inside is `taken`. Both give no line. T2 pins both.
- Red-before-green: the tests were written after the code (not before). Red was shown by mutation instead (below).
- T9 / slice B: not done (needs Q1).

**Mutations (each turned the named tests red; code restored after each)**
- No save step (call disabled): T3, T5, T7 fail.
- Hash check dropped: T4 fails.
- `placeFile` never sees an existing file (overwrites): T2 "same/taken" and "link", T7 fail.
- Anchor records the stored message instead of the cached copy: T6 fails.
- Not run: the cache-only mutation (cache dropped, anchor kept) separately; T8 not mutation-checked.

**Checked:** `bun test` on the new files, `packages/core`, `exec/test/host-execution.test.ts`, the agent image/context tests, `cli/test/image-hosts.test.ts` all green; `biome check` clean on `packages/core exec agent` and the cli test; `tsc` shows no error in touched files (pre-existing unrelated `URL`/`RequestInfo` errors in a2a files and missing mobile modules). Full gate not run (orchestrator's script).

### Fix round 1

*— claude-sonnet-5-5, 2026-12-02*

1. **Retry (finding 1): fixed.** `agent/saved-images.ts`: only successes are
   remembered per image id (`files`). The decision is per sent message
   (`messages`, keyed by its `attachments` array, which survives the copies made
   by compaction and context lines). A new message with a failed photo tries
   again; messages already sent never gain a line. **Drift** from Design step 3
   ("outcome per image id").
2. **Old images (finding 2): fixed.** T5 now has `toolImages` + `image_view` and
   asserts the picture is gone while the path line stays (after the placeholder).
3. **Missing tests (finding 3): fixed.** T11 (file already there, same bytes) and
   T12 (cancel during the save).

**Red first:** T10 failed on the old code on its assertion (third request had
`"three"` with no path line). T5, T11, T12 cover behaviour that already worked, so
their red is the mutation.

| Mutation (restored after each) | Red |
|---|---|
| Failures cached per image id | T10 |
| Decision keyed by the message object, not its `attachments` array | T6, T10 |
| Lines added after `projectOldImages` | T5 |
| `same` treated as not saved | T11 |
| Cancel records a result | T12 |

**Checked:** `saved-images`, `loop-old-images`, `old-images`, cli `image-hosts`,
`place-file`, `attachment-file-name`: 51 pass, 0 fail. `biome check` clean on the
3 changed code files. Typecheck and full gate not run (orchestrator's script).

## Review

*— claude-opus-5-5, 2026-12-02* (fresh context; the plan was written by the same
model, so blind spots in the plan may be shared)

**Verdict: REQUEST-CHANGES.** The main fix works. One case still gives a photo
with no file, and three promised behaviours have no test.

**Findings**

1. **MEDIUM: attaching the same photo again can still give no file**
   (`agent/src/saved-images.ts:109`). A failed save is remembered as "no file" for
   the agent's whole life, even if the user attaches that photo again later.
   - *Example:* a resumed worker session gets back only its 5 newest photos. The
     user attaches an older one again. Its bytes are now there, but it is skipped:
     no file, no path.
   - *Proof:* probe 2 below. A full disk that is later freed ends the same way.
   - *Wanted:* a new message that carries the photo gets another try. Messages
     already sent must keep their bytes (no new line added to them).
2. **MEDIUM: T5 does not test old images** (`agent/test/saved-images.test.ts:167`).
   Its agent has no `toolImages` and no `image_view`, so no image ever ages.
   Moving the path lines after `projectOldImages` loses them for old images, and
   every test stays green. Use the setup in `loop-old-images.test.ts`.
3. **MEDIUM: two more behaviours have no test** (`saved-images.ts:116`, `:148`).
   Both work today (probes 3 and 4), but breaking either turns no test red:
   - the file is already there with the same bytes (every daemon restart);
   - a cancel during the save must leave the image for the next turn.

**Mutations** (each run on the agent, exec and cli test files; files restored
after each, `git status` clean)

| Change | Result |
|---|---|
| No save step | red: T3, T5, T7, T8 (worker and serve) |
| No cache | red: T6 |
| Anchor keeps the stored message | red: T6 |
| No hash check | red: T4 |
| `.gitignore` failure ignored | red: T4 |
| `placeFile` overwrites | red: T2, T7 |
| Lines added after `projectOldImages` | **still green** (finding 2) |
| `same` treated as not saved | **still green** (finding 3) |
| Cancel records a result | **still green** (finding 3) |

**Probes** (real `Agent` and `HostExecution`; scratch `probe.ts`)

| # | Case | Result |
|---|---|---|
| 1 | Old image, with `image_view` on | path line kept: good |
| 2 | Bytes missing, then the same photo attached again | no line, no file: **finding 1** |
| 3 | Second agent, file already there | line present: good |
| 4 | Cancel during the save, then a new turn | saved on the next turn: good |

**Attacks that found nothing**
- *Photo added mid-turn:* steering carries text only, so it cannot skip the save.
- *§7, pods:* with `--model-proxy` the agent gets no `attachments`
  (`session-host.ts:1986`), so nothing is written there.
- *§7, history and protocol:* only the model's copy changes; nothing new is
  stored or sent on the wire.
- *`writeFile`:* its body moved to a helper unchanged.
- *Secret-name filter:* a saved name starts with the hash and ends in an image
  extension, so it cannot match.
- *Token anchor:* it survives the message being replaced by `noteContextUsage`.

**Premises checked:** `attachments` and `env` on the agent, the single
`requestHistory`, the anchor's identity check and the confined write are all TRUE.
Not checked: the other cited lines, and the repro on `main`.

**Gate:** touched files 25 pass, 0 fail. `packages/agent`, `exec` and `core`
together 3041 pass, 0 fail. Lint and typecheck clean. The full `bun run check` was
not run (outside this review's brief).

**Executor:** stayed in scope and said openly that tests came after the code. The
commit says DeepSeek but Execution is signed `claude-sonnet-5-5`: one is wrong.

### Round 2

*— claude-opus-5-5, 2026-12-02* (same reviewer as round 1)

**Verdict: PASS.** All three findings are fixed. No new HIGH or MEDIUM problem.

1. **Attaching a photo again after a failed save: fixed.** Probe 2 now gives both
   the file and the path line. Messages already sent stay the same.
2. **Old images: fixed.** T5 now really ages an image and goes red when the path
   line is lost.
3. **Missing tests: fixed.** T11 covers "same file already there"; T12 covers a
   cancel during the save.

**Mutations** (run on `saved-images.test.ts`; files restored, `git status` clean)

| Change | Result |
|---|---|
| A failure is remembered per photo | red: T10 |
| A sent message is decided again | red: T10 |
| Lines added after `projectOldImages` | red: T5 |
| `same` treated as not saved | red: T11 |
| Cancel records a result | red: T12 |
| No cache | red: T6 |
| Anchor keeps the stored message | red: T6 |
| No hash check | red: T4 |
| No save step | red: T3, T5, T7, T10, T11, T12 |
| A saved photo is not remembered | still green (LOW, below) |

**New risk checked.** Decisions are now tied to a message's `attachments` array,
so a copy with a new array could lose its line. This cannot happen today:
`session.ts:234` is the only place in the agent that builds that array for a user
message. Copies keep it. Compaction and context reset start from messages without
photos.

**LOW, not blocking:** no test covers the same photo attached twice under two
names (the plan says one file). The code does this correctly by reading.

**Gate:** lint and typecheck clean. `packages/agent`, `exec`, `core` and
`cli/test/image-hosts.test.ts`: 3053 pass, 0 fail. Full `bun run check` not run.
