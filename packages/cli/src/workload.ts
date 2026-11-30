/**
 * Is this process inside a container/pod? (docs/feat/pair-offline.md D5)
 *
 * `tentacle pair` with no daemon running must mint nothing durable from a pod:
 * the computer identity and the device registry are the USER's, and a pod is not
 * trusted (AGENTS §7 "compute next to the code, identity with the user"). So
 * `pair` refuses there — on the live path too, since a pairing accepted from a
 * pod would bind a phone to a key nobody on this machine controls.
 *
 * Pure (`env` and a path-existence probe are injected), so the rule is unit
 * tested without being inside a container: the three signals are what Docker,
 * Podman and Kubernetes leave behind.
 */
export function insideWorkload(
  env: Record<string, string | undefined>,
  exists: (path: string) => boolean,
): boolean {
  const host = env.KUBERNETES_SERVICE_HOST;
  if (host !== undefined && host.trim() !== "") {
    return true;
  }
  // Docker's marker file, and podman/systemd-nspawn's own (both are the
  // documented "am I in a container" tells, and neither needs a subprocess).
  return exists("/.dockerenv") || exists("/run/.containerenv");
}

/** The refusal, naming the fix rather than a rule number. */
export const INSIDE_WORKLOAD_REFUSAL =
  "pair refuses to run inside a container/pod: pair from your own computer";
