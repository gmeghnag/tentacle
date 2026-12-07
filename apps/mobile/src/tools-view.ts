/**
 * The Tools sheet's view-model (docs/feat/mobile-hub-tools.md D2): pure and
 * React-free (AGENTS §7), so `ToolsSheet.tsx` maps a value to elements and owns
 * only presentation. `hub-session.ts` also reads it, for the hub item's dimmed
 * state and its rim arc (`toolsSummary`).
 *
 * It is a SECOND PROJECTION of the one source Session info already gathers
 * (`SessionInfoState.tools`): the words and the switches are REUSED from
 * `session-info.ts` (`mcpSection`, `skillsSection`, `mcpRow`, `skillRow`), never
 * copied — the two surfaces cannot disagree about a server's state, an Off note
 * or who may flip a switch. Only what Session info's projection loses is built
 * here: the full, uncapped lists, a per-tool accordion, and a search over both.
 *
 * The Built-in segment (docs/feat/mobile-tool-toggles.md OD1-OD4) is this
 * sheet's own: one row per built-in GROUP. Membership and token costs come from
 * `session/tools`; on/off is read live from the daemon's `disabledTools`.
 */
import type {
  McpServerStatus,
  SessionSkillsResult,
  SkillListEntry,
  ToolListEntry,
} from "@tentacle/protocol";
import {
  type InfoRow,
  type RowSwitch,
  type SectionEmpty,
  type SectionPhase,
  type SwitchFacts,
  type ToolsFacts,
  cantTurnOff,
  capabilityKey,
  errorWords,
  listOf,
  mcpRow,
  mcpSection,
  sanitizeDisplay,
  serverTools,
  skillLocked,
  skillRow,
  skillsSection,
  switchNote,
  tokensText,
} from "./session-info.ts";

/** The facts this module reads are `session-info.ts`'s own (one source, two projections). */
export type { RowSwitch, SwitchFacts, ToolsFacts };

/** Which list the sheet shows. One at a time: the segments are exclusive. */
export type ToolsSegmentId = "mcp" | "skill" | "tool";

/** What the sheet's own controls hold (the screen owns them, the view only reads). */
export interface ToolsUi {
  readonly segment: ToolsSegmentId;
  /** The search field's text, RAW (an empty one shows everything). */
  readonly query: string;
  /** The bands whose accordion the person opened, by `capabilityKey`. */
  readonly open: ReadonlySet<string>;
}

/** One server's tool list, as the accordion shows it (a daemon-capped list + a count). */
export interface ToolsBandTools {
  readonly names: readonly string[];
  /** Tools the daemon named no more of (`+N more`), already counted out of `names`. */
  readonly more: number;
}

/** One band of the sheet: a server, a skill or a built-in group, with its write control. */
export interface ToolsBand {
  /** `capabilityKey(kind, name)` — the React key, the expansion state and a testID. */
  readonly key: string;
  readonly title: string;
  readonly subtitle: string;
  /** The trailing figure (a built-in group's token cost). */
  readonly value?: string;
  /** A skill's description, drawn when expanded; `null`: nothing to expand to. */
  readonly detail: string | null;
  /** The trailing switch; absent draws none (a port with no switches at all, F4/F7). */
  readonly switch?: RowSwitch;
  /** The band reads `ter` (off, or the link is down). */
  readonly dim: boolean;
  /** A server's tools; `null` for a skill, and for a server with none to show. */
  readonly tools: ToolsBandTools | null;
  /** The accordion's state: `open` held it, or a searched tool name forced it. */
  readonly expanded: boolean;
  /** The tool names read dim (their server is hidden from the model). */
  readonly toolsDim: boolean;
}

