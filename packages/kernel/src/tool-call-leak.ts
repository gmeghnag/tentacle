/**
 * A tool call the model wrote as TEXT instead of calling the tool: the reply is
 * refused, and the agent loop re-asks once
 * (`docs/fix/deepseek-dsml-leak.md`, `docs/fix/qwen-xml-toolcall-leak.md`).
 *
 * Two markup families leak this way: DeepSeek's DSML tags (detected in
 * `dsml.ts`) and Qwen/Hermes `<tool_call>` blocks (detected here). Both arrive
 * as ordinary `content` with no streamed `tool_calls`, so the text is never
 * executed and never stored as the assistant's answer; the provider throws
 * `ToolCallLeakError` and the loop turns it into one bounded re-ask.
 */

/** A trailing tool-call block the model wrote as text, with what is wrong in it. */
export interface ToolCallLeakCall {
  /** The tool the call names, kept only when its bytes are safe to show. */
  readonly name?: string;
  /** What was wrong with the call, model-facing (empty when nothing is known). */
  readonly reasons: readonly string[];
}

/** The trailing run of `<tool_call>…</tool_call>` blocks of a refused reply. */
export interface ToolCallLeak {
  /** The blocks, in the order they appeared. */
  readonly calls: readonly ToolCallLeakCall[];
}

/** A name or parameter is echoed back to the model only when it looks like one. */
const SAFE_NAME = /^[A-Za-z0-9_.:-]{1,64}$/;
const OPENER = "<tool_call>";
const CLOSER = "</tool_call>";
/** The XML body: `<function=name> … </function>` and nothing outside it. */
const XML_FUNCTION = /^<function=([^>\s]+)>([\s\S]*)<\/function>$/;
const XML_PARAMETER = /<parameter=([^>\s]+)>/g;
/** A Markdown fence line; the count decides inside/outside, not the flavour. */
const FENCE = /^\s*(```|~~~)/gm;
const JSON_NAME = /"name"\s*:\s*"([^"]+)"/;

function safeName(raw: string): string | undefined {
  return SAFE_NAME.test(raw) ? raw : undefined;
}

/**
 * The trailing tool call a reply ends with, or `undefined` when the reply is an
 * answer (`docs/fix/qwen-xml-toolcall-leak.md` D4).
 *
 * Deliberately narrow, unlike the DSML guard (`dsml.ts`): `<tool_call>` occurs
 * in ordinary prose and documentation, so only a reply whose trimmed text ENDS
 * with a run of `<tool_call>…</tool_call>` blocks — each holding a tool-call
 * body — is refused. A block quoted inside a Markdown fence is an example, not
 * a call. A block cut at the output limit has no closer, which the truncation
 * re-ask owns.
 */
export function findTrailingToolCallMarkup(
  text: string,
  toolNames?: readonly string[],
): ToolCallLeak | undefined {
  // Step 1: only a reply that ENDS with the call is refused. A block cut at the
  // output limit has no closer — the truncation re-ask owns that shape.
  let rest = text.trimEnd();
  if (!rest.endsWith(CLOSER)) {
    return undefined;
  }

  // Step 2: peel the trailing run of blocks, each `<tool_call>…</tool_call>`.
  // An opener only inside the body (nested markup) never matches a body test,
  // so the whole reply is accepted.
  const bodies: string[] = [];
  let firstOpener = Number.POSITIVE_INFINITY;
  while (rest.endsWith(CLOSER)) {
    const closerAt = rest.length - CLOSER.length;
    const openerAt = rest.lastIndexOf(OPENER, closerAt);
    if (openerAt < 0) {
      return undefined;
    }
    bodies.unshift(rest.slice(openerAt + OPENER.length, closerAt).trim());
    firstOpener = openerAt;
    rest = rest.slice(0, openerAt).trimEnd();
  }

  // Step 5: a quoted example inside a Markdown fence is not a call the model
  // tried to make. Fence lines toggle inside/outside, so an odd count of them
  // before the FIRST opener means it sits inside one.
  const fences = text.slice(0, firstOpener).match(FENCE)?.length ?? 0;
  if (fences % 2 === 1) {
    return undefined;
  }

  // Step 3: every block must hold a tool-call body; otherwise this is prose
  // that merely ends with markup, and the whole reply is an answer.
  const calls: ToolCallLeakCall[] = [];
  for (const body of bodies) {
    const call = readCall(body);
    if (call === undefined) {
      return undefined;
    }
    calls.push(call);
  }

  // Step 4: a tool the request never offered is worth telling the model.
  const offered = toolNames === undefined ? undefined : new Set(toolNames);
  return {
    calls: calls.map((call) =>
      offered === undefined || call.name === undefined || offered.has(call.name)
        ? call
        : {
            ...call,
            reasons: [...call.reasons, `no tool named \`${call.name}\` is available`],
          },
    ),
  };
}

