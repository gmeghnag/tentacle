/**
 * Every ACP shape decision `tentacle acp` makes (acp-adapter-daemon step 5):
 * PURE, React-free, table-tested — the wiring in `acp.ts` only pumps frames.
 *
 * The SDK is imported for TYPES only: `acp.ts` is the one module that loads it
 * at runtime (F18), and every value the wire sees is built here.
 *
 * Display strings that came from the daemon (a tool's output, a notice) pass
 * through `untrustedText` first: an editor renders them, and this process is
 * the daemon's client, not its echo chamber. Model prose and the user's
 * prompt are sanitised (`streamText`), not flattened: spacing and newlines stay.
 */
import type {
  ContentBlock,
  InitializeRequest,
  InitializeResponse,
  NewSessionRequest,
  PermissionOption,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionConfigOption,
  SessionConfigSelectOption,
  SessionConfigSelectOptions,
  SessionInfo,
  SessionModeState,
  SessionUpdate,
  StopReason,
  ToolCallLocation,
  ToolCallUpdate,
  ToolKind,
} from "@agentclientprotocol/sdk";
import type { AgentEvent, AgentStopReason } from "@tentacle/agent";
import type { BackgroundExitNotice, EndReason } from "@tentacle/client";
import type { McpServerConfig } from "@tentacle/config";
import {
  type AskView,
  type ChatMessage,
  DISMISSED,
  type PermissionRequest,
  type PermissionResponse,
  formatBytes,
  quickOf,
} from "@tentacle/core";
import {
  IMAGE_MIME_TYPES,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_IMAGE_BYTES,
  type ModelsResult,
  type SessionListEntry,
  isKnownImageType,
} from "@tentacle/protocol";
import { streamText, untrustedText } from "./untrusted-text.ts";

/** ACP's stable v1 protocol version (the SDK's own `PROTOCOL_VERSION`). */
export const ACP_PROTOCOL_VERSION = 1;

/** One `agent_task` call's ACP child session (v2d): a progress view, never a transcript. */
export interface ChildSession {
  /** The child's ACP session id (`<parent uid>.sa.<call id>`), never a tentacle uid. */
  readonly sessionId: string;
  /** The `sa-N` it became once it MOVED to the background (undefined while foreground). */
  background?: string;
  /** Its foreground work is still running: `settleChildren` closes it at the turn's end. */
  open: boolean;
}

/** What the pump remembers between events of ONE turn (F1 and `usage_update`). */
export interface MapState {
  /** Every `tool_call` announced this turn, by id: an ask cites one as its "inline" update. */
  readonly announced: Map<string, ToolCallUpdate>;
  /** The client declared `session.notices` (F12): a notice update is allowed. */
  readonly notices: boolean;
  /** The session's context window, when the laptop knows it (`usage_update.size`). */
  readonly contextWindow?: number;
  /** The client declared `subagents` (v2d): a child session may be announced. */
  readonly subagents: boolean;
  /** Each `agent_task` call's child session, by the parent tool-call id. */
  readonly children: Map<string, ChildSession>;
  /** A backgrounded child's `sa-N` → its parent `agent_task` call id. */
  readonly byAgentId: Map<string, string>;
  /** The parent session uid the child ids are built from (never sent to the daemon). */
  readonly parentUid: string;
}

export function newMapState(
  notices: boolean,
  contextWindow?: number,
  subagents = false,
  parentUid = "parent",
): MapState {
  return {
    announced: new Map(),
    notices,
    subagents,
    children: new Map(),
    byAgentId: new Map(),
    parentUid,
    ...(contextWindow === undefined ? {} : { contextWindow }),
  };
}

/** The `initialize` answer: no config read, no dial (F7). */
export function agentInfo(version: string, place: AcpPlaceKind = "daemon"): InitializeResponse {
  return {
    protocolVersion: ACP_PROTOCOL_VERSION,
    agentCapabilities: {
      // v1b: list, resume and close; v2e: load, with a replay (this SDK
      // declares `load` through `loadSession` alone — no session capability).
      loadSession: true,
      sessionCapabilities: { list: {}, resume: {}, close: {} },
      // acp-images: an editor's pasted image rides the blob/`attachment` path
      // the TUI already uses; a session whose model has no vision refuses it
      // at prompt time with the daemon's reason (never silently).
      promptCapabilities: { image: true, audio: false, embeddedContext: true },
      // acp-in-process (F16): only the local place attaches the editor's MCP
      // servers — stdio always, http too; tentacle has no SSE transport.
      ...(place === "local" ? { mcpCapabilities: { http: true, sse: false } } : {}),
    },
    // No authentication: the model is reached through the config's own keys.
    authMethods: [],
    agentInfo: { name: "tentacle", version },
  };
}

/** Where `tentacle acp` runs its sessions: the project's daemon, or this process (`--local`). */
export type AcpPlaceKind = "daemon" | "local";

