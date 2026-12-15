/**
 * Pure mapping from the agent's local `AgentEvent` stream to the wire
 * `SessionUpdate` vocabulary (and the turn's `StopReason`). Kept pure and
 * table-ish so it can be unit-tested without sockets or an agent.
 */
import type {
  AgentEvent,
  AgentStopReason,
  BuiltinToolEntry,
  SessionCapabilities,
  SkillListing,
} from "@tentacle/agent";
import { type ToolResult, browserSwitchesOf, browserToolsEnabled } from "@tentacle/core";
import {
  type AttachmentRef,
  BLOCKING_UPDATE_TYPES,
  type ContentBlock,
  JsonRpcErrorCode,
  type KnownSessionUpdateParams,
  MAX_SKILL_CATALOG,
  MAX_SKILL_DESCRIPTION,
  MAX_SKILL_LIST,
  MAX_SKILL_PROBLEMS,
  MAX_TOOL_LIST,
  MAX_UNAVAILABLE_GROUPS,
  type PromptContentBlock,
  type SessionCapabilitiesWire,
  type SessionSkillsResult,
  type SessionToolsResult,
  type SessionUpdate,
  type SkillListEntry,
  SkillNameSchema,
  type SkillSummary,
  type StopReason,
  type ToolGroupUnavailable,
  UPDATE_CLASS,
  type UpdateClass,
  clientSupportsUpdate,
  text,
} from "@tentacle/protocol";
import { RpcError } from "@tentacle/transport";

/** MIME type used for the embedded unified-diff resource block. */
export const DIFF_MIME = "text/x-diff";
/** A user hook's intervention on a call (H1, docs/feat/hooks-core.md): `hook://<action>/<name>`, reason in `text`. */
export const HOOK_MIME = "application/x-tentacle-hook";

/** Control characters (C0, DEL, C1): never in a wire skill description. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching them is the point
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]+/g;

/**
 * The `/name` list (`session/skills` `slash`) from a session's `/name` skills:
 * always valid for `SkillSummarySchema` (the client rejects the whole result
 * otherwise) — a non-spec name is dropped, a description becomes one line
 * (control characters → a space, whitespace collapsed), cut to the limit;
 * an empty one drops the skill; at most `MAX_SKILL_CATALOG`, in order.
 */
export function toSkillCatalog(
  skills: readonly { readonly name: string; readonly description: string }[],
): SkillSummary[] {
  const out: SkillSummary[] = [];
  for (const { name, description } of skills) {
    if (out.length >= MAX_SKILL_CATALOG) {
      break;
    }
    const line = description.replace(CONTROL_CHARS, " ").replace(/\s+/g, " ").trim();
    const cut = line.slice(0, MAX_SKILL_DESCRIPTION).trimEnd();
    if (SkillNameSchema.safeParse(name).success && cut !== "") {
      out.push({ name, description: cut });
    }
  }
  return out;
}

/** One wire line: control characters → a space, whitespace collapsed, cut to `max`. */
export function wireLine(text: string, max: number): string {
  return text.replace(CONTROL_CHARS, " ").replace(/\s+/g, " ").trim().slice(0, max).trimEnd();
}

/**
 * The listing half of `session/skills` (docs/feat/skills-panel.md): always
 * valid for `SessionSkillsResultSchema` (the client rejects the whole result
 * otherwise) — every string one line cut to its cap, an entry left with an
 * empty one dropped; past `MAX_SKILL_LIST` skills one problem says how many
 * were left out; past `MAX_SKILL_PROBLEMS` problems the rest are counted.
 */
export function toSkillList(
  listing: SkillListing,
  disabledSkills: readonly string[] = [],
): Omit<SessionSkillsResult, "slash"> {
  const off = new Set(disabledSkills);
  const skills: SkillListEntry[] = [];
  for (const s of listing.skills.slice(0, MAX_SKILL_LIST)) {
    const name = wireLine(s.name, 256);
    const description = wireLine(s.description, MAX_SKILL_DESCRIPTION);
    const location = wireLine(s.location, 4096);
    if (name !== "" && description !== "" && location !== "") {
      skills.push({
        name,
        description,
        scope: s.scope,
        ...(s.builtin === true ? { builtin: true as const } : {}),
        user: s.user,
        model: s.model,
        ...(s.modelAfterReset === true ? { modelAfterReset: true } : {}),
        ...(off.has(s.name) ? { disabled: true as const } : {}),
        location,
      });
    }
  }
  const left = listing.skills.length - MAX_SKILL_LIST;
  const all = [
    ...(left > 0 ? [`${left} more skills not listed (at most ${MAX_SKILL_LIST})`] : []),
    ...listing.problems.map((p) => wireLine(p, 1000)).filter((p) => p !== ""),
  ];
  const problems = all.slice(0, MAX_SKILL_PROBLEMS);
  return { skills, problems, moreProblems: all.length - problems.length };
}

