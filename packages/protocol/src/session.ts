/**
 * Session lifecycle & handshake (ACP-shaped).
 *
 * Flow:
 *   1. `initialize`     — client ↔ agent capability/version handshake.
 *   2. `session/open`   — attach to a live session (replaying what the client
 *      missed) or create one; returns its `sessionId`. Sessions belong to the
 *      daemon, not to a connection: a dropped connection only detaches.
 *   3. `session/prompt` — client submits a user turn under a client-chosen
 *      `turnId`; acks at once. The turn's end is `turn_end` in the stream.
 *   4. `session/cancel` — notification to interrupt the active turn.
 *   5. `session/close`  — end the session for every client (idempotent).
 */
import { z } from "zod";
import { APP_ID_RE, APP_URL_RE } from "./apps-host.ts";
import { ARTIFACT_ID_RE } from "./artifact-id.ts";
import {
  ATTACHMENT_ID_RE,
  ATTACHMENT_NAME_RE,
  AttachmentsSchema,
  MAX_ATTACHMENTS_PER_MESSAGE,
} from "./attachment.ts";
import {
  ContentBlockSchema,
  MessageAttachmentBlocksSchema,
  PromptContentBlockSchema,
} from "./content.ts";
import { DesktopLeaseStateSchema } from "./desktop.ts";
import { ModelNameSchema, ReasoningRecordSchema } from "./model.ts";
import { PermissionReplyTextSchema } from "./permission-reply.ts";
import { PreviewRowSchema } from "./preview.ts";
import { ToolResultSpillSchema } from "./spill.ts";
import { line } from "./text-line.ts";

export const SessionIdSchema = z.string().min(1);
export type SessionId = z.infer<typeof SessionIdSchema>;

// --- conversation history (for resume seed + snapshot) ------------------
// Mirrors `@tentacle/core`'s `ChatMessage`/`ToolCall` on the wire, so a
// session can be seeded on `session/open` and read back via `session/snapshot`.

export const WireToolCallSchema = z.object({
  id: z.string(),
  name: z.string(),
  arguments: z.string(),
});

/**
 * A tentacle-written note on a message (display only,
 * docs/feat/subagent-ledger-log.md). Its own schema because the field on
 * `ChatMessageSchema` is FAIL-SOFT: a note a later build writes outside these
 * bounds is dropped, never a refusal — `message` entries are CRITICAL, so a
 * refusal here would make the whole log unloadable (review M3).
 */
export const MessageNoteSchema = z.object({
  kind: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z][a-z0-9_]*$/),
  id: z.string().min(1).max(64).optional(),
  /**
   * How the job or sub-agent ended (docs/fix/job-end-parity.md). FAIL-SOFT on
   * its own: a bad `end` must not drop `id`, which the sub-agent ledger needs.
   */
  end: z
    .object({
      status: z.string().max(32).optional(),
      exitCode: z.number().int().optional(),
      stopReason: z.string().max(64).optional(),
      name: z.string().max(64).optional(),
      description: z.string().max(512).optional(),
      command: z.string().max(1000).optional(),
      why: z.string().max(2000).optional(),
      lost: z.boolean().optional(),
    })
    .optional()
    .catch(undefined),
});
export type MessageNote = z.infer<typeof MessageNoteSchema>;

/**
 * A fired scheduled wake, as the daemon stamped it when it fired
 * (docs/feat/scheduled-fire-row.md): which wake (`sc-N` + its spec), the
 * fire's ordinal, and the instant (`at`, epoch ms). Display only. Its own
 * schema because the field on `ChatMessageSchema` is FAIL-SOFT (the
 * `MessageNote` reason); the live `turn_start.schedule` ref carries the same
 * `fire`/`at`. The bounds mirror `ScheduleIdSchema` and `SCHEDULE_LABEL_MAX`.
 */
export const ScheduledFireSchema = z.object({
  id: z.string().min(1).max(64),
  spec: z.string().max(200),
  fire: z.number().int().positive(),
  at: z.number().int().nonnegative(),
});
export type WireScheduledFire = z.infer<typeof ScheduledFireSchema>;

/**
 * One file attached to a user message, for the chip (display only,
 * docs/feat/pdf-read.md D4): the file's TEXT is in `content` (a `<file>`
 * block); this only names it. `kind` is a bounded FREE string (`pdf` today,
 * `audio` later) — never an enum, for the `MessageNote` reason. The field on
 * `ChatMessageSchema` is FAIL-SOFT.
 */
export const MessageMediaSchema = z.object({
  kind: z
    .string()
    .min(1)
    .max(32)
    .regex(/^[a-z][a-z0-9_]*$/),
  name: z.string().min(1).max(255).regex(ATTACHMENT_NAME_RE),
  pages: z.number().int().positive().optional(),
  chars: z.number().int().nonnegative().optional(),
});
export type MessageMedia = z.infer<typeof MessageMediaSchema>;

/**
 * Fresh instances per call (the `envelopeShape()` pattern in session-log.ts):
 * the JSON Schema export refuses a schema object reused by two named exports,
 * and the media entry below needs this shape with refs REQUIRED.
 */
const chatMessageShape = () => ({
  role: z.enum(["system", "user", "assistant", "tool"]),
  content: z.string(),
  toolCalls: z.array(WireToolCallSchema).optional(),
  toolCallId: z.string().optional(),
  /** On a spilled tool result: the spill as data (display only, docs/feat/tui-spill-note.md). */
  spill: ToolResultSpillSchema.optional(),
  /** On a tool result that ran: its measured run time in ms (display only, docs/fix/tool-duration.md). */
  durationMs: z.number().int().nonnegative().optional(),
  /** On a refused tool call: the person's reply with the refusal (display only, docs/feat/permission-reply.md). */
  denialReply: PermissionReplyTextSchema.optional(),
  /**
   * On a tool result that failed: `true` (display only, docs/fix/mobile-qa-1117.md),
   * so a reload draws the step as failed, as live did. FAIL-SOFT like `note`: any
   * other value is DROPPED and the message still loads (shown as a success, the
   * pre-field look), never a refusal of the CRITICAL entry.
   */
  isError: z.literal(true).optional().catch(undefined),
  /**
   * On a user/tool message: the context fill the model was told about (NOT
   * display-only — rendered into the model's prompt; docs/feat/context-awareness.md).
   */
  contextUsage: z
    .object({ used: z.number().int().nonnegative(), window: z.number().int().positive() })
    .optional(),
  /**
   * On a user message: the model's "now" for that turn (NOT display-only —
   * rendered as a `[Fri 2026-11-20 13:42 CET]` prefix on the model's copy;
   * docs/fix/prompt-current-date.md). FAIL-SOFT like `scheduled`: a value
   * outside these bounds is DROPPED (the message still loads, its content
   * unchanged, the next message simply stamps again), never a refusal of the
   * CRITICAL entry. `zone` is a bounded free string, never an enum: an unknown
   * zone is the renderer's to fall back from, not a schema error.
   *
   * `at`'s upper bound is the JS Date range: outside it the instant is an
   * Invalid Date and rendering THROWS `RangeError`, at request time, on every
   * later turn of the session (fix round 1, review finding 1). Bounding it here
   * is what makes the `.catch(undefined)` above actually fire; the renderer
   * guards it too (`DATE_STAMP_MAX_AT_MS`, `packages/core/src/current-date.ts`)
   * because a `ChatMessage` can also be built in memory, never parsed.
   */
  dateStamp: z
    .object({
      at: z.number().int().nonnegative().max(8_640_000_000_000_000),
      zone: z.string().min(1).max(64),
    })
    .optional()
    .catch(undefined),
  /**
   * On a tentacle-written user message: what kind of note it is (display only,
   * docs/feat/subagent-ledger-log.md). `kind` is a bounded FREE string, never an
   * enum: the message entry is CRITICAL, so an unknown enum value would make it
   * malformed and refuse the whole log. `id` names the job/sub-agent it is about.
   * FAIL-SOFT (`.catch(undefined)`, owner Q4): a note a later build writes outside
   * these bounds is DROPPED and the message still loads — the strip-schema rule
   * applied to a display-only field. Never tighten into a lock-out (review M3).
   */
  note: MessageNoteSchema.optional().catch(undefined),
  /**
   * On a USER message: the files attached to it, for the chip
   * (docs/feat/pdf-read.md D4). Display only — the text is in `content`.
   * FAIL-SOFT like `note`: a value outside these bounds is DROPPED (the
   * message still loads; an older build shows the raw block), never a refusal
   * of the CRITICAL entry.
   */
  media: z
    .array(MessageMediaSchema)
    .min(1)
    .max(MAX_ATTACHMENTS_PER_MESSAGE)
    .optional()
    .catch(undefined),
  /**
   * ONLY on a compaction's summary user message: the context size before and
   * after it (display only, docs/feat/harness-notices.md S1). FAIL-SOFT like
   * `note`: a value outside these bounds is DROPPED (the message still loads,
   * shown without figures), never a refusal of the CRITICAL entry.
   */
  compacted: z
    .object({
      fromTokens: z.number().int().nonnegative(),
      toTokens: z.number().int().nonnegative(),
      toExact: z.literal(true).optional(),
    })
    .optional()
    .catch(undefined),
  /**
   * ONLY on the user message a fired scheduled wake writes: the wake and the
   * instant it fired (display only, docs/feat/scheduled-fire-row.md). FAIL-SOFT
   * like `note`: a value outside these bounds is DROPPED (the message still
   * loads and its row falls back to the `[scheduled …]` prefix), never a
   * refusal of the CRITICAL entry.
   */
  scheduled: ScheduledFireSchema.optional().catch(undefined),
  /**
   * ONLY on an assistant message whose round streamed reasoning: how long the
   * model thought, in ms — a placeholder, never the reasoning text (display
   * only, docs/fix/thought-placeholder.md). FAIL-SOFT like `scheduled`: a value
   * outside these bounds is DROPPED (the message still loads, with no Thought
   * row — the pre-field look), never a refusal of the CRITICAL entry.
   */
  thought: z
    .object({ ms: z.number().int().nonnegative().max(86_400_000) })
    .optional()
    .catch(undefined),
  /**
   * ONLY on an assistant message: the model's own reasoning, as its provider
   * must get it back (NOT display-only — echoed to the model; persisted, owner
   * Q1 A; docs/fix/reasoning-echo.md D8). The display stays `thought`. FAIL-SOFT
   * like `thought`: a malformed or over-bound value is DROPPED whole (never
   * cut; the message still loads, that round is just not echoed), never a
   * refusal of the CRITICAL entry.
   */
  reasoning: ReasoningRecordSchema.optional().catch(undefined),
  /**
   * On a USER message: image refs to send with it (docs/feat/attachments-core.md).
   * Refs, never bytes — the bytes live behind an `AttachmentSource` on the side
   * that may read them (a pod's refs read nothing on the laptop).
   */
  attachments: AttachmentsSchema.optional(),
});

export const ChatMessageSchema = z.object(chatMessageShape());
export type WireChatMessage = z.infer<typeof ChatMessageSchema>;

/**
 * A message the log stores as `media_message`/`media_replace`: the same shape,
 * with refs REQUIRED (a message without them belongs on `/message`)
 * — docs/feat/attachments-core.md, D2.
 */
export const MessageWithAttachmentsSchema = z.object({
  ...chatMessageShape(),
  attachments: AttachmentsSchema,
});
export type MessageWithAttachments = z.infer<typeof MessageWithAttachmentsSchema>;

/**
 * A message the log stores as a PLAIN `message`/`replace`: the same shape with
 * `attachments` explicitly ABSENT (review M2). Without this, the media rule held
 * only by convention: a pod is not trusted (AGENTS §7), so a
 * `{type:"message", message:{…, attachments:[ref]}}` it returned from
 * `session/log` would validate, be re-serialized and WRITTEN — and an older
 * build would then load that line and strip the refs, a half-load of data this
 * build "validated". A plain entry carrying refs is now a MALFORMED entry,
 * refused loudly (never written as-is); refs belong on
 * `media_message`/`media_replace`.
 *
 * `z.undefined()` (not `.optional()`) is what makes a PRESENT key a failure; it
 * exports as `{"not":{}}`, which the JSON-Schema exporter represents.
 */
export const MessageWithoutAttachmentsSchema = z.object({
  ...chatMessageShape(),
  attachments: z.undefined(),
});
export type MessageWithoutAttachments = z.infer<typeof MessageWithoutAttachmentsSchema>;

// --- initialize ---------------------------------------------------------

export const ClientCapabilitiesSchema = z.object({
  /** Client can render streamed `session/update` notifications. */
  streaming: z.boolean().default(true),
  /**
   * The `session/update` types this client understands (protocol 10). The
   * daemon emits a BLOCKING type (`BLOCKING_UPDATE_TYPES`) only to a client
   * that lists it. Absent = the v10 base set.
   */
  updates: z
    .array(
      z
        .string()
        .min(1)
        .max(64)
        .regex(/^[a-z][a-z0-9_]*$/),
    )
    .max(256)
    .optional(),
  /**
   * This client can put a session's `move_session` PROPOSAL to its owner: it has
   * a `/move` feed and a broker prompt to raise (docs/feat/session-hop.md D8/D9).
   * A daemon offers the tool only to a session whose creating client says so, so a
   * `run`/`attach` TUI — which has no `hop` prop — never reaches a model that
   * proposes a move nobody is asked about. Absent = no hop, the safe direction,
   * and an older daemon simply drops it.
   */
  hop: z.boolean().optional(),
  /**
   * This client holds a decision-guard client of its own (docs/feat/decision-guard.md
   * D7): only then may it set a worker session `guarded`. Absent = no guard.
   */
  guard: z.boolean().optional(),
  /**
   * This client can serve a pod session's `apps/publish` / `apps/unpublish`: it
   * has a publisher (its own key), `apps.enabled`, and a broker prompt to raise
   * (docs/feat/app-publish-in-pod.md O3/O4). A pod daemon offers `app_publish`
   * only to a session whose creating client says so. Absent = no tool, the safe
   * direction, and an older daemon simply drops it.
   */
  appsProxy: z.boolean().optional(),
  /**
   * This client's IANA time zone (docs/fix/prompt-current-date.md): the one the
   * daemon renders the model's `[Fri 2026-11-20 13:42 CET]` stamp in, so the
   * model reads the LAPTOP's clock, never a pod's UTC. A bounded free string,
   * never an enum: a zone the daemon cannot render is dropped by
   * `zoneOrDefault` (the daemon host's own zone), never an `InvalidParams` that
   * would hide the version check. Absent → the daemon host's zone.
   */
  timeZone: z.string().min(1).max(64).optional(),
});
export type ClientCapabilities = z.infer<typeof ClientCapabilitiesSchema>;

export const AgentCapabilitiesSchema = z.object({
  tools: z.boolean().default(true),
  permissions: z.boolean().default(true),
  /**
   * What this daemon does with images (docs/feat/attachments-prompt.md D1).
   * Absent = it takes none. `input` is a bounded FREE string, not an enum: an
   * enum would make an older client refuse a newer daemon's whole `initialize`
   * result (the `MessageNote` rule), while an unknown value just means "off"
   * client-side. Known values: `"upload"` (bytes go by `blob/open`, then
   * refs) and `"client"` (the client that serves the model holds the bytes;
   * refs only).
   */
  images: z
    .object({
      input: z.string().min(1).max(32),
      /** The daemon's own per-image cap; absent = the client's default (`MAX_IMAGE_BYTES`). */
      maxBytes: z.number().int().positive().optional(),
    })
    .optional(),
  /**
   * What this daemon does with attached documents (docs/feat/pdf-read.md D4).
   * Absent = it takes none (the client does not offer PDF attach). Free strings,
   * the `images` rule: `input` `"upload"` (bytes by `blob/open`, then a
   * `document{ref}`; this daemon extracts) or `"client"` (a pod: the client
   * extracts and sends `document{text}` — PDF bytes never enter it). FAIL-SOFT:
   * a value this build cannot read is dropped, never a refused `initialize`.
   */
  documents: z
    .object({
      input: z.string().min(1).max(32),
      /** Per-document byte cap for `"upload"`; absent = `MAX_IMAGE_BYTES`. */
      maxBytes: z.number().int().positive().optional(),
      kinds: z.array(z.string().min(1).max(32)).max(16),
    })
    .optional()
    .catch(undefined),
});
export type AgentCapabilities = z.infer<typeof AgentCapabilitiesSchema>;

/**
 * Who the client is: a program name and its version (the CLI sends
 * `{ name: "tentacle", version: APP_VERSION }`). Optional and informational —
 * a daemon only uses it to word a `VersionMismatch` (docs/feat/version-mismatch-notice.md).
 */
export const ClientInfoSchema = z.object({
  name: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
  version: z.string().regex(/^[0-9A-Za-z.+-]{1,64}$/),
  /**
   * A short device name for DISPLAY (docs/feat/session-auto-accept.md D7): this
   * laptop's hostname when its daemon shares auto-accept, or the phone's own
   * name. Sent ONLY to a daemon the client trusts (`sharedAutoAccept`) — never
   * to a pod, which would learn the laptop's hostname for nothing. The daemon
   * echoes it as an ask's `askedOn`; an `auto_accept` update's `by` comes from
   * the AUTHENTICATED principal instead (a device's registry name, a loopback
   * peer's computer name — docs/fix/auto-accept-news-device.md); display only,
   * never a decision, and untrusted text wherever it is shown.
   */
  host: z.string().min(1).max(64).optional(),
});
export type ClientInfo = z.infer<typeof ClientInfoSchema>;

