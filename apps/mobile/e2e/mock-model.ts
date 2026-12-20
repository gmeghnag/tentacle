/**
 * The E2E mock model (docs/feat/mobile-app-shell.md step 3, extended by
 * docs/feat/mobile-session-view.md 12c): an OpenAI-style SSE endpoint so a REAL
 * `serve` streams turns without any provider.
 *
 * Four prompts have a meaning the flows rely on:
 * - `HOLD …` streams slowly, so its session stays visibly `running` (it never
 *   ends on its own);
 * - `EDIT <name>` ends with a real OpenAI TOOL CALL (`fs_write`, an `ask` tool:
 *   `tools/src/builtins.ts`), which is what puts a `permission_request` on the
 *   wire for flow 08/09/10 to answer from the phone or the laptop;
 * - `SLOW …` streams a few seconds and then ENDS (the running indicator is
 *   observable, and `turn-idle` follows);
 * - `MODELFAIL <status>` (flow 54) answers that HTTP status instead of streaming:
 *   the turn fails ON THE MODEL, and the phone must say so in the model's words;
 * - `SHOWCASE …` answers with `SHOWCASE_MD` (the screenshot flow's markdown);
 * - `AGENTS27` / `SHELLJOB27` (flow 27) launch two background children and a
 *   background shell job; a child (`CHILDSTEPS n`) takes n slow `fs_read` steps;
 * - `TOOLROWS29` (flow 29) is a three-round turn with reasoning and four calls
 *   (`TOOLROWS_PROMPT`);
 * - anything else answers in five chunks, fast.
 *
 * The tool call is streamed the way a real server streams one (a `tool_calls`
 * delta with an `id`, a `function.name` and the arguments, then
 * `finish_reason: "tool_calls"`), because that is the shape
 * `packages/providers/src/tool-call-stream.ts` reassembles; a single
 * whole-call frame would not exercise it.
 */

import { FILE_VIEW_EDIT, FILE_VIEW_MULTI_EDITS, FILE_VIEW_PAGE } from "./file-view-fixture.ts";

export interface MockModelOptions {
  /** How long a `HOLD` stream keeps streaming (a rough total, ms). */
  readonly holdMs?: number;
  /** The spacing of a flow-27 child's rounds (ms; `CHILD_STEP_MS` by default). */
  readonly childStepMs?: number;
  /** Flow 29's round-3 thinking spacing (ms; `TOOLROWS_THINK_MS` by default). */
  readonly thinkMs?: number;
  /** How long a `GATED` turn waits for `release()` before it ends anyway (ms). */
  readonly gateCapMs?: number;
}

export interface MockModel {
  /** `http://127.0.0.1:<port>/v1` — what `TENTACLE_MODEL_BASE_URL` gets. */
  readonly baseUrl: string;
  /** True while a `HOLD` request streams (the harness waits on it). */
  readonly held: () => boolean;
  /** True while a `GATED` turn waits for `release()` (docs/fix/mobile-e2e-reds.md). */
  readonly gated: () => boolean;
  /** Ends the waiting `GATED` turn (the `model-release` hook); a no-op when none waits. */
  release(): void;
  /** Every prompt the model was actually asked (the flows' daemon-side truth). */
  readonly prompts: readonly string[];
  /** Every refusal-with-a-reply that reached the model (flow 08's reply variant). */
  readonly replies: readonly string[];
  /** The tool-call ids this mock minted, in order (`tool-<id>-ok` in a flow). */
  readonly calls: readonly string[];
  stop(): void;
}

/**
 * The sentence the agent appends after a person's refusal reply (`agent.ts`'s
 * `REPLY_GUIDANCE`), verbatim: it is what lets this module tell the person's
 * words from the guidance after them.
 */
const REPLY_GUIDANCE =
  "Answer the user or change your approach; request this tool again only if you still need it.";

/** One SSE frame carrying an OpenAI-style delta. */
function frame(delta: object, finish?: string): string {
  const choices = finish === undefined ? [{ delta }] : [{ delta, finish_reason: finish }];
  return `data: ${JSON.stringify({ choices })}\n\n`;
}

const DELTAS = ["Hello", " from", " the", " mock", " model."];

/**
 * How many holds the `THINKHOLD FAST` load lasts: longer than every wait flow
 * `90-perf-stream` can spend under it (docs/feat/mobile-ui-fluidity-s0.md).
 */
export const FAST_HOLDS = 3;

/**
 * `SHOWCASE …` (docs/feat/mobile-ui-polish.md Slice 6, flow `24-ui-shots`): one
 * answer with every markdown shape the Conversation mockup draws — inline code
 * short (a chip) and long (a run), a fenced block whose quotes, `<`, `>` and `&`
 * must show as themselves (owner B7), a table and a list — so one screenshot
 * shows them all. Streamed in a few chunks, split at line ends.
 */
export const SHOWCASE_MD = [
  "The quit path calls `closeSessions()`, which sends `session/close` for every open session.\n",
  "\nRun it with `python3 dirscanner.py [path] [-n N] [--hidden]` to see the totals:\n",
  "\n```python\n",
  "def human(n):\n",
  "    return f\"{n:,} B\" if n < 1024 else f'{n / 1024:.1f} KB'\n",
  "\n",
  "print(f\"{'EXT':<12}{'FILES':>8}\")  # a < b && c > d\n",
  "```\n",
  "\n| Ext | Files | Size |\n|---|---|---|\n| .ts | 412 | 1.9 MB |\n| .md | 38 | 210 KB |\n",
  "\n- Quitting now only **detaches**\n- The turn keeps running on the daemon\n",
];

/** Chunk spacing of a `SLOW` stream (ms): long enough for a UI flow to observe it. */
export const SLOW_MS = 900;

/**
 * Chunk spacing of a `STEADY` stream (ms): a turn that runs long enough for a flow
 * to TYPE AND QUEUE a steer into it (13d's flow 12), and still ENDS, so the steer is
 * injected at its next model-round boundary.
 */
