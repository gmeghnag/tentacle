/**
 * Thrown by the round loop when a reply was CUT (moved from `@tentacle/core`
 * `truncation.ts` in docs/feat/tentacle-devkit.md S2a; core re-exports it).
 */
// Moved to the leaf `errors.ts` (docs/feat/tentacle-devkit.md S3, R1): the same class, re-exported.
export { type CutToolCallInfo, ModelStreamCutError } from "./errors.ts";