/**
 * Every daemon must be able to read the `initialize` of every later client far
 * enough to reach the version check: a param this schema refuses ends in
 * `InvalidParams` and hides the real `VersionMismatch`. So fields here stay
 * additive and lenient — `clientInfo` that does not validate is dropped, never
 * an error.
 */
export const InitializeParamsSchema = z.object({
  protocolVersion: z.number().int(),
  clientCapabilities: ClientCapabilitiesSchema,
  clientInfo: ClientInfoSchema.optional().catch(undefined),
});
export type InitializeParams = z.infer<typeof InitializeParamsSchema>;

/**
 * The `data` of a `VersionMismatch` error from `initialize`: both sides'
 * protocol (and tentacle version, when known) and which side must update — a
 * fact from the protocol numbers, which only grow. Every daemon since this
 * field sends it; its absence means the daemon predates it. Its shape only
 * GROWS (additive fields, like `initialize`'s): a client keys on its presence,
 * and shows a report it cannot read as the daemon's own words.
 */
export const VersionMismatchDataSchema = z.object({
  client: z.object({ protocol: z.number().int(), tentacle: z.string().optional() }),
  daemon: z.object({
    protocol: z.number().int(),
    tentacle: z.string().optional(),
    /**
     * The oldest protocol this daemon serves (docs/feat/protocol-n-minus-1.md
     * D3): a newer client retries `initialize` at `protocol` when it is within
     * its own window, and a notice tells «this app is too old» from «the
     * computer is too old». Absent from a daemon that serves one number only.
     */
    min: z.number().int().optional(),
  }),
  update: z.enum(["client", "daemon"]),
});
export type VersionMismatchData = z.infer<typeof VersionMismatchDataSchema>;

// --- skills (the `/name` catalog) -----------------------------------------
// The skills the user can activate in a session, so a client can offer
// `/name` with autocomplete (docs/feat/skills-slash.md). Per SESSION and read
// again from disk on each ask (`session/skills`, docs/feat/skills-hot-reload.md).
// The daemon may be a pod (not trusted, AGENTS §7): the client's result
// validation pins names to the spec pattern and keeps control characters (a
// terminal escape) out of descriptions before anything reaches the UI.

/** A skill name as the agentskills.io spec defines it: lowercase alnum + single hyphens. */
export const SkillNameSchema = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
export type SkillName = z.infer<typeof SkillNameSchema>;

/** At most this many entries in a session's `/name` list (`session/skills` `slash`). */
export const MAX_SKILL_CATALOG = 200;
/** Max length of a catalog description (the spec's limit). */
export const MAX_SKILL_DESCRIPTION = 1024;

export const SkillSummarySchema = z.object({
  name: SkillNameSchema,
  /** One line: no control characters (C0, DEL, C1). */
  description: z
    .string()
    .min(1)
    .max(MAX_SKILL_DESCRIPTION)
    // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting them is the point
    .regex(/^[^\u0000-\u001f\u007f-\u009f]*$/),
});
export type SkillSummary = z.infer<typeof SkillSummarySchema>;

export const InitializeResultSchema = z.object({
  protocolVersion: z.number().int(),
  agentCapabilities: AgentCapabilitiesSchema,
  /**
   * Who answers: the daemon's own build, for `--resident-status`. Absent from an
   * older one.
   */
  agentInfo: z
    .object({
      version: z.string(),
      /**
       * The model THIS daemon runs, for display only — its own config's name
       * (`serve`: the daemon's model, never the client's). A bounded display
       * line, never an id, a URL or a key: those stay wherever the model is
       * (AGENTS §7). Absent: the daemon reports nothing (an older one, a pod,
       * whose model is the LAPTOP's over the reverse tunnel).
       */
      model: line(128).optional(),
      /**
       * The context window that model counts against: what its own context
       * line, warns and `/compact` use. Absent with `model`, and from an older
       * daemon — a client then keeps its own default.
       */
      contextWindow: z.number().int().positive().max(999_999_999).optional(),
    })
    .optional(),
});
export type InitializeResult = z.infer<typeof InitializeResultSchema>;

// --- session/prompt -----------------------------------------------------

/**
 * Client-chosen id of one turn: the idempotency key of `session/prompt` (a
 * retry with the same id never runs a second turn) and the tag of its
 * `turn_start`/`turn_end` updates.
 */
export const TurnIdSchema = z.string().min(1).max(128);
export type TurnId = z.infer<typeof TurnIdSchema>;

/**
 * The id prefix a daemon reserves for its OWN wake turns — the continuation turn
 * a `serve` daemon starts by itself when a background job or sub-agent exits
 * (docs/fix/autoaccept-wake-turns.md). No client may mint one: `session/prompt`
 * and `session/send_now` refuse a `turnId` carrying it (`InvalidParams`), so a
 * client cannot borrow another TUI's auto-accept by naming a wake turn.
 *
 * This is a protocol-22 reservation: an older daemon accepts it (a skew whose
 * cost is one `once` approval, which is why both ends must be updated together).
 */
export const WAKE_TURN_PREFIX = "wake-";

/** Whether `id` names a daemon-minted wake turn (see `WAKE_TURN_PREFIX`). */
export function isWakeTurnId(id: string): boolean {
  return id.startsWith(WAKE_TURN_PREFIX);
}

/**
 * The voice-turn profile (docs/feat/voice-conversation.md §4, C3): the edge
 * that SENT this turn is a person who is listening, not reading.
 *
 * `reasoning` is that edge's OWN "reasoning off for spoken replies" setting,
 * read at send time, so a phone and a TUI on the same session each send their
 * own. The daemon keeps no switch of its own and stores nothing: the profile
 * rides the request and is never written to the history or to disk.
 *
 * Present = a voice turn (it always gets the transient spoken-style line, see
 * `@tentacle/core`'s `VOICE_SPOKEN_LINE`); `reasoning` decides the model's
 * reasoning for the rounds before the turn's first tool call. Additive and
 * optional — an older daemon drops it (a normal turn), an older client never
 * sends it (AGENTS §7: forward-compatible, no `protocol.d` note).
 */
export const VoiceTurnSchema = z.object({ reasoning: z.enum(["off", "keep"]) });
export type VoiceTurn = z.infer<typeof VoiceTurnSchema>;

export const PromptParamsSchema = z.object({
  sessionId: SessionIdSchema,
  turnId: TurnIdSchema,
  content: z.array(PromptContentBlockSchema).min(1),
  /**
   * The user activates this skill (`/name`, from the session's `session/skills`):
   * the daemon loads it as a `skill` tool round right after the prompt,
   * before the model's first round. Structured on purpose — the daemon never
   * parses the text. One the daemon cannot activate → `InvalidParams`.
   */
  skill: SkillNameSchema.optional(),
  /** This turn came from voice mode (see `VoiceTurnSchema`). */
  voice: VoiceTurnSchema.optional(),
});
export type PromptParams = z.infer<typeof PromptParamsSchema>;

export const StopReasonSchema = z.enum([
  "end_turn",
  "max_tokens",
  "max_iterations",
  "max_token_budget",
  "cancelled",
  "error",
]);
export type StopReason = z.infer<typeof StopReasonSchema>;

/** Why a turn failed; redacted to "internal error" on a remote daemon (a provider message can carry secrets). */
export const TurnErrorSchema = z.object({
  code: z.number().int().optional(),
  message: z.string(),
});
export type TurnError = z.infer<typeof TurnErrorSchema>;

/** How a turn ended: streamed in `turn_end`, cached for a retried `session/prompt`. */
export const TurnEndSchema = z.object({
  stopReason: StopReasonSchema,
  /** Present on `stopReason: "error"`. */
  error: TurnErrorSchema.optional(),
  /**
   * Set by the daemon on the end of a `session/send_now` turn only: `true`
   * if it started (its texts reached the history), `false` if it was
   * cancelled before it started (it delivered nothing). Absent on other turns
   * and from an older daemon.
   */
  delivered: z.boolean().optional(),
});
// Not `.strict()`: it also rides `turn_end`, whose members stay open (see updates.ts).
export type TurnEnd = z.infer<typeof TurnEndSchema>;

/**
 * The ack: the turn was accepted (or, on a retry, already exists). `ended` is
 * present only when a retried `turnId` names a turn that already finished.
 */
export const PromptResultSchema = z.object({
  turnId: TurnIdSchema,
  ended: TurnEndSchema.optional(),
});
export type PromptResult = z.infer<typeof PromptResultSchema>;

// --- session/cancel (notification) -------------------------------------

export const CancelParamsSchema = z.object({
  sessionId: SessionIdSchema,
  /**
   * The turn the client means (a turn's or a waiting send-now's `turnId`):
   * any other turn is left running, so a late cancel never stops a turn
   * another device started meanwhile. Absent → whatever runs, a compaction
   * included. An older build drops it (strip schema) and cancels blindly.
   */
  turnId: TurnIdSchema.optional(),
});
export type CancelParams = z.infer<typeof CancelParamsSchema>;

// --- session/compact ----------------------------------------------------

export const CompactParamsSchema = z.object({
  sessionId: SessionIdSchema,
});
export type CompactParams = z.infer<typeof CompactParamsSchema>;

export const CompactResultSchema = z.object({
  /** Message count before and after compaction. */
  before: z.number().int().nonnegative(),
  after: z.number().int().nonnegative(),
  /**
   * Context size in tokens before and after (docs/feat/harness-notices.md S1);
   * `toExact` when the provider counted the after. Optional: an older daemon
   * omits them and the client shows `compacted` without figures.
   */
  fromTokens: z.number().int().nonnegative().optional(),
  toTokens: z.number().int().nonnegative().optional(),
  toExact: z.boolean().optional(),
});
export type CompactResult = z.infer<typeof CompactResultSchema>;

// --- session/clear ------------------------------------------------------

/**
 * Reset the conversation in place (docs/feat/clear-keeps-jobs.md). Idle only:
 * a running turn → `TurnInProgress`, a compaction → `CompactInProgress`,
 * nothing changed. Background jobs, sub-agents, their asks and exits stay.
 */
export const ClearParamsSchema = z.object({
  sessionId: SessionIdSchema,
});
export type ClearParams = z.infer<typeof ClearParamsSchema>;

export const ClearResultSchema = z.object({
  /** Message count before and after the reset. */
  before: z.number().int().nonnegative(),
  after: z.number().int().nonnegative(),
});
export type ClearResult = z.infer<typeof ClearResultSchema>;

// --- session/snapshot ---------------------------------------------------
// Read the session's current history back (the main thread persists it; the
// daemon/worker owns the live conversation but not the on-disk store).

//
// The snapshot is taken at a consistent CUT of the session's update stream:
// every update with `seq <= since.seq` is reflected in `messages`, and replay
// of `seq > since.seq` (same epoch) carries the rest — never doubled, never
// lost. Paged newest-first: the first page (no `cursor`) is the newest slice
// and carries the cut; `cursor` fetches the slice just before it.
// One overlap is by design: an assistant message lists its `toolCalls` before
// their `tool_call` updates are emitted, so a replayed `tool_call` may name a
// call already in `messages` — the same call: clients key tool calls by
// `toolCallId` (upsert), never append a duplicate.

/**
 * A position in a session's update stream (decision D1). `epoch` changes with
 * every incarnation of the session and every history replacement (compaction):
 * compare it for equality only. `seq` is comparable with update `seq`s of the
 * same epoch.
 */
export const HistoryCutSchema = z.object({
  epoch: z.string().min(1).max(128),
  seq: z.number().int().nonnegative(),
});
export type HistoryCut = z.infer<typeof HistoryCutSchema>;

// --- session titles -------------------------------------------------------
// The DAEMON owns a session's title (docs/feat/session-titles.md): `auto` is
// derived from the history (the first user message, cut — never empty);
// `model` was generated by the model after the first exchange; `user` was set
// by `session/rename` and is never overwritten by a generated one. A change of
// a model/user title is streamed as `session_title` (display class) to every
// attached client; a client that missed it reads the title in the snapshot's
// first page and in `session/list`. A client never derives a title itself.

/** Max length of a title on the wire (listed, snapshot, update). */
export const MAX_SESSION_TITLE = 256;

export const TitleSourceSchema = z.enum(["auto", "model", "user"]);
export type TitleSource = z.infer<typeof TitleSourceSchema>;

/** A session's title as the daemon holds it. One line, bounded, control-free (the daemon may be a pod). */
export const SessionTitleSchema = z.object({
  text: line(MAX_SESSION_TITLE),
  source: TitleSourceSchema,
});
export type SessionTitle = z.infer<typeof SessionTitleSchema>;

/** A chosen (non-`auto`) title: what `session/open` seeds a recreated session with. */
export const SeedTitleSchema = z.object({
  text: line(MAX_SESSION_TITLE),
  source: z.enum(["model", "user"]),
});
export type SeedTitle = z.infer<typeof SeedTitleSchema>;

export const SnapshotParamsSchema = z.object({
  sessionId: SessionIdSchema,
  /** Opaque: a previous page's `cursor` (an older slice). Absent → the newest page. */
  cursor: z.string().min(1).max(256).optional(),
  /** Max messages in this page. Absent → everything up to the cut, in one page. */
  limit: z.number().int().min(1).optional(),
});
export type SnapshotParams = z.infer<typeof SnapshotParamsSchema>;

/** The turn running at the cut (its `turn_start` is at or before `since`). */
export const SnapshotTurnSchema = z.object({
  turnId: TurnIdSchema,
  /**
   * How long the turn has been running, by the daemon's clock, when the
   * snapshot was taken — a duration, so no clock skew between the peers.
   * Absent when unknown (a turn resumed after a daemon restart). Display only
   * (docs/fix/detach-open-items.md slice B).
   */
  elapsedMs: z.number().int().min(0).optional(),
});
export type SnapshotTurn = z.infer<typeof SnapshotTurnSchema>;

// --- the session's queue (docs/feat/queued-broadcast.md) -----------------
// Every attached client sees the session's queued steers, whoever typed them,
// and sees each row leave. A row is `{id, text}`: `id` is the key its writer
// sent (`session/enqueue` `id`, or a `session/send_now` message `id`), so
// "mine" is an id my client sent — there is no device label. The state is
// always FULL (the `queued` update replaces any earlier one; the snapshot's
// first page carries it at the cut), so a client converges after any loss.
//
// A row leaves `entries` in the `queued` that follows its `steer` (delivered),
// the send-now `turn_start` whose prompt carries it (sent now), or its turn's
// `turn_end`: then it is in `returned` — back with its WRITER, never re-sent
// by itself — or, the row of a send-now cancelled before it started, restored
// by that send-now's own client (`delivered: false`), or the `queued` that
// follows a `session/unqueue` of it (taken back before the model read it). A
// row leaves `returned` in the `queued` that follows a `session/reclaim` or a
// `session/unqueue` of it, or a send-now that carries it in its prompt.
// Nothing else removes one: no expiry.

/**
 * One queued row: its writer's key and text. `attachments` / `media` are DISPLAY
 * refs (docs/feat/attachments-mid-turn.md D3) so another device shows
 * `[image: name]`; `text` is `""` for an image-only row.
 */
export const QueuedEntrySchema = z.object({
  id: z.string().min(1).max(128),
  text: z.string(),
  attachments: AttachmentsSchema.optional(),
  media: z.array(MessageMediaSchema).max(MAX_ATTACHMENTS_PER_MESSAGE).optional(),
});
export type QueuedEntry = z.infer<typeof QueuedEntrySchema>;

/**
 * Why a row went back to its writer (a daemon fact, for the notice):
 * `cancelled` — its turn was cancelled (an Esc, a send-now then cancelled);
 * `failed` — its turn ended early (an error, a limit, a hook stop);
 * `ended` — the session was closed or deleted.
 */
export const ReturnCauseSchema = z.enum(["cancelled", "failed", "ended"]);
export type ReturnCause = z.infer<typeof ReturnCauseSchema>;

/** A row back with its writer, until a `session/reclaim` of it. */
export const ReturnedEntrySchema = z.object({
  id: z.string().min(1).max(128),
  text: z.string(),
  attachments: AttachmentsSchema.optional(),
  media: z.array(MessageMediaSchema).max(MAX_ATTACHMENTS_PER_MESSAGE).optional(),
  cause: ReturnCauseSchema,
});
export type ReturnedEntry = z.infer<typeof ReturnedEntrySchema>;

/** The session's queue NOW: the rows waiting, in delivery order, and the rows back with their writer (oldest first). */
export const QueueStateSchema = z.object({
  entries: z.array(QueuedEntrySchema),
  returned: z.array(ReturnedEntrySchema),
});
export type QueueState = z.infer<typeof QueueStateSchema>;

// --- the session's background sub-agents (docs/feat/subagent-background-ui.md) ---
// The live list of the children the agent launched with `agent_task{background}`:
// one full-state update (`subagents`), never a delta, so a client converges from
// any loss. Not turn-scoped (a child outlives its turn, so does its row).
// Lenient by design, like `tool_progress`: a pod's daemon is not trusted (§7), so
// no member is bounded here — the client cuts the row count and the labels.

/**
 * The longest sub-agent NAME: the slug the model chose for a child with
 * `agent_task{name}` (docs/feat/subagent-slug-model.md).
 */
export const SUBAGENT_NAME_MAX = 20;

/**
 * Whether a string may BE a sub-agent's name — or a background shell job's
 * (docs/feat/job-rows-s3.md D1: one grammar for both) — one grammar for every
 * reader (the daemon's ledger, `agent_control`, the client, both UIs), so a
 * label can never mean two things in two places. Lowercase letters, digits and `-`,
 * starting with a letter, at most {@link SUBAGENT_NAME_MAX}; and never
 * id-shaped (`sa-3`, `bg-1`, `sc-2`), because a label that reads like an id
 * would let it impersonate another item's key. No coercion: an invalid name is
 * simply unused.
 */