// 4 s (was 2.5 s): on iOS 26 Maestro's type + hide-keyboard + tap took longer
// than a 12.5 s turn, so the steer landed after it ended (docs/feat/mobile-e2e-gate.md).
export const STEADY_MS = 4000;

/**
 * A `GATED` turn nobody releases (or aborts) ends after this (ms): a forgotten
 * gate never hangs a run. The flow timeout's own length, so no flow outlives it.
 */
export const GATE_CAP_MS = 600_000;

/**
 * The user text of an OpenAI chat request's last user message. The content may be
 * a plain string, or (with images) the provider's content ARRAY
 * (`[{type:"text"},{type:"image_url"}]`) — 13d's flow 18 needs both.
 */
export function lastUserText(body: unknown): string {
  const messages = (body as { messages?: unknown }).messages;
  if (!Array.isArray(messages)) {
    return "";
  }
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i] as { role?: unknown; content?: unknown };
    if (m.role !== "user") {
      continue;
    }
    if (typeof m.content === "string") {
      return m.content;
    }
    if (Array.isArray(m.content)) {
      return m.content
        .flatMap((part) => {
          const p = part as { type?: unknown; text?: unknown };
          return p.type === "text" && typeof p.text === "string" ? [p.text] : [];
        })
        .join("\n");
    }
  }
  return "";
}

/** How many image parts the request's last user message carries (13d's flow 18). */
export function lastUserImages(body: unknown): number {
  const messages = (body as { messages?: unknown }).messages;
  if (!Array.isArray(messages)) {
    return 0;
  }
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i] as { role?: unknown; content?: unknown };
    if (m.role !== "user" || !Array.isArray(m.content)) {
      continue;
    }
    return m.content.filter((part) => (part as { type?: unknown }).type === "image_url").length;
  }
  return 0;
}

/**
 * Every refusal-with-a-reply in the request's history: the daemon puts the
 * person's words into the tool message (`denialReply`), so the model seeing them
 * is the observable flow 08's reply variant asserts on.
 */
export function replyTexts(body: unknown): readonly string[] {
  const messages = (body as { messages?: unknown }).messages;
  if (!Array.isArray(messages)) {
    return [];
  }
  const out: string[] = [];
  for (const raw of messages) {
    const m = raw as { role?: unknown; content?: unknown };
    if (m.role !== "tool" || typeof m.content !== "string") {
      continue;
    }
    // The agent's own wording (`agent.ts`): "Permission denied by the user: …
    // The user replied:\n<the person's words>\n<REPLY_GUIDANCE>". The guidance is
    // dropped by the reply-text schema's own bound: everything before the fixed
    // sentence that follows the person's words.
    const at = m.content.indexOf("The user replied:");
    if (at < 0) {
      continue;
    }
    const rest = m.content.slice(at + "The user replied:".length).replace(/^\s*\n/, "");
    const guidanceAt = rest.indexOf(REPLY_GUIDANCE);
    const reply = (guidanceAt < 0 ? rest : rest.slice(0, guidanceAt)).trim();
    if (reply !== "") {
      out.push(reply);
    }
  }
  return out;
}

/**
 * The one file a tool-call prompt writes: `project/<name>`. Matched on a LINE,
 * not the whole text: the daemon renders its own `[context: …]` line onto the
 * user message every request (`core/src/model.ts` `contextUsage`), so the model
 * sees the person's text followed by a line the person never typed. Anchoring on
 * `^…$` of the whole prompt missed every `EDIT` (found by the first iOS 26 run).
 */
export function editTarget(prompt: string): string | null {
  for (const line of prompt.split("\n")) {
    const match = /^EDIT\s+(\S+)\s*$/.exec(line.trim());
    if (match?.[1] !== undefined) {
      return match[1];
    }
  }
  return null;
}

/**
 * Flow 27 (docs/feat/mobile-chrome.md S9). `AGENTS27` on a line launches TWO
 * background children with `agent_task{background}`: a LONG one (60 steps, so
 * the flow can watch its steps, message it and Stop it) and a SHORT one (3 steps,
 * it ends on its own and leaves a report). `SHELLJOB27` starts `sleep 30` as a
 * background shell job (an `ask` tool: the flow approves it).
 */
export const AGENTS_PROMPT = "AGENTS27";
export const SHELLJOB_PROMPT = "SHELLJOB27";
/**
 * Flow 27, the job ROWS step (docs/feat/job-rows-s3.md D11/D12): `JOBREADS27`
 * starts a NAMED background shell (`sleep 5`, `description: "Wait a bit"`,
 * `name: "nap"`), then reads its output TWICE in one round — the two calls the
 * phone must fold into one `Read output · nap` row (`×2`). Five seconds: the
 * flow's own last assertion needs the job ENDED (the pill goes at zero), and a
 * `sleep 20` would outlive that wait.
 */
export const JOBREADS_PROMPT = "JOBREADS27";
/**
 * Flow 30 (T8.1): `present` the escape fixture as artifact id `escape`, so the
 * card is addressable as `artifact-card-escape`. The bytes are a WORKSPACE file
 * (`present`'s `path`), which the harness writes with `__PROBE__` substituted for
 * its own probe listener — the fixture itself stays a fixture.
 */
export const ESCAPE_PROMPT = "ESCAPE30";
/** The artifact id the escape fixture is presented under (the flow's card id). */
export const ESCAPE_ARTIFACT_ID = "escape";
/** Flow 31 (docs/feat/model-charts.md T6): the model calls `chart` with `CHART_SPEC`. */
export const CHART_PROMPT = "CHART31";
export const CHART_SPEC = {
  type: "line",
  title: "Ricavi",
  labels: ["gen", "feb", "mar", "apr", "mag", "giu"],
  y: { unit: "€" },
  datasets: [
    { label: "2026", data: [11800, 12500, 13900, 14100, 15800, 16200] },
    { label: "2025", data: [10200, 10900, 11500, 11800, 12600, 13100] },
  ],
} as const;
/**
 * Flow 56 (docs/feat/scene3d-phone-viewer.md): the model calls `scene3d` with
 * `SCENE_SPEC` — a small room with two `wall`s (cutaway), measures tied to their
 * objects (`for`) and three presets.
 */