/** One of the sheet's two segments (the segmented control's own entry). */
export interface ToolsSegment {
  readonly id: ToolsSegmentId;
  readonly label: string;
  /** How many items it holds, or `null` before it is known (loading or failed). */
  readonly count: number | null;
  /** The ACTIVE segment's state: loading, ready, empty, error, unsupported, … */
  readonly phase: SectionPhase;
  /** How the segment reads when it is not `ready` (the reused words). */
  readonly empty?: SectionEmpty;
  /** A failed pull can be retried (`error` only). */
  readonly retry?: boolean;
}

export interface ToolsView {
  readonly segments: readonly ToolsSegment[];
  /** The segment being shown (the person's pick). */
  readonly segment: ToolsSegmentId;
  /** The active segment's bands, already searched and capped by nothing else. */
  readonly bands: readonly ToolsBand[];
  /** Under the bands: what Off does, why they cannot be used, or a refused set. */
  readonly note?: string;
  /** The search field's text, as the sheet draws it back (the screen owns it). */
  readonly query: string;
  /** The search matched nothing (`query` was not empty). */
  readonly noMatches: boolean;
}

/** The segments' labels, in the control's order. */
const LABELS: Readonly<Record<ToolsSegmentId, string>> = {
  mcp: "MCP",
  skill: "Skills",
  tool: "Built-in",
};

/** `n` once the pull is ready, else none: a count is never a guess. */
function countOf(pull: { readonly state: string }, items: readonly unknown[]): number | null {
  return pull.state === "ready" ? items.length : null;
}

const matches = (haystack: string, needle: string): boolean =>
  haystack.toLowerCase().includes(needle.toLowerCase());

/** An MCP server's band, from the row Session info draws for the same server. */
function serverBand(
  server: McpServerStatus,
  facts: ToolsFacts,
  needle: string,
  open: ReadonlySet<string>,
): { readonly band: ToolsBand; readonly toolHit: boolean } {
  const key = capabilityKey("mcp", server.name);
  const row: InfoRow = mcpRow(server, facts.capabilities);
  const tools = serverTools(server);
  const toolHit =
    needle !== "" &&
    tools !== null &&
    tools.names.some((name) => matches(name, needle)) &&
    !matches(server.name, needle);
  const switchRow = row.switch;
  return {
    toolHit,
    band: {
      key,
      title: row.title,
      subtitle: row.subtitle ?? "",
      ...(switchRow === undefined ? {} : { switch: switchRow }),
      dim: row.dim === true || facts.link === "down",
      detail: null,
      tools,
      // A server matched only by one of its tools is shown expanded, so the
      // match is visible rather than hidden behind a collapsed row.
      expanded: tools !== null && (open.has(key) || toolHit),
      toolsDim: switchRow !== undefined && !switchRow.on,
    },
  };
}

/** A skill's band, from the row Session info draws for the same skill. */
function skillBand(skill: SkillListEntry, facts: ToolsFacts, open: ReadonlySet<string>): ToolsBand {
  const key = capabilityKey("skill", skill.name);
  const row: InfoRow = skillRow(skill, facts.capabilities);
  const switchRow = row.switch;
  const detail = sanitizeDisplay(skill.description) || null;
  return {
    key,
    title: row.title,
    subtitle: row.subtitle ?? "",
    ...(switchRow === undefined ? {} : { switch: switchRow }),
    dim: row.dim === true || facts.link === "down",
    detail,
    tools: null,
    expanded: detail !== null && open.has(key),
    toolsDim: false,
  };
}

/** One built-in group as `session/tools` lists it (an ungrouped tool is its own). */
interface BuiltinGroup {
  /** The RAW name a switch sends. */
  readonly name: string;
  readonly members: readonly ToolListEntry[];
}

/** The listed tools by group, in the daemon's first-appearance order. */
function builtinGroups(facts: Pick<ToolsFacts, "builtins">): readonly BuiltinGroup[] {
  if (facts.builtins.state !== "ready") {
    return [];
  }
  const groups = new Map<string, ToolListEntry[]>();
  for (const entry of facts.builtins.value.tools) {
    const name = entry.group ?? entry.name;
    const members = groups.get(name);
    if (members === undefined) {
      groups.set(name, [entry]);
    } else {
      members.push(entry);
    }
  }
  return [...groups].map(([name, members]) => ({ name, members }));
}