/** The mode ids (OD1): tentacle has one switch, so exactly two, and no invented plan mode. */
export const ACP_MODE_DEFAULT = "default";
export const ACP_MODE_AUTO_ACCEPT = "auto-accept";

/** `modes` on a `session/new`, `session/load` or `session/resume` answer. */
export function modeState(on: boolean): SessionModeState {
  return {
    currentModeId: on ? ACP_MODE_AUTO_ACCEPT : ACP_MODE_DEFAULT,
    availableModes: [
      { id: ACP_MODE_DEFAULT, name: "Ask", description: "every tool call is asked" },
      {
        id: ACP_MODE_AUTO_ACCEPT,
        name: "Auto-accept",
        description: "tool calls the session may auto-accept run without asking",
      },
    ],
  };
}

/** An ACP mode id → the switch's value; `undefined` = unknown (the caller answers `-32602`). */
export function modeOf(modeId: string): boolean | undefined {
  if (modeId === ACP_MODE_DEFAULT) {
    return false;
  }
  if (modeId === ACP_MODE_AUTO_ACCEPT) {
    return true;
  }
  return undefined;
}

/** The `configOptions` ids: the same switch, and the model a daemon place may switch. */
export const MODE_CONFIG_ID = "mode";
export const MODEL_CONFIG_ID = "model";
/** `set_config_option{model}`'s value for the run's start model (`/model default`). */
export const DEFAULT_MODEL_VALUE = "default";

/** A model switch as `setModel` takes it: the start, an entry's name, or a discovered pick. */
export type ModelPick = string | { readonly provider: string; readonly id: string } | null;

/**
 * OD2: the switch in BOTH shapes — ACP `modes` and a `mode` config option — over
 * one value. `models` undefined: the local place advertises no model option
 * (OD4), so its editor cannot ask for one it cannot honour.
 */
export function configOptions(
  autoAccept: boolean,
  models: ModelsResult | null | undefined,
): SessionConfigOption[] {
  const options: SessionConfigOption[] = [
    {
      id: MODE_CONFIG_ID,
      name: "Mode",
      category: "mode",
      type: "select",
      currentValue: autoAccept ? ACP_MODE_AUTO_ACCEPT : ACP_MODE_DEFAULT,
      options: [
        { value: ACP_MODE_DEFAULT, name: "Ask" },
        { value: ACP_MODE_AUTO_ACCEPT, name: "Auto-accept" },
      ],
    },
  ];
  if (models !== null && models !== undefined) {
    options.push(modelOption(models));
  }
  return options;
}

/** The value `models` is actually on: the discovered pick, the active entry, else the start. */
function currentModelValue(models: ModelsResult): string {
  const target = models.activeTarget;
  if (target !== undefined) {
    return `${target.provider}/${target.id}`;
  }
  // An entry the session switched to (`set_model`) is a listed value by name.
  if (models.active !== null) {
    return models.active;
  }
  if (models.startTarget !== undefined) {
    return `${models.startTarget.provider}/${models.startTarget.id}`;
  }
  return models.start.entry ?? DEFAULT_MODEL_VALUE;
}

/**
 * The `model` option: `default` (the start model), the config's entries, then
 * the catalogue's groups. A selected value the list does not carry is ADDED,
 * so the editor never renders a current value no row names.
 */
function modelOption(models: ModelsResult): SessionConfigOption {
  const current = currentModelValue(models);
  const configured: SessionConfigSelectOption[] = [
    {
      value: DEFAULT_MODEL_VALUE,
      name: `Default (${untrustedText(models.start.entry ?? models.start.model)})`,
    },
    ...models.entries.map((entry) => ({ value: entry.name, name: untrustedText(entry.name) })),
  ];
  const groups = models.groups ?? [];
  const rows: Array<{ readonly value: string }> =
    groups.length === 0
      ? configured
      : groups.flatMap((group) =>
          group.models.map((row) => ({ value: `${group.provider}/${row.id}` })),
        );
  const missing = [...configured.map((o) => o.value), ...rows.map((r) => r.value)].includes(current)
    ? []
    : [{ value: current, name: untrustedText(current) }];
  let options: SessionConfigSelectOptions;
  if (groups.length === 0) {
    options = [...configured, ...missing];
  } else {
    options = [
      { group: "configured", name: "Configured", options: [...configured, ...missing] },
      ...groups.map((group) => ({
        group: untrustedText(group.provider),
        name: untrustedText(group.provider),
        options: group.models.map((row) => ({
          value: `${group.provider}/${row.id}`,
          name: untrustedText(row.alias === undefined ? row.id : `${row.alias} (${row.id})`),
          ...(row.description === undefined ? {} : { description: untrustedText(row.description) }),
        })),
      })),
    ];
  }
  return {
    id: MODEL_CONFIG_ID,
    name: "Model",
    category: "model",
    type: "select",
    currentValue: current,
    options,
  };
}

/**
 * A `set_config_option{model}` value → `setModel`'s argument. `undefined` = not
 * a value this session's list carries (the caller answers `-32602`).
 */
