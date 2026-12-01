/**
 * Built-in host tools: read, write, edit (find/replace) a file, and run a shell
 * command.
 *
 * All side-effects go through `ctx.env` (the `ExecutionEnvironment`), so these
 * same tools run unchanged against a container environment later. Mutating file
 * tools attach a structured unified diff to their result (`details.kind: "diff"`)
 * so a rich frontend can render a git-style diff. Mutating tools default to
 * `permission: "ask"`.
 */
import type {
  ExecOptions,
  HeicConverter,
  JobMeta,
  Tool,
  ToolContext,
  ToolDiffDetail,
  ToolImageStore,
  ToolResult,
} from "@tentacle/core";
import {
  DEFAULT_IMAGE_FILE_MAX_EDGE,
  DEFAULT_PDF_IMAGE_LIMITS,
  MAX_IMAGE_BYTES,
  MAX_PDF_BYTES,
  PDF_HEAD_BYTES,
  agentRef,
  formatPdfText,
  imageFooter,
  isPdf,
  looksLikeTextBytes,
  pathBaseName,
  pathLocksFor,
  pdfVerdict,
  stripImageMarkers,
  toolImageLabel,
  toolImageLimits,
  unkeepImageMarker,
  unusedNameText,
} from "@tentacle/core";
import { hostShell } from "@tentacle/exec/shell";
import { createTwoFilesPatch } from "diff";
import { z } from "zod";
import { shellKillTool, shellOutputTool } from "./background.ts";
import { pathConcurrency } from "./concurrency.ts";
import { type ImageFileOptions, readImageFile } from "./image-file.ts";
import { type PdfExtractedPage, extractPdf } from "./pdf/extract.ts";
import { SLEEP_GUARD_S, foregroundSleepSeconds } from "./sleep-guard.ts";

/** Build a unified-diff detail and count changed lines. */
function makeDiff(path: string, before: string, after: string): ToolDiffDetail {
  const patch = createTwoFilesPatch(path, path, before, after, "", "");
  let added = 0;
  let removed = 0;
  for (const line of patch.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) {
      added += 1;
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      removed += 1;
    }
  }
  return { kind: "diff", path, patch, added, removed };
}

/**
 * One path's unified patch and its line counts, without the tool-result wrapper
 * (`makeDiff` above): what shows a write BEFORE it happens
 * (docs/feat/workflow-editor.md D4 — the editor's Review screen shows exactly
 * the patch it is about to write). A caller that is not a tool cannot build a
 * `ToolDiffDetail` (`kind: "diff"` is the tool protocol's), so this is the same
 * patch in the shape such a caller needs.
 */
export function unifiedDiff(
  path: string,
  before: string,
  after: string,
): { readonly patch: string; readonly added: number; readonly removed: number } {
  const { patch, added, removed } = makeDiff(path, before, after);
  return { patch, added, removed };
}

/** Hold `path`'s lock across a read-modify-write (the ctx's, else the env's shared one). */
function lockPath<T>(ctx: ToolContext, path: string, fn: () => Promise<T>): Promise<T> {
  return (ctx.pathLocks ?? pathLocksFor(ctx.env)).withLock(path, fn);
}

function countOccurrences(haystack: string, needle: string): number {
  if (needle === "") {
    return 0;
  }
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    count += 1;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}

const fsReadInput = z.object({
  path: z
    .string()
    .min(1)
    .describe(
      "File path (absolute or relative to cwd). May carry a line range as `path:start:end` (or `path:start` for start→end-of-file).",
    ),
  offset: z.number().int().positive().optional().describe("1-based first line to read."),
  limit: z.number().int().positive().optional().describe("Number of lines to read from offset."),
  pages: z
    .string()
    .optional()
    .describe("PDF only: pages to read, e.g. `1-5`, `3`, `2,7-9` (default: the first 100)."),
});

/** The last path segment, as a name for a message (`pathBaseName`: Windows
 * separators split on win32, a `\` stays part of a POSIX name). */
function displayName(path: string): string {
  return pathBaseName(path, process.platform) || path;
}