const groupLocked = (group: BuiltinGroup): boolean =>
  group.members.some((member) => member.locked === true);

/**
 * Whether a member is off now: from the daemon's live `disabledTools`; a daemon
 * that sends none (no tool switches) leaves only what `session/tools` said.
 */
function offTest(facts: ToolsFacts): (member: ToolListEntry) => boolean {
  const live = facts.capabilities?.state?.disabledTools;
  if (live === undefined) {
    return (member) => member.disabled === true;
  }
  const off = new Set(live);
  return (member) => off.has(member.name);
}

const countWords = (count: number): string => `${count} ${count === 1 ? "tool" : "tools"}`;

/** A group's one-line state: how many tools, or what is off. */
function groupSubtitle(group: BuiltinGroup, off: readonly ToolListEntry[]): string {
  if (groupLocked(group)) {
    return group.name === "skill" ? "Always on · it runs your skills" : "Always on";
  }
  if (off.length === 0) {
    return countWords(group.members.length);
  }
  if (off.length === group.members.length) {
    return "Off · hidden from the model";
  }
  const named = off.slice(0, 2).map((member) => sanitizeDisplay(member.name));
  return `Partly off · ${named.join(", ")}${off.length > 2 ? ` +${off.length - 2}` : ""}`;
}

/** What the `desktop` group is, under its row (docs/feat/desktop-control-d4.md). */
const DESKTOP_BAND_NOTE = "Your computer's windows · every action asks you";

/** A built-in group's band; `memberHit`: the search found a tool, not the group. */
function builtinBand(
  group: BuiltinGroup,
  facts: ToolsFacts,
  needle: string,
  open: ReadonlySet<string>,
): { readonly band: ToolsBand; readonly memberHit: boolean } {
  const key = capabilityKey("tool", group.name);
  const title = sanitizeDisplay(group.name);
  const memberHit =
    needle !== "" &&
    !matches(group.name, needle) &&
    group.members.some((member) => matches(member.name, needle));
  const locked = groupLocked(group);
  const off = locked ? [] : group.members.filter(offTest(facts));
  const allOff = off.length === group.members.length;
  const switches = facts.capabilities;
  // No live `disabledTools` means no tool switches: the rows are read-only.
  const switchRow: RowSwitch | undefined =
    switches?.state?.disabledTools === undefined
      ? undefined
      : {
          kind: "tool",
          name: group.name,
          // A partial group reads OFF, so one tap turns all of it on.
          on: off.length === 0,
          interactive: !locked && switches.phase === "on" && facts.link !== "down",
          accessibilityLabel: `Show ${title} to the model in this session`,
        };
  return {
    memberHit,
    band: {
      key,
      title,
      subtitle: groupSubtitle(group, off),
      value: `~${tokensText(group.members.reduce((sum, member) => sum + member.tokens, 0))}`,
      ...(switchRow === undefined ? {} : { switch: switchRow }),
      dim: allOff || facts.link === "down",
      // The one group whose reach is outside the project says so (D4).
      detail: group.name === "desktop" ? DESKTOP_BAND_NOTE : null,
      tools: { names: group.members.map((member) => sanitizeDisplay(member.name)), more: 0 },
      expanded: open.has(key) || memberHit,
      toolsDim: allOff,
    },
  };
}

/**
 * One dim band per group this HOST cannot offer at all, with why in the same
 * words the Mac shows (docs/fix/browser-tools-need-extension.md): `<group>:
 * <reason>`, no switch, nothing to expand. The words are the daemon's, already
 * fixed by the host — sanitized, never re-derived here.
 */
