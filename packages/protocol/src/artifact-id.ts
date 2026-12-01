/**
 * An artifact id: a lowercase slug, 1–64 chars, starting alphanumeric. The model
 * mints one (`id`) or the daemon does (`a1`, `a2`…). A slug — never a path — so
 * it is safe as a URL fragment, a React key and a temp-file comment alike.
 *
 * A leaf module: `artifact.ts` and `session.ts` (an app's record) both need it,
 * and `artifact.ts` already imports `session.ts`.
 */
export const ARTIFACT_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
