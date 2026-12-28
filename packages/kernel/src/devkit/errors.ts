/** Misuse of the devkit API (docs/feat/tentacle-devkit.md S3a), thrown before any request. */
export class DevkitUsageError extends Error {
  override name = "DevkitUsageError";
}