/** Parse a trailing `:start` / `:start:end` line range off a path (unix paths
 * rarely end in `:<digits>`, so this is safe). Returns the bare path + range. */
function parsePathRange(path: string): { path: string; offset?: number; limit?: number } {
  const match = /^(.*?):(\d+)(?::(\d+))?$/.exec(path);
  if (!match?.[1]) {
    return { path };
  }
  const start = Number(match[2]);
  const end = match[3] !== undefined ? Number(match[3]) : undefined;
  return {
    path: match[1],
    offset: start,
    ...(end !== undefined ? { limit: Math.max(1, end - start + 1) } : {}),
  };
}

export const fsReadTool: Tool<z.infer<typeof fsReadInput>> = {
  name: "fs_read",
  description:
    "Read a UTF-8 text file. By default returns the whole file; pass `offset`/`limit` (or a `path:start:end` range) to read only a slice — preferred for large files, then edit precisely. A ranged read is prefixed with a `[path lines A-B of N]` header. A PDF is detected by content and returned as extracted text with `--- page N / M ---` markers and an `[image p.N · W×H]` line where each picture sits; use `pages` for large documents; scanned PDFs have no text.",
  inputSchema: fsReadInput,
  permission: "none",
  concurrency: pathConcurrency("read", (path) => parsePathRange(path).path),
  async execute(input, ctx) {
    return readFileOrImage(input, ctx);
  },
};

/**
 * The read itself, in today's order: a PDF by its bytes, then an image FILE
 * (docs/feat/image-files.md D2 — only where the session's store and its limits
 * are given), then the text path. ONE function for both tool shapes, so the PDF
 * sniff happens once and a session without vision cannot pay for it.
 */
async function readFileOrImage(
  input: z.infer<typeof fsReadInput>,
  ctx: ToolContext,
  imageOptions?: ImageFileOptions,
): Promise<ToolResult> {
  // A range may come from explicit offset/limit, or a `path:start:end` suffix.
  const fromPath =
    input.offset === undefined && input.limit === undefined
      ? parsePathRange(input.path)
      : { path: input.path, offset: input.offset, limit: input.limit };
  const path = fromPath.path;
  const offset = fromPath.offset;
  const limit = fromPath.limit;

  // A PDF is decided by its BYTES, never its name (D3): `notes.pdf` that is
  // text stays text, a `download` that is a PDF is parsed.
  const pdf = await readPdf(path, input.pages, { offset, limit }, ctx);
  if (pdf !== undefined) {
    return pdf;
  }
  if (input.pages !== undefined) {
    throw new Error(`\`pages\` applies only to PDFs: ${path} is not a PDF`);
  }

  // An image FILE, after the PDF branch, so the PDF path keeps its own read.
  if (imageOptions !== undefined && ctx.images !== undefined) {
    const image = await readImageFile(path, { offset, limit }, ctx, imageOptions);
    if (image !== undefined) {
      return image;
    }
  }

  const content = await ctx.env.readFile(path);
  if (offset === undefined && limit === undefined) {
    return { content };
  }
  const lines = content.split("\n");
  const start = Math.max(1, offset ?? 1);
  const count = limit ?? lines.length - (start - 1);
  const slice = lines.slice(start - 1, start - 1 + count);
  const endLine = start - 1 + slice.length;
  const header = `[${path} lines ${start}-${endLine} of ${lines.length}]`;
  return { content: `${header}\n${slice.join("\n")}` };
}

/**
 * `fs_read`, optionally in its image variant (docs/feat/image-view.md D4): the
 * same behaviour (a read keeps pictures only when its context carries the
 * session's store), plus one sentence pointing the model at `image_view`. A
 * NEW object: the shared `fsReadTool` is never mutated.
 */
