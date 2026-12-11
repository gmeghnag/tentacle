/**
 * «Remove from this iPhone», optimistically
 * (docs/fix/mobile-remove-project-slow.md): the row leaves the list at the tap,
 * and comes back only if the delete fails. React-free: the Computers route
 * filters what it paints through `visible`.
 */
import type { ProjectObservation, ProjectRecordLike } from "./project-rows.ts";

export interface RemovalInputs {
  readonly records: readonly ProjectRecordLike[];
  /** Parallel to `records`; a hole is a probe that has not landed. */
  readonly observations: readonly (ProjectObservation | undefined)[];
}

export interface RemovalSteps {
  readonly repaint: () => void;
  readonly remove: () => Promise<unknown>;
  /** Read the store again: it is the truth about what is left. */
  readonly reread: () => void;
  readonly failed: (error: unknown) => void;
}

export function createRemovals() {
  const hidden = new Set<string>();
  /** Deleted, but a read that began before the delete may still list them. */
  const settled = new Set<string>();

  /** `inputs` without the hidden records, the two lists kept parallel. */
  function visible<I extends RemovalInputs>(inputs: I): I {
    const kept = inputs.records.flatMap((record, index) => (hidden.has(record.id) ? [] : [index]));
    return {
      ...inputs,
      records: kept.map((index) => inputs.records[index] as ProjectRecordLike),
      observations: kept.map((index) => inputs.observations[index]),
    };
  }

  return {
    visible,
    async run(id: string, steps: RemovalSteps): Promise<void> {
      hidden.add(id);
      steps.repaint();
      try {
        await steps.remove();
        settled.add(id);
      } catch (error) {
        hidden.delete(id);
        steps.repaint();
        steps.failed(error);
      }
      steps.reread();
    },
    /** A new read starts: prune the old list, then forget the finished removals. */
    startRead<I extends RemovalInputs>(inputs: I): I {
      const pruned = visible(inputs);
      for (const id of settled) {
        hidden.delete(id);
      }
      settled.clear();
      return pruned;
    },
  };
}