function unavailableBands(facts: Pick<ToolsFacts, "builtins">, needle: string): ToolsBand[] {
  const pull = facts.builtins;
  if (pull.state !== "ready") {
    return [];
  }
  return (pull.value.unavailable ?? [])
    .map((entry) => ({
      key: capabilityKey("tool", `unavailable:${entry.group}`),
      title: `${sanitizeDisplay(entry.group)}: ${sanitizeDisplay(entry.reason)}`,
      subtitle: "",
      dim: true,
      detail: null,
      tools: null,
      expanded: false,
      toolsDim: false,
    }))
    .filter((band) => needle === "" || matches(band.title, needle));
}

/** The Built-in segment's phase and, when it is not `ready`, how it reads. */
function builtinsSection(facts: ToolsFacts): Pick<ToolsSegment, "phase" | "empty" | "retry"> {
  const pull = facts.builtins;
  if (pull.state === "loading") {
    return { phase: "loading" };
  }
  if (pull.state === "ready") {
    return pull.value.tools.length === 0
      ? { phase: "empty", empty: { title: "No built-in tools" } }
      : { phase: "ready" };
  }
  switch (pull.kind) {
    case "not-open":
      return { phase: "not-open", empty: { title: "Open the session to turn tools on or off" } };
    case "offline":
      return { phase: "offline", empty: { title: "Offline" } };
    case "unsupported":
      return {
        phase: "unsupported",
        empty: { title: errorWords("unsupported", facts.computerName) },
      };
    case "error":
      return {
        phase: "error",
        empty: { title: "Couldn't load built-in tools", footnote: "Tap to try again" },
        retry: true,
      };
  }
}

/**
 * The Built-in footnote: what the ON tools cost, how many are off, then why the
 * switches cannot be used, a refused set, or what Off does.
 */
function builtinsNote(facts: ToolsFacts, groups: readonly BuiltinGroup[]): string {
  const isOff = offTest(facts);
  let tokens = 0;
  let off = 0;
  for (const group of groups) {
    for (const member of group.members) {
      if (!groupLocked(group) && isOff(member)) {
        off += 1;
      } else {
        tokens += member.tokens;
      }
    }
  }
  const figures = `~${tokensText(tokens)} tokens offered · ${countWords(off)} off`;
  const switches = facts.capabilities;
  // Attached, yet no `disabledTools`: a daemon with switches but none for tools.
  const readOnly =
    switches?.phase === "on" && switches.state?.disabledTools === undefined
      ? cantTurnOff(facts.computerName, "tools")
      : switchNote(switches, "tool", facts.computerName, true);
  return readOnly === undefined ? figures : `${figures}\n${readOnly}`;
}

/**
 * The sheet, from the facts the controller gathered and the person's controls.
 *
 * A segment's phase, its empty/error words and its retry come from Session
 * info's own section builders, so "Couldn't load MCP servers · Tap to try again"
 * is the same sentence in both places. Its note reuses `switchNote` with
 * `explain` on: the segments are exclusive, so this sheet never has the other
 * one's rows above it to say what Off does.
 */