/** One block's body, or `undefined` when it is not a tool call at all. */
function readCall(body: string): ToolCallLeakCall | undefined {
  const xml = XML_FUNCTION.exec(body);
  if (xml) {
    const rawName = xml[1];
    const inner = xml[2] ?? "";
    const name = rawName === undefined ? undefined : safeName(rawName);
    return {
      ...(name === undefined ? {} : { name }),
      reasons: duplicateParameterReasons(inner),
    };
  }
  // D5: the Hermes JSON variant ({ "name": …, "arguments": … }) rides the same
  // anchor with a different body test.
  if (!body.startsWith("{") || !body.endsWith("}")) {
    return undefined;
  }
  let name: string | undefined;
  let parsed = true;
  try {
    const value: unknown = JSON.parse(body);
    name =
      typeof value === "object" &&
      value !== null &&
      typeof (value as { name?: unknown }).name === "string"
        ? (value as { name: string }).name
        : undefined;
  } catch {
    parsed = false;
    name = JSON_NAME.exec(body)?.[1];
  }
  if (name === undefined) {
    return undefined;
  }
  const safe = safeName(name);
  return {
    ...(safe === undefined ? {} : { name: safe }),
    reasons: parsed ? [] : ["its arguments are not valid JSON"],
  };
}

/** D6: a parameter name seen twice is the cheap check that names the failure. */
function duplicateParameterReasons(inner: string): readonly string[] {
  const seen = new Set<string>();
  const reported = new Set<string>();
  const reasons: string[] = [];
  for (const match of inner.matchAll(XML_PARAMETER)) {
    const raw = match[1];
    if (raw === undefined) {
      continue;
    }
    if (!seen.has(raw)) {
      seen.add(raw);
      continue;
    }
    if (reported.has(raw)) {
      continue;
    }
    reported.add(raw);
    const safe = safeName(raw);
    reasons.push(
      safe === undefined
        ? "a parameter appears more than once"
        : `parameter \`${safe}\` appears more than once`,
    );
  }
  return reasons;
}

/**
 * What the leaked call was, for the failed turn's message: the tool names when
 * every block carries one, «a tool call» otherwise.
 */
export function describeToolCallLeak(leak: ToolCallLeak): string {
  const names = leak.calls.flatMap((call) => (call.name === undefined ? [] : [`\`${call.name}\``]));
  if (names.length !== leak.calls.length) {
    return leak.calls.length === 1 ? "a tool call" : "tool calls";
  }
  const subject = leak.calls.length === 1 ? "a call" : "calls";
  return `${subject} to ${names.join(", ")}`;
}

/**
 * The model-facing note for the one re-ask: it names the call and what is wrong
 * with it when known, so the next round can emit a real tool call.
 */
export function xmlLeakNote(leak: ToolCallLeak): string {
  const reasons = [...new Set(leak.calls.flatMap((call) => call.reasons))];
  const why = reasons.length > 0 ? ` (${reasons.join("; ")})` : "";
  const fix = reasons.some((reason) => reason.includes("more than once"))
    ? "Resend it as a real tool call — each parameter once — or answer in prose."
    : "Resend it as a real tool call, or answer in prose.";
  return `Your reply was not an answer: it ended with ${describeToolCallLeak(leak)} written as \`<tool_call>\` text, so it was NOT executed${why}. ${fix} To SHOW tool-call markup, put it in a code block.`;
}

/**
 * Thrown by a provider when a completed reply is a tool call in text form and no
 * real tool call was streamed (`openai-provider.ts`). The agent loop catches it,
 * re-asks ONCE, and fails the turn if it happens again — the text is never
 * stored as the assistant's answer.
 */
export class ToolCallLeakError extends Error {
  constructor(
    /** Which markup family leaked. */
    readonly format: "dsml" | "xml",
    /** Bytes of the leaked text, for the log; the text itself is not carried. */
    readonly bytes: number,
    /** The model-facing note, pushed as the re-ask's user message. */
    readonly note: string,
    /** What the leaked call was, for the failed turn (XML only). */
    detail?: string,
  ) {
    super(
      format === "dsml"
        ? `the model emitted a tool call as DSML text instead of calling the tool (${bytes} bytes) — not accepted as an answer`
        : `the model wrote ${detail ?? "a tool call"} as text instead of calling it — not executed, not accepted as an answer`,
    );
    this.name = "ToolCallLeakError";
  }
}
