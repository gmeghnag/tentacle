/**
 * A list panel (`/mcp`, `/skills`; docs/feat/skills-panel.md), framed like the
 * permission dialog: a title rule, the head rows (and the children of an
 * expanded one), a key hint. Everything shown is precomputed by
 * `tree-panel.ts`; keys and clicks are routed in `App`. A view with `tabs`
 * draws them in the title rule, the active one reversed and bold (S4 D6).
 */
import { Box, Text } from "ink";
import type { ReactElement } from "react";
import { dimProps, palette } from "../theme.ts";
import type { PanelView } from "../tree-panel.ts";

export function ListPanel({ view, columns }: { view: PanelView; columns: number }): ReactElement {
  const accent = palette().accent;
  const tabs = view.tabs;
  const tabsText = tabs === undefined ? "" : `${tabs.labels.join(" ─ ")} · `;
  const titlePrefix = `╭─ ${tabsText}${view.title} `;
  const dashes = Math.max(0, columns - titlePrefix.length - 1);
  return (
    <Box flexDirection="column" width={columns}>
      <Text color={accent} wrap="truncate-end">
        {"╭─ "}
        {tabs?.labels.map((label, index) => (
          <Text key={label}>
            {index > 0 ? " ─ " : ""}
            <Text inverse={index === tabs.active} bold={index === tabs.active}>
              {label}
            </Text>
          </Text>
        ))}
        {tabs === undefined ? "" : " · "}
        {`${view.title} `}
        {"─".repeat(dashes)}
      </Text>
      {view.rows.map((row, i) => (
        <Text
          key={`${view.start + i}`}
          color={row.selected ? accent : undefined}
          bold={row.selected}
          {...(row.selected || (row.kind === "head" && row.dim !== true) ? {} : dimProps())}
          wrap="truncate-end"
        >
          {row.text}
        </Text>
      ))}
      <Text {...dimProps()} wrap="truncate-end">
        {" "}
        {view.hint}
      </Text>
    </Box>
  );
}