export function isSubagentName(value: string): boolean {
  return /^[a-z][a-z0-9-]{0,19}$/.test(value) && !/^(?:sa|bg|sc)-\d+$/.test(value);
}

/** One running (or just-started) background sub-agent, as the daemon reports it. */
export const SubagentRowSchema = z.object({
  /** Its `sa-N` id: what `agent_control` takes and a note names. */
  id: z.string().min(1),
  /** The `agent_task` call that launched it. */
  callId: z.string(),
  agentType: z.string(),
  description: z.string(),
  /** A free string, like `tool_call_phase.phase`: a newer daemon's state is shown as is. */
  state: z.string(),
  toolUses: z.number().int().nonnegative(),
  /** The child's own tokens so far (never added to the parent's totals). */
  tokens: z.number().int().nonnegative(),
  startedAt: z.number().int().nonnegative(),
  /** Its recent tool labels, oldest first (the daemon keeps the last 8). */
  tail: z.array(z.string()),
  /**
   * The child's model — its `models` NAME only (never an id, a URL or a key:
   * AGENTS §7 `Model stays on the laptop`), and only when it differs from the
   * main agent's CURRENT model (docs/feat/subagent-panel.md, UI revision).
   * Absent = the same model as the main agent, which is the common case and so
   * costs nothing on the wire or in the panel. Display-only, so an older client
   * drops it (protocol v10 forward compat); the daemon recomputes it on every
   * `subagents` update, so a `/model` mid-session stays right.
   */
  model: ModelNameSchema.optional(),
  /**
   * How many of the USER's messages to this child have entered its context (the
   * cumulative count `AgentInbox.read("user")` keeps, the same one
   * `agent_control status` reports as unread from the other side). Compared with
   * a `subagent_message`'s `n`: `n <= userRead` means that message was read
   * (docs/fix/autoaccept-wake-turns.md, part B). Absent from an older daemon:
   * the drawer then keeps today's `read before its next step`. Display-only.
   */
  userRead: z.number().int().nonnegative().optional(),
  /**
   * The slug the model named this child (D6: the daemon's ledger is the
   * authority). Lenient, like its siblings — a pod's bad name must not cost the
   * whole `subagents` frame — so every reader validates it with
   * {@link isSubagentName} and treats a failure as absent. Display-only: the
   * `id` stays the key everywhere; a client that does not know this field drops
   * it and shows `sa-N`.
   */
  name: z.string().optional(),
});
export type SubagentRow = z.infer<typeof SubagentRowSchema>;

// --- the user writes to / stops one background child (docs/feat/subagent-panel.md) ---
// `session/subagent_message`: the user's own text into a RUNNING child's inbox
// (the same inbox the model's `agent_control{action:"message"}` uses). The daemon also
// queues a `[user → sa-N]` note for the parent agent, flushed at its next turn.
// `session/agent_kill`: the same decision the model's `agent_control{action:"kill"}` makes.
// Both are short and synchronous daemon-side (nothing awaits a turn), so they
// run concurrently with a `session/prompt` (AGENTS §7). Additive: an older
// daemon answers `MethodNotFound` and the client reports a typed refusal.

/**
 * A background child's id as the panel's methods take it (`sa-N`): bounded, and
 * its own NAMED export — the JSON-schema exporter refuses a reused anonymous
 * schema (two `$defs` would point at one unnamed hole).
 */
export const SubagentAgentIdSchema = z.string().min(1).max(64);

export const SubagentMessageParamsSchema = z.object({
  sessionId: SessionIdSchema,
  agentId: SubagentAgentIdSchema,
  /** The user's text, exactly as typed. One measure: the child's inbox cap (task 8's 8 000). */
  text: z.string().min(1).max(8000),
});
export type SubagentMessageParams = z.infer<typeof SubagentMessageParamsSchema>;

export const SubagentMessageResultSchema = z.object({
  /** `false` with a `reason` the child's inbox gave (not running, full, finishing). */
  ok: z.boolean(),
  /** Why nothing was sent: shown to the user as a notice, never thrown at a UI. */
  reason: z.string().optional(),
});
export type SubagentMessageResult = z.infer<typeof SubagentMessageResultSchema>;

export const AgentKillParamsSchema = z.object({
  sessionId: SessionIdSchema,
  agentId: SubagentAgentIdSchema,
});
export type AgentKillParams = z.infer<typeof AgentKillParamsSchema>;

export const AgentKillResultSchema = z.object({
  /** `true` iff it was running and is now being stopped. */
  killed: z.boolean(),
});
export type AgentKillResult = z.infer<typeof AgentKillResultSchema>;

// --- workflow runs (docs/feat/agent-workflows.md D5) ---
// The session's runs (the current one + the last few ended) as ONE full-state
// `workflows` update, never a delta, so a client converges from any loss; the
// snapshot's first page carries the same list. Not turn-scoped: a run lives
// between turns. Labels are `line()`-bounded; `reason`/`live` are bounded free
// text (a failed `run` step's reason carries its last output lines), which the
// client flattens for display. States are free words (a newer daemon's state is
// shown as is), never an enum.

/** How many finished executions a run row's `history` keeps (the LATEST ones). */
export const WORKFLOW_HISTORY_MAX = 64;

/**
 * One finished execution of a step, as the run row's `history` carries it
 * (docs/fix/workflows-ux.md D1): the run as it RAN, so a client draws the
 * loops/branches from evidence instead of guessing them from counters.
 */
export const WorkflowHistoryRowSchema = z.object({
  /** The step id this execution ran. */
  step: line(64),
  attempt: z.number().int().nonnegative(),
  round: z.number().int().nonnegative(),
  /** Its state when it ended: `ok` | `error` | `stopped` today; free word. */
  state: line(32),
  durationMs: z.number().int().nonnegative().optional(),
});
export type WorkflowHistoryRow = z.infer<typeof WorkflowHistoryRowSchema>;

/** One step of a run, as the daemon reports it. */
export const WorkflowStepRowSchema = z.object({
  id: line(64),
  /** `agent` | `run` | `approve` today; free word. */
  kind: line(16),
  /** The step's `models` NAME only, never an id or URL (AGENTS §7). */
  model: line(128).optional(),
  /** `local` | `docker:<name>[/<container>]`. */
  where: line(256),
  /** `pending` | `running` | `waiting` | `needs-approval` | `ok` | `error` | `stopped` today. */
  state: line(32),
  attempt: z.number().int().nonnegative(),
  round: z.number().int().nonnegative(),
  /** The goto edge's `max` when `round` is a goto round. */
  maxRound: z.number().int().positive().optional(),
  reason: z.string().max(2000).optional(),
  /** The running step's last action (a tool label, a output line). */
  live: z.string().max(200).optional(),
  durationMs: z.number().int().nonnegative().optional(),
  /**
   * The RESOLVED pass target (`passTarget` over the run's own frozen spec):
   * the step's `next`, else the one after it in the file. `null` = the run ends
   * after it. From the RUN's snapshot, never the file as it is now (P2).
   */
  next: line(64).nullable(),
  /**
   * Its `on_fail`, with the counter as it stands: `goto` = where a failure
   * jumps, `max` = how many times that edge may be taken, `taken` =
   * `state.counters[edgeKey(id, goto)]`. `null` = a failure stops the run.
   */
  onFail: z
    .object({
      goto: line(64),
      max: z.number().int().min(1).max(10),
      taken: z.number().int().nonnegative(),
    })
    .nullable(),
  /** Re-runs of the same step after a `fail` (`0..5`). */
  retry: z.number().int().min(0).max(5),
});
export type WorkflowStepRow = z.infer<typeof WorkflowStepRowSchema>;

/** One run, as the daemon reports it. */
export const WorkflowRowSchema = z.object({
  /** `wf-N`: what `session/workflow` takes and the log entries carry. */
  runId: line(32),
  name: line(64),
  version: z.number().int().nonnegative(),
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  /** `running` | `waiting` | `needs-approval` | `ok` | `error` | `stopped` today. */
  state: line(32),
  /** With `stopped`: `budget` | `timeout` | `cancelled` | `interrupted` | `changed` today. */
  stopReason: line(32).optional(),
  reason: z.string().max(2000).optional(),
  /** The run's token sum so far. */
  tokens: z.number().int().nonnegative(),
  /** `budget.tokens`, when the file sets one. */
  budget: z.number().int().positive().optional(),
  startedAt: z.number().int().nonnegative(),
  endedAt: z.number().int().nonnegative().optional(),
  /**
   * Every FINISHED execution of this run, in order — the LATEST
   * `WORKFLOW_HISTORY_MAX` of them (docs/fix/workflows-ux.md D1). The current
   * step is not in it: its state is on the step row. In memory only; nothing
   * persisted changes.
   */
  history: z.array(WorkflowHistoryRowSchema).max(WORKFLOW_HISTORY_MAX),
  /** How many earlier executions the cap dropped, so a client can say so. */
  historyDropped: z.number().int().nonnegative(),
  steps: z.array(WorkflowStepRowSchema).max(64),
});
export type WorkflowRow = z.infer<typeof WorkflowRowSchema>;

// --- session/workflow: the USER starts / stops / resumes a run (D3) ---
// Start paths that begin work carry a client-minted `turnId` like
// `session/prompt` (the run's asks are attributed to it, A2). Additive: an
// older daemon answers `MethodNotFound` ("update tentacle").

/** A workflow's name as `.tentacle/workflows/<name>.yaml` names it. */
export const WorkflowNameSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
/** A run id (`wf-N`), as the methods take it. Its own named export (JSON-schema `$defs`). */
export const WorkflowRunRefSchema = z
  .string()
  .max(32)
  .regex(/^wf-[1-9][0-9]*$/);

export const WORKFLOW_INPUT_NAME_MAX_CHARS = 64;
/** One input value; the log's emitter also caps the whole list at this much JSON. */
export const WORKFLOW_INPUTS_MAX_CHARS = 4 * 1024;

/**
 * One input of a run, `{name, value}` (strings only in v1). A list, not a
 * record: the JSON-schema export does not represent `z.record`. Names are
 * unique (the daemon refuses a duplicate against the file's `inputs`).
 */
export const WorkflowInputValueSchema = z.object({
  name: z.string().min(1).max(WORKFLOW_INPUT_NAME_MAX_CHARS),
  value: z.string().max(WORKFLOW_INPUTS_MAX_CHARS),
});
export type WorkflowInputValue = z.infer<typeof WorkflowInputValueSchema>;

export const WorkflowParamsSchema = z.discriminatedUnion("action", [
  z.object({
    sessionId: SessionIdSchema,
    action: z.literal("start"),
    name: WorkflowNameSchema,
    /** The daemon validates them against the file's `inputs`. */
    inputs: z.array(WorkflowInputValueSchema).max(64).optional(),
    /**
     * The content hash the caller SAW (the catalogue's row, D6): present and
     * different from the file's hash now → refused `changed`, nothing asked,
     * nothing run. Absent → the file is read afresh (the TUI's `/workflow run`,
     * the model's tool).
     */
    hash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    turnId: TurnIdSchema,
  }),
  z.object({
    sessionId: SessionIdSchema,
    action: z.literal("stop"),
    runId: WorkflowRunRefSchema,
  }),
  z.object({
    sessionId: SessionIdSchema,
    action: z.literal("resume"),
    runId: WorkflowRunRefSchema,
    turnId: TurnIdSchema,
  }),
  z.object({
    sessionId: SessionIdSchema,
    action: z.literal("rerun_step"),
    runId: WorkflowRunRefSchema,
    stepId: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
    turnId: TurnIdSchema,
  }),
]);
export type WorkflowParams = z.infer<typeof WorkflowParamsSchema>;

/**
 * Why a `session/workflow` did nothing, as ONE word a UI branches on
 * (docs/feat/workflows-ui.md D6): `changed` (the file moved since it was
 * listed), `running` (a run is in flight — `runId` names it), `invalid` (the
 * file does not validate), `inputs` (unknown / missing input), `unavailable`
 * (this session cannot run workflows). A BOUNDED FREE WORD, never an enum: a
 * newer daemon's word is carried to the UI as is, and the `reason` stays the
 * text a human reads.
 */
export const WorkflowRefusalSchema = z
  .string()
  .min(1)
  .max(32)
  .regex(/^[a-z][a-z0-9_-]*$/);

export const WorkflowResultSchema = z.object({
  /** `false` with a `reason` (one run already running, hash changed, not allowed here, …). */
  ok: z.boolean(),
  /** The run started or acted on (also the run in flight, on a `running` refusal). */
  runId: z.string().max(32).optional(),
  /** Why nothing happened: shown to the user as a notice, never thrown at a UI. */
  reason: z.string().max(2000).optional(),
  /** The machine-readable half of the refusal (`changed`, `running`, …). */
  refusal: WorkflowRefusalSchema.optional(),
});
export type WorkflowResult = z.infer<typeof WorkflowResultSchema>;

// --- workflow/list: every live session's runs (serve only; the phone's "Elenco") ---

export const WorkflowListParamsSchema = z.object({});
export type WorkflowListParams = z.infer<typeof WorkflowListParamsSchema>;

export const WorkflowListRowSchema = z.object({
  sessionId: SessionIdSchema,
  /** The session's title text, when it has one. */
  title: z.string().max(MAX_SESSION_TITLE).optional(),
  runId: line(32),
  name: line(64),
  state: line(32),
  /** The step running / waiting now (absent once ended). */
  step: line(64).optional(),
  done: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  /** A step waits for the user (an approve step or an open ask): the hub's signal. */
  needsUser: z.boolean(),
  startedAt: z.number().int().nonnegative(),
  endedAt: z.number().int().nonnegative().optional(),
});
export type WorkflowListRow = z.infer<typeof WorkflowListRowSchema>;

export const WorkflowListResultSchema = z.object({
  runs: z.array(WorkflowListRowSchema),
});
export type WorkflowListResult = z.infer<typeof WorkflowListResultSchema>;

// --- session/workflow_catalogue: what this project's workflows ARE (D6) ---
// The phone's "start a workflow" reads it; `/workflow` and the TUI name the
// folder from it. Session-scoped, because the rows are validated against THAT
// session's `models`/agent types and the run starts in that session. Model-free
// and deterministic: no LLM, no ask, no write, one directory walk. Additive: an
// older daemon answers `MethodNotFound` ("update tentacle").

/** A step of a definition, uncapped per row (the phone shows every `run` command BEFORE the approval). */
export const WorkflowDefStepSchema = z.object({
  id: line(64),
  /** `agent` | `run` | `approve` today; free word. */
  kind: line(16),
  /** The step's `models` NAME only, never an id or URL (AGENTS §7). */
  model: line(128).optional(),
  /** `local` | `docker:<name>`. */
  where: line(256),
  /** A `run` step's command verbatim — the text an approval would show. */
  command: z.string().max(4096).optional(),
});
export type WorkflowDefStep = z.infer<typeof WorkflowDefStepSchema>;

/** One declared input of a definition. */
export const WorkflowDefInputSchema = z.object({
  name: z.string().min(1).max(WORKFLOW_INPUT_NAME_MAX_CHARS),
  required: z.boolean(),
  default: z.string().max(WORKFLOW_INPUTS_MAX_CHARS).optional(),
});
export type WorkflowDefInput = z.infer<typeof WorkflowDefInputSchema>;

/**
 * One workflow FILE of the project. `ok: false` carries `errors` (each naming
 * its YAML path) and nothing else beyond `name`/`path`: it cannot be started,
 * and the UI shows the errors verbatim instead of a form.
 */
export const WorkflowDefRowSchema = z.object({
  /** The file stem — a workflow name. */
  name: line(64),
  /** Project-relative: `.tentacle/workflows/<name>.yaml`. */
  path: line(512),
  ok: z.boolean(),
  version: z.number().int().nonnegative().optional(),
  description: z.string().max(500).optional(),
  /** The content hash `start{hash}` pins (sha-256 hex). */
  hash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  /** Whether THAT hash is approved in this project's store (display only; the daemon decides). */
  approved: z.boolean().optional(),
  inputs: z.array(WorkflowDefInputSchema).max(64).optional(),
  steps: z.array(WorkflowDefStepSchema).max(64).optional(),
  errors: z.array(z.string().max(300)).max(20).optional(),
});
export type WorkflowDefRow = z.infer<typeof WorkflowDefRowSchema>;

/**
 * The catalogue of one project. `dir` is the ABSOLUTE folder read — a user in
 * the wrong folder sees where tentacle looks. Nothing looks ABOVE that folder
 * (docs/fix/workflows-ux.md S8c, owner Q2): the project's workflows are the
 * ones under its own root.
 */
export const WorkflowCatalogueResultSchema = z.object({
  workflows: z.array(WorkflowDefRowSchema).max(64),
  /** More than 64 YAML files in the folder: what is shown is not all of it. */
  truncated: z.literal(true).optional(),
  /** This session cannot run workflows at all (a pod's daemon) — NOT "the folder is empty". */
  unavailable: line(200).optional(),
  /** git ignores the folder: the "not versioned" notice (tentacle never edits a `.gitignore`). */
  gitIgnored: z.boolean().optional(),
  /** The absolute folder the catalogue read. */
  dir: z.string().min(1).max(1024),
});
export type WorkflowCatalogueResult = z.infer<typeof WorkflowCatalogueResultSchema>;