export function createFsReadTool(opts: {
  readonly images: boolean;
  /** This model's per-image cap and Q1's largest side (docs/feat/image-files.md D2). */
  readonly maxImageBytes?: number;
  readonly maxEdge?: number;
  /** The host's HEIC decoder, where it has one (docs/feat/image-heic.md D4). */
  readonly heic?: HeicConverter | undefined;
}): Tool<z.infer<typeof fsReadInput>> {
  if (!opts.images) {
    return fsReadTool;
  }
  const imageOptions: ImageFileOptions = {
    maxImageBytes: opts.maxImageBytes ?? MAX_IMAGE_BYTES,
    maxEdge: opts.maxEdge ?? DEFAULT_IMAGE_FILE_MAX_EDGE,
    heic: opts.heic,
  };
  return {
    ...fsReadTool,
    description: `${fsReadTool.description} With image_view available, a kept picture's marker carries a ref (\`[image p.N · W×H · ref <hex>]\`): call \`image_view\` with a marker's ref when a picture matters to the answer (diagrams, charts, scanned pages); skip logos. A PNG, JPEG or HEIC file (read by its bytes; HEIC is converted to JPEG where macOS's decoder exists) is kept the same way: its marker is \`[image <name> · W×H · <format> · <size> · ref <hex> · high only]\`, and only high detail is available for it.`,
    // The image branch of the read: the same range parsing and PDF-first order,
    // then the file's own limits, so the model's cap and Q1's side bound are the
    // session's (docs/feat/image-files.md D2).
    async execute(input, ctx) {
      return readFileOrImage(input, ctx, imageOptions);
    },
  };
}

/**
 * The PDF branch of `fs_read` (D3): `undefined` when the file is not a PDF —
 * the caller then runs today's text path unchanged. Throws a tool error for
 * every failure (encrypted, corrupt, too large, scanned, a bad range), so the
 * model gets the rule it broke instead of an empty read.
 */
async function readPdf(
  path: string,
  pages: string | undefined,
  range: { offset?: number | undefined; limit?: number | undefined },
  ctx: ToolContext,
): Promise<{ content: string } | undefined> {
  const readBytes = ctx.env.readBytes?.bind(ctx.env);
  if (readBytes === undefined) {
    // No byte read available: a PDF cannot be read at all, so `pages` is a
    // refusal naming the capability rather than a silently ignored argument.
    if (pages !== undefined) {
      throw new Error(
        `\`pages\` applies only to PDFs, and this environment (${ctx.env.id}) cannot read file bytes, so PDFs cannot be read in this build`,
      );
    }
    return undefined;
  }
  // One bounded sniff: 1 KiB is enough for `%PDF-` (it may sit past a binary
  // comment or a leading whitespace run).
  const head = await readBytes(path, { readLimitBytes: PDF_HEAD_BYTES });
  if (!isPdf(head)) {
    return undefined;
  }
  const name = displayName(path);
  const ranged = range.offset !== undefined || range.limit !== undefined;
  // A head that is not even text-decoded is a real PDF: refuse the range now,
  // without reading or parsing the body (fix round 1 keeps this cheap path).
  if (ranged && !looksLikeTextBytes(head)) {
    throw new Error(`${path} is a PDF: use pages (e.g. "1-5"), not line ranges`);
  }
  const bytes = await readBytes(path, { maxBytes: MAX_PDF_BYTES });
  // With the session's tool-image store (docs/feat/image-view.md D4) the read
  // keeps its pictures for `image_view`: both variants and their ids.
  const sink = ctx.images;
  const extraction = await extractPdf(bytes, {
    ...(pages !== undefined ? { pages } : {}),
    images: sink !== undefined ? toolImageLimits() : DEFAULT_PDF_IMAGE_LIMITS,
    signal: ctx.signal,
  });
  if (!extraction.ok) {
    // A text file whose head *looked* like a PDF (prose quoting the header, a
    // `.pdf` that is really text) must still read as text: `corrupt` on valid
    // UTF-8 is not a broken PDF, it is the text path — which also gives `pages`
    // on it the honest "applies only to PDFs" refusal. Only `corrupt`: an
    // encrypted, oversized or timed-out document is a real PDF whatever its
    // bytes decode to, so those stay errors.
    if (extraction.reason === "corrupt" && looksLikeTextBytes(bytes)) {
      return undefined;
    }
    throw new Error(`${name}: ${extraction.message}`);
  }
  if (ranged) {
    throw new Error(`${path} is a PDF: use pages (e.g. "1-5"), not line ranges`);
  }
  const verdict = pdfVerdict({
    name,
    numPages: extraction.numPages,
    // Judged on the document's own text: an image marker is not text.
    pages: extraction.pages.map((page) => ({ n: page.n, text: stripImageMarkers(page.text) })),
  });
  const kept = sink === undefined ? undefined : await keepPdfImages(sink, name, extraction.pages);
  // A scan with pictures kept for `image_view` (owner Q4) is not a refusal: the
  // verdict comes first, so the model still knows there is no text layer.
  if (verdict.kind === "no-text" && (kept === undefined || kept.held === 0)) {
    throw new Error(verdict.message);
  }
  // The pages' text already carries the image markers. Without a store their
  // PNGs stop here (docs/feat/pdf-images.md S2): the model gets the markers only.
  const summary =
    extraction.images === undefined || kept === undefined
      ? extraction.images
      : {
          ...extraction.images,
          sent: extraction.images.sent - kept.refused,
          refused: kept.refused,
        };
  const text = formatPdfText({
    pages: kept?.pages ?? extraction.pages.map((page) => ({ n: page.n, text: page.text })),
    numPages: extraction.numPages,
    name,
    ...(summary !== undefined ? { imageFooter: imageFooter(summary) } : {}),
  });
  if (verdict.kind === "no-text") {
    return { content: `${verdict.message}\n${text}` };
  }
  return { content: verdict.kind === "partial" ? `${text}\n${verdict.message}` : text };
}