/**
 * A session's skills as `session/skills` answers them (docs/feat/skills-hot-reload.md):
 * the `/name` list (its `user` skills, `toSkillCatalog`) and the listing
 * (`toSkillList`), both from the ONE listing the session's activator was
 * built with — so the list and what `session/prompt{skill}` accepts agree.
 */
export function toSessionSkills(
  listing: SkillListing,
  disabledSkills: readonly string[] = [],
): SessionSkillsResult {
  return {
    slash: toSkillCatalog(listing.skills.filter((s) => s.user)),
    ...toSkillList(listing, disabledSkills),
  };
}

/**
 * `session/tools` (docs/feat/tool-toggles.md D6): the registered built-ins as
 * the wire carries them, at most `MAX_TOOL_LIST` (the schema's bound), plus the
 * groups this host has no tools for and why (docs/fix/browser-tools-need-extension.md):
 * capped to `MAX_UNAVAILABLE_GROUPS` on the same bound, because a daemon may be
 * a pod and its text is display only.
 */
export function toSessionTools(
  entries: readonly BuiltinToolEntry[],
  unavailable: readonly ToolGroupUnavailable[] = [],
): SessionToolsResult {
  return {
    tools: entries.slice(0, MAX_TOOL_LIST).map((e) => ({ ...e })),
    ...(unavailable.length > 0
      ? { unavailable: unavailable.slice(0, MAX_UNAVAILABLE_GROUPS).map((u) => ({ ...u })) }
      : {}),
  };
}

/** The words for a browser set up AFTER the session was built (daemon-derived). */
export const BROWSER_SET_UP_LATER = "set up after this session started — start a new session";

/**
 * The unavailable groups of ONE built agent (docs/fix/browser-tools-need-extension.md):
 * the host's own list minus the groups this agent DID register, plus the
 * daemon-derived browser line when the host has the user's Chrome but this
 * session's build registered no browser tools (setup run after it started).
 * Empty → nothing to say.
 */
export function unavailableGroupsFor(
  entries: readonly BuiltinToolEntry[],
  host: readonly ToolGroupUnavailable[],
  hostHasBrowser: boolean,
): ToolGroupUnavailable[] {
  const registered = new Set<string>();
  for (const entry of entries) {
    if (entry.group !== undefined) registered.add(entry.group);
  }
  const out = host.filter((u) => !registered.has(u.group));
  if (hostHasBrowser && !registered.has("browser") && !out.some((u) => u.group === "browser")) {
    out.push({ group: "browser", reason: BROWSER_SET_UP_LATER });
  }
  return out;
}

/**
 * A session's switches as the wire carries them (fresh arrays: the state stays
 * immutable). `browser` only when the session's host has the user's Chrome
 * (B5b: its presence is the UIs' availability signal); its `enabled` is the
 * PROJECTION of the `browser` tool group, never stored twice.
 */
export function toWireCapabilities(
  state: SessionCapabilities,
  browserAvailable = false,
): SessionCapabilitiesWire {
  return {
    disabledMcp: [...state.disabledMcp],
    disabledSkills: [...state.disabledSkills],
    disabledTools: [...state.disabledTools],
    ...(browserAvailable
      ? { browser: { enabled: browserToolsEnabled(state), ...browserSwitchesOf(state) } }
      : {}),
  };
}

/**
 * Wire switches (a client's seed, a log entry) as the agent's state: an absent
 * `disabledTools` (an older peer or log) reads as none off. A `browser` is read
 * as it says (`enabled` ignored: it is a projection) — the daemon's
 * `normalizeCapabilities` is what never lets it apply (B5b).
 */
export function fromWireCapabilities(wire: SessionCapabilitiesWire): SessionCapabilities {
  return {
    disabledMcp: wire.disabledMcp,
    disabledSkills: wire.disabledSkills,
    disabledTools: wire.disabledTools ?? [],
    ...(wire.browser
      ? { browser: { secrets: wire.browser.secrets, actions: wire.browser.actions } }
      : {}),
  };
}

/** Flatten a prompt's content blocks to the plain-text the agent loop consumes. */
export function contentToText(content: readonly ContentBlock[]): string {
  return content
    .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}