export function modelPickOf(
  value: string,
  models: ModelsResult | null | undefined,
): ModelPick | undefined {
  if (value === DEFAULT_MODEL_VALUE) {
    return null;
  }
  if (models === null || models === undefined) {
    return undefined;
  }
  if (models.entries.some((entry) => entry.name === value)) {
    return value;
  }
  for (const group of models.groups ?? []) {
    for (const row of group.models) {
      if (`${group.provider}/${row.id}` === value) {
        return { provider: group.provider, id: row.id };
      }
    }
  }
  return undefined;
}

/** An ACP `session/new`'s `mcpServers` entry, as the SDK validated it. */
export type AcpMcpServer = NewSessionRequest["mcpServers"][number];

export interface McpServersOf {
  /** The editor's servers in tentacle's config shape, by name. */
  readonly servers: Record<string, McpServerConfig>;
  /** Every entry not attached, and why (never dropped in silence). */
  readonly refused: readonly { readonly name: string; readonly why: string }[];
}

const pairsOf = (
  pairs: readonly { readonly name: string; readonly value: string }[],
): Record<string, string> => Object.fromEntries(pairs.map((pair) => [pair.name, pair.value]));

/**
 * F16/OD5: the editor's MCP servers in the config's shape. `sse` is refused
 * (no SSE transport); so is a name the config already uses (the config wins)
 * or one the editor sent twice. Unknown ACP fields are not carried.
 */
export function mcpServersOf(
  editor: readonly AcpMcpServer[],
  configured: Readonly<Record<string, unknown>>,
): McpServersOf {
  const servers: Record<string, McpServerConfig> = {};
  const refused: { name: string; why: string }[] = [];
  for (const entry of editor) {
    const name = entry.name;
    if (Object.hasOwn(configured, name)) {
      refused.push({ name, why: "the config already has an MCP server of this name" });
      continue;
    }
    if (Object.hasOwn(servers, name)) {
      refused.push({ name, why: "the editor sent this name twice" });
      continue;
    }
    if ("type" in entry && entry.type === "sse") {
      refused.push({ name, why: "SSE MCP servers are not supported" });
      continue;
    }
    if ("type" in entry && entry.type === "http") {
      servers[name] = {
        type: "http",
        url: entry.url,
        ...(entry.headers.length === 0 ? {} : { headers: pairsOf(entry.headers) }),
      };
      continue;
    }
    if ("command" in entry) {
      servers[name] = {
        type: "stdio",
        command: entry.command,
        ...(entry.args.length === 0 ? {} : { args: [...entry.args] }),
        ...(entry.env.length === 0 ? {} : { env: pairsOf(entry.env) }),
      };
      continue;
    }
    refused.push({ name, why: "an MCP server of an unknown kind" });
  }
  return { servers, refused };
}

/** One laptop session file's summary as ACP's `SessionInfo` (untrusted-safe, ISO time). */
export function localSessionInfoOf(summary: {
  readonly id: string;
  readonly cwd: string;
  readonly updatedAt: number;
  readonly title: string | { readonly text: string };
}): SessionInfo {
  const title = typeof summary.title === "string" ? summary.title : summary.title.text;
  return {
    sessionId: summary.id,
    cwd: untrustedText(summary.cwd),
    ...(title === "" ? {} : { title: untrustedText(title) }),
    updatedAt: new Date(summary.updatedAt).toISOString(),
  };
}

/** F12: only a client that declared `session.notices` may be sent one. */
export function noticesAdvertised(capabilities: InitializeRequest["clientCapabilities"]): boolean {
  return capabilities?.session?.notices !== undefined && capabilities.session.notices !== null;
}

/** v2d: only a client that declared `subagents` may be sent a child session. */
export function subagentsAdvertised(
  capabilities: InitializeRequest["clientCapabilities"],
): boolean {
  return capabilities?.subagents !== undefined && capabilities.subagents !== null;
}

/** One daemon `session/list` entry as ACP's own `SessionInfo` (untrusted-safe, ISO time). */
export function sessionInfoOf(entry: SessionListEntry): SessionInfo {
  return {
    sessionId: entry.sessionId,
    cwd: untrustedText(entry.cwd),
    ...(entry.title === undefined ? {} : { title: untrustedText(entry.title) }),
    updatedAt: new Date(entry.updatedAt).toISOString(),
  };
}

/** The one line a `job_end` or a session ending elsewhere says (never dropped). */
export function activityLine(
  activity:
    | { readonly kind: "job_end"; readonly exit: BackgroundExitNotice }
    | { readonly kind: "closed"; readonly reason: EndReason },
): string {
  if (activity.kind === "job_end") {
    const exit = activity.exit;
    return exit.agent === undefined
      ? untrustedText(
          `background job ${exit.jobId} exited (${exit.status}${exit.exitCode === null ? "" : ` · code ${exit.exitCode}`})`,
        )
      : untrustedText(`sub-agent ${exit.jobId} finished (${exit.agent.stopReason})`);
  }
  switch (activity.reason) {
    case "closed":
      return "this session was closed on another client";
    case "deleted":
      return "this session was deleted on another client";
    case "gone":
      return "this session is gone: the daemon no longer holds it";
  }
}

