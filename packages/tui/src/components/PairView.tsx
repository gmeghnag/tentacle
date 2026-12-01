/**
 * `/pair`'s modal block (docs/feat/remote-access-pair.md S1.6): the QR, the
 * paste line, the window's facts and the SAS question — as ROWS.
 *
 * AGENTS §7: every cell is `pair-view.ts`'s (`pairLines`); this component maps a
 * row to `<Text>` and nothing else. A blank row arrives as `" "` (AGENTS §6): an
 * empty `<Text>` measures 0×0 and would collapse the row the layout reserved.
 *
 * It never writes to the terminal itself: the whole point of the block is that
 * `pair`'s output reaches Ink as DATA, never `process.stdout` (AGENTS §7).
 */
import { Box, Text } from "ink";
import type { ReactElement } from "react";

export function PairView({
  lines,
  columns,
}: {
  readonly lines: readonly string[];
  readonly columns: number;
}): ReactElement {
  return (
    <Box flexDirection="column" width={Math.max(10, columns)}>
      {lines.map((line, i) => (
        <Text key={i} wrap="truncate-end">
          {line === "" ? " " : line}
        </Text>
      ))}
    </Box>
  );
}