export const WorkflowCatalogueParamsSchema = z.object({
  /**
   * A session this connection opened. Absent → the catalogue a session the
   * daemon creates NOW would read (a client opens its session lazily, at the
   * first prompt: the `/workflow` panel is asked before it exists, exactly like
   * `session/skills`/`session/tools`, docs/fix/workflows-ux.md S8b).
   */
  sessionId: SessionIdSchema.optional(),
});
export type WorkflowCatalogueParams = z.infer<typeof WorkflowCatalogueParamsSchema>;

// --- session/workflow_source + session/workflow_save: the workflow EDITOR ---
// (docs/feat/workflow-editor.md D3). Two ADDITIVE methods: an older daemon
// answers `MethodNotFound` (the client maps it to `unsupported`, so the phone
// hides Edit/New), so neither moves PROTOCOL_VERSION.
//
// The phone cannot parse YAML (`validateWorkflow` needs `Bun.YAML`,
// `workflow-spec.ts`), so a `draft` crosses the wire as JSON TEXT, not as a
// `z.record`: the JSON-schema export represents neither a `z.record` nor a
// `.refine` (the `WorkflowInputValueSchema` and `attachment.ts` precedents), and
// a `.refine`-only bound would be invisible to every other client. Text keeps
// the 512 KiB cap part of the contract, and the daemon parses it into the same
// mapping the strict validator reads — so an unknown draft field is an ERROR
// there, never a silent drop from a file the user saves.

/** The draft's JSON, serialized: the same mapping `Bun.YAML.parse` would give. */
export const WORKFLOW_DRAFT_MAX_CHARS = 512 * 1024;
/** One prompt file's bytes (the loader's own per-file cap, `WORKFLOW_FILE_MAX_BYTES`). */
export const WORKFLOW_PROMPT_FILE_MAX_CHARS = 64 * 1024;
export const WORKFLOW_PROMPTS_MAX = 32;
/** The file's raw YAML: the loader never reads more than this. */
export const WORKFLOW_SOURCE_TEXT_MAX_CHARS = 256 * 1024;
/** ONE written file's patch (a review screen renders it; it is never the truth). */
export const WORKFLOW_PATCH_MAX_CHARS = 64 * 1024;
/** The YAML plus every prompt file a save can write (the loader's file cap is 200). */
export const WORKFLOW_WRITE_FILES_MAX = 1 + WORKFLOW_PROMPTS_MAX;

/** A prompt file of a draft, by the path a step's `prompt:` names. A LIST, not a
 * record, for the `WorkflowInputValueSchema` reason. */
export const WorkflowPromptTextSchema = z.object({
  path: line(300),
  text: z.string().max(WORKFLOW_PROMPT_FILE_MAX_CHARS),
});
export type WorkflowPromptText = z.infer<typeof WorkflowPromptTextSchema>;

/**
 * What an editor opens: the file's bytes, its draft, its prompts, and the
 * session's picker vocabulary. `draft` is present iff the mapping could be read
 * as one (`asDraft`), `hash` iff the file validated, `errors` iff it did not —
 * so a client never has to guess which state it is in. `context` carries model
 * NAMES only, never an id or a URL (AGENTS §7), and it is what makes the phone's
 * local problem list word-for-word the daemon's.
 */
export const WorkflowSourceParamsSchema = z.object({
  sessionId: SessionIdSchema,
  name: WorkflowNameSchema,
});
export type WorkflowSourceParams = z.infer<typeof WorkflowSourceParamsSchema>;

export const WorkflowSourceResultSchema = z.object({
  ok: z.boolean(),
  /** Project-relative, `.tentacle/workflows/<name>.yaml`; absent when there is no file
   * to name at all (a session with no workflow driver). */
  path: line(512).optional(),
  /** The file's raw YAML, uncut: it is what a Review patch is computed against. */
  text: z.string().max(WORKFLOW_SOURCE_TEXT_MAX_CHARS).optional(),
  /** The draft as JSON text (see above), present iff the mapping is structurally a workflow. */
  draft: z.string().max(WORKFLOW_DRAFT_MAX_CHARS).optional(),
  /** Only the prompt files the draft's steps reference. */
  prompts: z.array(WorkflowPromptTextSchema).max(WORKFLOW_PROMPTS_MAX).optional(),
  /** The content hash `start{hash}` pins (sha-256 hex); present iff the file validated. */
  hash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  version: z.number().int().nonnegative().optional(),
  /** Whether the file already holds the emitter's bytes: false = a save rewrites its
   * layout or comments, and Review says so (owner answer 3). */
  canonical: z.boolean().optional(),
  /** The validator's sentences, each naming its YAML path (the bar shows the first). */
  errors: z.array(z.string().max(300)).max(20).optional(),
  /** Why the file cannot be edited at all (a non-mapping, a wrong-typed field). */
  unreadable: line(300).optional(),
  /** The phone's pickers: NAME-level vocabulary, never an id or a URL (§7).
   * Either list may be absent (a session with no models configured) — a missing
   * list means "no choice", never "anything goes". */
  context: z
    .object({
      models: z.array(line(128)).max(64).optional(),
      agentTypes: z.array(line(128)).max(64).optional(),
    })
    .optional(),
  /** This session cannot edit workflows at all (a pod's daemon) — NOT "the file is missing". */
  unavailable: line(200).optional(),
});
export type WorkflowSourceResult = z.infer<typeof WorkflowSourceResultSchema>;

/** A `session/workflow_save`: `dryRun: true` IS the Review screen (it returns
 * everything and writes nothing); `false` re-does every check and writes. */
export const WorkflowSaveParamsSchema = z.object({
  sessionId: SessionIdSchema,
  name: WorkflowNameSchema,
  /** `create` refuses an existing file; `replace` requires `baseHash` to still be the file's. */
  mode: z.enum(["create", "replace"]),
  /** The draft as JSON text; the daemon parses it and the STRICT validator judges it. */
  draft: z.string().max(WORKFLOW_DRAFT_MAX_CHARS),
  /** The prompt files the draft carries. Every one must be referenced by a step. */
  prompts: z.array(WorkflowPromptTextSchema).max(WORKFLOW_PROMPTS_MAX),
  /** The hash the caller loaded: a different one on disk refuses `changed`, nothing written. */
  baseHash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  /** Required, never defaulted: a client that forgot it must not write what it meant to preview. */
  dryRun: z.boolean(),
});
export type WorkflowSaveParams = z.infer<typeof WorkflowSaveParamsSchema>;

/** One file a save writes (or would), as Review lists it. */
export const WorkflowWriteFileSchema = z.object({
  /** Project-relative: `.tentacle/workflows/<name>.yaml` or a prompt beside it. */
  path: line(512),
  /** `unchanged` = identical bytes on disk already (legal, and not a conflict). */
  status: z.enum(["new", "changed", "unchanged"]),
  added: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
  /** The unified diff of this file; absent on `unchanged`. */
  patch: z.string().max(WORKFLOW_PATCH_MAX_CHARS).optional(),
});
export type WorkflowWriteFile = z.infer<typeof WorkflowWriteFileSchema>;

export const WorkflowSaveResultSchema = z.object({
  ok: z.boolean(),
  /** `changed` | `exists` | `invalid` | `unavailable`: a bounded free word (the refusal
   * schema above), never an enum. */
  refusal: WorkflowRefusalSchema.optional(),
  /** The human sentence: shown verbatim, never thrown at a UI. */
  reason: z.string().max(2000).optional(),
  errors: z.array(z.string().max(300)).max(20).optional(),
  /** The hash of the bytes a write produces — the hash the next start asks about. */
  hash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  version: z.number().int().nonnegative().optional(),
  path: line(512).optional(),
  files: z.array(WorkflowWriteFileSchema).max(WORKFLOW_WRITE_FILES_MAX).optional(),
  /** Whether THAT hash is approved already (display only; the save never approves). */
  approved: z.boolean().optional(),
  /** Other workflows whose hash these prompt files also change: their next start asks. */
  alsoChanges: z.array(WorkflowNameSchema).max(64).optional(),
  /** A run of this workflow is in flight: it keeps its own snapshot and version. */
  running: WorkflowRunRefSchema.optional(),
  /** Schedules pinned to the OLD hash: they skip `changed` at fire time until re-created.
   * `sc-N`, as `ScheduleIdSchema` reads it (declared later in this file, so a
   * reference here would be a temporal-dead-zone error at module load). */
  schedules: z.array(line(64)).max(64).optional(),
});
export type WorkflowSaveResult = z.infer<typeof WorkflowSaveResultSchema>;

// --- session/workflow_approve + session/workflow_delete ---
// (docs/feat/mobile-workflows-landing.md D1). Two ADDITIVE methods, like the
// editor's: an older daemon answers `MethodNotFound` (the client maps it to
// `unsupported`), so neither moves PROTOCOL_VERSION.

/**
 * Ask for the hash approval of one workflow file, with no run. It grants nothing
 * by itself: the daemon RAISES the `workflow_approve` ask through the session's
 * one broker and answers at once — the person's allow on that ask is the
 * approval, and the catalogue re-read is the truth.
 */
export const WorkflowApproveParamsSchema = z.object({
  sessionId: SessionIdSchema,
  name: WorkflowNameSchema,
  /** The hash the person SAW (the catalogue's row): a file edited since is `changed`. */
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  turnId: TurnIdSchema,
});
export type WorkflowApproveParams = z.infer<typeof WorkflowApproveParamsSchema>;

export const WorkflowApproveResultSchema = z.object({
  ok: z.boolean(),
  /** That hash is approved already: nothing was asked. */
  approved: z.boolean().optional(),
  /** An approval ask for that hash is open (this call's, or an earlier one's). */
  asked: z.literal(true).optional(),
  /** `changed` | `running` | `invalid` | `gone` | `unavailable`: the free word above. */
  refusal: WorkflowRefusalSchema.optional(),
  /** The human sentence: shown verbatim, never thrown at a UI. */
  reason: z.string().max(2000).optional(),
  /** `running`: the run whose own approval ask is the one to answer. */
  runId: WorkflowRunRefSchema.optional(),
});
export type WorkflowApproveResult = z.infer<typeof WorkflowApproveResultSchema>;

/** Delete ONE workflow file (its prompt files stay). */
export const WorkflowDeleteParamsSchema = z.object({
  sessionId: SessionIdSchema,
  name: WorkflowNameSchema,
  /**
   * Present (a valid row): the file must still validate to exactly this hash.
   * Absent (a broken row has none): the file must still NOT validate. Either
   * way a file the person did not see is refused `changed`.
   */
  hash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});
export type WorkflowDeleteParams = z.infer<typeof WorkflowDeleteParamsSchema>;

export const WorkflowDeleteResultSchema = z.object({
  ok: z.boolean(),
  /** `changed` | `gone` | `running` | `invalid` | `unavailable`: the free word above. */
  refusal: WorkflowRefusalSchema.optional(),
  reason: z.string().max(2000).optional(),
  /** `running`: the run in flight of this workflow. */
  runId: WorkflowRunRefSchema.optional(),
  /** The removed file, project-relative. */
  path: line(512).optional(),
  /** Schedules that still start it: they fire `invalid` from now on (`sc-N`). */
  schedules: z.array(line(64)).max(64).optional(),
});
export type WorkflowDeleteResult = z.infer<typeof WorkflowDeleteResultSchema>;

// --- the session's background shell jobs (docs/feat/shell-jobs-panel.md) ---
// The live list of the `shell{run_in_background}` jobs a session started: one
// full-state update (`jobs`), sent only on a start or an exit (never a stream).
// The elapsed time is the client's, from `startedAt`. Lenient by design: a pod's
// command text is untrusted (§7), so nothing is bounded here — the client cuts.
// The id is the wire handle (`bg-N`), which is what every state key and both
// methods use; the panel paints it unchanged (owner Q5 (b): no `sh-N` alias).

/** One running background shell job, as the daemon reports it. */
export const JobRowSchema = z.object({
  /** Its `bg-N` handle: what `job_kill` takes and the transcript's exit names. */
  id: z.string().min(1),
  /** The command, on one line, cut by the daemon — a label, not the truth. */
  command: z.string(),
  /**
   * The daemon's `Date.now()` at `start` (the POD's clock in `run`/`attach`),
   * so an elapsed time computed against the laptop's clock may skew — the same
   * accepted behaviour as `SubagentRow.startedAt`.
   */
  startedAt: z.number().int().nonnegative(),
  /** A free string, like `SubagentRow.state`: a newer daemon's state is shown as is. */
  status: z.string(),
  /**
   * The `description` the model gave the launching call — the job's INTENT, i.e.
   * the label a UI shows instead of the `bg-N` handle (docs/feat/job-rows-s1.md).
   * Unbounded, like `command`: the client cuts. Absent when the launcher gave none.
   */
  description: z.string().optional(),
  /**
   * The launching call's id: what joins this row to the transcript row the model
   * saw. Absent outside the agent loop (`ToolContext.toolCallId`), and a
   * daemon-supplied label like `command` — it authorises nothing.
   */
  callId: z.string().optional(),
  /**
   * The slug the model named this job (`shell{run_in_background, name}`,
   * docs/feat/job-rows-s3.md D3: the daemon's registry is the authority) — the
   * label a UI shows in place of the `bg-N` handle. Lenient, like
   * `SubagentRow.name`: every reader validates it with {@link isSubagentName} and
   * treats a failure as absent. Display-only: `id` stays the key everywhere.
   */
  name: z.string().optional(),
});
export type JobRow = z.infer<typeof JobRowSchema>;

/**
 * A background job's id as the panel's methods take it (`bg-N`): bounded, and
 * its own NAMED export for the same reason as `SubagentAgentIdSchema`.
 */
export const JobIdSchema = z.string().min(1).max(64);

/**
 * `session/job_output`: the last lines of a job's output, read WITHOUT moving
 * the model's `shell_output` cursor. Read-only and synchronous daemon-side, so
 * it never awaits a turn (§7 "Don't serialize the RPC peer"). Additive: an
 * older daemon answers `MethodNotFound`, which the client shows as a notice.
 */
export const JobOutputParamsSchema = z.object({
  sessionId: SessionIdSchema,
  jobId: JobIdSchema,
  /** How many lines per stream (capacity, not trust: the daemon bounds sizes). */
  lines: z.number().int().min(1).max(200).optional(),
  /** Window size in characters (capacity, not trust: the CLIENT is the gate). */
  maxChars: z.number().int().min(1).max(16384).optional(),
});
export type JobOutputParams = z.infer<typeof JobOutputParamsSchema>;

export const JobOutputResultSchema = z.object({
  /** `false` with a `reason` when the session's registry cannot tail it. */
  found: z.boolean(),
  jobId: z.string(),
  status: z.string().optional(),
  /**
   * The exit code once finished; ABSENT while running and when a signal killed
   * it (there is no code to report). Never `null`: the wire omits a field it has
   * nothing to say about (`json-schema.test.ts`'s null-sites guard), and `status`
   * already says `killed`.
   */
  exitCode: z.number().int().optional(),
  startedAt: z.number().int().nonnegative().optional(),
  command: z.string().optional(),
  /**
   * The job's output, ONE array in ARRIVAL order (owner A, fix round 1): stdout
   * and stderr interleaved exactly as the process wrote them — the same stream
   * the model's `shell_output` reads, and one `lines` budget over the whole of
   * it, so a stderr-heavy job can never push its stdout out of the window. Lines
   * oldest first, raw — the client sanitises (§7).
   *
   * Known limit: a program that BLOCK-buffers its stdout on a pipe flushes it in
   * bursts, so its lines can still land after stderr written earlier (a terminal
   * shows them sooner — a tty is line-buffered). That is the program's buffering,
   * not a merge the daemon could undo.
   */
  output: z.array(z.string()).optional(),
  /** True: output older than the retained buffer (or a cut line) was dropped. */
  truncated: z.boolean().optional(),
  /** Why nothing could be read: shown to the user as a notice, never thrown. */
  reason: z.string().optional(),
});
export type JobOutputResult = z.infer<typeof JobOutputResultSchema>;

export const JobKillParamsSchema = z.object({
  sessionId: SessionIdSchema,
  jobId: JobIdSchema,
});
export type JobKillParams = z.infer<typeof JobKillParamsSchema>;

export const JobKillResultSchema = z.object({
  /** `true` iff it existed and was running. */
  killed: z.boolean(),
});
export type JobKillResult = z.infer<typeof JobKillResultSchema>;

// --- the session's scheduled wakes (docs/feat/cron-tool.md D5, S2) --------
// The live table of the agent's own wake-ups: one full-state update
// (`schedules`), sent only on a change (create, delete, fire, expiry, failure
// stop), plus the first page's list. Lenient like `JobRow`: `spec` and `prompt`
// are LABELS (the fired prompt's real text rides the conversation), so `kind`
// and every string stay free/bounded-but-untrusted — the client sanitises
// (§7: a pod's daemon is not trusted; a `serve` daemon writes these itself).

/** How long a row's `spec`/`prompt` label may be on the wire (the client cuts for its own surface). */
export const SCHEDULE_LABEL_MAX = 200;