/** One image a prompt carries: the bytes an entry point attaches, never a URI. */
export interface PromptImage {
  readonly mimeType: string;
  readonly bytes: Uint8Array;
}

export type PromptParts =
  | {
      readonly ok: true;
      readonly text: string;
      readonly skill?: string;
      readonly images: readonly PromptImage[];
    }
  /** The prompt cannot be flattened; `what` names the block and why. */
  | { readonly ok: false; readonly what: string };

/** Strict base64: the alphabet, `=` padding only at the end, whole 4-character groups. */
function isBase64(data: string): boolean {
  if (data.length === 0 || data.length % 4 !== 0) {
    return false;
  }
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  // A linear scan, not a backtracking pattern: an editor pastes multi-megabyte
  // lines, and a group-repeating regexp fails on them in this engine.
  for (let i = 0; i < data.length - padding; i++) {
    const c = data.charCodeAt(i);
    const ok =
      (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 43 || c === 47;
    if (!ok) {
      return false;
    }
  }
  return true;
}

/** One `image` block's bytes, or why it cannot be taken (`what` names it). */
function imageOf(
  block: Extract<ContentBlock, { type: "image" }>,
): { readonly image: PromptImage } | { readonly what: string } {
  const type = untrustedText(block.mimeType);
  if (!isKnownImageType(block.mimeType)) {
    return { what: `an image of type ${type}; supported: ${IMAGE_MIME_TYPES.join(", ")}` };
  }
  const data = block.data;
  if (data === "") {
    return { what: `an empty ${type} image` };
  }
  if (!isBase64(data)) {
    return { what: `${type} image data that is not base64` };
  }
  // The size is known from the base64 length: a 20 MB image is refused before
  // its bytes are ever decoded (or uploaded).
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  const size = (data.length / 4) * 3 - padding;
  if (size > MAX_IMAGE_BYTES) {
    return {
      what: `an image of ${formatBytes(size)}, over the ${formatBytes(MAX_IMAGE_BYTES)} limit`,
    };
  }
  return {
    image: { mimeType: block.mimeType, bytes: new Uint8Array(Buffer.from(data, "base64")) },
  };
}

/**
 * What a prompt block list becomes (F14, acp-images): text as it is, an embedded
 * `resource`'s text appended, a leading `/name` turned into `{skill}`, and every
 * `image` block's bytes (checked here, so a refusal costs no frame). An audio or
 * binary resource block is refused by name — never dropped. `uri` is ignored and
 * no `name` is taken from the editor, so no editor string reaches a stored
 * record; the ref is labelled by its mime.
 */
export function promptParts(blocks: readonly ContentBlock[]): PromptParts {
  const parts: string[] = [];
  const images: PromptImage[] = [];
  for (const block of blocks) {
    if (block.type === "text") {
      parts.push(block.text);
    } else if (block.type === "resource") {
      const resource = block.resource;
      if ("text" in resource && typeof resource.text === "string") {
        parts.push(resource.text);
      } else {
        return { ok: false, what: "a binary resource" };
      }
    } else if (block.type === "resource_link") {
      // The link names a file the daemon can read itself: keep the reference.
      parts.push(`${block.name ?? block.uri} (${block.uri})`);
    } else if (block.type === "image") {
      const checked = imageOf(block);
      if ("what" in checked) {
        return { ok: false, what: checked.what };
      }
      images.push(checked.image);
    } else {
      const article = block.type === "audio" ? "an" : "a";
      return { ok: false, what: `${article} ${block.type} block` };
    }
  }
  if (images.length > MAX_ATTACHMENTS_PER_MESSAGE) {
    return {
      ok: false,
      what: `${images.length} images (at most ${MAX_ATTACHMENTS_PER_MESSAGE} per prompt)`,
    };
  }
  const raw = parts.join("\n");
  const skill = /^\/([A-Za-z0-9_-]+)(?:\s|$)/.exec(raw);
  if (skill === null) {
    return raw.trim() === "" && images.length === 0
      ? { ok: false, what: "an empty prompt" }
      : { ok: true, text: raw, images };
  }
  const text = raw.slice(skill[0].length);
  return text.trim() === ""
    ? { ok: true, text: raw, skill: skill[1], images }
    : { ok: true, text, skill: skill[1], images };
}

const KINDS: Readonly<Record<string, ToolKind>> = {
  fs_read: "read",
  fs_write: "edit",
  fs_edit: "edit",
  fs_multi_edit: "edit",
  shell: "execute",
  search: "search",
  agent_task: "other",
};

/** A tool name → ACP's icon/UI category. An unknown (a plugin's) tool is `other`. */
export function kindOf(name: string): ToolKind {
  if (KINDS[name] !== undefined) {
    return KINDS[name];
  }
  if (name.startsWith("browser_")) {
    return "other";
  }
  if (name.startsWith("web_")) {
    return "fetch";
  }
  return "other";
}

/** The files a call touches (ACP "follow-along"), from its own arguments. */
export function locationsOf(args: unknown): ToolCallLocation[] {
  let parsed: unknown = args;
  if (typeof args === "string") {
    try {
      parsed = JSON.parse(args);
    } catch {
      return [];
    }
  }
  if (typeof parsed !== "object" || parsed === null) {
    return [];
  }
  const record = parsed as Record<string, unknown>;
  const found: ToolCallLocation[] = [];
  for (const key of ["path", "file", "target"]) {
    const value = record[key];
    if (typeof value === "string" && value !== "") {
      found.push({ path: untrustedText(value) });
    }
  }
  if (Array.isArray(record.paths)) {
    for (const value of record.paths) {
      if (typeof value === "string" && value !== "") {
        found.push({ path: untrustedText(value) });
      }
    }
  }
  return found;
}

const lineBlock = (text: string) => ({ type: "text" as const, text: untrustedText(text) });
/** Model prose / the user's prompt: hazards removed, spacing and newlines kept. */
const streamBlock = (text: string) => ({ type: "text" as const, text: streamText(text) });

/** One live update for a client that may receive notices, else an agent message. */
export function outOfTurn(text: string, state: MapState): SessionUpdate {
  const safe = untrustedText(text);
  if (state.notices) {
    return {
      sessionUpdate: "notice",
      severity: "info",
      title: safe,
      message: safe,
    } as SessionUpdate;
  }
  return { sessionUpdate: "agent_message_chunk", content: lineBlock(safe) };
}

/** A tool's row title: its name and the file it names, if any. */
export function toolTitle(name: string, args: unknown): string {
  const where = locationsOf(args)[0]?.path;
  return where === undefined ? name : `${name} ${where}`;
}

/** A child map never grows past this many calls (a long session's map stays bounded). */
export const CHILD_MAP_LIMIT = 64;

/** The ACP session id of one `agent_task` call's child: deterministic, never a tentacle uid. */
export function childSessionId(state: MapState, callId: string): string {
  return `${state.parentUid}.sa.${callId}`;
}

/** The oldest settled child is evicted at the cap; with none settled, the oldest outright. */
function evictChild(state: MapState): void {
  let settled: string | undefined;
  for (const [callId, child] of state.children) {
    if (!child.open) {
      settled = callId;
      break;
    }
  }
  const callId = settled ?? state.children.keys().next().value;
  if (callId === undefined) {
    return;
  }
  const child = state.children.get(callId);
  if (child?.background !== undefined) {
    state.byAgentId.delete(child.background);
  }
  state.children.delete(callId);
}

/** The child entry for a call, reused on a replay (an upsert, never a second id). */
function openChild(state: MapState, callId: string): ChildSession {
  const known = state.children.get(callId);
  if (known !== undefined) {
    known.open = true;
    return known;
  }
  if (state.children.size >= CHILD_MAP_LIMIT) {
    evictChild(state);
  }
  const child: ChildSession = { sessionId: childSessionId(state, callId), open: true };
  state.children.set(callId, child);
  return child;
}

/** A sub-agent's stop reason in ACP's vocabulary (no error body: the event carries none). */
export function childStopReason(reason: string): string | { readonly stopReason: "error" } {
  switch (reason) {
    case "end_turn":
      return "end_turn";
    case "cancelled":
      return "cancelled";
    case "max_iterations":
      return "max_turn_requests";
    case "max_token_budget":
      return "max_tokens";
    case "error":
      return { stopReason: "error" };
    default:
      return untrustedText(reason);
  }
}

/** The child's idle snapshot at the end of its foreground work. */
function idleChild(child: ChildSession, stop: string): SessionUpdate {
  return {
    sessionUpdate: "subagent_update",
    sessionId: child.sessionId,
    state: { state: "idle", stopReason: childStopReason(stop) },
  } as SessionUpdate;
}

/** The summary line a child's end shows, on the parent call and (v2d) in the child session. */
const endSummary = (event: Extract<AgentEvent, { type: "subagent_end" }>): string =>
  `sub-agent ended (${event.stopReason}) · ${event.toolUses} tool use${event.toolUses === 1 ? "" : "s"}`;

/** One update addressed to a child session (v2d): the caller sends it after the parent list. */
export interface ChildUpdate {
  readonly sessionId: string;
  readonly update: SessionUpdate;
}

/**
 * v2d: the updates addressed to a CHILD session. The events carry only a
 * label, never a call id/status/result, so the child's progress is a message
 * chunk — a progress view, not a transcript.
 */
export function childUpdates(event: AgentEvent, state: MapState): ChildUpdate[] {
  if (!state.subagents || (event.type !== "subagent_tool" && event.type !== "subagent_end")) {
    return [];
  }
  const child = state.children.get(event.id);
  if (child === undefined) {
    return [];
  }
  const update: SessionUpdate =
    event.type === "subagent_tool"
      ? {
          sessionUpdate: "agent_message_chunk",
          // One line, then a break so consecutive labels never run together.
          content: { type: "text", text: `${untrustedText(event.label)}\n` },
        }
      : { sessionUpdate: "agent_message_chunk", content: lineBlock(endSummary(event)) };
  return [{ sessionId: child.sessionId, update }];
}

/**
 * v2d: at the turn's end every foreground child still open is settled idle
 * with the turn's stop reason — a cancelled turn or a cut stream never leaves
 * a "running" child on screen. A backgrounded child stays running until its
 * `background_exit`.
 */
export function settleChildren(state: MapState, stop: string): ChildUpdate[] {
  if (!state.subagents) {
    return [];
  }
  const settled: ChildUpdate[] = [];
  for (const child of state.children.values()) {
    if (!child.open || child.background !== undefined) {
      continue;
    }
    child.open = false;
    settled.push({ sessionId: child.sessionId, update: idleChild(child, stop) });
  }
  return settled;
}

/**
 * One agent event → the ACP updates it becomes (possibly none). The caller
 * (`acp.ts`) owns ordering; this owns shapes.
 */
export function eventToUpdates(event: AgentEvent, state: MapState): SessionUpdate[] {
  switch (event.type) {
    case "text":
      return streamText(event.delta) === ""
        ? []
        : [{ sessionUpdate: "agent_message_chunk", content: streamBlock(event.delta) }];
    case "reasoning":
      return streamText(event.delta) === ""
        ? []
        : [{ sessionUpdate: "agent_thought_chunk", content: streamBlock(event.delta) }];
    case "tool_start": {
      const announced: ToolCallUpdate = {
        toolCallId: event.id,
        title: toolTitle(event.name, event.arguments),
        kind: kindOf(event.name),
        status: "pending",
        ...(kindOf(event.name) === "other" ? { rawInput: event.arguments } : {}),
        ...(locationsOf(event.arguments).length === 0
          ? {}
          : { locations: locationsOf(event.arguments) }),
      };
      state.announced.set(event.id, announced);
      return [
        {
          ...announced,
          sessionUpdate: "tool_call",
          name: event.name,
          rawInput: event.arguments,
        } as SessionUpdate,
      ];
    }
    case "tool_phase":
      return event.phase === "running"
        ? [{ sessionUpdate: "tool_call_update", toolCallId: event.id, status: "in_progress" }]
        : [];
    case "tool_result": {
      const details = event.result.details;
      let diffs: DiffBlock[] = [];
      let text = event.result.content;
      if (details?.kind === "diff") {
        diffs = diffBlocks(details.path, details.patch);
        const size = diffs.reduce((n, b) => n + (b.oldText?.length ?? 0) + b.newText.length, 0);
        if (size > DIFF_TEXT_CAP) {
          diffs = [];
          text = `${text}\ndiff omitted (${Math.ceil(size / 1024)} KiB)`;
        }
      }
      return [
        {
          sessionUpdate: "tool_call_update",
          toolCallId: event.id,
          status: event.result.isError === true ? "failed" : "completed",
          content: [...diffs, { type: "content", content: lineBlock(text) }],
          // The output already travelled in `content`; the raw field carries the
          // facts a client may key off, never a second copy of the text.
          rawOutput: {
            tool: event.name,
            isError: event.result.isError === true,
            ...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }),
          },
        },
      ];
    }
    case "subagent_start": {
      if (!state.subagents) {
        return [];
      }
      const child = openChild(state, event.id);
      return [
        {
          sessionUpdate: "subagent_update",
          sessionId: child.sessionId,
          title: untrustedText(event.agentType),
          description: untrustedText(event.description),
          state: { state: "running" },
        } as SessionUpdate,
        {
          sessionUpdate: "tool_call_update",
          toolCallId: event.id,
          content: [{ type: "session", sessionId: child.sessionId }],
        },
      ];
    }
    case "subagent_tool":
      // v2d: the label goes to the child session (`childUpdates`); the parent
      // call only turns in_progress. Without the capability it rides the parent.
      return state.subagents
        ? [{ sessionUpdate: "tool_call_update", toolCallId: event.id, status: "in_progress" }]
        : [
            {
              sessionUpdate: "tool_call_update",
              toolCallId: event.id,
              status: "in_progress",
              content: [{ type: "content", content: lineBlock(event.label) }],
            },
          ];
    case "subagent_end": {
      const summary: SessionUpdate = {
        sessionUpdate: "tool_call_update",
        toolCallId: event.id,
        content: [
          {
            type: "content",
            content: lineBlock(endSummary(event)),
          },
        ],
      };
      const child = state.subagents ? state.children.get(event.id) : undefined;
      if (child === undefined) {
        return [summary];
      }
      if (event.agentId !== undefined) {
        // The child MOVED to the background: its foreground work is over but
        // the child is not idle, and its exit arrives later (background_exit).
        child.background = event.agentId;
        state.byAgentId.set(event.agentId, event.id);
        return [summary];
      }
      child.open = false;
      return [idleChild(child, event.stopReason), summary];
    }
    case "usage":
      return state.contextWindow === undefined
        ? []
        : [
            {
              sessionUpdate: "usage_update",
              used: event.usage.promptTokens,
              size: state.contextWindow,
            },
          ];
    case "background_exit": {
      const line = outOfTurn(
        event.agent === undefined
          ? `background job ${event.jobId} exited (${event.status}${event.exitCode === null ? "" : ` · code ${event.exitCode}`})`
          : `sub-agent ${event.jobId} finished (${event.agent.stopReason})`,
        state,
      );
      if (!state.subagents || event.agent === undefined) {
        return [line];
      }
      const callId = state.byAgentId.get(event.jobId);
      const child = callId === undefined ? undefined : state.children.get(callId);
      if (child === undefined || callId === undefined) {
        return [line];
      }
      state.byAgentId.delete(event.jobId);
      child.background = undefined;
      child.open = false;
      // F12's out-of-turn line is kept; the child's idle snapshot precedes it.
      return [idleChild(child, event.agent.stopReason), line];
    }
    case "context_note":
      return [{ sessionUpdate: "agent_message_chunk", content: lineBlock(event.text) }];
    case "privacy_notice":
    case "dsml_leak":
      return [outOfTurn(event.text, state)];
    case "turn_end":
    case "steer":
    case "empty_turn":
    case "subagent_usage":
    case "history_commit":
    case "history_repaired":
    case "context_reset":
    case "turn_notice":
      // Nothing the ACP wire draws (v1a): a phase, a commit marker, a recovery
      // fact the daemon already describes in the turn's own words.
      return [];
    default:
      return [];
  }
}

