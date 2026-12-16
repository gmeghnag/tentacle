import type { PermissionRequest, PermissionResponse } from "@tentacle/core";
import type { AskRecord, Task } from "./types.ts";

/** Ops that touch no app window: the window list, and the clipboard when the task needs it. */
const WINDOWLESS = new Set(["list_windows"]);
const CLIPBOARD = new Set(["clipboard_read", "clipboard_write"]);

interface AskInput {
  readonly op?: unknown;
  readonly app?: unknown;
  readonly window?: { readonly app?: unknown; readonly host?: unknown };
}

/** The app an ask is about (a panel's host wins, like the ask's own label). */
function appOf(input: AskInput): string | undefined {
  const w = input.window;
  const name = w?.host ?? w?.app ?? input.app;
  return typeof name === "string" && name.trim() !== "" ? name.trim() : undefined;
}

export interface Answer {
  readonly response: PermissionResponse;
  readonly record: AskRecord;
}

/**
 * The bench's client-side policy (docs/feat/desktop-bench-vm.md D4): DEFAULT DENY.
 * Allows only a `desktop_action` ask for an app the task lists (plus the window
 * list, and the clipboard for a task that declares it). Never the whole screen.
 * Anything that is not a desktop action (a shell, hooks trust, a publish…) is denied.
 */
export function answerAsk(
  task: Pick<Task, "apps" | "allowClipboard">,
  req: Pick<PermissionRequest, "kind" | "input">,
): Answer {
  const input = (typeof req.input === "object" && req.input !== null ? req.input : {}) as AskInput;
  const op = typeof input.op === "string" ? input.op : "unknown";
  const app = appOf(input);
  const record = (decision: "granted" | "denied"): AskRecord => ({
    decision,
    op: req.kind === "desktop_action" ? op : `non-desktop:${req.kind ?? "tool"}`,
    ...(app === undefined ? {} : { app }),
  });
  const deny = (): Answer => ({
    response: { allowed: false, message: "denied by the bench policy" },
    record: record("denied"),
  });
  if (req.kind !== "desktop_action") return deny();
  const allowedApp = (name: string): boolean =>
    task.apps.some((a) => a.toLowerCase() === name.toLowerCase());
  let ok = false;
  if (WINDOWLESS.has(op)) ok = true;
  else if (CLIPBOARD.has(op)) ok = task.allowClipboard === true;
  else if (op === "display_capture") ok = false;
  else if (app !== undefined) ok = allowedApp(app);
  if (!ok) return deny();
  return { response: { allowed: true, scope: "once" }, record: record("granted") };
}