/**
 * Put each kept picture of a read into the session's store, once per id
 * (docs/feat/image-view.md D4), and rewrite the marker of every picture the
 * store refused to `not kept: <reason>`. The result carries no ref: the refs
 * are text in the markers, so no message this read writes can exceed one.
 */
async function keepPdfImages(
  sink: ToolImageStore,
  name: string,
  pages: readonly PdfExtractedPage[],
): Promise<{ pages: { n: number; text: string }[]; held: number; refused: number }> {
  const outcome = new Map<string, string | null>(); // id → refusal reason, or null = held
  for (const page of pages) {
    for (const image of page.images ?? []) {
      if (image.id === undefined || image.png === undefined || outcome.has(image.id)) {
        continue;
      }
      const result = await sink.putTool({
        variants: {
          high: { bytes: image.png, width: image.width, height: image.height },
          ...(image.low !== undefined
            ? {
                low: {
                  bytes: image.low,
                  width: image.lowWidth ?? image.width,
                  height: image.lowHeight ?? image.height,
                },
              }
            : {}),
        },
        mimeType: "image/png",
        label: toolImageLabel(name, page.n),
      });
      outcome.set(image.id, "refused" in result ? result.refused : null);
    }
  }
  let held = 0;
  let refused = 0;
  const reasons: [string, string][] = [];
  for (const [id, reason] of outcome) {
    if (reason === null) {
      held += 1;
    } else {
      refused += 1;
      reasons.push([id, reason]);
    }
  }
  return {
    pages: pages.map((page) => ({
      n: page.n,
      text: reasons.reduce((text, [id, why]) => unkeepImageMarker(text, id, why), page.text),
    })),
    held,
    refused,
  };
}

/**
 * The marker every smart-compaction stub starts with (docs/feat/smart-compaction.md;
 * `PRUNE_MARKER` in `@tentacle/agent` is this value). A stub is the marker, a
 * colon, then what was there — `⟪pruned by tentacle: …⟫`.
 */
export const PRUNE_SENTINEL = "⟪pruned by tentacle";

/**
 * Text a write would put on disk that carries a stub: the model copied a
 * placeholder, not file content. Refused before the file is read or written,
 * so nothing changes. Only the marker WITH the stub's colon counts: source
 * that merely names the marker stays writable.
 */
function prunedPlaceholderRefusal(
  path: string,
  written: readonly string[],
): { content: string; isError: true } | undefined {
  if (!written.some((text) => text.includes(`${PRUNE_SENTINEL}:`))) {
    return undefined;
  }
  return {
    content: `refused: the text to write contains a pruned placeholder ("${PRUNE_SENTINEL}: …⟫"), which is not file content — fs_read ${path} first and write the real text (nothing was written)`,
    isError: true,
  };
}