/** A stored assistant message's thinking, as replayable text (`openai` only). */
function reasoningText(message: ChatMessage): string {
  const body = message.reasoning?.body;
  return body !== undefined && body.format === "openai" ? body.text : "";
}

/** How many images a replayed user message carried, as its one marker line. */
function attachmentMarker(message: ChatMessage): string {
  const images = message.attachments?.length ?? 0;
  return images === 0 ? "" : `\n[${images} image${images === 1 ? "" : "s"} attached]`;
}

/**
 * `session/load`'s replay (v2e): the whole stored transcript, in order — each
 * message rebuilt as the events the live turn would have raised, then shaped
 * by the SAME table (`eventToUpdates`), so a replayed call and a live one are
 * one shape. A `system` message is skipped (the model's own scaffolding), and
 * an attachment is its marker: the replay carries no bytes.
 */
export function historyUpdates(messages: readonly ChatMessage[], state: MapState): SessionUpdate[] {
  const updates: SessionUpdate[] = [];
  const names = new Map<string, string>();
  const add = (event: AgentEvent): void => {
    updates.push(...eventToUpdates(event, state));
  };
  for (const message of messages) {
    if (message.role === "system") {
      continue;
    }
    if (message.role === "user") {
      updates.push({
        sessionUpdate: "user_message_chunk",
        content: streamBlock(`${message.content}${attachmentMarker(message)}`),
      });
      continue;
    }
    if (message.role === "assistant") {
      const thinking = reasoningText(message);
      if (thinking !== "") {
        add({ type: "reasoning", delta: thinking });
      }
      if (message.content !== "") {
        add({ type: "text", delta: message.content });
      }
      for (const call of message.toolCalls ?? []) {
        names.set(call.id, call.name);
        add({ type: "tool_start", id: call.id, name: call.name, arguments: call.arguments });
      }
      continue;
    }
    // A tool message: its result, under the call the transcript announced.
    if (message.toolCallId !== undefined) {
      add({
        type: "tool_result",
        id: message.toolCallId,
        name: names.get(message.toolCallId) ?? "tool",
        result: {
          content: message.content,
          ...(message.isError === true ? { isError: true } : {}),
        },
      });
    }
  }
  return updates;
}