export const SCENE_PROMPT = "SCENE56";
export const SCENE_SPEC = {
  v: 1,
  title: "Stanza",
  materials: {
    floor: { color: "#c8b89a", roughness: 0.9 },
    wall: { color: "#e8e4dc" },
    wood: { color: "#8a5a3b" },
    canvas: { color: "#3f7f8f" },
  },
  objects: [
    { id: "floor", type: "box", size: [4, 0.1, 3], at: [0, 0.05, 0], material: "floor" },
    {
      id: "front",
      type: "box",
      size: [4, 2.6, 0.1],
      at: [0, 1.4, 1.5],
      wall: true,
      material: "wall",
    },
    {
      id: "back",
      type: "box",
      size: [4, 2.6, 0.1],
      at: [0, 1.4, -1.5],
      wall: true,
      material: "wall",
    },
    {
      id: "side",
      type: "box",
      size: [0.1, 2.6, 3],
      at: [-2, 1.4, 0],
      wall: true,
      material: "wall",
    },
    { id: "table", type: "box", size: [1.4, 0.75, 0.8], at: [0.3, 0.475, 0], material: "wood" },
    { id: "lamp", type: "cylinder", radius: 0.12, height: 0.4, at: [0.6, 1.05, 0.1] },
    {
      id: "awning",
      type: "box",
      size: [4, 0.05, 1],
      at: [0, 2.8, 2],
      hidden: true,
      material: "canvas",
    },
  ],
  dimensions: [
    { from: [-2, 0.12, 1.7], to: [2, 0.12, 1.7], label: "4 m" },
    { from: [-0.4, 0.9, 0.5], to: [1, 0.9, 0.5], label: "1,4 m", for: "table" },
    { from: [-2, 2.9, 2.6], to: [2, 2.9, 2.6], label: "tenda 4 m", for: "awning" },
  ],
  labels: [{ at: [0.3, 1.4, 0], text: "Tavolo", for: "table" }],
  camera: { position: [3.5, 2.6, 4.5], target: [0, 1, 0] },
  variants: [
    { name: "Sera", lights: { preset: "evening" } },
    { name: "Tenda", show: ["awning"], hide: ["lamp"] },
    { name: "Dall'alto", camera: { position: [0, 8, 0.01], target: [0, 0, 0] } },
  ],
} as const;
/**
 * Flow 59 (docs/feat/scene3d-labels.md): a small board under many labels — the
 * owner's pile-up (six labels clustered over a 68,6 × 53,4 mm board, two
 * measures, three presets). Units: cm.
 */
export const SCENE_LABELS_PROMPT = "SCENE59";
export const SCENE_LABELS_SPEC = {
  v: 1,
  title: "Scheda",
  materials: {
    pcb: { color: "#1f6f8b", roughness: 0.7 },
    metal: { color: "#b8b8b8", metalness: 0.8, roughness: 0.3 },
    chip: { color: "#222222" },
    header: { color: "#111111" },
  },
  objects: [
    { id: "board", type: "box", size: [6.86, 0.16, 5.34], at: [0, 0.08, 0], material: "pcb" },
    { id: "usb", type: "box", size: [1.6, 1.1, 1.2], at: [-2.9, 0.71, 1.4], material: "metal" },
    { id: "power", type: "box", size: [1.4, 1.1, 0.9], at: [-3.0, 0.71, -1.9], material: "header" },
    { id: "mcu", type: "box", size: [3.5, 0.4, 0.9], at: [0.9, 0.36, -1.2], material: "chip" },
    {
      id: "pins",
      type: "box",
      size: [4.2, 0.85, 0.25],
      at: [0.6, 0.585, 2.45],
      material: "header",
    },
    { id: "reset", type: "box", size: [0.6, 0.35, 0.6], at: [-1.6, 0.335, 2.0], material: "metal" },
    { id: "led", type: "box", size: [0.2, 0.1, 0.1], at: [-0.8, 0.21, 1.6] },
  ],
  dimensions: [
    { from: [-3.43, 0.3, 2.9], to: [3.43, 0.3, 2.9], label: "68,6 mm" },
    { from: [3.6, 0.3, -2.67], to: [3.6, 0.3, 2.67], label: "53,4 mm" },
  ],
  labels: [
    { at: [-2.9, 1.3, 1.4], text: "USB", for: "usb" },
    { at: [-3.0, 1.3, -1.9], text: "Power jack", for: "power" },
    { at: [0.9, 0.6, -1.2], text: "ATmega328P", for: "mcu" },
    { at: [0.6, 1.05, 2.45], text: "Digital pins", for: "pins" },
    { at: [-1.6, 0.55, 2.0], text: "Reset", for: "reset" },
    { at: [-0.8, 0.3, 1.6], text: "LED 13", for: "led" },
  ],
  camera: { position: [7, 9, 10], target: [0, 0, 0] },
  variants: [
    { name: "Top", camera: { position: [0, 14, 0.01], target: [0, 0, 0] } },
    { name: "No headers", hide: ["pins"] },
    { name: "Studio", lights: { preset: "studio" } },
  ],
} as const;
/**
 * Flow 58 (docs/feat/scene3d-physics.md): the model calls `scene3d` with a
 * `physics` block — a ball over a floor and a crate (the floor is a fixed
 * collider because it is not listed).
 */
export const SCENE_PHYSICS_PROMPT = "SCENE58";
export const SCENE_PHYSICS_SPEC = {
  v: 1,
  title: "Palla",
  materials: { floor: { color: "#c8b89a" }, ball: { color: "#c0392b" } },
  objects: [
    { id: "floor", type: "box", size: [3, 0.1, 3], at: [0, 0.05, 0], material: "floor" },
    { id: "ball", type: "sphere", radius: 0.2, at: [0, 1.5, 0], material: "ball" },
    { id: "crate", type: "box", size: [0.4, 0.4, 0.4], at: [0.6, 0.3, 0] },
  ],
  physics: {
    v: 1,
    bodies: [
      { id: "ball", type: "dynamic", bounce: 0.6 },
      { id: "crate", type: "dynamic", mass: 2 },
    ],
  },
} as const;
/**
 * Flow 61 (docs/feat/scene3d-motion-phone.md OD7): the model calls `scene3d`
 * with a `motion` block — a cross-plane V8 (crank along z at 3000 rpm, banks
 * ±45°, throws 0/90/270/180), the core test's fixture: slowed 1/25 at «Normale».
 */
