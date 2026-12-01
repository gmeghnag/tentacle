import type { PermissionRequest } from "@tentacle/core";
import { Box, Text } from "ink";
import type { ReactElement } from "react";
import { type ApprovalScroll, NO_APPROVAL_SCROLL } from "../approval-scroll.ts";
import { glyphs } from "../glyphs.ts";
import { MENU_FOOTER, MENU_FOOTER_REPLY, type ReplyView } from "../permission-reply.ts";
import {
  permissionCaption,
  permissionCwdLine,
  permissionShowsCwd,
  permissionView,
} from "../permission-ui.ts";
import { dimProps, palette } from "../theme.ts";

/**
 * Fixed row count of the dialog for a given option / detail-row count (App
 * sizes the viewport). `replyRows`: the reply field is open with that many
 * field rows — its prompt row + the field replace the options. `agentRow`: a
 * sub-agent asks, so its row is drawn. `captionRow`: one more row, the lease
 * caption under the options (`permissionCaption`, docs/feat/desktop-control-
 * d4b.md D4) — never in reply mode, where the options are not drawn.
 */
export function permissionPromptRows(
  optionCount: number,
  detailRows = 1,
  cwdRow = true,
  replyRows?: number,
  agentRow = false,
  captionRow = false,
): number {
  // title + agent (a sub-agent's ask) + subject rows + cwd (tool calls only) + options (or prompt + field) + footer
  const body = replyRows === undefined ? optionCount + (captionRow ? 1 : 0) : 1 + replyRows;
  return 2 + (agentRow ? 1 : 0) + detailRows + (cwdRow ? 1 : 0) + body;
}

/**
 * A framed, arrow-navigable approval dialog (Claude-Code style). Keys are
 * handled in `App` (`permission-reply.ts` decides them). The selected option is
 * highlighted; options come pre-built from the request. `reply`: the reply
 * field is open — its view (prompt, rows, footer) replaces the options.
 */
export function PermissionPrompt({
  req,
  options,
  selected,
  cwd,
  columns = 80,
  approvalScroll = NO_APPROVAL_SCROLL,
  reply,
  replyable = false,
  leaseMinutes = "",
  agentLine,
}: {
  req: PermissionRequest;
  options: readonly string[];
  selected: number;
  cwd: string;
  columns?: number;
  /** The `workflow_approve` detail's scroll (`approval-scroll.ts`). */
  approvalScroll?: ApprovalScroll;
  reply?: ReplyView;
  replyable?: boolean;
  /** The lease's live minutes text (D4c D7); "" when its field is empty. */
  leaseMinutes?: string;
  /** The asking sub-agent's row (`permissionAgentLine`); absent for a call's own ask. */
  agentLine?: string;
}): ReactElement {
  const accent = palette().accent;
  const dim = dimProps();
  const titlePrefix = `╭─ ${req.title} `;
  const dashes = Math.max(0, columns - titlePrefix.length - 1);
  // The same view the layout counts rows from (`app-layout.ts`). No sentence
  // yet: the ask's own call id is not on the request (Design §5 ⚠, `askedFor`).
  const view = permissionView(req, null, columns, approvalScroll);
  // The same one row the layout budgets (`app-layout.ts`): a desktop ask that
  // offers the lease, and only that one.
  const caption = permissionCaption(req, leaseMinutes);

  return (
    <Box flexDirection="column">
      <Text color={accent}>
        {titlePrefix}
        {"─".repeat(dashes)}
      </Text>
      {agentLine !== undefined ? <Text {...dim}> {agentLine}</Text> : null}
      {view.detailRows.map((line, i) => (
        <Text key={i}> {line}</Text>
      ))}
      {view.intentRow !== null ? <Text {...dim}> {view.intentRow}</Text> : null}
      {permissionShowsCwd(req) ? <Text {...dim}> {permissionCwdLine(cwd, columns)}</Text> : null}
      {reply ? (
        <>
          <Text color={accent}> {reply.prompt}</Text>
          {reply.rows.map((row, i) => (
            <Text key={i}>
              <Text color={row.gutter ? palette().gutter : accent}>{row.prefix}</Text>
              {row.segments.map((seg, j) => (
                <Text key={j} inverse={seg.inverse}>
                  {seg.text}
                </Text>
              ))}
            </Text>
          ))}
          <Text {...dim}>{reply.footer}</Text>
        </>
      ) : (
        <>
          {options.map((label, i) => {
            const active = i === selected;
            return (
              <Text key={label} color={active ? accent : undefined} bold={active}>
                {active ? `${glyphs().pointer} ` : "  "}
                {label}
              </Text>
            );
          })}
          {caption === null ? null : (
            // ONE row whatever the width: `truncate-end` cuts, never wraps, so
            // the row budget above stays exact on a narrow terminal.
            <Text {...dim} wrap="truncate-end">
              {` ${caption}`}
            </Text>
          )}
          <Text {...dim}>{replyable ? MENU_FOOTER_REPLY : MENU_FOOTER}</Text>
        </>
      )}
    </Box>
  );
}