/** Why the turn stopped, in ACP's vocabulary. */
export function stopReasonOf(reason: AgentStopReason): StopReason {
  switch (reason) {
    case "cancelled":
      return "cancelled";
    case "max_iterations":
      return "max_turn_requests";
    case "max_token_budget":
      return "max_tokens";
    case "end_turn":
      return "end_turn";
  }
}

/** The longest option name an editor is given. */
const OPTION_NAME_MAX = 80;

/** What an editor draws of one ask, and whether a risky choice was left out. */
export interface EditorOptions {
  readonly options: PermissionOption[];
  readonly risky: boolean;
}

/**
 * The ask's own options for an editor, with the daemon's ids and words
 * (docs/feat/generic-ask-cleanup.md Design 6). ACP's dialog has no text field
 * and no second step, so a reply and a danger option are not drawn. The quick
 * allow comes first: an editor that takes «the first `allow_once`» by itself
 * then gets the narrow answer.
 */
export function editorOptions(view: AskView): EditorOptions {
  const safe = view.options.filter((o) => o.danger === undefined && o.role !== "reply");
  const quick = quickOf(view.options, "allow");
  const ordered =
    quick === undefined
      ? safe
      : [...safe.filter((o) => o === quick), ...safe.filter((o) => o !== quick)];
  const names = new Set<string>();
  const options = ordered.map((o): PermissionOption => {
    const full = untrustedText(o.name);
    let name = full.length > OPTION_NAME_MAX ? `${full.slice(0, OPTION_NAME_MAX - 1)}…` : full;
    for (let n = 2; names.has(name); n++) {
      name = `${full.slice(0, OPTION_NAME_MAX - ` (${n})`.length)} (${n})`;
    }
    names.add(name);
    const lasting = o.lasting === true;
    const kind =
      o.role === "allow"
        ? lasting
          ? "allow_always"
          : "allow_once"
        : lasting
          ? "reject_always"
          : "reject_once";
    return { optionId: o.optionId, name, kind };
  });
  return { options, risky: view.options.some((o) => o.danger !== undefined) };
}

