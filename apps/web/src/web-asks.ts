/**
 * Asks in the browser (docs/feat/web-app-chat.md §3): approvals happen on the
 * PHONE only. The page's ONE broker (§7 single broker) gets this requester: it
 * records a «waiting on the phone» row and returns a promise that settles only
 * when its signal aborts — the daemon's `permission_resolved` (the phone
 * answered) aborts it through the client's router — with `DISMISSED`, as the
 * broker's own hold does (`core/permission.ts`). It never answers allow or
 * deny, so no `session/resolve_permission` can leave the page; the daemon's
 * allowlist refuses it anyway (`daemon/web-allowlist.ts`).
 */
import { askOrigin, askerLine } from "@tentacle/client";
import { DISMISSED, type PermissionRequest, type PermissionRequester } from "@tentacle/core";
import { toolSummary } from "../../mobile/src/tool-summary.ts";
import { type WebAskView, webAskView } from "./ask-view.ts";

export interface AskRow {
  readonly id: string;
  readonly kind: "permission" | "question";
  /** What is asked: the tool's label and its target (the phone's `toolSummary`). */
  readonly words: string;
  /** «Asked by: …» — only when the session has sub-agents (or a sub-agent asked). */
  readonly asker: string | null;
  /** Who asked: the main agent, or another (a sub-agent, a workflow step) — the sidebar counts `main`. */
  readonly origin: "main" | "other";
  /** The options this ask offers, drawn read-only; null for a request with no view. */
  readonly view: WebAskView | null;
}

export interface WebAsks {
  readonly requester: PermissionRequester;
  rows(): readonly AskRow[];
  subscribe(listener: () => void): () => void;
}

function wordsOf(req: PermissionRequest): string {
  let args = "";
  try {
    args = JSON.stringify(req.input ?? {});
  } catch {
    args = "";
  }
  const summary = toolSummary({ name: req.tool, label: req.title, args, output: "" });
  return summary.subtitle === "" ? summary.label : `${summary.label} · ${summary.subtitle}`;
}

export function createWebAsks(deps: { readonly hasSubagents: () => boolean }): WebAsks {
  let rows: readonly AskRow[] = [];
  let seq = 0;
  const listeners = new Set<() => void>();
  const changed = (): void => {
    for (const listener of [...listeners]) listener();
  };
  const requester: PermissionRequester = (req, options) => {
    const signal = options?.signal;
    if (signal?.aborted === true) {
      return Promise.resolve(DISMISSED);
    }
    seq += 1;
    const id = options?.requestId ?? `ask-${seq}`;
    const origin = askOrigin({
      ...(options?.agent ? { agent: options.agent } : {}),
      ...(options?.workflow ? { workflow: options.workflow } : {}),
    });
    const row: AskRow = {
      id,
      kind: req.kind === "question" ? "question" : "permission",
      words: wordsOf(req),
      asker: askerLine(origin, deps.hasSubagents()),
      origin: origin.kind === "main" ? "main" : "other",
      view: webAskView(options?.ask),
    };
    rows = [...rows, row];
    changed();
    return new Promise((resolve) => {
      signal?.addEventListener(
        "abort",
        () => {
          rows = rows.filter((r) => r !== row);
          changed();
          resolve(DISMISSED);
        },
        { once: true },
      );
    });
  };
  return {
    requester,
    rows: () => rows,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
