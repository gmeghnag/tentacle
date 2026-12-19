import { Text } from "ink";
import { type ReactElement, useEffect, useState } from "react";
import { type DesktopWatch, desktopWatchText } from "../desktop-view-row.ts";
import { palette } from "../theme.ts";

/**
 * A phone watches a window of this computer (docs/feat/desktop-live-view-phone.md), or
 * desktop control is paused or just ended (docs/feat/desktop-whole-pc.md, P1): one row inside the input box, counted once in `app-layout.ts`. The second's
 * tick lives HERE, so the countdown re-renders this leaf and never the App.
 */
export function DesktopViewRow({
  watch,
  columns,
}: {
  watch: DesktopWatch;
  columns: number;
}): ReactElement {
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), 1_000);
    return () => clearInterval(timer);
  }, []);
  return (
    <Text color={palette().subtle} wrap="truncate-end">
      {`  ${desktopWatchText(watch, Date.now(), columns - 2)}`.slice(0, columns)}
    </Text>
  );
}