/** An editor's answer → the broker's `PermissionResponse`; only a listed id approves. */
export function permissionOutcome(
  view: AskView,
  response: RequestPermissionResponse,
): PermissionResponse {
  if (response.outcome.outcome === "cancelled") {
    return DISMISSED;
  }
  const { optionId } = response.outcome;
  const listed = editorOptions(view).options.find((o) => o.optionId === optionId);
  if (listed === undefined) {
    return { allowed: false };
  }
  return listed.kind === "allow_once" || listed.kind === "allow_always"
    ? { allowed: true, scope: "once", optionId }
    : { allowed: false, optionId };
}

/**
 * The self-contained `session/request_permission` frame (F1): its tool call is
 * the one already announced for that id, else one built from the request's own
 * words (a daemon that named no id, or an ask no `tool_start` preceded).
 */
export function permissionRequest(
  sessionId: string,
  request: PermissionRequest,
  toolCallId: string,
  announced: ReadonlyMap<string, ToolCallUpdate>,
  options: readonly PermissionOption[],
): RequestPermissionRequest {
  const known = announced.get(toolCallId);
  const toolCall: ToolCallUpdate =
    known ??
    ({
      toolCallId,
      title: untrustedText(request.title),
      kind: "other",
      rawInput: { tool: request.tool, input: request.input },
    } as ToolCallUpdate);
  return { sessionId, toolCall, options: [...options] };
}

