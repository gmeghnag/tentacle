/**
 * Why a thrown value failed — words only: no class name, no `Error:` prefix,
 * and a system error's code after the sentence, as `(EEXIST)`
 * (docs/fix/error-detail-clean.md).
 */
export function splitError(error: unknown): { why: string; errno?: string } {
  const message = error instanceof Error ? error.message : String(error);
  const base =
    error instanceof Error ? message : message.replace(/^(?:[A-Z][A-Za-z0-9]*)?Error: /, "");
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code !== "string" || !/^E[A-Z0-9]+$/.test(code)) return { why: base };
  const prefix = `${code}: `;
  return { why: base.startsWith(prefix) ? base.slice(prefix.length) : base, errno: code };
}

/** `why (ERRNO)`, the one-line form of {@link splitError}; `""` when nothing is left to say. */
export function errorDetail(error: unknown): string {
  const { why, errno } = splitError(error);
  if (errno === undefined) return why;
  return why === "" ? `(${errno})` : `${why} (${errno})`;
}