/**
 * A prompt's two halves (docs/feat/attachments-prompt.md D3): its text, joined
 * like `contentToText`, and its image refs in the order named. The refs are
 * resolved where the model runs — never here.
 */
export function splitPrompt(content: readonly PromptContentBlock[]): {
  readonly text: string;
  readonly refs: AttachmentRef[];
} {
  const texts: string[] = [];
  const refs: AttachmentRef[] = [];
  for (const block of content) {
    if (block.type === "text") {
      texts.push(block.text);
    } else if (block.type === "attachment") {
      refs.push(block.ref);
    } else {
      // Dropping the block silently would let the model answer as if it had
      // seen the image (parent `session-reattach` point 18).
      throw new RpcError(
        JsonRpcErrorCode.InvalidParams,
        `only text and attachment content is supported (got ${block.type}); send an image as { type: "attachment", ref }`,
      );
    }
  }
  return { text: texts.join("\n"), refs };
}

/**
 * Reject a prompt with any non-text block. The agent loop is text-only until
 * attachments land; dropping the block silently would let the model answer as
 * if it had seen the image (parent `session-reattach` point 18).
 */
export function assertTextOnly(content: readonly ContentBlock[]): void {
  const other = content.find((b) => b.type !== "text");
  if (other) {
    throw new RpcError(
      JsonRpcErrorCode.InvalidParams,
      `only text content is supported (got ${other.type}); see docs/eval/attachments.md`,
    );
  }
}

/** One `session/update` frame: `mandatory: true` iff the update's class is mandatory or blocking, else omitted. */
export function toUpdateParams(
  sessionId: string,
  seq: number,
  update: SessionUpdate,
  classes: Readonly<Record<SessionUpdate["type"], UpdateClass>> = UPDATE_CLASS,
): KnownSessionUpdateParams {
  return classes[update.type] !== "display"
    ? { sessionId, seq, mandatory: true, update }
    : { sessionId, seq, update };
}

export function stopReasonToProtocol(reason: AgentStopReason): StopReason {
  switch (reason) {
    case "end_turn":
      return "end_turn";
    case "cancelled":
      return "cancelled";
    case "max_iterations":
      return "max_iterations";
    case "max_token_budget":
      return "max_token_budget";
  }
}

function safeParseArgs(args: string): unknown {
  if (args.trim() === "") {
    return {};
  }
  try {
    return JSON.parse(args);
  } catch {
    return args;
  }
}

/**
 * Content blocks for a completed tool result. A structured diff rides as a
 * `resource` block (`text/x-diff`) so a remote client can render the same
 * git-style diff the local TUI does.
 */
export function toolResultContent(result: ToolResult): ContentBlock[] {
  const blocks: ContentBlock[] = [];
  if (result.content.trim() !== "") {
    blocks.push(text(result.content));
  }
  if (result.details?.kind === "diff") {
    blocks.push({
      type: "resource",
      uri: `diff://${result.details.path}`,
      mimeType: DIFF_MIME,
      text: result.details.patch,
    });
  }
  if (result.hook) {
    blocks.push({
      type: "resource",
      uri: `hook://${result.hook.action}/${result.hook.name}`,
      mimeType: HOOK_MIME,
      ...(result.hook.reason !== undefined ? { text: result.hook.reason } : {}),
    });
  }
  return blocks;
}

/**
 * Map one `AgentEvent` to a `SessionUpdate`, or `null` for events that are not
 * streamed as-is. `turn_end` is `null` here: `HostedSession` owns the turn
 * bracket (`turn_start`/`turn_end`, tagged with the client's `turnId`), and
 * consumes `history_commit` (the snapshot cut) and `context_reset` (the
 * barrier: `history_replaced`, then the new history through the snapshot)
 * itself.
 */