/** One scheduled wake, as the daemon reports it. */
export const ScheduleRowSchema = z.object({
  /** Its `sc-N` handle: what `session/schedule_delete` takes and the fired prompt names. */
  id: z.string().min(1),
  /**
   * A free string (`every`, `at`, or a newer build's new kind): a client that
   * does not know it paints `spec` and loses one word, not the whole list.
   */
  kind: z.string(),
  /**
   * The request as the model gave it (`every 10m`, `at 17:00`), a one-line
   * label. NOT `line()`: a control character here must cost the CLIENT's
   * sanitising, never the whole frame — a known update type failing its member
   * is an ERROR the client reports (`mapping.ts` `classifyUpdate`), so one odd
   * label would kill the list. Lenient like `JobRow.command`; the client is the
   * gate (AGENTS §7). The daemon still cuts both to `SCHEDULE_LABEL_MAX`.
   */
  spec: z.string(),
  /** What the fired turn is told, cut by the daemon: a label, never the truth (lenient, as `spec`). */
  prompt: z.string(),
  /** The next fire, in the DAEMON host's clock (a pod/user host skew is accepted, like `JobRow.startedAt`). */
  nextAt: z.number().int().nonnegative(),
  /** Absent for a one-shot (`at`): a recurring wake expires (`D3`), an `at` does not outlive its fire. */
  expiresAt: z.number().int().nonnegative().optional(),
  /** Fired turns so far: the ordinal the fired prompt quotes (`fire 5`). */
  fires: z.number().int().nonnegative(),
  createdAt: z.number().int().nonnegative(),
  /**
   * Present iff the job starts a WORKFLOW instead of a turn (agent-workflows
   * slice 10). Lenient labels like the rest of the row: `inputs` as `k=v`
   * strings, `hash` shortened. An older client drops it and paints `prompt`
   * (the daemon fills it with `workflow <name> k=v…`).
   */
  workflow: z
    .object({
      name: z.string(),
      inputs: z.array(z.string()),
      hash: z.string(),
    })
    .optional(),
  /**
   * The last fire of a workflow job: when, and its outcome word (`started`,
   * `skipped`, `missed`, `changed`, `unapproved`, `invalid`, `unavailable`, or a
   * newer build's — a free string).
   */
  last: z
    .object({
      at: z.number().int().nonnegative(),
      outcome: z.string(),
      reason: z.string().optional(),
      runId: z.string().optional(),
    })
    .optional(),
});
export type ScheduleRow = z.infer<typeof ScheduleRowSchema>;

/** A schedule's id as the methods take it (`sc-N`): bounded, its own named export. */
export const ScheduleIdSchema = z.string().min(1).max(64);

/**
 * `session/schedule_delete`: drop one scheduled wake by hand (the user's own
 * handle, like `session/job_kill`). Read-only state, so the daemon answers it
 * synchronously and never awaits a turn (§7 "Don't serialize the RPC peer").
 * Additive: an older daemon answers `MethodNotFound`, shown as a notice.
 */
export const ScheduleDeleteParamsSchema = z.object({
  sessionId: SessionIdSchema,
  scheduleId: ScheduleIdSchema,
});
export type ScheduleDeleteParams = z.infer<typeof ScheduleDeleteParamsSchema>;

export const ScheduleDeleteResultSchema = z.object({
  /** `true` iff it existed and was removed (idempotent: an unknown id is `false`). */
  deleted: z.boolean(),
  /**
   * Why nothing was deleted, when the daemon has something to say (an unknown
   * id, a session with no table): shown as a notice, never thrown. A client that
   * refused locally (its daemon is not trusted to schedule) says its own.
   */
  reason: z.string().optional(),
});
export type ScheduleDeleteResult = z.infer<typeof ScheduleDeleteResultSchema>;

/**
 * `session/schedule_create` (agent-workflows slice 10): the USER schedules a
 * workflow to start by itself — `every 2h` / `daily 03:00` / `at …`, exactly
 * one. Workflow targets only in v1. `turnId` is client-minted (a `wake-` id is
 * refused, as on `session/workflow`); the daemon answers up to the create and
 * RAISES the hash approval when needed, never awaiting it (§7 don't serialize
 * the peer). Additive: an older daemon answers `MethodNotFound`.
 */
export const ScheduleCreateParamsSchema = z.object({
  sessionId: SessionIdSchema,
  turnId: TurnIdSchema,
  workflow: z.object({
    name: WorkflowNameSchema,
    inputs: z.array(WorkflowInputValueSchema).max(64).optional(),
  }),
  every: z.string().min(1).max(32).optional(),
  at: z.string().min(1).max(64).optional(),
  daily: z.string().min(1).max(16).optional(),
});
export type ScheduleCreateParams = z.infer<typeof ScheduleCreateParamsSchema>;

export const ScheduleCreateResultSchema = z.object({
  ok: z.boolean(),
  /** The new job's `sc-N`. */
  scheduleId: z.string().max(64).optional(),
  /** Why nothing was created (or a note, e.g. "approval asked"): a notice, never thrown. */
  reason: z.string().max(2000).optional(),
});
export type ScheduleCreateResult = z.infer<typeof ScheduleCreateResultSchema>;

/**
 * One app this session published (docs/feat/session-apps-publish.md): a public web
 * page of a presented artifact. Display only, lenient like `ScheduleRowSchema`
 * (one odd label must not kill the list); the client is the gate (AGENTS §7).
 */
export const AppRowSchema = z.object({
  /** The host's app id: what `session/app_unpublish` takes. */
  app: z.string().min(1),
  url: z.string(),
  artifactId: z.string(),
  version: z.number().int().positive(),
  title: z.string(),
  /**
   * A free string (`up`, `renewing`, `down`, `removed`, or a newer daemon's):
   * a client that does not know it shows `unknown`, never `up`.
   */
  state: z.string(),
  /** Why it is not up (the host operator's statement of reasons included). */
  reason: z.string().optional(),
  /** Daemon ms of the last state change (display only). */
  since: z.number().int().nonnegative(),
  publishedAt: z.number().int().nonnegative(),
  /** The owner chose «keep updated»: a new version republishes itself. */
  sync: z.boolean().optional(),
});
export type AppRow = z.infer<typeof AppRowSchema>;

/**
 * `session/app_sync`: the owner stops keeping a published app updated. It can
 * only STOP: turning it on is the publish ask's own option. Additive.
 */
export const AppSyncParamsSchema = z.object({
  sessionId: SessionIdSchema,
  app: z.string().min(1).max(64),
  sync: z.literal(false),
});
export type AppSyncParams = z.infer<typeof AppSyncParamsSchema>;

export const AppSyncResultSchema = z.object({
  ok: z.boolean(),
  reason: z.string().optional(),
});
export type AppSyncResult = z.infer<typeof AppSyncResultSchema>;

/**
 * What is kept of one published app (docs/fix/apps-down-on-exit.md): enough to
 * show it, stop it and publish it again at the same address. The one rule for
 * every place that keeps it: a `serve`'s sidecar, the session log's `apps`
 * entry and `session/open{apps}`. Never the key, never the page's bytes.
 */
export const AppRecordSchema = z.object({
  app: z.string().regex(APP_ID_RE),
  /** `https://<app>.<domain>/`; a reader also checks it names THIS app. */
  url: z.string().regex(APP_URL_RE),
  artifactId: z.string().regex(ARTIFACT_ID_RE),
  version: z.number().int().positive(),
  /** The published bytes' digest: only these are ever published again. */
  sha256: z.string().regex(ATTACHMENT_ID_RE),
  title: z.string(),
  publishedAt: z.number().int().nonnegative(),
  /** The owner chose «keep updated»: a new version republishes itself. */
  sync: z.boolean().optional(),
});
export type AppRecord = z.infer<typeof AppRecordSchema>;

/**
 * `session/app_republish`: the owner publishes an offline app again — the same
 * bytes, at the same address, one confirmation (raised by the UI) and no new
 * ask. Never a new app. Additive: `MethodNotFound` from an older daemon.
 */
export const AppRepublishParamsSchema = z.object({
  sessionId: SessionIdSchema,
  app: z.string().min(1).max(64),
});
export type AppRepublishParams = z.infer<typeof AppRepublishParamsSchema>;

export const AppRepublishResultSchema = z.object({
  ok: z.boolean(),
  /** The app as it is now, when published. */
  row: AppRowSchema.optional(),
  /** Why not, in words for the user. */
  reason: z.string().optional(),
});
export type AppRepublishResult = z.infer<typeof AppRepublishResultSchema>;

/**
 * `session/app_unpublish`: the user takes one of this session's apps offline.
 * It only REMOVES exposure; the daemon awaits the host in this handler only (the
 * peer is never serialized, §7). Additive: an older daemon answers
 * `MethodNotFound`, shown as a notice.
 */
export const AppUnpublishParamsSchema = z.object({
  sessionId: SessionIdSchema,
  app: z.string().min(1).max(64),
});
export type AppUnpublishParams = z.infer<typeof AppUnpublishParamsSchema>;

export const AppUnpublishResultSchema = z.object({
  /** `true` iff the app existed and is no longer this session's. */
  ok: z.boolean(),
  /** Why not (or a note, e.g. the host could not be reached): a notice, never thrown. */
  reason: z.string().optional(),
});
export type AppUnpublishResult = z.infer<typeof AppUnpublishResultSchema>;

/**
 * `session/apps_offline`: the publishing process is leaving without closing the
 * session (a signal at the TUI). Every app of the session goes offline — still
 * recorded, revivable by the same key — and the session publishes nothing more.
 * The reply follows the host's answers, at the latest after
 * `APPS_CLOSE_WAIT_MS`. Additive: `MethodNotFound` from an older daemon means
 * there is nothing to do.
 */
export const AppsOfflineParamsSchema = z.object({ sessionId: SessionIdSchema });
export type AppsOfflineParams = z.infer<typeof AppsOfflineParamsSchema>;

export const AppsOfflineResultSchema = z.object({});
export type AppsOfflineResult = z.infer<typeof AppsOfflineResultSchema>;

export const SnapshotResultSchema = z.object({
  /** Chronological slice of the history, ending at the cut (or at the cursor). */
  messages: z.array(ChatMessageSchema),
  /** The cut this snapshot is consistent with. First page only. */
  since: HistoryCutSchema.optional(),
  /** Present iff a turn was running at the cut. First page only. */
  turn: SnapshotTurnSchema.optional(),
  /** Present iff older messages exist: pass it back for the previous page. */
  cursor: z.string().min(1).optional(),
  /** The session's title now (first page only; an older daemon sends none). */
  title: SessionTitleSchema.optional(),
  /** The queue at the cut (first page only; an older daemon sends none: it does not report the queue). */
  queued: QueueStateSchema.optional(),
  /** The background sub-agents running at the cut (first page only; an older daemon sends none). */
  subagents: z.array(SubagentRowSchema).optional(),
  /** The background shell jobs running at the cut (first page only; an older daemon sends none). */
  jobs: z.array(JobRowSchema).optional(),
  /**
   * The session's scheduled wakes at the cut, the FULL table (first page only;
   * an older daemon sends none, and a pod daemon sends none either — it never
   * holds one, AGENTS §7). Empty list vs. absent: absent means "this daemon does
   * not report them", never "none left".
   */
  schedules: z.array(ScheduleRowSchema).optional(),
  /**
   * The apps this session publishes at the cut, the FULL list (first page only).
   * Absent means "this daemon does not report them" (older, apps off, or a pod),
   * never "none".
   */
  apps: z.array(AppRowSchema).optional(),
  /**
   * The session's container previews at the cut, the FULL list (first page
   * only). Absent means "this daemon does not report them" (older, previews
   * off, or a pod), never "none".
   */
  previews: z.array(PreviewRowSchema).optional(),
  /**
   * The session's desktop control lease at the cut (first page only). Absent
   * means "this daemon does not report it" (older, no desktop tools, or a pod).
   */
  desktopLease: DesktopLeaseStateSchema.optional(),
  /**
   * The session's workflow runs at the cut — the current one + the last few
   * ended (docs/feat/agent-workflows.md D5; first page only). Absent from an
   * older daemon, and from a pod daemon (it never runs one, MVP).
   */
  workflows: z.array(WorkflowRowSchema).optional(),
  /**
   * Each message's ARRIVAL time (docs/fix/mobile-open-at-end.md, slice B):
   * epoch ms, same length and order as `messages`, `0` = not known (a message a
   * reload/compaction re-logged was not received now). Display-only — a client
   * that does not know the field drops it (§7 strip schemas), an older daemon
   * sends none and every row simply shows no time. Never persisted on the
   * laptop; never a `null` (the envelope convention for "no time").
   */
  times: z.array(z.number().int().min(0)).optional(),
});
export type SnapshotResult = z.infer<typeof SnapshotResultSchema>;

// --- session/open -------------------------------------------------------
// Attach to a session, or create it. Synchronous on the daemon (look up or
// create, replay, attach — one step), so two concurrent opens of one id never
// build two agents, and no update falls between the replay and the live stream.
//
//   - `sessionId` live → attach. `create`/`messages` are ignored: a live id is
//     never overwritten. `since` covered (same epoch, still in the replay
//     ring) → the updates after it are replayed, `resync: false`. Otherwise
//     (absent, another epoch, evicted, …) → `resync: true` and the updates
//     after the session's current cut are replayed: take a `session/snapshot`
//     and apply the buffered updates past its `since` on top of it.
//   - `sessionId` ARCHIVED (a `serve` daemon keeps an ended session: closed,
//     idle past the TTL, evicted by the detached cap) and `reopen: true` →
//     reloaded with its full history, as after a daemon restart: `created:
//     false`, `resync: true` (a new epoch: snapshot). `create`/`messages` are
//     ignored: the daemon's copy wins. Without `reopen` → `SessionArchived`,
//     whatever `create`/`messages` say: a reconnect (or any open that did not
//     mean to reopen) never revives a session someone ended, and never builds
//     a second session over its record. Only a person's explicit "reopen"
//     sends `reopen: true` (docs/feat/session-archive.md). A reopen builds a
//     live session, so it is admitted like a new one: past `maxSessions` →
//     `TooManySessions` (same `data`), and the record stays archived.
//   - `sessionId` DELETED (removed by `session/delete`; the daemon keeps a
//     tombstone of the id, durable on a `serve` daemon) → `SessionDeleted`,
//     whatever `create`/`messages`/`reopen` say: the id is never reused. A
//     client does not recreate it and drops its own copy.
//   - not live, not archived (or no `sessionId`) and `create: true` or
//     `messages` → a new session (seeded with `messages`, and with `title`
//     when given: the client's copy of a chosen title, so a recreate never
//     regenerates over a rename), `created: true`. No `sessionId` → the
//     daemon picks one. `title` is ignored in every other case.
//   - not live, not archived (or no `sessionId`) and `adopt: true` → the daemon
//     CLAIMS a session the laptop handed it (`docs/feat/remote-access-u0c.md`):
//     the uid must carry a `host: "daemon"` ownership marker, whose `logHead`
//     must be the log's tip, its current segment free of an open turn and in
//     this daemon's project. It then reloads the file as its own (`created:
//     false`, `resync: true` — a new epoch: snapshot). The marker is claimed
//     (turned into a daemon state file) BEFORE the session goes live, so a
//     laptop `takeBack` can no longer flip a session the daemon holds. Nothing
//     matches → `InvalidParams` with the reason and NOTHING written: the id is
//     not blocked, it may still be the laptop's. Everything else in the params
//     is ignored (the file is the truth).
//   - not live, not archived, neither → `UnknownSession`: the daemon does not
//     have it (never existed, or a daemon that persists nothing lost
//     it: a pod restart, a close); the client decides whether to recreate it
//     from its own history.
//
// ORDERING: replayed updates are ordinary `session/update` notifications, sent
// before any live one and possibly BEFORE this response: a client routes (or
// buffers) a session's updates from the moment it sends `open`.
// Any authenticated client may open any session (one token = one principal).
//
// `settings` (docs/feat/config-carry.md): the laptop's resolved settings, sent
// to a pod daemon. Honoured only by a session this open CREATES; ignored in
// every other case (a live id keeps what it was created with, and an archived
// one is reloaded as it was). Only a `--model-proxy` daemon reads it: `serve`
// and the worker ignore it, and `connect` never sends it. A pod may ignore it
// too: a daemon-side check is UX, never security (AGENTS §7).

/** A positive step limit, or -1 (unlimited). */
export const IterationLimitSchema = z.union([z.literal(-1), z.number().int().positive()]);

/** How a round's calls may overlap (`tools.execution`, `subagents.execution`). */
export const ExecutionModeSchema = z.enum(["sequential", "read-only", "parallel"]);

/**
 * What a laptop publishes to a pod (docs/feat/models-map-pod.md): names and
 * numbers. Never a model id, a URL or a key: those stay on the laptop, and the
 * laptop serves a name only if ITS OWN config publishes it (AGENTS §7).
 */
export const PublishedModelSchema = z.object({
  name: ModelNameSchema,
  /** The window a child on this model counts against. */
  contextWindow: z.number().int().positive(),
  /** Only a selectable model has one: it is listed to the agent. */
  description: z.string().min(1).max(300).optional(),
});

/** `subagents.types.<type>.model`. */
export const PublishedTypeModelSchema = z.object({
  type: z.string().min(1),
  model: ModelNameSchema,
});

export const PublishedModelsSchema = z.object({
  /** Every published name, sorted. */
  models: z.array(PublishedModelSchema),
  /** Sorted by type. */
  types: z.array(PublishedTypeModelSchema),
  /** `subagents.selectableModels`, in order. */
  selectable: z.array(ModelNameSchema),
});
export type PublishedModels = z.infer<typeof PublishedModelsSchema>;

/**
 * The settings a laptop carries into a pod. The same bounds as the config file,
 * except the description: the config's cap is 4096 UTF-8 BYTES (checked at load,
 * on the laptop); a wire schema must stay representable as JSON Schema, so here
 * it is 4096 units, which every text within the config's cap satisfies.
 */
