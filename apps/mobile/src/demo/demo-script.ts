/**
 * The demo's script (docs/feat/mobile-demo-mode.md Design 1, OD2): pure data,
 * wire-shaped. One computer, one project, one session with a finished history,
 * and a scripted live turn per prompt. Every update here is a
 * `@tentacle/protocol` `SessionUpdate`; `demo-script.test.ts` parses each one
 * with its schema, which is what stops drift from the real daemon's frames.
 *
 * No I/O, no clock: the peer (`demo-peer.ts`) owns time and state.
 */
import { CHART_MIME_TYPE, type ChartSpec, canonicalChartJson } from "@tentacle/core";
import type {
  ArtifactMeta,
  PermissionRequestUpdate,
  SessionUpdate,
  WireChatMessage,
} from "@tentacle/protocol";

export const DEMO_COMPUTER_NAME = "Demo computer";
export const DEMO_PROJECT_CWD = "/Users/demo/demo-project";
export const DEMO_SESSION_ID = "demo-tour";
export const DEMO_SESSION_TITLE = "Tour of tentacle";
/** Stable, so a re-attach after a redial continues the same stream. */
export const DEMO_EPOCH = "demo-epoch-1";

/** One scripted step: wait `delayMs` after the previous step, then send `update`. */
export interface DemoStep {
  readonly delayMs: number;
  readonly update: SessionUpdate;
}

const text = (t: string): SessionUpdate => ({
  type: "agent_message_chunk",
  content: { type: "text", text: t },
});

/** The session's finished history: two turns, markdown and a tool card. */
export const DEMO_HISTORY: readonly WireChatMessage[] = [
  { role: "user", content: "What can you do from my phone?" },
  {
    role: "assistant",
    content: [
      "From this phone you can drive the agent that runs on your computer:",
      "",
      "- **Send prompts** — typed or dictated — and watch the reply stream in.",
      "- **Approve or deny** every action that changes something, one tap each.",
      "- **See results**: code, tables, charts and images the agent produces.",
      "",
      "Your code and your model key stay on your computer; the phone is a remote.",
    ].join("\n"),
  },
  { role: "user", content: "Summarise the project's README." },
  {
    role: "assistant",
    content: "",
    toolCalls: [
      { id: "demo-h1", name: "fs_read", arguments: JSON.stringify({ path: "README.md" }) },
    ],
  },
  {
    role: "tool",
    toolCallId: "demo-h1",
    content: "# demo-project\n\nA small web service: an API, a worker and a dashboard.",
  },
  {
    role: "assistant",
    content:
      "**demo-project** is a small web service with three parts: an `api`, a background `worker` and a `dashboard`.\n\nSend a prompt below to see a live turn.",
  },
];

/** The chart the live turn presents (drawn natively: no WebView, no network). */
export const DEMO_CHART: ChartSpec = {
  type: "bar",
  title: "Requests per service",
  y: { unit: "k req" },
  labels: ["Mon", "Tue", "Wed", "Thu", "Fri"],
  datasets: [
    { label: "api", data: [42, 48, 51, 47, 55] },
    { label: "worker", data: [18, 22, 19, 25, 27] },
  ],
} as ChartSpec;

export const DEMO_CHART_CALL = "demo-c3";

/** The chart artifact's bytes: the validator's canonical JSON, as the real `chart` tool presents. */
export function demoChartBytes(): Uint8Array {
  return new TextEncoder().encode(canonicalChartJson(DEMO_CHART));
}

/** The chart's artifact record; `sha256`/`createdAt` come from the peer (hashing and time are not data). */
export function demoChartMeta(sha256: string, size: number, createdAt: number): ArtifactMeta {
  return {
    artifactId: "requests-per-service",
    version: 1,
    sha256,
    size,
    mimeType: CHART_MIME_TYPE,
    kind: "chart",
    title: DEMO_CHART.title ?? "Requests per service",
    callId: DEMO_CHART_CALL,
    createdAt,
  };
}

/** The first live turn: read → ask to write → (allowed) write + chart, or (denied) stop. */
export interface DemoTourTurn {
  readonly lead: readonly DemoStep[];
  /** Sent only to a client that declared `permission_request` (F5: else `denied` runs). */
  readonly ask: Omit<PermissionRequestUpdate, "requestId">;
  readonly allowed: readonly DemoStep[];
  readonly denied: readonly DemoStep[];
}

