/**
 * Command-prefix helpers for scoped shell permissions.
 *
 * A session-scoped shell approval should not whitelist *every* command — only
 * ones that look like the approved one. We model that as a command *prefix*
 * (e.g. `git commit`, `npm run`, `ls`): a later command auto-runs only if every
 * one of its simple commands starts with an approved prefix.
 *
 * This is a pragmatic heuristic, not a shell parser. It errs toward asking: it
 * over-splits on operators (an extra prompt is safe) and refuses to auto-approve
 * anything containing command substitution (`$(…)`, backticks, process
 * substitution) — where a hidden command could ride along. Since the shell tool
 * may run bash (docs/fix/shell-bash.md), it also looks through quote removal and
 * refuses the constructs bash evaluates that a naive scan misses. Pure and tested.
 */

// Tools whose first argument is a meaningful sub-verb worth keeping in the
// prefix, so "git commit" and "git push" are distinct rules.
const MULTI_VERB_TOOLS = new Set([
  "git",
  "npm",
  "pnpm",
  "yarn",
  "bun",
  "cargo",
  "docker",
  "kubectl",
  "go",
  "pip",
  "pip3",
  "brew",
  "apt",
  "apt-get",
  "systemctl",
  "make",
  "gh",
  "deno",
  "poetry",
  "terraform",
  "gcloud",
  "aws",
]);

// Leading `VAR=value` environment assignments, skipped before the program name.
const ENV_ASSIGN_RE = /^[A-Za-z_]\w*=/;

// Command substitution / process substitution: if present we never auto-approve.
const SUBSTITUTION_RE = /\$\(|`|<\(|>\(/;

// Quote characters and the line-continuation backslash: removed to see what the
// shell actually evaluates (`$'"(` spells a `$(` only after quote removal).
const QUOTES_RE = /['"\\]/g;

// Expansions that can run a command or index into one: ANSI-C quoting (`$'…'`,
// whose `\x24(` is a `$(`), `$[…]` arithmetic, and any `${…}` that is not a
// plain name or positional parameter (`${x:=$'…'}`, `${x@P}`).
const RISKY_EXPANSION_RE = /\$'|\$\[|\$\{(?!(?:[A-Za-z_]\w*|\d+)\})/;

// Builtins that evaluate their arguments as shell syntax (`[[`/`((` parse it,
// `let`/`declare`/`typeset` assign array subscripts, whose `${a[…]}` runs a
// command; `mapfile`/`readarray -C` runs its string as a command on bash 4+), so
// a prefix naming them proves nothing about what will run.
const EVALUATING_PROGRAMS = new Set(["[[", "let", "declare", "typeset", "mapfile", "readarray"]);

// Programs whose `-v` argument is a VARIABLE NAME (`printf -v`, `test -v`) — a
// subscript in it is evaluated the same way.
const VARIABLE_ARG_PROGRAMS = new Set(["printf", "test", "["]);

// Builtins whose arguments are variable NAMES: a `[…]` subscript in one is
// evaluated arithmetically (`${a[…]}` runs a command). It can be assembled from
// plain expansions with no `$(` in the text — `read a b <<< '$ (id)'; read
// "z[$a$b]" <<< hi` — so a raw-text scan never sees it. Any subscript asks.
const SUBSCRIPT_ARG_PROGRAMS = new Set([
  "read",
  "unset",
  "local",
  "mapfile",
  "readarray",
  "getopts",
  "wait",
]);

/** Split a command line into its simple commands on shell operators. The single
 * `&` (background / command separator) is included — `&&` is alternated first so
 * it is not mis-split — so a command cannot ride behind an approved prefix via
 * `approvedcmd & rm -rf ~`. */
export function splitSimpleCommands(command: string): string[] {
  return command
    .split(/(?:&&|&|\|\||\||;|\n)/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

/** The program + argument tokens of a simple command, minus env assignments / sudo. */
function programTokens(simpleCommand: string): string[] {
  const tokens = simpleCommand.split(/\s+/).filter((t) => t.length > 0 && !ENV_ASSIGN_RE.test(t));
  while (tokens[0] === "sudo") {
    tokens.shift();
  }
  return tokens;
}

/** Suggest a prefix rule for a command (program, plus a sub-verb for known tools). */
export function suggestShellPrefix(command: string): string {
  const first = splitSimpleCommands(command)[0] ?? "";
  const tokens = programTokens(first);
  const program = tokens[0];
  if (!program) {
    return "";
  }
  const sub = tokens[1];
  if (MULTI_VERB_TOOLS.has(program) && sub && !sub.startsWith("-")) {
    return `${program} ${sub}`;
  }
  return program;
}

/** Whether a simple command's leading tokens match a prefix rule exactly. */
export function simpleMatchesPrefix(simpleCommand: string, prefix: string): boolean {
  const cmd = programTokens(simpleCommand);
  const pre = prefix.split(/\s+/).filter((t) => t.length > 0);
  if (pre.length === 0 || cmd.length < pre.length) {
    return false;
  }
  return pre.every((token, i) => cmd[i] === token);
}

/**
 * Whether a full command is covered by the approved prefixes — i.e. safe to run
 * without asking. Refuses (returns false) when substitution could hide a command
 * or when any simple command is not covered.
 *
 * Bash evaluates more than dash does, so the scan is stricter than the sh it was
 * written for (docs/fix/shell-bash.md D5): it looks through quote removal,
 * refuses `$'…'` / `$[…]` / non-plain `${…}`, and refuses the builtins that
 * evaluate their own arguments. Nothing becomes newly auto-approved; a few
 * harmless commands now merely ask.
 */
export function commandCoveredByPrefixes(command: string, prefixes: readonly string[]): boolean {
  if (prefixes.length === 0) {
    return false;
  }
  // A backslash-newline is a line continuation, not a separator: join it first.
  const joined = command.replace(/\\\n/g, "");
  // …and the same text with every quote character gone, which is what the shell
  // evaluates: `$'"(` is a `$(` there, invisible to a scan of `joined`.
  const bare = joined.replace(QUOTES_RE, "");
  if (SUBSTITUTION_RE.test(joined) || SUBSTITUTION_RE.test(bare)) {
    return false;
  }
  if (RISKY_EXPANSION_RE.test(joined)) {
    return false;
  }
  const simples = splitSimpleCommands(command);
  if (simples.length === 0) {
    return false;
  }
  return simples.every(
    (simple) =>
      !evaluatesArguments(simple) && prefixes.some((prefix) => simpleMatchesPrefix(simple, prefix)),
  );
}

/** Whether a simple command's program evaluates its own arguments as shell syntax. */
function evaluatesArguments(simpleCommand: string): boolean {
  const bare = simpleCommand.replace(QUOTES_RE, "");
  const tokens = programTokens(bare);
  const program = tokens[0];
  if (program === undefined) {
    return false;
  }
  if (EVALUATING_PROGRAMS.has(program) || program.startsWith("((")) {
    return true;
  }
  if (
    VARIABLE_ARG_PROGRAMS.has(program) &&
    tokens.slice(1).some((token) => token.startsWith("-v"))
  ) {
    return true;
  }
  return (
    SUBSCRIPT_ARG_PROGRAMS.has(program) &&
    // The raw tokens, not the program arguments: `programTokens` drops every
    // `NAME=…` token, so a subscript can ride in one (`X=[ read a …` puts the
    // `[` into `$X`, which the following `read` then uses as a NAME).
    bare
      .split(/\s+/)
      .some((token) => token.includes("["))
  );
}