export const SessionSettingsSchema = z.object({
  contextWindow: z.number().int().positive().optional(),
  autoTitle: z.boolean().optional(),
  subagentsEnabled: z.boolean().optional(),
  subagentMaxIterations: IterationLimitSchema.optional(),
  /** A sub-agent's whole-life token budget (prompt + completion summed); a positive integer or -1. */
  subagentMaxTokens: IterationLimitSchema.optional(),
  subagentExecution: ExecutionModeSchema.optional(),
  subagentMaxParallel: z.number().int().positive().optional(),
  /** Background sub-agents may message the agent (`agent_notify`); a note wakes an idle one. */
  subagentsTwoWay: z.boolean().optional(),
  /** Absent with `settings` present → the neutral default, never the pod's own text. */
  agentTaskDescription: z.string().min(1).max(4096).optional(),
  loadAgentsMd: z.boolean().optional(),
  loadSkills: z.boolean().optional(),
  maxIterations: IterationLimitSchema.optional(),
  contextAwarenessEnabled: z.boolean().optional(),
  contextAwarenessStepPercent: z.number().int().min(1).max(100).optional(),
  contextResetEnabled: z.boolean().optional(),
  contextResetMaxPerMessage: IterationLimitSchema.optional(),
  /** The recovery ladder's compaction step (context.autoCompact); an older pod drops it = its default. */
  contextAutoCompact: z.boolean().optional(),
  /** Smart compaction (docs/feat/smart-compaction.md); an older pod drops them = pruning off. */
  contextPruneEnabled: z.boolean().optional(),
  contextPruneAtPercent: z.number().int().min(1).max(100).optional(),
  contextPruneMinGainPercent: z.number().int().min(1).max(100).optional(),
  contextPruneKeepRecentRounds: z.number().int().positive().optional(),
  contextPruneOutputChars: z.number().int().positive().optional(),
  maxInlineOutputChars: z.number().int().nonnegative().optional(),
  redactSecrets: z.boolean().optional(),
  dedupOutput: z.boolean().optional(),
  tabulateJson: z.boolean().optional(),
  summarizeLargeOutput: z.boolean().optional(),
  toolExecution: ExecutionModeSchema.optional(),
  toolMaxParallel: z.number().int().positive().optional(),
  /** Absent → no named model: every sub-agent uses the laptop's main model. */
  publishedModels: PublishedModelsSchema.optional(),
});
export type SessionSettings = z.infer<typeof SessionSettingsSchema>;

/**
 * What a session did with the `settings` it was created from. From a pod (not
 * trusted, AGENTS §7): it can only make a laptop print a notice, of values this
 * schema validated (a key a newer daemon adds is stripped, it rejects nothing).
 */
export const SessionSettingsReportSchema = z.object({
  /** The `settings` this session was created from. */
  carried: SessionSettingsSchema,
  /** The carried keys the pod's own env or file kept, with the pod's different value. */
  overridden: SessionSettingsSchema,
  /**
   * The carried keys whose value comes from the pod's own env or file, WHATEVER
   * that value (docs/feat/session-settings-apply.md): an apply cannot change
   * them. Names, never an enum: a newer daemon's key must not reject the report;
   * a laptop keeps only the names it knows. Absent (an older daemon) → only
   * `overridden` tells.
   */
  containerKeys: z.array(z.string().min(1).max(64)).max(64).optional(),
});
export type SessionSettingsReport = z.infer<typeof SessionSettingsReportSchema>;

/** At most this many names in ONE disabled set (a flood is `InvalidParams`, F10). */
export const MAX_DISABLED_CAPABILITIES = 256;
/** One server or skill name a switch names. */
export const CapabilityNameSchema = line(128);

/**
 * A session's MCP/skill/built-in-tool switches (`session/set_capability`,
 * docs/feat/session-capabilities.md, docs/feat/tool-toggles.md): sorted,
 * de-duplicated DISABLED names, so anything new (a server added, a skill
 * created) is on. `disabledTools` is optional on the wire: a daemon that has
 * tool switches always sends it (even `[]`); ABSENT means a daemon with none
 * (an older one), and an older log entry reads as `[]`.
 */
export const SessionCapabilitiesSchema = z.object({
  disabledMcp: z.array(CapabilityNameSchema).max(MAX_DISABLED_CAPABILITIES),
  disabledSkills: z.array(CapabilityNameSchema).max(MAX_DISABLED_CAPABILITIES),
  disabledTools: z.array(CapabilityNameSchema).max(MAX_DISABLED_CAPABILITIES).optional(),
  /**
   * The user's Chrome in this session (docs/feat/browser-inspect.md B5b):
   * PRESENT only when the session's host has it (the worker, `serve`; never a
   * pod) — the UIs read its presence as "available". `enabled` is a
   * projection of `disabledTools` (the `browser` group is the one truth; set it
   * with the `tool` op), never stored on its own. Additive: an older client
   * drops it. A FUTURE new enum value would fail an older client's parse.
   */
  browser: z
    .object({
      enabled: z.boolean(),
      /** `clear`: page-derived results are NOT masked (an ask still is). */
      secrets: z.enum(["masked", "clear"]),
      // `actions` was removed (docs/feat/browser-asks-simplify.md, protocol.d note):
      // the session's auto-accept covers the browser. An old log's value is dropped.
    })
    .optional(),
});
export type SessionCapabilitiesWire = z.infer<typeof SessionCapabilitiesSchema>;

// --- a session hand-over's carry ---------------------------------------
// What moves WITH a session between writer classes
// (docs/feat/hop-carry-schedules.md): its armed scheduled wakes and its
// auto-accept, which used to be refused / dropped at the hand-over. One shape
// both ways, and it rides the OWNERSHIP MARKER (the hand-over's commit record),
// never these frames alone.

/** One `name=value` input of a scheduled workflow (core's `ScheduleWorkflowInput`). */
const ScheduleWorkflowInputSchema = z.object({ name: z.string(), value: z.string() });

/** The wire shape of one scheduled wake (core's `ScheduledJob`). */
export interface ScheduledJobWire {
  readonly id: string;
  readonly kind: "every" | "at" | "daily";
  readonly spec: string;
  /** Set for `every`: the fixed interval. */
  readonly intervalMs?: number;
  /** Set for `daily`: the local wall-clock time, `HH:MM`. */
  readonly daily?: string;
  readonly prompt: string;
  /** Present = start this workflow (no turn). */
  readonly target?: {
    readonly workflow: {
      readonly name: string;
      readonly inputs: readonly { readonly name: string; readonly value: string }[];
      readonly hash: string;
    };
  };
  /** The last fire of a workflow job. */
  readonly last?: {
    readonly at: number;
    readonly outcome:
      | "started"
      | "skipped"
      | "missed"
      | "changed"
      | "unapproved"
      | "invalid"
      | "unavailable";
    readonly reason?: string;
    readonly runId?: string;
  };
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly nextAt: number;
  readonly fires: number;
  readonly failures: number;
  readonly createdBy: string;
}

export const ScheduledJobSchema: z.ZodType<ScheduledJobWire> = z.object({
  id: z.string().min(1),
  kind: z.enum(["every", "at", "daily"]),
  spec: z.string(),
  /** Set for `every`: the fixed interval. */
  intervalMs: z.number().positive().optional(),
  /** Set for `daily`: the local wall-clock time, `HH:MM`. */
  daily: z.string().optional(),
  prompt: z.string().min(1),
  /** Present = start this workflow (no turn). */
  target: z
    .object({
      workflow: z.object({
        name: z.string(),
        inputs: z.array(ScheduleWorkflowInputSchema),
        hash: z.string(),
      }),
    })
    .optional(),
  /** The last fire of a workflow job. */
  last: z
    .object({
      at: z.number(),
      outcome: z.enum([
        "started",
        "skipped",
        "missed",
        "changed",
        "unapproved",
        "invalid",
        "unavailable",
      ]),
      reason: z.string().optional(),
      runId: z.string().optional(),
    })
    .optional(),
  createdAt: z.number(),
  expiresAt: z.number(),
  nextAt: z.number(),
  fires: z.number().int().nonnegative(),
  failures: z.number().int().nonnegative(),
  createdBy: z.string(),
});

/**
 * The session's auto-accept switch (docs/feat/decision-guard.md D7): `off`,
 * `on` (plain auto-accept), or `guarded` (every automatic yes first put to the
 * decision guard, which may only let it through or hand it to the person).
 */
export const AutoAcceptModeSchema = z.enum(["off", "on", "guarded"]);
export type AutoAcceptModeWire = z.infer<typeof AutoAcceptModeSchema>;

/** A hand-over's carry: empty (`{}`) when there is nothing to move. */
export interface HandoverCarry {
  readonly schedules?: readonly ScheduledJobWire[];
  /**
   * The switch, present only when not off (docs/feat/decision-guard.md R4.1:
   * renamed from `autoAccept: true`, so every reader moved). On disk it has its
   * own shape (`daemon-state-file.ts` `DiskCarrySchema`).
   */
  readonly mode?: "on" | "guarded";
}

export const HandoverCarrySchema: z.ZodType<HandoverCarry> = z.object({
  schedules: z.array(ScheduledJobSchema).optional(),
  mode: z.enum(["on", "guarded"]).optional(),
});

export const OpenParamsSchema = z.object({
  /** Client-chosen id (so the client owns the persistence uid); absent → daemon-chosen. */
  sessionId: SessionIdSchema.optional(),
  /** The last cut this client applied: a snapshot's `since`, advanced by each applied update. */
  since: HistoryCutSchema.optional(),
  /** Create the session if it is not live (a fresh, empty one unless `messages`). */
  create: z.boolean().optional(),
  /** Seed history: recreate a session that is not live from the client's copy. */
  messages: z.array(ChatMessageSchema).optional(),
  /** Working directory the session's tools operate against (not honoured: the daemon confines it). */
  cwd: z.string().optional(),
  /** Reload `sessionId` if it is archived (a person's explicit reopen). Absent → an archived id is `SessionArchived`. */
  reopen: z.boolean().optional(),
  /** Seed title of a session this open CREATES (ignored otherwise; see above). */
  title: SeedTitleSchema.optional(),
  /** The laptop's settings, for a session this open CREATES (ignored otherwise; see above). */
  settings: SessionSettingsSchema.optional(),
  /**
   * The head of the `session/log` the client holds for `messages` (protocol
   * 17): a session this open CREATES from `messages` continues that lineage
   * (its first `base` links to it). Numbering only — it grants nothing;
   * ignored in every other case.
   */
  logBase: z
    .object({ seq: z.number().int().positive(), id: z.string().min(1).max(256) })
    .optional(),
  /**
   * The session's initial auto-accept, for a session this open CREATES
   * (ignored otherwise, exactly like `settings`): how a new session, a
   * `/clear` fork and a hop target carry the value a person already set
   * (docs/feat/session-auto-accept.md D2). Absent → off. `guarded` only to a
   * host that can guard (decision-guard D7), else `InvalidParams`.
   */
  autoAccept: AutoAcceptModeSchema.optional(),
  /**
   * The session's initial switches, for a session this open CREATES (ignored
   * otherwise, exactly like `autoAccept`): how a resume from the laptop's copy,
   * a `/clear` fork and a hop target carry them. Absent → everything on.
   */
  capabilities: SessionCapabilitiesSchema.optional(),
  /**
   * The published-app records of a resumed LAPTOP session, for the session this
   * open creates (docs/fix/apps-down-on-exit.md): only the in-process worker
   * takes them, and they come back offline. Every other host ignores them.
   */
  apps: z.array(AppRecordSchema).optional(),
  /**
   * The scheduled wakes of a session this open CREATES from the laptop's copy
   * (docs/feat/hop-carry-schedules.md D5): they came with the hand-over, from
   * the ownership marker that carried them, and re-arm at the SAME `nextAt`
   * (an overdue slot fires once, like a restart's catch-up). Honoured by the
   * in-process WORKER alone (its own table, validated against its own create
   * limits); every other host ignores it — a `serve` arms a claim's carry from
   * its own record, and a pod is never sent one.
   */
  schedules: z.array(ScheduledJobSchema).optional(),
  /**
   * Take over `sessionId`, which the LAPTOP handed to this daemon
   * (docs/feat/remote-access-u0c.md): the laptop flipped the session's
   * ownership marker to `host: "daemon"` and the file — history, uid, title —
   * is now this daemon's to continue. With `adopt: true`:
   *   - live → attach, exactly as today, so a retried adopt is idempotent;
   *   - deleted → `SessionDeleted`; archived → `SessionArchived` (as without it);
   *   - otherwise the daemon claims the marker and reloads the file, `created:
   *     false`, and `create`/`messages`/`title`/`settings`/`logBase`/
   *     `autoAccept`/`capabilities` are IGNORED: the file is the truth.
   * A uid whose marker is not `host: "daemon"` is refused with `InvalidParams`
   * and left byte-identical: an adopt never loads a laptop session by itself,
   * which is why a paired device cannot reach the laptop's history through it.
   * A daemon that persists nothing (a pod, the worker) answers `UnknownSession`.
   */
  adopt: z.boolean().optional(),
});
export type OpenParams = z.infer<typeof OpenParamsSchema>;

export const OpenResultSchema = z.object({
  sessionId: SessionIdSchema,
  /** The session's current epoch: with the last applied `seq`, the client's next `since`. */
  epoch: z.string().min(1).max(128),
  /** A new session was built (vs attached to a live one). */
  created: z.boolean(),
  /** `since` could not be honoured: snapshot, then apply the buffered updates past its cut. */
  resync: z.boolean(),
  /** Present iff the session was created from `settings`; also on a later attach. */
  settings: SessionSettingsReportSchema.optional(),
  /**
   * Background-job exits no turn has flushed into the history yet (docs/fix/
   * attach-unflushed-exits.md). Omitted when 0, and by an older daemon.
   */
  unflushedExits: z.number().int().nonnegative().optional(),
  /**
   * The session's auto-accept now (docs/feat/session-auto-accept.md D2):
   * **present ⇔ this daemon SHARES auto-accept** for the session, so it is the
   * snapshot every open/attach/re-attach adopts. Absent (an older daemon, a pod
   * daemon after a build that does not share it) → the client keeps a local
   * feed for that session. Only a client that knows its daemon is trusted reads
   * it (`RemoteClientOptions.sharedAutoAccept`, AGENTS §7).
   */
  autoAccept: AutoAcceptModeSchema.optional(),
  /**
   * This host guards its own automatic answers (docs/feat/decision-guard.md D3):
   * a `serve` with a decision-guard client. A client honours it only behind the
   * trust bit (`sharedAutoAccept`), and only to OFFER the third state; absent or
   * false → it is not offered. Never a reason for a client to guard itself.
   */
  guard: z.boolean().optional(),
  /**
   * The session's switches now (docs/feat/session-capabilities.md): the
   * snapshot every open/attach/re-attach adopts (F5). Absent → an older
   * daemon, which has none (the client hides its toggles).
   */
  capabilities: SessionCapabilitiesSchema.optional(),
});
export type OpenResult = z.infer<typeof OpenResultSchema>;

// --- session/update_settings --------------------------------------------
// Apply a laptop's settings to a LIVE session, between turns
// (docs/feat/session-settings-apply.md): the daemon rebuilds the session's
// agent from them, as at a create, and keeps the conversation, the background
// jobs, the session's approvals and every attachment. Honoured only by an IDLE
// session: a running turn → `TurnInProgress`, a compaction →
// `CompactInProgress`, nothing built. A W key the pod's own config sets still
// wins (in the report's `overridden` / `containerKeys`). A daemon that decides
// by its own config (`serve`, the worker) answers `applied: false`: nothing
// changed, not an error. On success every attached client gets a
// `session_settings` update carrying `id`, so the applier knows its own. The
// call is idempotent by value; the daemon does not dedupe `id`. Additive: an
// older daemon answers `MethodNotFound`. From a pod (not trusted, AGENTS §7) the
// result can only make a laptop print a notice.

export const UpdateSettingsParamsSchema = z.object({
  sessionId: SessionIdSchema,
  /** Client-chosen; echoed in the `session_settings` update. */
  id: z.string().min(1).max(128),
  settings: SessionSettingsSchema,
});
export type UpdateSettingsParams = z.infer<typeof UpdateSettingsParamsSchema>;

export const UpdateSettingsResultSchema = z.object({
  /** False: this daemon takes its settings from its own config; nothing changed. */
  applied: z.boolean(),
  /** The session's report now (present iff `applied`). */
  settings: SessionSettingsReportSchema.optional(),
});
export type UpdateSettingsResult = z.infer<typeof UpdateSettingsResultSchema>;

// --- session/models, session/set_model ----------------------------------
// The user's `/model` (docs/feat/model-switch.md): which models this daemon's
// own config can run a session on, and a switch of a LIVE session's main model
// from its next model request. Only a daemon that decides its model by its own
// config offers it (the worker, `serve`); elsewhere the call is refused, and an
// older daemon answers `MethodNotFound`. Names, model ids and windows only —
// never a URL or a key. The selection is the live session's (not persisted).
// Refused while a turn (`TurnInProgress`) or a compaction runs; idempotent by
// value. Additive: `wait`, `groups` and `activeTarget` are optional, and a
// discovered pick is refused by an older daemon and checked against the
// daemon's own last answer by this one.

export const ModelsParamsSchema = z.object({
  /** Absent: the daemon's catalogue alone (`active` null). */
  sessionId: SessionIdSchema.optional(),
  /**
   * Await discovery (`docs/feat/model-providers-s2.md` S2-OD2). Absent: answer at
   * once from the daemon's cache (a provider with no fresh answer is `asking`)
   * and start discovery; `true`: await it, bounded. An older daemon strips it.
   */
  wait: z.boolean().optional(),
});
export type ModelsParams = z.infer<typeof ModelsParamsSchema>;

