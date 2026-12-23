import type { AutoAcceptMode } from "@tentacle/core";
import type { AutoAcceptFeed } from "@tentacle/tui";

/**
 * `run --auto-accept[=true]` without `--detach` (docs/feat/run-prompt.md): the
 * TUI's own auto-accept state (the one Shift+Tab flips), started ON. It is a
 * plain `AutoAcceptFeed` held in memory: no other terminal shares it.
 */
export function localAutoAccept(initial: AutoAcceptMode): AutoAcceptFeed {
  let on = initial;
  return {
    current: () => on,
    set: (next) => {
      on = next;
    },
    onChange: () => () => {},
  };
}