export function toolsView(facts: ToolsFacts, ui: ToolsUi): ToolsView {
  const mcp = mcpSection(facts);
  const skills = skillsSection(facts);
  const servers = facts.mcp.state === "ready" ? facts.mcp.value.servers : [];
  const skillList: readonly SkillListEntry[] =
    facts.skills.state === "ready" ? (facts.skills.value as SessionSkillsResult).skills : [];
  const builtins = builtinsSection(facts);
  const groups = builtinGroups(facts);
  const needle = ui.query.trim();
  const searching = needle !== "";

  const bandsOf: Readonly<Record<ToolsSegmentId, () => ToolsBand[]>> = {
    mcp: () =>
      servers
        .map((server) => serverBand(server, facts, needle, ui.open))
        // A server is shown when it matches by name, or by one of its tools.
        .filter((found) => !searching || matches(found.band.title, needle) || found.toolHit)
        .map((found) => found.band),
    skill: () =>
      skillList
        .map((skill) => skillBand(skill, facts, ui.open))
        .filter((band) => !searching || matches(band.title, needle)),
    tool: () => [
      ...groups
        .map((group) => builtinBand(group, facts, needle, ui.open))
        .filter((found) => !searching || matches(found.band.title, needle) || found.memberHit)
        .map((found) => found.band),
      // After the groups: what this host has no group for, and why.
      ...unavailableBands(facts, needle),
    ],
  };
  const bands = bandsOf[ui.segment]();

  const active = { mcp, skill: skills, tool: builtins }[ui.segment];
  const note =
    ui.segment === "tool"
      ? builtins.phase === "ready"
        ? builtinsNote(facts, groups)
        : undefined
      : (ui.segment === "mcp" ? mcp : skills).switchNote;
  return {
    segments: [
      {
        id: "mcp",
        label: LABELS.mcp,
        count: countOf(facts.mcp, servers),
        phase: mcp.phase,
        ...(mcp.empty === undefined ? {} : { empty: mcp.empty }),
        ...(mcp.retry === undefined ? {} : { retry: mcp.retry }),
      },
      {
        id: "skill",
        label: LABELS.skill,
        count: countOf(facts.skills, skillList),
        phase: skills.phase,
        ...(skills.empty === undefined ? {} : { empty: skills.empty }),
        ...(skills.retry === undefined ? {} : { retry: skills.retry }),
      },
      {
        id: "tool",
        label: LABELS.tool,
        count: countOf(facts.builtins, groups),
        ...builtins,
      },
    ],
    segment: ui.segment,
    bands,
    ...(note === undefined ? {} : { note }),
    query: ui.query,
    noMatches: searching && bands.length === 0 && active.phase === "ready",
  };
}

/** The hub item's counts: what it can say about the session's servers and skills. */
export interface ToolsSummary {
  /** Both pulls answered: only then can "nothing to switch" be true (D3). */
  readonly known: boolean;
  /** Servers plus TOGGLEABLE skills (a locked skill can never be switched). */
  readonly total: number;
  /** The items visible to the model right now (not in the daemon's disabled lists). */
  readonly on: number;
  /**
   * The built-in groups that can be switched: they keep the item alive in a
   * session with no MCP and no skills. The rim does not count them (a tool that
   * is off by default must not light it for ever).
   */
  readonly builtins: number;
}

/**
 * What the hub needs to know, from the same facts: whether there is anything to
 * switch (`known && total === 0` dims the item) and the share hidden from the
 * model (the arc, which is absent while everything is on).
 */
export function toolsSummary(facts: SwitchFacts & Pick<ToolsFacts, "builtins">): ToolsSummary {
  const known = facts.mcp.state === "ready" && facts.skills.state === "ready";
  const servers = facts.mcp.state === "ready" ? facts.mcp.value.servers : [];
  const skills =
    facts.skills.state === "ready"
      ? (facts.skills.value as SessionSkillsResult).skills.filter((skill) => !skillLocked(skill))
      : [];
  const state = facts.capabilities?.state;
  const offMcp = listOf(state, "mcp");
  const offSkill = listOf(state, "skill");
  const on =
    servers.filter((server) => !offMcp.includes(server.name)).length +
    skills.filter((skill) => !offSkill.includes(skill.name)).length;
  const builtins = builtinGroups(facts).filter((group) => !groupLocked(group)).length;
  return { known, total: servers.length + skills.length, on, builtins };
}

/**
 * The Tools item's rim arc: the share switched OFF, or `null` for no arc.
 *
 * No arc while everything is on (the owner's rule, docs/feat/mobile-hub-tools.md
 * Q2): a full ring in the default state is permanent noise, and reads like the
 * turn spinner. Nothing to switch is no arc either — that is the dimmed item's
 * news, not a ring's.
 */
export function toolsRim(summary: ToolsSummary): number | null {
  if (summary.total === 0 || summary.on >= summary.total) {
    return null;
  }
  return (summary.total - summary.on) / summary.total;
}