export const ModelsResultSchema = z.object({
  /** The model the run started on (`/model default`); `entry` when it is a `models` entry. */
  start: z.object({
    model: z.string(),
    contextWindow: z.number().int().nonnegative(),
    entry: z.string().optional(),
  }),
  entries: z.array(
    z.object({
      name: z.string(),
      model: z.string(),
      contextWindow: z.number().int().nonnegative(),
    }),
  ),
  /** The session's selected entry (or a discovered id); null = the start model. */
  active: z.string().nullable(),
  /**
   * The models each provider offers, discovered from its server
   * (`docs/feat/model-providers-s2.md` D2). Absent from an older daemon: the
   * client falls back to `start` + `entries` (one `models` group).
   */
  groups: z
    .array(
      z.object({
        provider: z.string(),
        /** The server is on this machine or its private network (never a host/URL). */
        local: z.boolean(),
        state: z.enum(["ok", "asking", "no-key", "unreachable"]),
        /** The `${VAR}` NAME only, when the key came from the environment. */
        keyVariable: z.string().optional(),
        /**
         * One muted line under the group head, never a model or a host (an
         * old-shape config: `tentacle config migrate`).
         */
        hint: z.string().max(200).optional(),
        models: z.array(
          z.object({
            /** The config alias this row is, when it is one. */
            alias: z.string().optional(),
            id: z.string(),
            description: z.string().optional(),
            images: z.boolean().optional(),
            contextWindow: z.number().int().nonnegative().optional(),
          }),
        ),
      }),
    )
    .optional(),
  /**
   * The start model's `{provider, id}` when it is not an alias
   * (`docs/feat/model-providers-s2.md` review round 1): the ONE row `/model
   * default` is, so two servers listing the same id cannot both be marked (and
   * both pick `null`). Absent when the start is an alias, or when the daemon
   * cannot name its provider; the client then marks a row only in a one-group
   * answer.
   */
  startTarget: z.object({ provider: z.string(), id: z.string() }).optional(),
  /** The discovered pick in use (`{provider, id}`); absent for an alias or the start. */
  activeTarget: z.object({ provider: z.string(), id: z.string() }).optional(),
});
export type ModelsResult = z.infer<typeof ModelsResultSchema>;

/**
 * What `session/set_model`'s `name` accepts (`docs/feat/model-providers-s2.md`
 * S2-OD3): an entry name, or a `{provider, id}` pair the daemon itself listed.
 * A separate optional field was rejected — an older daemon would strip it and
 * silently switch to the start model instead of refusing it.
 */
export const ModelSelectionSchema = z.union([
  z.string().min(1).max(64),
  z.object({ provider: z.string().min(1).max(64), id: z.string().min(1).max(256) }),
]);

export const SetModelParamsSchema = z.object({
  sessionId: SessionIdSchema,
  /**
   * A `models` entry name, null = the run's start model, or a discovered
   * `{provider, id}` pair (`docs/feat/model-providers-s2.md` S2-OD3). An older
   * daemon refuses the object with `InvalidParams` (the client says "update it").
   */
  name: ModelSelectionSchema.nullable(),
});
export type SetModelParams = z.infer<typeof SetModelParamsSchema>;

export const SetModelResultSchema = z.object({
  active: z.string().nullable(),
  /** The model id the next request goes to, and its window. */
  model: z.string(),
  contextWindow: z.number().int().nonnegative(),
  /** The discovered pick in use, when the switch was one. */
  activeTarget: z.object({ provider: z.string(), id: z.string() }).optional(),
});
export type SetModelResult = z.infer<typeof SetModelResultSchema>;

// --- session/profiles ------------------------------------------------
// `/profile` (docs/feat/model-providers-s4.md D1): the config's profiles, and
// switching THIS live session to one of them between turns (model, tools,
// skills, sub-agents...). Only a daemon that owns the config lists or switches
// (the worker, a trusted `serve`); a pod daemon has no `profiles` option and
// answers `MethodNotFound`, and a pod SESSION is refused by the client itself
// before it sends anything (AGENTS §7). A profile runs no key command, applies
// no hook, MCP server or writable folder, and cannot name `providers`: the
// prepared config is the start-time copy's. Not persisted (like `/model`).
// Additive: a new method is free (an older daemon answers `MethodNotFound`).

export const ProfilesParamsSchema = z.object({
  /** Absent: the host's list (a client opens its session lazily). */
  sessionId: SessionIdSchema.optional(),
  /** Await the provider-name models' discovery, like `session/models`' `wait`. */
  wait: z.boolean().optional(),
});
export type ProfilesParams = z.infer<typeof ProfilesParamsSchema>;

export const ProfilesResultSchema = z.object({
  /** The profile the run started with; null = the base file. */
  start: z.string().max(64).nullable(),
  /** This session's profile (the start one until it switched); null = the base file. */
  active: z.string().max(64).nullable(),
  /** An old-shape config: switching is refused, the row says `tentacle config migrate`. */
  migrate: z.literal(true).optional(),
  /** The base row first, then the config's profiles in file order (at most 64). */
  profiles: z
    .array(
      z.object({
        /** null = the base file (no profile). */
        name: z.string().min(1).max(64).nullable(),
        /** `default`, `no profile`, or the name (a profile literally named `default`). */
        label: z.string().min(1).max(64),
        /** The model alias, or the provider server's id; absent while unknown. */
        model: z.string().max(256).optional(),
        /** Why `model` is absent. */
        modelState: z.enum(["asking", "unreachable"]).optional(),
        /** Process-level settings that need a restart (dotted names, P10/variant B). */
        restart: z.array(z.string().min(1).max(64)).max(32),
      }),
    )
    .max(64),
});
export type ProfilesResult = z.infer<typeof ProfilesResultSchema>;

export const SetProfileParamsSchema = z.object({
  sessionId: SessionIdSchema,
  /** A profile name; null = the base file. */
  name: z.string().min(1).max(64).nullable(),
});
export type SetProfileParams = z.infer<typeof SetProfileParamsSchema>;

export const SetProfileResultSchema = z.object({
  /** The session's profile after the switch; null = the base file. */
  active: z.string().max(64).nullable(),
  /** The model id the next request goes to, and its window. */
  model: z.string(),
  contextWindow: z.number().int().nonnegative(),
  /** Process-level settings the chosen profile sets differently (need a restart). */
  restart: z.array(z.string().min(1).max(64)).max(32),
  /**
   * Fields this switch could NOT take (a container session's own profile keys,
   * docs/fix/model-switch-in-pod.md D5): they keep the run's start value. Absent
   * on a daemon that applies the whole profile.
   */
  kept: z.array(z.string().min(1).max(64)).max(32).optional(),
});
export type SetProfileResult = z.infer<typeof SetProfileResultSchema>;

// --- session/set_auto_accept --------------------------------------------
// Open or close the session's auto-accept (docs/feat/session-auto-accept.md D2).
// It is the SESSION's state, held by a daemon that SHARES it (the worker, a
// trusted `serve` — never a pod, AGENTS §7) and broadcast to every attached
// client, so a terminal's Shift+Tab and the phone's sheet switch change it for
// everyone. A trusted `serve` (`answersAutoAccept`, docs/fix/serve-autoaccept-unattended.md)
// also ANSWERS its own asks with it, through `autoRule`; the worker and a pod
// daemon never do (each attached device decides, through its own broker's
// requester). Idempotent: setting the value it already has returns without an
// emit. A `serve` keeps it across a restart (its sidecar); an ARCHIVED session
// reopens OFF. `mode` (docs/feat/decision-guard.md D7): `guarded` is accepted
// only by a host that can guard — a `serve` with a guard client, or the worker
// from a client that declared `clientCapabilities.guard` — else `InvalidParams`,
// never downgraded to `on`.

export const SetAutoAcceptParamsSchema = z.object({
  sessionId: SessionIdSchema,
  /** The value to apply, the whole state (not a toggle). */
  mode: AutoAcceptModeSchema,
});
export type SetAutoAcceptParams = z.infer<typeof SetAutoAcceptParamsSchema>;

export const SetAutoAcceptResultSchema = z.object({
  /** The session's value AFTER applying (a losing race reads the winner's). */
  mode: AutoAcceptModeSchema,
});
export type SetAutoAcceptResult = z.infer<typeof SetAutoAcceptResultSchema>;

// --- session/set_capability ---------------------------------------------
// Turn one MCP server, one skill or one built-in tool / tool group on/off for
// the MODEL in this session (docs/feat/session-capabilities.md,
// docs/feat/tool-toggles.md): hidden from the tool list and the skills
// catalog from the next model call, never uninstalled. A DELTA (one name), not
// the whole state, so two clients toggling different items both land (F4).
// Held by every daemon (a pod included: it only REMOVES what its own model is
// offered, so there is nothing to gate on the laptop, AGENTS §7). Idempotent:
// a set to the current value returns without an emit. Additive: an older
// daemon answers `MethodNotFound`, and the client hides its toggles.

export const SetCapabilityParamsSchema = z.object({
  sessionId: SessionIdSchema,
  kind: z.enum(["mcp", "skill", "tool", "browser"]),
  /**
   * A server name (`mcp`) or a skill name (`skill`): an unknown one is stored
   * (F10). A built-in tool or group name (`tool`): an unknown one, or the
   * always-on `skill`, is `InvalidParams` (an older daemon refuses the kind).
   * A browser switch (`browser`, B5b): `clear` (secrets) only — the old
   * `auto` (actions) is gone (docs/feat/browser-asks-simplify.md S4); any other
   * name, or a host without the user's Chrome, is `InvalidParams`.
   */
  name: CapabilityNameSchema,
  enabled: z.boolean(),
});
export type SetCapabilityParams = z.infer<typeof SetCapabilityParamsSchema>;

export const SetCapabilityResultSchema = z.object({
  /** The session's whole state AFTER applying (a losing race reads the winner's). */
  capabilities: SessionCapabilitiesSchema,
});
export type SetCapabilityResult = z.infer<typeof SetCapabilityResultSchema>;

// --- browser/status -----------------------------------------------------
// The user's Chrome as one session sees it (docs/feat/browser-inspect.md B5b):
// the link's state and the session's own tabs, for the phone's Browser page. A
// READ: it never claims the browser (an unclaimed session gets no tabs), never
// throws except for an unknown session. A host without the browser (a pod)
// answers `{available: false}`. Additive: an older daemon → `MethodNotFound`.

/** The most tabs one status lists. */
export const MAX_BROWSER_STATUS_TABS = 64;

export const BrowserStatusParamsSchema = z.object({ sessionId: SessionIdSchema });
export type BrowserStatusParams = z.infer<typeof BrowserStatusParamsSchema>;

export const BrowserStatusResultSchema = z.object({
  available: z.boolean(),
  link: z
    .object({
      state: z.enum(["connected", "not_running", "extension_missing", "not_installed"]),
      /** Installed by a managed policy (not the user's own «Load unpacked»). */
      managed: z.boolean(),
    })
    .optional(),
  /** Another tentacle process holds the browser: no tabs are listed. */
  heldElsewhere: z.boolean().optional(),
  tabs: z
    .array(
      z.object({
        id: z.number().int().nonnegative(),
        /** Page text, masked and capped (200 chars). */
        title: z.string().max(200),
        /** Host + path only (no query, no fragment), masked. */
        where: z.string().max(2048),
        handedOver: z.boolean(),
        traced: z.boolean(),
      }),
    )
    .max(MAX_BROWSER_STATUS_TABS),
});
export type BrowserStatusResult = z.infer<typeof BrowserStatusResultSchema>;

// --- session/close ------------------------------------------------------
// End the session for everyone: abort its turn, stop its background jobs, tell
// every attached client (`session_closed{closed}`). On a daemon that persists
// (`serve`) it is kept ARCHIVED: listed (`archived: true`), reopenable
// (`session/open{reopen}`), removed only by `session/delete`. Elsewhere (a pod
// daemon, the in-process worker) it is gone. Idempotent: an unknown, archived
// or already-closed id is a no-op success. Needs no prior `open`.
// `ifLast` (a client's quit): close only when no OTHER connection is attached
// to the session; else this connection just detaches (exactly `session/detach`)
// and the session runs on for the others. Additive: an older daemon drops the
// field and closes.
// `closed` (result): true only when THIS request ended a live session; false on
// an `ifLast` detach and on an unknown, archived or already-closed id. Absent
// (an older daemon) reads as not closed: the side a caller deciding a delete
// must take (docs/feat/detached-handover.md).

export const CloseParamsSchema = z.object({
  sessionId: SessionIdSchema,
  ifLast: z.boolean().optional(),
});
export type CloseParams = z.infer<typeof CloseParamsSchema>;

export const CloseResultSchema = z.object({ closed: z.boolean().optional() });
export type CloseResult = z.infer<typeof CloseResultSchema>;

// --- session/unarchive --------------------------------------------------
// A person's explicit «Unarchive» of an ARCHIVED session (docs/feat/sessions-swipe.md
// D3): reload it LIVE and DETACHED, without attaching this connection (no
// history crosses the wire). Its idle clock starts now and its state is
// written without the archive stamp at once (a restart keeps it live); the
// normal idle TTL applies from there. The reopen rules apply: the live cap
// (`TooManySessions`, still archived), auto-accept OFF, pin and rename kept.
// `unarchived` (result): true only when THIS request revived an archived
// session; false when it was already live. A deleted id is `SessionDeleted`;
// an unknown one (or a daemon that keeps no archive: a pod, the in-process
// worker) is `UnknownSession`. Additive: an older daemon answers `MethodNotFound`.

export const UnarchiveParamsSchema = z.object({
  sessionId: SessionIdSchema,
});
export type UnarchiveParams = z.infer<typeof UnarchiveParamsSchema>;

export const UnarchiveResultSchema = z.object({ unarchived: z.boolean() });
export type UnarchiveResult = z.infer<typeof UnarchiveResultSchema>;

// --- session/detach -----------------------------------------------------
// Stop receiving this session's updates on this connection; the session keeps
// running (turn, jobs, pending asks, queue) for any client, and counts as
// detached for the idle TTL, the detached cap and `session/list.attached` once
// no connection is attached. Idempotent: an id not open on this connection is
// a no-op success. On a connection that serves the model (pod reverse-tunnel)
// it also cancels the session's turn — exactly as closing that connection does
// — but only when no OTHER model-serving connection is still attached to the
// session (protocol 14: several may be, e.g. a resident pod daemon handed from
// one laptop process to another; the most recently attached one serves the
// next model call). No update is sent to anyone. Additive: an older daemon
// answers `MethodNotFound`.

export const DetachParamsSchema = z.object({
  sessionId: SessionIdSchema,
});
export type DetachParams = z.infer<typeof DetachParamsSchema>;

export const DetachResultSchema = z.object({});
export type DetachResult = z.infer<typeof DetachResultSchema>;

// --- session/delete -----------------------------------------------------
// Remove a session for good: a live one is ended first (its turn aborted, its
// jobs stopped, `session_closed{deleted}` to every attached client), then its
// daemon record is removed; an archived one just loses its record. The daemon
// keeps a tombstone of the id (on a `serve` daemon it survives a restart): a
// later `open` of it is `SessionDeleted`, so an offline client's reconnect
// never recreates it. Idempotent: an unknown id is a no-op success. Needs no prior `open`. A record the daemon could not load (corrupt,
// a newer daemon's, another project's) is not listed and not deletable here:
// the daemon's start notice names its file. Only the DAEMON's copy: a
// client's own store is the client's to delete. Any authenticated client may
// delete (one token = one principal).

export const DeleteParamsSchema = z.object({
  sessionId: SessionIdSchema,
});
export type DeleteParams = z.infer<typeof DeleteParamsSchema>;

export const DeleteResultSchema = z.object({});
export type DeleteResult = z.infer<typeof DeleteResultSchema>;

// --- session/release ----------------------------------------------------
// Hand a session BACK to the laptop that opened it (docs/feat/remote-access.md
// U0c): the `serve` daemon writes its last log entries and flips the session's
// ownership marker to `host: "laptop"`, then forgets it. The session's file,
// uid and history never move — only its owner does, so `messages` cross no
// wire. The caller (`/remote-control`, RA3′) re-reads the sidecar afterwards.
//
// Only an IDLE session may be released: a refusal changes nothing on disk and
// the session stays live on this daemon, so the caller may retry once it is
// idle. Refusals are a typed reason (D6), never a text to branch on.

export const ReleaseParamsSchema = z.object({
  sessionId: SessionIdSchema,
});
export type ReleaseParams = z.infer<typeof ReleaseParamsSchema>;

export const ReleaseResultSchema = z.object({});
export type ReleaseResult = z.infer<typeof ReleaseResultSchema>;

// --- session/hold -------------------------------------------------------
// Pause a session's armed scheduled wakes on the laptop before they are carried
// to a daemon (docs/feat/hop-carry-schedules.md D3): from the hold on the
// source never fires. `on: false` re-arms the same table (an overdue slot
// catches up ONCE). Answered by any host; the in-process worker is the only
// caller. A session that is closed or absent → `UnknownSession`.

export const HoldParamsSchema = z.object({
  sessionId: SessionIdSchema,
  on: z.boolean(),
});
export type HoldParams = z.infer<typeof HoldParamsSchema>;

/** The carry AS OF the hold (empty when this session has nothing to move). */
export type HoldResult = HandoverCarry;