export const SCENE_MOTION_PROMPT = "SCENE61";
export const SCENE_MOTION_SPEC = ((): Record<string, unknown> => {
  const objects: Record<string, unknown>[] = [
    { id: "crank", type: "cylinder", radius: 0.02, height: 0.5, rotate: [90, 0, 0] },
  ];
  const parts: Record<string, unknown>[] = [
    { id: "crank", spin: { pivot: [0, 0, 0], axis: [0, 0, 1], rpm: 3000 } },
  ];
  let n = 0;
  for (const [k, phase] of [0, 90, 270, 180].entries()) {
    for (const bank of [-45, 45]) {
      n++;
      const z = -0.2 + k * 0.1 + (bank > 0 ? 0.02 : 0);
      objects.push({ id: `p${n}`, type: "cylinder", radius: 0.045, height: 0.05, at: [0, 0.2, z] });
      objects.push({ id: `r${n}`, type: "box", size: [0.02, 0.15, 0.01], at: [0, 0.1, z] });
      parts.push({
        id: `p${n}`,
        piston: { crank: "crank", throw: 0.043, length: 0.15, bank, phase, rod: `r${n}` },
      });
    }
  }
  return { v: 1, title: "V8", objects, motion: { v: 1, parts } };
})();
/**
 * Flow 29 (docs/feat/mobile-tool-rows.md S3): a turn of three rounds that draws
 * the thread of steps. Round 1 thinks, says a line, then runs two `shell` calls
 * (one ok, one failing); round 2 thinks (folded into the next step) and calls a
 * ranged `fs_read` and an MCP tool the daemon does not have (an error row);
 * round 3 thinks SLOWLY (the live `Thinking…` footer) and answers.
 */
export const TOOLROWS_PROMPT = "TOOLROWS29";
/**
 * Flow 53 (docs/feat/tool-group.md): two rounds of four calls (a command, three
 * reads; a command, two reads, an unknown MCP tool that errors) and an answer:
 * ONE group row `Ran 5 tools · 2 commands` plus the failed call drawn alone.
 */
export const TOOLGROUP_PROMPT = "TOOLGROUP53";
/** Flow 53's lone call (docs/feat/mobile-tool-group-live.md rule 1): `Ran 1 tool`. */
export const TOOLGROUP_ONE_PROMPT = "TOOLGROUP53ONE";
/** Round 3's thinking spacing (ms): long enough for a flow to shoot the footer. */
export const TOOLROWS_THINK_MS = 2500;
/**
 * Flow 38's turn (docs/fix/mobile-running-row.md): round 1 thinks, then runs ONE
 * described `shell` call that takes a while (the live running row: the sentence
 * shimmering, the running node); round 2 thinks SLOWLY (the live `Thinking`
 * footer) and answers. The thought folded into the step must NOT show in its
 * tap detail (owner, docs/feat/shell-intent-line.md).
 */
export const RUNROW_PROMPT = "RUNROW38";
/** Flow 38's described shell sentence — long, so a clipped label shows. */
export const RUNROW_SENTENCE = "Test DNS con 50 query e latenze misurate per ogni risolutore";
/** Flow 38's folded thought (asserted ABSENT from the tap detail). */
export const RUNROW_THOUGHT = "Measure the resolver latency with fifty queries.";
/** Flow 38's FAILED described shell (fix round 1): `exit N` on the `$` line, a command too long for one. */
export const RUNROW_FAIL_SENTENCE = "Controllo il container del resolver";
/**
 * Flow 41's turn (docs/feat/mobile-file-view.md, Validation part 1): round 1
 * WRITES a new html page, round 2 READS a range of it, round 3 EDITS it once,
 * round 4 MULTI-EDITS it, round 5 answers. The page's name is new on every turn
 * (a retried flow must still write a NEW file: `new file`).
 */
export const FILEVIEW_PROMPT = "FILEVIEW41";
/**
 * Flow 52's answer (docs/fix/mobile-hscroll-vs-time-swipe.md): a plain
 * sentence, a table much wider than a phone and a fenced block with one very
 * long line — short enough for all three to be on screen at once.
 */
export const HSCROLL_PROMPT = "HSCROLL52";
export const HSCROLL_ANSWER = [
  "Swipe the table, then the code block.",
  "",
  "| Resolver | Region | Median latency | Worst latency | Queries sent | Queries lost | Last checked |",
  "|---|---|---|---|---|---|---|",
  "| primary-resolver | europe-south | 12 milliseconds | 48 milliseconds | 50 queries | 0 queries | this morning |",
  "| backup-resolver | europe-north | 19 milliseconds | 77 milliseconds | 50 queries | 1 query | this morning |",
  "",
  "```sh",
  "dig @resolver.example.internal service.cluster.example.internal +short +time=2 +tries=1 +noall +answer +stats",
  "```",
].join("\n");
/** A child's prompt: `CHILDSTEPS <n>` — it calls `fs_read` n times, one per round, then reports. */
export const CHILD_MARK = "CHILDSTEPS";
/** The spacing of a child's rounds (ms): slow enough for a flow to see its steps advance. */
export const CHILD_STEP_MS = 2000;
export const LONG_CHILD_STEPS = 60;
export const SHORT_CHILD_STEPS = 3;

/** One of the flow's prompts, matched on a LINE (the daemon adds its own `[context: …]` line). */
export function promptLine(prompt: string, word: string): boolean {
  return prompt.split("\n").some((line) => line.trim() === word);
}

/**
 * A prompt whose model call must FAIL, with that HTTP status: `MODELFAIL <status>`
 * (flow 54, docs/fix/mobile-turn-error.md). The provider turns the answer into a
 * model error, the daemon states it on `turn_end{stopReason:"error"}` and the
 * phone must show ITS words — not «that turn's stream was lost».
 */
