/**
 * docs/feat/cli-voice-json.md — which voice the CLI speaks (D1) and how a line
 * that did not come from `say.ts` joins the JSON stream (D5). Pure: no I/O.
 */
import { ARGS, cliMode } from "./flags.ts";
import { type Message, SAY_CODES, msg } from "./say.ts";

export interface OutputFormat {
  readonly json: boolean;
  /** argv (after `bun tentacle`) without the lead `--json`. */
  readonly rest: string[];
  /** The env switch named something unknown: said first, text mode. */
  readonly warning?: Message;
}

const LEAD_PAIR = /^--(model|profile)$/;
const LEAD_EQ = /^--(model|profile)=/;

/** Whether a command's OWN spec declares a data `--json`, and it is given before `--`. */
function ownJson(rest: readonly string[]): boolean {
  const mode = cliMode(rest);
  const spec = (ARGS as Record<string, { bools?: Record<string, unknown> } | undefined>)[mode];
  if (spec?.bools === undefined || !("json" in spec.bools)) return false;
  const end = rest.indexOf("--");
  return (end === -1 ? rest : rest.slice(0, end)).includes("--json");
}

/** D1: lead `--json`, `TENTACLE_OUTPUT`, or a command's own `--json`. */
export function outputFormat(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): OutputFormat {
  let lead = false;
  const rest: string[] = [];
  let i = 0;
  // Lead options, up to the first other word or `--`; `--json` is taken out of them.
  while (i < args.length) {
    const arg = args[i] ?? "";
    if (arg === "--json") {
      lead = true;
      i += 1;
    } else if (LEAD_PAIR.test(arg) && args[i + 1] !== undefined) {
      rest.push(arg, args[i + 1] ?? "");
      i += 2;
    } else if (LEAD_EQ.test(arg)) {
      rest.push(arg);
      i += 1;
    } else {
      break;
    }
  }
  rest.push(...args.slice(i));
  const raw = env.TENTACLE_OUTPUT;
  const unknown = raw !== undefined && raw !== "" && raw !== "text" && raw !== "json";
  const json = lead || raw === "json" || ownJson(rest);
  return {
    json,
    rest,
    ...(unknown
      ? {
          warning: msg.warning("output.unknown_format", {
            what: `Unknown TENTACLE_OUTPUT ${raw}`,
            why: "text or json",
          }),
        }
      : {}),
  };
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
const CONTROLS = /[\x00-\x1f\x7f-\x9f]/g;
// A whole CSI sequence (SGR colours, cursor moves): the ESC byte alone would leave `[1m` text.
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point (D5)
const CSI = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const KNOWN = new Set<string>(SAY_CODES);

function isVoiceObject(line: string): boolean {
  if (!line.startsWith("{")) return false;
  try {
    const parsed: unknown = JSON.parse(line);
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      typeof (parsed as { code?: unknown }).code === "string" &&
      KNOWN.has((parsed as { code: string }).code)
    );
  } catch {
    return false;
  }
}

/** D5: every line is one JSON object — a voice object as is, anything else a `cli.text`. */
export function jsonLines(text: string): string {
  const parts = text.split("\n");
  // A trailing "\n" leaves an empty last part: not a line.
  if (parts[parts.length - 1] === "") parts.pop();
  return parts
    .map((line) => {
      if (isVoiceObject(line)) return `${line}\n`;
      const what = line.replace(CSI, "").replace(CONTROLS, "");
      return `${JSON.stringify({ level: "text", code: "cli.text", what, why: null, next: null, exit: null })}\n`;
    })
    .join("");
}