/**
 * Why a `session/release` was refused (`ReleaseRefused`'s `data.reason`). Each
 * one is something `close` would otherwise SILENTLY destroy
 * (docs/feat/remote-access-u0c.md D7), so the daemon refuses instead. A client
 * branches on the reason and never on text; an unknown one reads as a generic
 * refusal, so adding one is additive on the wire.
 */
export type ReleaseRefusedReason =
  /** A turn is running (the agent loop is mid-round). */
  | "turn"
  /** A prompt is queued behind the running turn. */
  | "queued"
  /** Another client is attached (docs/feat/session-hop.md D7c: the requester's own does not count). */
  | "attached"
  /** Background sub-agents are still running. */
  | "children"
  /** Shell jobs are still running. */
  | "jobs"
  /**
   * The client speaks an older protocol the daemon still serves, and a
   * hand-over needs the same tentacle build on both ends
   * (docs/feat/protocol-n-minus-1.md D4). Not `ProtocolSkew`: an older TUI
   * reads any code but this one as a LINK error («retry»).
   */
  | "protocol_skew";

/** Every reason this build knows (a membership test, for forward compatibility). */
export const RELEASE_REFUSED_REASONS: readonly ReleaseRefusedReason[] = [
  "turn",
  "queued",
  "attached",
  "children",
  "jobs",
  "protocol_skew",
];

/** Narrow a `data.reason` off the wire (an unknown one is NOT a known reason). */
export function isReleaseRefusedReason(value: unknown): value is ReleaseRefusedReason {
  return (
    typeof value === "string" && (RELEASE_REFUSED_REASONS as readonly string[]).includes(value)
  );
}

// --- session/rename -----------------------------------------------------
// Set a session's title by hand (`source: "user"`): it wins over any
// generated title, now and later (a generation in flight is dropped). The
// daemon stores it as one line (control characters and runs of whitespace →
// one space, cut to its cap) and answers with the stored title; nothing
// visible left → `InvalidParams`. A live session streams `session_title` to
// every attached client; an ARCHIVED one (a `serve` daemon) is renamed in
// place — its record is rewritten, it is not reopened. A deleted id →
// `SessionDeleted`; an unknown one → `UnknownSession`. Allowed mid-turn (it
// touches neither the history nor the turn) and does not move `updatedAt`.
// Needs no prior `open`. Additive (an older daemon answers `MethodNotFound`).
// Any authenticated client may rename (one token = one principal).

export const RenameParamsSchema = z.object({
  sessionId: SessionIdSchema,
  /** Raw text; the daemon makes it one line. Bounded so a client cannot send megabytes. */
  title: z
    .string()
    .min(1)
    .max(MAX_SESSION_TITLE * 4),
});
export type RenameParams = z.infer<typeof RenameParamsSchema>;

export const RenameResultSchema = z.object({
  /** The title as stored (`source: "user"`). */
  title: SessionTitleSchema,
});
export type RenameResult = z.infer<typeof RenameResultSchema>;

// --- session/pin (docs/feat/mobile-session-actions.md) -------------------
// Pin a session to the top of every device's list, or unpin it. A SET, not a
// toggle: `pinned` is the state wanted, the result the state after applying
// (idempotent, so two devices sending the same intent converge; opposite
// intents: the last applied wins). Works on live and ARCHIVED sessions (an
// archived one is changed in place, not reopened) and needs no prior `open`.
// List metadata, not conversation: it does not move `updatedAt` and emits no
// update (another device sees it at its next `session/list`). Kept by a
// `serve` daemon across restarts; elsewhere in memory with the session. At
// most MAX_PINNED_SESSIONS pinned per daemon: pinning one more →
// `InvalidParams` (re-pinning a pinned one, or unpinning, always passes). A
// deleted id → `SessionDeleted`; an unknown one → `UnknownSession`. Additive
// (an older daemon answers `MethodNotFound`). Any authenticated client may pin.

/** At most this many pinned sessions per daemon (bounds `SessionListResult.pinned`). */
export const MAX_PINNED_SESSIONS = 20;

export const PinParamsSchema = z.object({
  sessionId: SessionIdSchema,
  pinned: z.boolean(),
});
export type PinParams = z.infer<typeof PinParamsSchema>;

export const PinResultSchema = z.object({
  pinned: z.boolean(),
});
export type PinResult = z.infer<typeof PinResultSchema>;

// --- session/context (docs/feat/tui-target-badge.md) ---------------------
// The size of the context a session would send NOW (system prompt, tools and
// history), for a client's meter before any turn measured it. Read-only,
// concurrent with everything (it may take up to a couple of seconds: the daemon
// asks the provider to count, bounded, else it estimates). Additive: an older
// daemon answers `MethodNotFound` and the client shows an unknown fill.

export const SessionContextParamsSchema = z.object({
  /**
   * A session this connection opened. Absent → a session the daemon creates NOW
   * (a client opens its session lazily, at the first prompt): its fresh context.
   */
  sessionId: SessionIdSchema.optional(),
  /**
   * With no `sessionId`: the history a session would be CREATED from (a resumed
   * session's seed, not opened yet) — counted instead of an empty conversation.
   * Ignored with a `sessionId` (the live history wins).
   */
  messages: z.array(ChatMessageSchema).optional(),
  /** With no `sessionId`: the `session/open` settings that session would be created from. */
  settings: SessionSettingsSchema.optional(),
});
export type SessionContextParams = z.infer<typeof SessionContextParamsSchema>;

export const SessionContextResultSchema = z.object({
  /** Tokens of the next request's prompt. */
  used: z.number().int().nonnegative(),
  /** `true`: the provider counted it; `false`: a heuristic estimate. */
  exact: z.boolean(),
  /**
   * The window the session counts against (docs/feat/context-exhaustion-s2.md
   * D6): the configured one, the server's when it reported one, and the
   * effective one (the smaller). Absent: an older daemon, or no budget known.
   */
  window: z
    .object({
      configured: z.number().int().positive(),
      server: z.number().int().positive().optional(),
      effective: z.number().int().positive(),
    })
    .optional(),
});
export type SessionContextResult = z.infer<typeof SessionContextResultSchema>;

// --- session/enqueue (steering) ------------------------------------------
// Queue a user message for injection into the turn currently running, at the
// next model-round boundary. The daemon resolves it as soon as it has pushed
// the text into the session's steering queue — the model may not have seen it
// yet (that happens at the boundary, streamed back as a `steer` update). `id`
// is the client-chosen idempotency key: a retry of an accepted id is a no-op
// success, even after its turn ended. `turnId` binds it to the turn it was
// typed during: a (retried) enqueue never lands in a later turn — it is
// `NoTurnRunning` unless that exact turn is still running.

export const EnqueueParamsSchema = z.object({
  sessionId: SessionIdSchema,
  id: z.string().min(1).max(128),
  turnId: TurnIdSchema,
  /** `""` only when `attachments` is present (an image-only steer). */
  text: z.string(),
  /**
   * Images / documents of this message, the SAME blocks `session/prompt`
   * carries (docs/feat/attachments-mid-turn.md D2). Must never be stripped by
   * an older peer: the protocol bump keeps one out.
   */
  attachments: MessageAttachmentBlocksSchema.optional(),
  /**
   * A voice-mode steer (see `VoiceTurnSchema`): it marks the REST of its turn a
   * voice turn, with the steer's own `reasoning` — the reasoning-off window
   * restarts at this steer's round.
   */
  voice: VoiceTurnSchema.optional(),
});
export type EnqueueParams = z.infer<typeof EnqueueParamsSchema>;

export const EnqueueResultSchema = z.object({});
export type EnqueueResult = z.infer<typeof EnqueueResultSchema>;

// --- session/send_now ----------------------------------------------------
// Cancel what runs and start a new turn whose prompt is the queued texts,
// joined with "\n\n", in one daemon step: no other client's prompt can start
// in between (docs/feat/send-now-a.md). `turnId` is the NEW turn's id and
// idempotency key (a retry acks it, like `session/prompt`). `interrupt` names
// what the client believes is running: a stale request (it already ended)
// never cancels some OTHER turn — `TurnInProgress` instead. A message whose
// `id` the daemon already injected (drained as a steer) is left out of the
// prompt. If all were and nothing runs, the new turn is a continuation
// (prompt "") when the history ends with an unanswered user message (whoever
// wrote it; a compaction summary alone does not count); otherwise
// `NoTurnRunning` (nothing to send, nothing to restore). After a daemon
// restart, an idle history of one user message (after the system one) reads
// as a compaction summary → `NoTurnRunning` even if that text is unanswered:
// the text stays in the history, and the next prompt gets it answered. A successor
// cancelled (or its session closed) before it started ends with a `turn_end`
// and NO `turn_start`: it delivered nothing — neither its prompt nor any steer
// enqueued to it; the client that owns the texts restores them. The turn's end
// says which (`delivered`, in its `turn_end` and in a retried ack's `ended`):
// a client never infers it from a `turn_start` it may not have seen (a resync
// can hide one). Additive (an older daemon answers `MethodNotFound`). A
// refusal (`TurnInProgress`, `CompactInProgress`) says in `error.data` which
// texts the daemon holds anyway (`SendNowRefusalSchema`): never inferred.

export const SendNowTargetSchema = z.discriminatedUnion("kind", [
  /** The turn the client sees running. */
  z.object({ kind: z.literal("turn"), turnId: TurnIdSchema }),
  z.object({ kind: z.literal("compaction") }),
]);
export type SendNowTarget = z.infer<typeof SendNowTargetSchema>;

export const SendNowMessageSchema = z.object({
  /** The client's enqueue key (`session/enqueue` `id`); a fresh one if never enqueued. */
  id: z.string().min(1).max(128),
  /** `""` only when `attachments` is present. */
  text: z.string(),
  /** As on `session/enqueue` (docs/feat/attachments-mid-turn.md D4: merged into the new prompt). */
  attachments: MessageAttachmentBlocksSchema.optional(),
});
export type SendNowMessage = z.infer<typeof SendNowMessageSchema>;

export const SendNowParamsSchema = z.object({
  sessionId: SessionIdSchema,
  turnId: TurnIdSchema,
  interrupt: SendNowTargetSchema,
  /** In queue order. An empty send-now never reaches the wire. */
  messages: z.array(SendNowMessageSchema).min(1),
});
export type SendNowParams = z.infer<typeof SendNowParamsSchema>;

/** The ack of the new turn: `PromptResultSchema` (`ended` only on a retry of an ended one). */
export type SendNowResult = PromptResult;

/**
 * `error.data` of a refused `session/send_now` (`TurnInProgress`,
 * `CompactInProgress`): which of the request's messages the daemon HOLDS — in
 * the history, or queued in the running turn or the reserved send-now (which
 * carries that queue over), so they share any queued text's fate. The others
 * did not reach it: the client restores exactly those. Additive: an older
 * daemon sends no `data` (the client then restores them all — a possible
 * duplicate, never a loss); an older client ignores it.
 */
export const SendNowRefusalSchema = z.object({
  /** Message ids, in request order. */
  held: z.array(z.string()),
});
export type SendNowRefusal = z.infer<typeof SendNowRefusalSchema>;

// --- session/reclaim -----------------------------------------------------
// The writer took its returned rows back (they are in its input now): drop
// `ids` from the session's `returned` (see the queue comment above). An id not
// there (unknown, already reclaimed) is ignored: a retry is a no-op success.
// Not gated by who asks (one token, one principal): a client reclaims only
// the ids it sent itself, or on a person's explicit act. Additive (an older
// daemon answers `MethodNotFound`, but it never reports `returned` either).

export const ReclaimParamsSchema = z.object({
  sessionId: SessionIdSchema,
  ids: z.array(z.string().min(1).max(128)).min(1),
});
export type ReclaimParams = z.infer<typeof ReclaimParamsSchema>;

export const ReclaimResultSchema = z.object({});
export type ReclaimResult = z.infer<typeof ReclaimResultSchema>;

// --- session/unqueue -----------------------------------------------------
// Take queued rows back before the model reads them (cancel, or edit = take
// back then enqueue again under a NEW id; docs/feat/queue-unqueue.md). Per id:
// `removed` — it was still undrained (or in `returned`, or a send-now waiting
// for the slot held it as a steer), and now it never reaches the model; a
// retry of a removed id answers `removed` again. `delivered` — anything else:
// drained already, a send-now's own prompt, or unknown; the client shows what
// really happened. Never `NoTurnRunning`. Not gated by who asks (one token,
// one principal, as `session/reclaim`). Additive: an older daemon answers
// `MethodNotFound`.

export const UnqueueParamsSchema = z.object({
  sessionId: SessionIdSchema,
  ids: z.array(z.string().min(1).max(128)).min(1),
});
export type UnqueueParams = z.infer<typeof UnqueueParamsSchema>;

export const UnqueueResultSchema = z.object({
  removed: z.array(z.string()),
  delivered: z.array(z.string()),
});
export type UnqueueResult = z.infer<typeof UnqueueResultSchema>;

// --- session/list --------------------------------------------------------
// The daemon's sessions, one page at a time (docs/feat/session-list.md). A
// read: it does not attach, and it moves no session's TTL clock. Order:
// `updatedAt` desc, then `sessionId` asc. `updatedAt` is the last change of the
// CONVERSATION (a turn starting or ending, a successful compaction, or
// creation) — opening, viewing or closing a session never reorders the list; a
// running session sits at its turn's start. Paging is keyset: `cursor` is a
// position, not an index, so it survives a closed session and a daemon
// restart, and skips or repeats no entry — assuming the daemon's clock does
// not step back (a stamp taken after a backward step is smaller). A session
// updated while paging moves above the cursor: it is not in later pages, it is
// at the top of the next listing. Additive (an older daemon answers
// `MethodNotFound`). The daemon may be a pod (not trusted, AGENTS §7): every
// string is bounded and control-free before anything reaches a UI.
// Any authenticated client may list (one token = one principal).

/** At most this many entries in one `session/list` page (and the max `limit`). */
export const MAX_SESSION_LIST = 200;

export const SessionListParamsSchema = z.object({
  /** Max entries in this page, 1..MAX_SESSION_LIST. Absent → MAX_SESSION_LIST. */
  limit: z.number().int().min(1).max(MAX_SESSION_LIST).optional(),
  /** Opaque: a previous page's `cursor`. Absent → the first (most recent) page. */
  cursor: z.string().min(1).optional(),
});
export type SessionListParams = z.infer<typeof SessionListParamsSchema>;

export const SessionListEntrySchema = z.object({
  sessionId: SessionIdSchema,
  /** The session's title (renamed / generated, else the first message). One line, no control characters, never empty ("(empty)" before the first prompt). */
  title: line(MAX_SESSION_TITLE),
  /** The directory the session's tools run against (the session's own: an archived one carries its record's). */
  cwd: line(4096),
  /** ms since epoch. */
  createdAt: z.number().int().nonnegative(),
  /** ms since epoch, the daemon's clock: the last conversation change. Never decreases while that clock does not step back. */
  updatedAt: z.number().int().nonnegative(),
  /** A turn or a compaction is running. */
  running: z.boolean(),
  /** Clients attached right now (the lister itself is not one). */
  attached: z.number().int().nonnegative(),
  /** Ended and kept, not loaded (`running: false`, `attached: 0`): `session/open{reopen}` reloads it. */
  archived: z.boolean(),
  /** The session's background work running now: shell jobs and sub-agents. Absent: an archived session, or an older daemon. */
  jobs: z.number().int().nonnegative().optional(),
  /** The session's armed scheduled wakes (a COUNT: the rows are the `schedules` list). Absent: an older daemon, or one that never holds a schedule. */
  schedules: z.number().int().nonnegative().optional(),
  /** Unanswered permission asks right now (a COUNT; a 0 is a fact the drawer reads). Absent: an older daemon. */
  asks: z.number().int().nonnegative().optional(),
  /** Workflow runs of this session live or waiting on the user (a COUNT). Absent: it runs no workflows, or an older daemon. */
  workflows: z.number().int().nonnegative().optional(),
  /** Pinned (`session/pin`). Absent: not pinned, or an older daemon. */
  pinned: z.literal(true).optional(),
  /**
   * Who is attached, by the client's OWN declared `clientInfo.name` (its
   * self-declaration decides no permission — display only, docs/feat/tentacle-ps.md
   * Design 3): `app` the phone (`tentacle-app`), `terminal` the CLI
   * (`tentacle` — so a `connect` from another laptop counts as one), `other`
   * anything else (an MCP/A2A attach declares no name).
   * The three sum to `attached`. Absent: an older daemon — a reader must then say
   * `N clients`, never guess a breakdown.
   */
  clients: z
    .object({
      app: z.number().int().nonnegative(),
      terminal: z.number().int().nonnegative(),
      other: z.number().int().nonnegative(),
    })
    .optional(),
});
export type SessionListEntry = z.infer<typeof SessionListEntrySchema>;

export const SessionListResultSchema = z.object({
  /** Most recently updated first; ties by `sessionId` ascending. */
  sessions: z.array(SessionListEntrySchema).max(MAX_SESSION_LIST),
  /** Present iff more entries follow: pass it back for the next page. */
  cursor: z.string().min(1).optional(),
  /**
   * The FIRST page only (no `cursor` asked): EVERY pinned session on the
   * daemon, live or archived, in list order — so a pin older than the loaded
   * pages still shows. Each also stays in its normal place in `sessions`
   * (paging is unchanged): dedupe by `sessionId`. Absent: none pinned, a
   * later page, or an older daemon.
   */
  pinned: z.array(SessionListEntrySchema).max(MAX_PINNED_SESSIONS).optional(),
});
export type SessionListResult = z.infer<typeof SessionListResultSchema>;