export function eventToUpdate(event: AgentEvent): SessionUpdate | null {
  switch (event.type) {
    case "text":
      return { type: "agent_message_chunk", content: text(event.delta) };
    case "reasoning":
      return { type: "agent_thought_chunk", content: text(event.delta) };
    case "tool_start":
      return {
        type: "tool_call",
        toolCallId: event.id,
        title: event.name,
        status: "in_progress",
        rawInput: safeParseArgs(event.arguments),
      };
    case "tool_result":
      return {
        type: "tool_call_update",
        toolCallId: event.id,
        status: event.result.isError ? "failed" : "completed",
        content: toolResultContent(event.result),
        ...(event.result.spill ? { spill: event.result.spill } : {}),
        // `present`'s card (docs/feat/model-artifacts.md D1): a free field, so an
        // older client drops it and shows the tool's text.
        ...(event.result.details?.kind === "artifact"
          ? { artifact: event.result.details.artifact }
          : {}),
        ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
        ...(event.result.denialReply !== undefined
          ? { denialReply: event.result.denialReply }
          : {}),
      };
    case "usage":
      return {
        type: "agent_usage",
        promptTokens: event.usage.promptTokens,
        completionTokens: event.usage.completionTokens,
      };
    // A steering message was injected into the running turn; the client drops
    // the optimistic ⏳ entry of that id. Covers both injection points in
    // the agent loop (the per-round drain and the late-steer before turn_end).
    case "steer":
      return {
        type: "steer",
        text: event.text,
        ...(event.id ? { id: event.id } : {}),
        ...(event.attachments !== undefined && event.attachments.length > 0
          ? { attachments: [...event.attachments] }
          : {}),
        ...(event.media !== undefined && event.media.length > 0 ? { media: [...event.media] } : {}),
      };
    case "context_note":
      return { type: "context_note", text: event.text, reason: event.reason };
    // The reply was refused as a leaked DSML tool call (its own display kind: an
    // older client skips it as `unsupported`, docs/fix/deepseek-dsml-leak.md).
    case "dsml_leak":
      return { type: "dsml_leak", text: event.text };
    case "privacy_notice":
      // Display only (docs/feat/mobile-sensors-tools.md D5): nothing waits on it.
      return { type: "privacy_notice", text: event.text };
    // A cut reply / a trimmed or compacted context: notices only. `outcome` is
    // the LOOP's fact, never re-derived by a frontend (docs/feat/context-turn-notice.md).
    case "turn_notice":
      return {
        type: "turn_notice",
        cause: event.cause,
        action: event.action,
        outcome: event.outcome,
        ...(event.before !== undefined ? { before: event.before } : {}),
        ...(event.after !== undefined ? { after: event.after } : {}),
      };
    case "empty_turn":
      return { type: "empty_turn" };
    // The model was sent a repaired copy of the history; display only, and the
    // daemon keeps only the first per session (docs/feat/history-validity-invariant.md).
    case "history_repaired":
      return {
        type: "history_repaired",
        invalidArguments: event.invalidArguments,
        unansweredCalls: event.unansweredCalls,
        orphanResults: event.orphanResults,
      };
    // Nested sub-agent progress rides one display update keyed by the parent call
    // (docs/feat/subagent-progress-wire.md); the final report rides tool_call_update.
    case "subagent_start":
      return {
        type: "tool_progress",
        toolCallId: event.id,
        kind: "subagent_start",
        agentType: event.agentType,
        description: event.description,
      };
    case "subagent_tool":
      return {
        type: "tool_progress",
        toolCallId: event.id,
        kind: "subagent_tool",
        label: event.label,
      };
    case "subagent_usage":
      return {
        type: "tool_progress",
        toolCallId: event.id,
        kind: "subagent_usage",
        promptTokens: event.promptTokens,
        completionTokens: event.completionTokens,
      };
    case "subagent_end":
      return {
        type: "tool_progress",
        toolCallId: event.id,
        kind: "subagent_end",
        toolUses: event.toolUses,
        stopReason: event.stopReason,
        ...(event.agentId !== undefined ? { agentId: event.agentId } : {}),
      };
    case "tool_phase":
      return { type: "tool_call_phase", toolCallId: event.id, phase: event.phase };
    // A background-job exit isn't streamed to remote clients yet (the
    // model still gets its injected note server-side, so behaviour is correct).
    case "background_exit":
    case "history_commit":
    case "context_reset":
    case "turn_end":
      return null;
  }
}

/**
 * The frame as one client receives it: a BLOCKING update its client did not
 * declare at `initialize` goes WITHOUT `mandatory` (it shows `unsupported` and
 * never fails or cancels the shared turn); `seq` is unchanged, so the stream
 * stays contiguous (docs/feat/protocol-v10-forward-compat.md).
 */
export function frameFor(
  params: KnownSessionUpdateParams,
  declared: readonly string[] | undefined,
): KnownSessionUpdateParams {
  const type = params.update.type;
  if (
    params.mandatory &&
    BLOCKING_UPDATE_TYPES.has(type) &&
    !clientSupportsUpdate(declared, type)
  ) {
    const { mandatory: _drop, ...display } = params;
    return display;
  }
  return params;
}