const fsWriteInput = z.object({
  path: z.string().min(1).describe("Path to the file to write (created or overwritten)."),
  content: z.string().describe("Full UTF-8 contents to write."),
});

export const fsWriteTool: Tool<z.infer<typeof fsWriteInput>> = {
  name: "fs_write",
  description: "Write (creating or overwriting) a UTF-8 text file.",
  inputSchema: fsWriteInput,
  permission: "ask",
  concurrency: pathConcurrency("write"),
  execute(input, ctx) {
    const refused = prunedPlaceholderRefusal(input.path, [input.content]);
    if (refused) {
      return Promise.resolve(refused);
    }
    return lockPath(ctx, input.path, async () => {
      let before = "";
      try {
        before = await ctx.env.readFile(input.path);
      } catch {
        before = "";
      }
      await ctx.env.writeFile(input.path, input.content);
      const diff = makeDiff(input.path, before, input.content);
      return {
        content: `wrote ${input.content.length} bytes to ${input.path} (+${diff.added} -${diff.removed})`,
        details: diff,
      };
    });
  },
};

const fsEditInput = z.object({
  path: z.string().min(1).describe("Path to the file to edit."),
  old_string: z
    .string()
    .min(1)
    .describe("Exact text to find. Must be unique unless replace_all is set."),
  new_string: z.string().describe("Replacement text."),
  replace_all: z
    .boolean()
    .optional()
    .describe("Replace every occurrence instead of requiring uniqueness."),
});

interface EditSpec {
  readonly old_string: string;
  readonly new_string: string;
  readonly replace_all?: boolean;
}

/** Apply one find/replace to `content`, or return why it could not be applied. */
function applyOneEdit(
  content: string,
  edit: EditSpec,
):
  | { ok: true; content: string }
  | {
      ok: false;
      reason: string;
    } {
  const matches = countOccurrences(content, edit.old_string);
  if (matches === 0) {
    return { ok: false, reason: "old_string not found" };
  }
  if (matches > 1 && !edit.replace_all) {
    return {
      ok: false,
      reason: `old_string is not unique (${matches} matches); add context or set replace_all`,
    };
  }
  // Use a function replacer for the single replace so `$&`, `$$`, `` $` ``, `$'`
  // in new_string are inserted literally (a string replacement would treat them
  // as special patterns and corrupt the edit). The replace_all path already
  // joins literally.
  const next = edit.replace_all
    ? content.split(edit.old_string).join(edit.new_string)
    : content.replace(edit.old_string, () => edit.new_string);
  return { ok: true, content: next };
}

export const fsEditTool: Tool<z.infer<typeof fsEditInput>> = {
  name: "fs_edit",
  description:
    "Edit a file by replacing an exact string. Fails if the string is missing, or not unique unless replace_all is set.",
  inputSchema: fsEditInput,
  permission: "ask",
  concurrency: pathConcurrency("write"),
  execute(input, ctx) {
    const refused = prunedPlaceholderRefusal(input.path, [input.new_string]);
    if (refused) {
      return Promise.resolve(refused);
    }
    return lockPath(ctx, input.path, async () => {
      const before = await ctx.env.readFile(input.path);
      const result = applyOneEdit(before, input);
      if (!result.ok) {
        return { content: `${result.reason} in ${input.path}`, isError: true };
      }
      await ctx.env.writeFile(input.path, result.content);
      const diff = makeDiff(input.path, before, result.content);
      return { content: `edited ${input.path} (+${diff.added} -${diff.removed})`, details: diff };
    });
  },
};

const fsMultiEditInput = z.object({
  path: z.string().min(1).describe("Path to the file to edit."),
  edits: z
    .array(
      z.object({
        old_string: z.string().min(1).describe("Exact text to find."),
        new_string: z.string().describe("Replacement text."),
        replace_all: z.boolean().optional().describe("Replace every occurrence."),
      }),
    )
    .min(1)
    .describe(
      "Find/replace edits applied IN ORDER, each operating on the previous edit's result. Atomic: if any edit fails (string missing, or not unique without replace_all), the file is left unchanged.",
    ),
});