const MODEL_FAIL = /^MODELFAIL (\d{3})$/;

/** The body the failing answer carries (it is what the phone's detail shows). */
export const MODEL_FAIL_MESSAGE = "the mock model was asked to fail";

/**
 * How long a failing answer takes. A real provider answers a 401 at once and the
 * retry policy spends ~1 s on a 429, so a flow would never CATCH the turn
 * running — and a step that waits for `turn-running` would fail on a turn that
 * did happen. Three seconds is what makes both turns observable.
 */
const MODEL_FAIL_DELAY_MS = 3_000;

/** The status a `MODELFAIL <status>` prompt asks for, or null for any other prompt. */
export function modelFailStatus(prompt: string): number | null {
  for (const line of prompt.split("\n")) {
    const match = MODEL_FAIL.exec(line.trim());
    if (match?.[1] !== undefined) {
      return Number(match[1]);
    }
  }
  return null;
}

/**
 * `CALL <tool> <json args>` lines (the QA sweep, docs/fix/mobile-qa-sweep.md):
 * the round calls each named tool with those arguments, in order. `[]`: none.
 * A line whose JSON does not parse is not a call. `GATED CALL …` is the same call in
 * a turn that then waits for `model-release`: on ONE line, because in the phone's
 * composer Return sends (flow 63).
 */
export function callDirectives(prompt: string): { name: string; args: object }[] {
  const calls: { name: string; args: object }[] = [];
  for (const line of prompt.split("\n")) {
    const match = /^(?:GATED\s+)?CALL\s+(\S+)\s+(\{.*\})\s*$/.exec(line.trim());
    if (match?.[1] === undefined || match[2] === undefined) {
      continue;
    }
    try {
      calls.push({ name: match[1], args: JSON.parse(match[2]) });
    } catch {
      // not a call
    }
  }
  return calls;
}

/**
 * A child's plan: how many steps its prompt asks for, from ANY of its user
 * messages (the person's own message to it arrives as a later user message, like
 * a steer, so the LAST one is not always the prompt). `null`: not a child.
 */
export function childSteps(body: unknown): number | null {
  const messages = (body as { messages?: unknown }).messages;
  if (!Array.isArray(messages)) {
    return null;
  }
  for (const raw of messages) {
    const m = raw as { role?: unknown; content?: unknown };
    if (m.role !== "user" || typeof m.content !== "string") {
      continue;
    }
    const match = new RegExp(`${CHILD_MARK} (\\d+)`).exec(m.content);
    if (match?.[1] !== undefined) {
      return Number(match[1]);
    }
  }
  return null;
}

/** How many tool results the request carries: the steps a child already took. */
export function toolResults(body: unknown): number {
  const messages = (body as { messages?: unknown }).messages;
  if (!Array.isArray(messages)) {
    return 0;
  }
  return messages.filter((m) => (m as { role?: unknown }).role === "tool").length;
}

/** How many tool results follow the LAST user message: the rounds this turn already ran. */
export function toolResultsThisTurn(body: unknown): number {
  const messages = (body as { messages?: unknown }).messages;
  if (!Array.isArray(messages)) {
    return 0;
  }
  let count = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const role = (messages[i] as { role?: unknown }).role;
    if (role === "user") {
      break;
    }
    if (role === "tool") {
      count += 1;
    }
  }
  return count;
}

/** One streamed tool call at `index` (id, name, then the arguments). */
function toolCallFrames(index: number, id: string, name: string, args: object): string[] {
  return [
    frame({ tool_calls: [{ index, id, type: "function", function: { name, arguments: "" } }] }),
    frame({ tool_calls: [{ index, function: { arguments: JSON.stringify(args) } }] }),
  ];
}

export function startMockModel(options: MockModelOptions = {}): MockModel {
  const holdMs = options.holdMs ?? 60_000;
  const childStepMs = options.childStepMs ?? CHILD_STEP_MS;
  const thinkMs = options.thinkMs ?? TOOLROWS_THINK_MS;
  let holding = false;
  const gateCapMs = options.gateCapMs ?? GATE_CAP_MS;
  // The waiting `GATED` turn's resolver; null when none waits, so a stray
  // release never pre-opens the NEXT gate.
  let gate: (() => void) | null = null;
  const prompts: string[] = [];
  const replies: string[] = [];
  const calls: string[] = [];
  // Flow 41's page: a new name per turn.
  const fileView = { turns: 0, path: "" };
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    async fetch(req) {
      if (req.method === "GET") {
        return Response.json({ ok: true });
      }
      // Flow 54: a prompt that asks the model to FAIL. The answer is an HTTP
      // error, so the stream below never runs — recorded here instead, because
      // `/model-prompts` is the flow's daemon-side truth that the turn really
      // reached the model.
      const probe = (await req
        .clone()
        .json()
        .catch(() => ({}))) as unknown;
      const asked = lastUserText(probe);
      const failStatus = modelFailStatus(asked);
      if (failStatus !== null) {
        prompts.push(asked);
        await Bun.sleep(MODEL_FAIL_DELAY_MS);
        return Response.json({ error: { message: MODEL_FAIL_MESSAGE } }, { status: failStatus });
      }
      return new Response(
        stream(req, {
          holdMs,
          childStepMs,
          thinkMs,
          setHeld: (v) => {
            holding = v;
          },
          // Opens on `release()`, on the request's abort (a cancel or send-now
          // ended the turn: flow 13) or at the cap — whichever comes first.
          waitGate: (signal) =>
            new Promise<void>((resolve) => {
              const timer = setTimeout(open, gateCapMs);
              function open(): void {
                clearTimeout(timer);
                signal.removeEventListener("abort", open);
                if (gate === open) {
                  gate = null;
                }
                resolve();
              }
              gate = open;
              signal.addEventListener("abort", open);
            }),
          prompts,
          replies,
          calls,
          fileView,
        }),
        {
          headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
        },
      );
    },
  });
  return {
    baseUrl: `http://127.0.0.1:${server.port}/v1`,
    held: () => holding,
    gated: () => gate !== null,
    release: () => gate?.(),
    prompts,
    replies,
    calls,
    stop: () => server.stop(true),
  };
}

