/**
 * The asker line (docs/feat/ask-asker-line.md): who is asking, in words — and
 * only when the words say something.
 *
 * Pure and shared by every surface (the phone today, the TUI's main-agent row
 * and, later, the web client). The decision reads the STRUCTURED origin only
 * (`askOrigin`), never pod-supplied text: a workflow named «Main agent» stays a
 * workflow, and a sub-agent's own ask is never hidden — its existence is the
 * proof that another agent is there, so a missing `othersExist` cannot lose it.
 * Nothing here decides anything (AGENTS §7): no approval, no routing.
 */
import { type AskOrigin, originWords } from "./ask-origin.ts";

/** `Sub-agent explore` → `sub-agent explore`; a name keeps its own casing. */
const lowerFirst = (text: string): string => `${text.charAt(0).toLowerCase()}${text.slice(1)}`;

/**
 * The line a permission ask's asker row reads, or `null` when it says nothing:
 * a lone main agent is the norm, so naming it helps nobody (the owner's rule).
 */
export function askerLine(origin: AskOrigin, othersExist: boolean): string | null {
  if (origin.kind === "main") {
    return othersExist ? `Asked by: ${lowerFirst(originWords(origin).lead)}` : null;
  }
  const words = originWords(origin);
  return origin.kind === "workflow"
    ? `Asked by: workflow ${words.lead}`
    : `Asked by: ${lowerFirst(words.lead)}`;
}

/**
 * Is there another asker in this session? A sub-agent row kept in the list
 * counts even when it finished (a finished agent still makes «main agent»
 * meaningful), and so does a live workflow run.
 */
export function othersExist(
  rows: readonly { readonly state?: string }[] | null | undefined,
  workflowRuns: number,
): boolean {
  return (rows?.length ?? 0) > 0 || workflowRuns > 0;
}
