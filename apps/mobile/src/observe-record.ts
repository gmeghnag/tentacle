/**
 * One record's probe (moved out of `App.tsx`, docs/fix/mobile-offline-scope.md):
 * the link is dialled, WAITED FOR while it reconnects (`probe-link.ts`), and
 * only then asked. Its inputs are passed in so a test drives it with fakes.
 */
import type { SessionListEntry } from "@tentacle/protocol";
import { probeComputer } from "./computer-rows.ts";
import type { ComputerEntry } from "./computer-store.ts";
import { type StatusSource, type WaitTimer, linkSettled } from "./probe-link.ts";
import type { ProjectObservation } from "./project-rows.ts";

/** How many sessions a project row's probe reads (its count says "N+" past this). */
export const PROBE_PAGE = 20;

/** The part of a `ComputerLink` the probe uses. */
export interface ProbeLink extends StatusSource {
  readonly client: {
    sessionList(options: { limit: number }): Promise<{
      readonly sessions: readonly SessionListEntry[];
      readonly pinned?: readonly SessionListEntry[];
      readonly cursor?: string;
    }>;
  };
}

export interface ObserveDeps {
  readonly links: { get(id: string): Promise<ProbeLink> };
  /** What the link's diagnoser says for `id`, as the probe lands. */
  readonly diagnoser: (id: string) => {
    current(): ProjectObservation["diagnosis"];
    absent(): boolean;
  };
  readonly timer?: WaitTimer;
  readonly waitMs?: number;
}

/** One record's probe, with what its diagnoser says AS IT LANDS. */
export async function observeOne(
  entry: Extract<ComputerEntry, { state: "paired" }>,
  deps: ObserveDeps,
): Promise<ProjectObservation> {
  let more = false;
  const probe = await probeComputer(async () => {
    const link = await deps.links.get(entry.id);
    // A reconnecting link rejects a read at once, which is not an answer about
    // the project: wait for it (bounded) before asking.
    await linkSettled(link, deps.timer, deps.waitMs);
    const page = await link.client.sessionList({ limit: PROBE_PAGE });
    more = page.cursor !== undefined;
    return [...(page.pinned ?? []), ...page.sessions];
  });
  const diagnoser = deps.diagnoser(entry.id);
  return {
    probe: probe.ok && more ? { ...probe, more: true } : probe,
    diagnosis: diagnoser.current(),
    absent: diagnoser.absent(),
  };
}