/** An ACP `diff` content block (the SDK's `ToolCallContent` variant). */
export interface DiffBlock {
  readonly type: "diff";
  readonly path: string;
  readonly oldText?: string;
  readonly newText: string;
}

/** Old+new text a result may carry as diff blocks; beyond it the diff is omitted (frame size). */
export const DIFF_TEXT_CAP = 256 * 1024;

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/**
 * A unified diff's hunks → one ACP diff block each (the hunk's region, context
 * included: the patch holds nothing outside it). Strict: any line it cannot
 * place yields `[]` (never a partial block), so the caller keeps the text result.
 */
export function diffBlocks(path: string, patch: string): DiffBlock[] {
  const lines = patch.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  const safePath = untrustedText(path);
  const blocks: DiffBlock[] = [];
  let i = 0;
  while (i < lines.length && !(lines[i] ?? "").startsWith("@@")) i++;
  while (i < lines.length) {
    const head = HUNK.exec(lines[i] ?? "");
    if (head === null) return [];
    i++;
    const oldCount = head[2] === undefined ? 1 : Number(head[2]);
    const newCount = head[4] === undefined ? 1 : Number(head[4]);
    let oldSeen = 0;
    let newSeen = 0;
    let oldText = "";
    let newText = "";
    let last: "both" | "old" | "new" | undefined;
    while (oldSeen < oldCount || newSeen < newCount) {
      const line = lines[i];
      if (line === undefined) return [];
      const body = `${line.slice(1)}\n`;
      if (line.startsWith(" ")) {
        oldText += body;
        newText += body;
        oldSeen++;
        newSeen++;
        last = "both";
      } else if (line.startsWith("-")) {
        oldText += body;
        oldSeen++;
        last = "old";
      } else if (line.startsWith("+")) {
        newText += body;
        newSeen++;
        last = "new";
      } else return [];
      i++;
      if (oldSeen > oldCount || newSeen > newCount) return [];
      while ((lines[i] ?? "").startsWith("\\")) {
        if (last === undefined) return [];
        if (last !== "new") oldText = oldText.replace(/\n$/, "");
        if (last !== "old") newText = newText.replace(/\n$/, "");
        i++;
      }
    }
    blocks.push({
      type: "diff",
      path: safePath,
      ...(oldCount === 0 ? {} : { oldText }),
      newText,
    });
  }
  return blocks;
}
