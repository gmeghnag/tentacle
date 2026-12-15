/**
 * «Auto-accept on · from <who>» on the phone (docs/feat/notices-wording.md D12):
 * pure, so what counts as news is decided and tested here. The phone's own flip
 * and a snapshot (an open, a re-attach) are never news.
 */
import type { AutoAcceptSource } from "@tentacle/client";
import { type Notice, autoAcceptNotice } from "@tentacle/core";
import { oneLine } from "./activity.ts";
import { sanitizeDisplay } from "./display-text.ts";

/** The part of `AutoAcceptLink` this reads (structural: a fake needs no more). */
export interface AutoAcceptNewsLink {
  current(): boolean;
  onChange(listener: (on: boolean, source?: AutoAcceptSource) => void): () => void;
  lastBy?(): string | undefined;
}

export interface AutoAcceptNews {
  /** This phone is about to set `on`: called BEFORE the link, which notifies at once. */
  own(on: boolean): void;
  stop(): void;
}

export function watchAutoAccept(
  link: AutoAcceptNewsLink,
  say: (notice: Notice) => void,
): AutoAcceptNews {
  let seen = link.current();
  const off = link.onChange((on, source) => {
    const was = seen;
    seen = on;
    if (source !== "update" || on === was) {
      return;
    }
    // The setter's label is daemon-supplied text: never shown raw.
    const by = link.lastBy?.();
    const notice = autoAcceptNotice(
      on,
      by === undefined ? undefined : sanitizeDisplay(oneLine(by)),
    );
    // Switching OFF is not news (D12, amended 2026-12-15).
    if (notice !== undefined) say(notice);
  });
  return {
    own(on) {
      seen = on;
    },
    stop: off,
  };
}