export const fsMultiEditTool: Tool<z.infer<typeof fsMultiEditInput>> = {
  name: "fs_multi_edit",
  description:
    "Apply several exact-string edits to one file in a single call, in order. Each edit sees the result of the previous one. Atomic: if any edit can't be applied, nothing is written. Prefer this over multiple fs_edit calls when changing the same file in several places.",
  inputSchema: fsMultiEditInput,
  permission: "ask",
  concurrency: pathConcurrency("write"),
  execute(input, ctx) {
    const refused = prunedPlaceholderRefusal(
      input.path,
      input.edits.map((e) => e.new_string),
    );
    if (refused) {
      return Promise.resolve(refused);
    }
    return lockPath(ctx, input.path, async () => {
      const before = await ctx.env.readFile(input.path);
      let current = before;
      for (let i = 0; i < input.edits.length; i++) {
        const edit = input.edits[i];
        if (!edit) {
          continue;
        }
        const result = applyOneEdit(current, edit);
        if (!result.ok) {
          return {
            content: `edit #${i + 1} of ${input.edits.length} failed: ${result.reason} in ${input.path} (no changes written)`,
            isError: true,
          };
        }
        current = result.content;
      }
      await ctx.env.writeFile(input.path, current);
      const diff = makeDiff(input.path, before, current);
      return {
        content: `edited ${input.path} with ${input.edits.length} edits (+${diff.added} -${diff.removed})`,
        details: diff,
      };
    });
  },
};

/** Default seconds a shell command may run before it is killed. */
const DEFAULT_SHELL_TIMEOUT_S = 120;
/** Exit code HostExecution reports for a killed (timed-out/aborted) process. */
const KILLED_EXIT_CODE = 124;

/**
 * The `command` argument's description, naming the shell that will actually run
 * it (docs/fix/shell-bash.md D4): the model writes bash, so on a host with bash
 * it must not be told `/bin/sh`. Built at module load from this process's one
 * resolution — the process that describes the tool is the one that spawns it.
 */
function shellCommandDescription(): string {
  const shell = hostShell();
  if (shell.kind === "pwsh") {
    return `PowerShell command to run via ${shell.path} -Command (not bash: use PowerShell syntax).`;
  }
  if (shell.kind === "bash") {
    const gitBash =
      shell.gitRoot === undefined ? "" : " (Git Bash on Windows: write paths as C:/x or /c/x)";
    return `Bash command to run via ${shell.path} -c.${gitBash}`;
  }
  return "Shell command to run via /bin/sh -c (POSIX sh: no bash-only syntax).";
}

const shellInput = z.object({
  command: z.string().min(1).describe(shellCommandDescription()),
  // No `.max()`: an over-long sentence must never fail the call and cost a
  // round — the clients cut it for display (`shellIntent`, @tentacle/core).
  description: z
    .string()
    .optional()
    .describe(
      "A short sentence (≤ 8 words) saying WHAT this command does and why, in the language the user writes in — e.g. 'Run the mobile package tests'. Shown to the user above the command.",
    ),
  cwd: z.string().optional().describe("Working directory; defaults to the environment's cwd."),
  timeout: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(`Max seconds before the command is killed (default ${DEFAULT_SHELL_TIMEOUT_S}).`),
  run_in_background: z
    .boolean()
    .optional()
    .describe(
      "Start the command in the background and return a job id immediately instead of waiting. Use this for a long-running process (a dev server, a watcher, `tail -f`) — NOT for a command that ends on its own (tests, a build, `tsc`): that one stays in the foreground with a larger `timeout`. Read its output later with `shell_output` and stop it with `shell_kill`.",
    ),
  // A background job's slug (docs/feat/job-rows-s3.md D3), same grammar as a
  // sub-agent's name. Ignored silently by a foreground call.
  name: z
    .string()
    .optional()
    .describe(
      "A short slug naming this job, shown to the user instead of the job id — only with `run_in_background` (lowercase a-z, 0-9 and '-', starting with a letter, at most 20). The job id stays the handle `shell_output`/`shell_kill` take.",
    ),
});