/** Tool-call ids the mock mints, so a flow can name `tool-<id>-ok`. */
export const TOOL_CALL_PREFIX = "mocked-";

function stream(
  req: Request,
  ctx: {
    readonly holdMs: number;
    readonly childStepMs: number;
    readonly thinkMs: number;
    readonly setHeld: (v: boolean) => void;
    readonly waitGate: (signal: AbortSignal) => Promise<void>;
    readonly prompts: string[];
    readonly replies: string[];
    readonly calls: string[];
    readonly fileView: { turns: number; path: string };
  },
): ReadableStream {
  const encoder = new TextEncoder();
  return new ReadableStream({
    async start(controller) {
      const body = await req.json().catch(() => ({}));
      const prompt = lastUserText(body);
      ctx.prompts.push(prompt);
      // A request whose LAST message is a TOOL RESULT is the follow-up round: the
      // tool already ran, so this round answers in prose. Emitting the call again
      // would loop for ever (a real server does not re-call a finished tool).
      const messages = (body as { messages?: readonly { role?: string }[] }).messages ?? [];
      const followUp = messages[messages.length - 1]?.role === "tool";
      for (const reply of replyTexts(body)) {
        if (!ctx.replies.includes(reply)) {
          ctx.replies.push(reply);
        }
      }
      const send = (chunk: string) => controller.enqueue(encoder.encode(chunk));
      const mint = () => {
        const id = `${TOOL_CALL_PREFIX}${ctx.calls.length + 1}`;
        ctx.calls.push(id);
        return id;
      };
      // Flow 27: a background child (before any other rule — its rounds end in
      // tool results, and the person's message to it is a later user message).
      const steps = childSteps(body);
      if (steps !== null) {
        const done = toolResults(body);
        await Bun.sleep(ctx.childStepMs);
        if (done < steps) {
          for (const chunk of toolCallFrames(0, mint(), "fs_read", {
            path: `project/step-${done + 1}.txt`,
          })) {
            send(chunk);
          }
          send(frame({}, "tool_calls"));
        } else {
          send(frame({ content: `Child report: ${steps} steps done.` }));
          send(frame({}, "stop"));
        }
        send(DONE_FRAME);
        controller.close();
        return;
      }
      // Flow 29: the round is picked by how many of this turn's tools already ran.
      if (promptLine(prompt, TOOLROWS_PROMPT)) {
        const done = toolResultsThisTurn(body);
        const think = (text: string) => send(frame({ reasoning_content: text }));
        if (done === 0) {
          think("The person wants a look at the workspace. ");
          think("Make a notes file first, then check a folder that may not exist.");
          send(frame({ content: "Checking the workspace first." }));
          for (const chunk of [
            ...toolCallFrames(0, mint(), "shell", {
              command: "seq 1 40 > notes.txt && wc -l notes.txt",
            }),
            ...toolCallFrames(1, mint(), "shell", { command: "ls missing-dir" }),
          ]) {
            send(chunk);
          }
          send(frame({}, "tool_calls"));
        } else if (done < 4) {
          think("notes.txt has 40 lines; read the first 20. ");
          think("Then size the browser to a phone.");
          for (const chunk of [
            ...toolCallFrames(0, mint(), "fs_read", { path: "notes.txt", offset: 1, limit: 20 }),
            ...toolCallFrames(1, mint(), "mcp__demo__browser_resize", { width: 430, height: 932 }),
          ]) {
            send(chunk);
          }
          send(frame({}, "tool_calls"));
        } else {
          for (const part of [
            "missing-dir does not exist, ",
            "and there is no browser server here. ",
            "The notes file is fine. ",
            "Summarise that.",
          ]) {
            think(part);
            await Bun.sleep(ctx.thinkMs);
          }
          send(frame({ content: "The workspace has **notes.txt** (40 lines). " }));
          send(frame({ content: "`missing-dir` is not there, and no browser tool is set up." }));
          send(frame({}, "stop"));
        }
        send(DONE_FRAME);
        controller.close();
        return;
      }
      // Flow 53, the lone call (docs/feat/mobile-tool-group-live.md rule 1): one read, one answer.
      if (promptLine(prompt, TOOLGROUP_ONE_PROMPT)) {
        if (toolResultsThisTurn(body) === 0) {
          for (const chunk of toolCallFrames(0, mint(), "fs_read", {
            path: "notes.txt",
            limit: 3,
          })) {
            send(chunk);
          }
          send(frame({}, "tool_calls"));
        } else {
          send(frame({ content: "One read was enough." }));
          send(frame({}, "stop"));
        }
        send(DONE_FRAME);
        controller.close();
        return;
      }
      // Flow 53: eight consecutive calls (6 tools, 2 commands, 1 error), one answer.
      // Each round thinks first (the expanded list's `Thought` rows); round 2 thinks
      // SLOWLY, so the flow sees the live slot be the footer alone (mobile-tool-group-live D2).
      if (promptLine(prompt, TOOLGROUP_PROMPT)) {
        const done = toolResultsThisTurn(body);
        if (done === 0 || done === 4) {
          if (done === 0) {
            send(frame({ reasoning_content: "Make the notes file, then read it in pieces." }));
          } else {
            for (const part of [
              "Count the lines, ",
              "read two more pieces, ",
              "then size the browser.",
            ]) {
              send(frame({ reasoning_content: part }));
              await Bun.sleep(ctx.thinkMs);
            }
          }
          const calls: [string, object][] = [
            ["shell", { command: done === 0 ? "seq 1 40 > notes.txt" : "wc -l notes.txt" }],
            ["fs_read", { path: "notes.txt", offset: 1, limit: 5 }],
            ["fs_read", { path: "notes.txt", offset: 6, limit: 5 }],
            done === 0
              ? ["fs_read", { path: "notes.txt", offset: 11, limit: 5 }]
              : ["mcp__demo__browser_resize", { width: 430, height: 932 }],
          ];
          const chunks = calls.flatMap(([name, args], i) => toolCallFrames(i, mint(), name, args));
          for (const chunk of chunks) {
            send(chunk);
          }
          send(frame({}, "tool_calls"));
        } else {
          send(frame({ content: "All eight calls ran." }));
          send(frame({}, "stop"));
        }
        send(DONE_FRAME);
        controller.close();
        return;
      }
      // Flow 52: a wide table and a long code line, in one answer.
      if (promptLine(prompt, HSCROLL_PROMPT)) {
        send(frame({ content: HSCROLL_ANSWER }));
        send(frame({}, "stop"));
        send(DONE_FRAME);
        controller.close();
        return;
      }
      // Flow 41: one html page written, read, edited, multi-edited.
      if (promptLine(prompt, FILEVIEW_PROMPT)) {
        const done = toolResultsThisTurn(body);
        if (done === 0) {
          ctx.fileView.turns += 1;
          ctx.fileView.path =
            ctx.fileView.turns === 1
              ? "project/mascot.html"
              : `project/mascot-${ctx.fileView.turns}.html`;
        }
        const path = ctx.fileView.path;
        const call =
          done === 0
            ? { name: "fs_write", args: { path, content: FILE_VIEW_PAGE } }
            : done === 1
              ? { name: "fs_read", args: { path, offset: 1, limit: 40 } }
              : done === 2
                ? { name: "fs_edit", args: { path, ...FILE_VIEW_EDIT } }
                : done === 3
                  ? { name: "fs_multi_edit", args: { path, edits: FILE_VIEW_MULTI_EDITS } }
                  : null;
        if (call === null) {
          send(frame({ content: "The page is written, read and edited." }));
          send(frame({}, "stop"));
        } else {
          for (const chunk of toolCallFrames(0, mint(), call.name, call.args)) {
            send(chunk);
          }
          send(frame({}, "tool_calls"));
        }
        send(DONE_FRAME);
        controller.close();
        return;
      }
      // Flow 38: a described shell that runs a while, then a slow thought.
      if (promptLine(prompt, RUNROW_PROMPT)) {
        const think = (text: string) => send(frame({ reasoning_content: text }));
        if (toolResultsThisTurn(body) === 0) {
          think(RUNROW_THOUGHT);
          for (const chunk of toolCallFrames(0, mint(), "shell", {
            command: "sleep 20 && echo resolved 50/50",
            description: RUNROW_SENTENCE,
          })) {
            send(chunk);
          }
          send(frame({}, "tool_calls"));
        } else if (toolResultsThisTurn(body) === 1) {
          // The FAILED row (mobile-step-rail fix round 1), its own round so its
          // permission ask comes after the first call's: a command too long for
          // one line, and a fixed `exit 125` (it really runs on the host, so it
          // must not depend on what is installed there).
          for (const chunk of toolCallFrames(0, mint(), "shell", {
            command: `echo "Error: no container named tentacle-dns-resolver-cache matches the filter" >&2; exit 125`,
            description: RUNROW_FAIL_SENTENCE,
          })) {
            send(chunk);
          }
          send(frame({}, "tool_calls"));
        } else {
          for (const part of ["All fifty resolved. ", "Summarise the latency."]) {
            think(part);
            await Bun.sleep(ctx.thinkMs * 3);
          }
          send(frame({ content: "All 50 queries resolved." }));
          send(frame({}, "stop"));
        }
        send(DONE_FRAME);
        controller.close();
        return;
      }
      if (!followUp && promptLine(prompt, ESCAPE_PROMPT)) {
        for (const chunk of toolCallFrames(0, mint(), "present", {
          title: "escape probes",
          // Relative to the session cwd (the run dir); the harness writes `project/`.
          path: `project/${ESCAPE_ARTIFACT_ID}.html`,
          id: ESCAPE_ARTIFACT_ID,
        })) {
          send(chunk);
        }
        send(frame({}, "tool_calls"));
        send(DONE_FRAME);
        controller.close();
        return;
      }
      if (!followUp && promptLine(prompt, AGENTS_PROMPT)) {
        const long = { description: "long child", prompt: `${CHILD_MARK} ${LONG_CHILD_STEPS}` };
        const short = { description: "short child", prompt: `${CHILD_MARK} ${SHORT_CHILD_STEPS}` };
        for (const chunk of [
          ...toolCallFrames(0, mint(), "agent_task", { ...long, background: true }),
          ...toolCallFrames(1, mint(), "agent_task", { ...short, background: true }),
        ]) {
          send(chunk);
        }
        send(frame({}, "tool_calls"));
        send(DONE_FRAME);
        controller.close();
        return;
      }
      if (!followUp && promptLine(prompt, SHELLJOB_PROMPT)) {
        for (const chunk of toolCallFrames(0, mint(), "shell", {
          command: "sleep 30",
          run_in_background: true,
        })) {
          send(chunk);
        }
        send(frame({}, "tool_calls"));
        send(DONE_FRAME);
        controller.close();
        return;
      }
      if (promptLine(prompt, JOBREADS_PROMPT)) {
        // Round 1: the NAMED background launch. Round 2 (the launch is the last
        // tool result): TWO reads of that same job, in one round, so the phone
        // folds them. Round 3 on: prose, from the rules below.
        const ran = toolResultsThisTurn(body);
        if (ran === 0) {
          for (const chunk of toolCallFrames(0, mint(), "shell", {
            command: "sleep 5",
            run_in_background: true,
            description: "Wait a bit",
            name: "nap",
          })) {
            send(chunk);
          }
          send(frame({}, "tool_calls"));
          send(DONE_FRAME);
          controller.close();
          return;
        }
        if (ran === 1) {
          // The id comes from the launch RESULT of THIS turn — the LAST one in
          // the body, since the conversation's earlier turns may have launched a
          // job too (`bg-N` restarts at 1 in a new process). The mock never
          // mints it.
          const id =
            [...JSON.stringify(body).matchAll(/started background job (bg-\d+)/g)].at(-1)?.[1] ??
            "bg-1";
          for (const index of [0, 1]) {
            for (const chunk of toolCallFrames(index, mint(), "shell_output", { job_id: id })) {
              send(chunk);
            }
          }
          send(frame({}, "tool_calls"));
          send(DONE_FRAME);
          controller.close();
          return;
        }
      }
      if (!followUp && promptLine(prompt, CHART_PROMPT)) {
        for (const chunk of toolCallFrames(0, mint(), "chart", CHART_SPEC)) {
          send(chunk);
        }
        send(frame({}, "tool_calls"));
        send(DONE_FRAME);
        controller.close();
        return;
      }
      if (!followUp && promptLine(prompt, SCENE_PROMPT)) {
        for (const chunk of toolCallFrames(0, mint(), "scene3d", SCENE_SPEC)) {
          send(chunk);
        }
        send(frame({}, "tool_calls"));
        send(DONE_FRAME);
        controller.close();
        return;
      }
      if (!followUp && promptLine(prompt, SCENE_LABELS_PROMPT)) {
        for (const chunk of toolCallFrames(0, mint(), "scene3d", SCENE_LABELS_SPEC)) {
          send(chunk);
        }
        send(frame({}, "tool_calls"));
        send(DONE_FRAME);
        controller.close();
        return;
      }
      if (!followUp && promptLine(prompt, SCENE_PHYSICS_PROMPT)) {
        for (const chunk of toolCallFrames(0, mint(), "scene3d", SCENE_PHYSICS_SPEC)) {
          send(chunk);
        }
        send(frame({}, "tool_calls"));
        send(DONE_FRAME);
        controller.close();
        return;
      }
      if (!followUp && promptLine(prompt, SCENE_MOTION_PROMPT)) {
        for (const chunk of toolCallFrames(0, mint(), "scene3d", SCENE_MOTION_SPEC)) {
          send(chunk);
        }
        send(frame({}, "tool_calls"));
        send(DONE_FRAME);
        controller.close();
        return;
      }
      const directed = followUp ? [] : callDirectives(prompt);
      if (directed.length > 0) {
        for (const [index, call] of directed.entries()) {
          for (const chunk of toolCallFrames(index, mint(), call.name, call.args)) {
            send(chunk);
          }
        }
        send(frame({}, "tool_calls"));
        send(DONE_FRAME);
        controller.close();
        return;
      }
      const edit = followUp ? null : editTarget(prompt);
      if (edit !== null) {
        // A real streamed tool call: the id, the name, the arguments, then the
        // finish reason the provider maps to a `tool_call` event.
        const id = `${TOOL_CALL_PREFIX}${ctx.calls.length + 1}`;
        ctx.calls.push(id);
        send(
          frame({
            tool_calls: [
              {
                index: 0,
                id,
                type: "function",
                function: { name: "fs_write", arguments: "" },
              },
            ],
          }),
        );
        send(
          frame({
            tool_calls: [
              {
                index: 0,
                function: {
                  arguments: JSON.stringify({
                    path: `project/${edit}`,
                    content: `written by ${edit}\n`,
                  }),
                },
              },
            ],
          }),
        );
        send(frame({}, "tool_calls"));
        send(DONE_FRAME);
        controller.close();
        return;
      }
      const hold = prompt.includes("HOLD");
      // `SLOW`: a turn that streams for a few seconds and then ENDS — what a flow
      // needs to observe the running indicator (a `HOLD` turn never ends).
      const slow = !hold && prompt.includes("SLOW");
      // `STEADY`: a turn that runs ~10 s and ends — long enough for a flow to type
      // and queue a steer (13d's flow 12), and short enough that its next round
      // boundary arrives inside the flow's wait.
      const steady = !hold && !slow && prompt.includes("STEADY");
      // `GATED` (docs/fix/mobile-e2e-reds.md): a turn that streams its first delta
      // and then waits for the harness's `model-release` (capped, never hung), so a
      // flow can queue a steer into it however slow Maestro's typing is — then it
      // ENDS, and the steer is injected at that round boundary.
      const gated = !hold && !slow && !steady && prompt.includes("GATED");
      if (hold) {
        ctx.setHeld(true);
      }
      // `THINKHOLD` (docs/feat/mobile-hub-native-driver.md): a HOLD turn that is
      // all Thinking first — a reasoning delta every 40 ms for the hold — the
      // load under which the owner saw the hub fan stutter.
      // `THINKHOLD FAST` (docs/fix/mobile-fan-jank-device.md): a delta every 10 ms
      // — a real model's token rate, not a slow trickle — for `FAST_HOLDS` holds,
      // and then the turn ENDS: a running turn is a loaded one.
      const fast = prompt.includes("FAST");
      const loadOnly = hold && fast && prompt.includes("THINKHOLD");
      if (hold && prompt.includes("THINKHOLD")) {
        const until = Date.now() + ctx.holdMs * (fast ? FAST_HOLDS : 1);
        const every = fast ? 10 : 40;
        for (let i = 0; Date.now() < until; i++) {
          send(frame({ reasoning_content: `thinking step ${i}, weighing the next move. ` }));
          await Bun.sleep(every);
        }
      }
      // 13d's flow 18: the images reached the MODEL (not just the daemon's store),
      // so the answer says how many. `[context: …]` lines are the daemon's own.
      const images = lastUserImages(body);
      const deltas =
        images > 0
          ? [`saw ${images} image${images === 1 ? "" : "s"}`]
          : prompt.includes("SHOWCASE")
            ? SHOWCASE_MD
            : DELTAS;
      for (const [i, delta] of deltas.entries()) {
        send(frame({ content: delta }));
        if (gated && i === 0) {
          await ctx.waitGate(req.signal);
          if (req.signal.aborted) {
            // The client went away (a cancel / send-now): nothing left to stream to.
            return;
          }
          continue;
        }
        await Bun.sleep(
          hold && !loadOnly
            ? Math.max(20, ctx.holdMs / deltas.length)
            : slow
              ? SLOW_MS
              : steady
                ? STEADY_MS
                : 20,
        );
      }
      send(frame({}, "stop"));
      send(DONE_FRAME);
      if (hold) {
        ctx.setHeld(false);
      }
      controller.close();
    },
  });
}

const DONE_FRAME = `data: [${"DONE"}]\n\n`;