const WRITE_CALL = "demo-c2";
const NOTES = "# Weekly report\n\nTraffic is up 12% on the api.\n";

export function demoTourTurn(turnId: string, prompt: string, chart: ArtifactMeta): DemoTourTurn {
  return {
    lead: [
      { delayMs: 0, update: { type: "turn_start", turnId, prompt } },
      { delayMs: 300, update: text("Sure — let me look at this week's numbers first.\n\n") },
      {
        delayMs: 400,
        update: {
          type: "tool_call",
          toolCallId: "demo-c1",
          title: "fs_read",
          status: "in_progress",
          rawInput: { path: "metrics/requests.csv" },
        },
      },
      {
        delayMs: 500,
        update: {
          type: "tool_call_update",
          toolCallId: "demo-c1",
          status: "completed",
          content: [
            {
              type: "text",
              text: "day,api,worker\nMon,42,18\nTue,48,22\nWed,51,19\nThu,47,25\nFri,55,27",
            },
          ],
          durationMs: 12,
        },
      },
      { delayMs: 300, update: text("I'll save a short report next to it.\n\n") },
      {
        delayMs: 300,
        update: {
          type: "tool_call",
          toolCallId: WRITE_CALL,
          title: "fs_write",
          status: "pending",
          rawInput: { path: "reports/weekly.md", content: NOTES },
        },
      },
    ],
    ask: {
      type: "permission_request",
      toolCallId: WRITE_CALL,
      tool: "fs_write",
      title: "Write reports/weekly.md",
      explanation: "Create reports/weekly.md (3 lines)",
      options: [
        { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
        { optionId: "reject_once", name: "Deny", kind: "reject_once" },
      ],
      turnId,
    },
    allowed: [
      {
        delayMs: 300,
        update: {
          type: "tool_call_update",
          toolCallId: WRITE_CALL,
          status: "completed",
          content: [{ type: "text", text: "Wrote reports/weekly.md (3 lines)" }],
          durationMs: 8,
        },
      },
      { delayMs: 300, update: text("Saved. Here is the week at a glance:\n\n") },
      {
        delayMs: 300,
        update: {
          type: "tool_call",
          toolCallId: DEMO_CHART_CALL,
          title: "chart",
          status: "in_progress",
          rawInput: DEMO_CHART,
        },
      },
      {
        delayMs: 300,
        update: {
          type: "tool_call_update",
          toolCallId: DEMO_CHART_CALL,
          status: "completed",
          content: [{ type: "text", text: "Bar chart: Requests per service (2 series × 5)" }],
          artifact: chart,
        },
      },
      {
        delayMs: 300,
        update: text("The **api** peaked on Friday; the worker grows steadily. That's the tour!"),
      },
      { delayMs: 100, update: { type: "turn_end", turnId, stopReason: "end_turn" } },
    ],
    denied: [
      {
        delayMs: 200,
        update: {
          type: "tool_call_update",
          toolCallId: WRITE_CALL,
          status: "failed",
          content: [{ type: "text", text: "Permission denied by the user." }],
        },
      },
      {
        delayMs: 300,
        update: text("No problem — I left your files untouched. Nothing was written."),
      },
      { delayMs: 100, update: { type: "turn_end", turnId, stopReason: "end_turn" } },
    ],
  };
}

/** Any later prompt (typed or dictated, OD6): a short scripted reply. */
export function demoReplyTurn(turnId: string, prompt: string): readonly DemoStep[] {
  return [
    { delayMs: 0, update: { type: "turn_start", turnId, prompt } },
    {
      delayMs: 400,
      update: text(
        "This is the demo, so my answers are scripted. Pair your own computer to put a real agent to work on your code.",
      ),
    },
    { delayMs: 100, update: { type: "turn_end", turnId, stopReason: "end_turn" } },
  ];
}

/** A cancelled turn's end (the person tapped Stop). */
export function demoCancelled(turnId: string): SessionUpdate {
  return { type: "turn_end", turnId, stopReason: "cancelled" };
}