export const shellTool: Tool<z.infer<typeof shellInput>> = {
  name: "shell",
  description:
    "Run a shell command and capture stdout, stderr and the exit code. By default the command runs in the FOREGROUND and BLOCKS until it exits, which is what a command that ends on its own (tests, a build, `tsc`) should do — give it a larger `timeout` instead of backgrounding it. A process that KEEPS running (a server, a watcher, `tail -f`) would hang the turn, so set `run_in_background: true`: it returns a job id at once, and you read its output with `shell_output` and stop it with `shell_kill`. To WAIT on a background job, use `shell_output({ job_id, wait_s })` — never `sleep`: a foreground `sleep` of 30 s or more is refused. Always give `description`.",
  inputSchema: shellInput,
  permission: "ask",
  async execute(input, ctx) {
    if (input.run_in_background) {
      if (!ctx.jobs) {
        return { content: "background execution is not available here", isError: true };
      }
      const options: ExecOptions = { ...(input.cwd ? { cwd: input.cwd } : {}) };
      // The launch metadata, RAW (docs/feat/job-rows-s1.md): the daemon owns the
      // cut, because the daemon is where the wire starts. Absent keys stay absent,
      // never an empty string — the model may omit `description`, and
      // `toolCallId` is missing outside the agent loop.
      const meta: JobMeta = {
        ...(input.description ? { description: input.description } : {}),
        ...(ctx.toolCallId ? { callId: ctx.toolCallId } : {}),
        ...(input.name ? { requestedName: input.name } : {}),
      };
      const job = ctx.jobs.start(input.command, options, meta);
      const pid = job.pid !== undefined ? ` (pid ${job.pid})` : "";
      // `job.name` when the registry honoured the ask; a refused ask gets the one
      // sentence (never `isError`: the job exists, under its id).
      const unused = unusedNameText(job.name === undefined ? input.name : undefined, job.id);
      return {
        content: `started background job ${agentRef(job.id, job.name)}${pid}: \`${input.command}\`\nRead output with shell_output({ job_id: "${job.id}" }); stop it with shell_kill({ job_id: "${job.id}" }).${unused}`,
        isError: false,
      };
    }
    const timeoutMs = (input.timeout ?? DEFAULT_SHELL_TIMEOUT_S) * 1000;
    // B2: a foreground wait by sleeping costs the whole turn and starts the
    // poll loop the background job + `shell_output{wait_s}` exist to remove.
    // Refused, never rewritten: the user approved THIS command (D4).
    const sleepS = foregroundSleepSeconds(input.command);
    if (sleepS >= SLEEP_GUARD_S) {
      return {
        content: `refused: a foreground sleep of ${sleepS}s blocks the turn. To wait on a background job use shell_output({ job_id, wait_s }); a command that ends on its own runs in the foreground with a larger timeout.`,
        isError: true,
      };
    }
    const options: ExecOptions = {
      signal: ctx.signal,
      timeoutMs,
      // The model wrote this command: run it in the host's preferred shell
      // (docs/fix/shell-bash.md D2). Everything else stays on /bin/sh.
      modelShell: true,
      ...(input.cwd ? { cwd: input.cwd } : {}),
    };
    const result = await ctx.env.exec(input.command, options);
    const body = [result.stdout, result.stderr]
      .filter((part) => part.length > 0)
      .join("\n")
      .trim();
    const killed = result.exitCode === KILLED_EXIT_CODE;
    const note = killed
      ? `\n[killed — timed out after ${input.timeout ?? DEFAULT_SHELL_TIMEOUT_S}s or was interrupted; a process that keeps running needs run_in_background: true, and waiting on it is shell_output({ job_id, wait_s }), not sleep]`
      : "";
    return { content: `exit=${result.exitCode}\n${body}${note}`, isError: result.exitCode !== 0 };
  },
};

/** The default host tool-set. */
export const builtinTools: readonly Tool[] = [
  fsReadTool as unknown as Tool,
  fsWriteTool as unknown as Tool,
  fsEditTool as unknown as Tool,
  fsMultiEditTool as unknown as Tool,
  shellTool as unknown as Tool,
  shellOutputTool as unknown as Tool,
  shellKillTool as unknown as Tool,
];
