import { SUBAGENT_NAME_MAX, isSubagentName } from "@tentacle/protocol";

/**
 * Item names — the ONE rule that mints the slug a background item gets
 * (docs/feat/job-rows-s3.md D2): a sub-agent (`agent_task{name}`) and a
 * background shell job (`shell{run_in_background, name}`) share it, so a name
 * means the same thing in both namespaces.
 *
 * The two namespaces are separate `taken` sets (a job `fix` and a child `fix`
 * may coexist — every row says its verb), and a name is never released, so a
 * later read of an old transcript cannot be relabelled.
 *
 * Pure and synchronous: each authority (the `AgentJobLedger`, the `exec`
 * `BackgroundJobs` registry) calls it inside its own `start`, so two concurrent
 * launches cannot race for one name.
 */

/**
 * The name a new item gets: the requested slug when it is free, else `<base>-N`
 * from 2 (the base cut so the whole fits `SUBAGENT_NAME_MAX`, a cut-trailing `-`
 * dropped), skipping taken and id-shaped candidates; past `-99` no name. Never
 * throws: an invalid ask is simply not used.
 *
 * The accepted name is ADDED to `taken` here — the caller has nothing else to
 * do, and a second call in the same tick can never hand out the same slug.
 */
export function assignName(
  requested: string | undefined,
  taken: Set<string>,
): string | undefined {
  if (requested === undefined || !isSubagentName(requested)) {
    return undefined;
  }
  if (!taken.has(requested)) {
    taken.add(requested);
    return requested;
  }
  // `-99` is the widest suffix, so the base gets `NAME_MAX - 3` chars at most.
  const cut = requested.slice(0, SUBAGENT_NAME_MAX - 3).replace(/-+$/, "");
  for (let n = 2; n <= 99; n += 1) {
    const candidate = `${cut}-${n}`;
    // `isSubagentName` also refuses an id-shaped candidate (`sa` + `-2`, `bg` +
    // `-2`), so a base that is only a prefix can never mint another item's id.
    if (!isSubagentName(candidate) || taken.has(candidate)) {
      continue;
    }
    taken.add(candidate);
    return candidate;
  }
  return undefined;
}

/**
 * The one sentence a refused name gets (docs/feat/subagent-slug-model D7,
 * shared since docs/feat/job-rows-s3.md D3): not an error — the item exists,
 * under its id — and never a coercion, so the model learns the grammar once.
 */
export function unusedNameText(requested: string | undefined, id: string): string {
  if (requested === undefined) {
    return "";
  }
  return ` The name ${JSON.stringify(requested.slice(0, 40))} was not used (lowercase a-z, 0-9, '-', at most 20, starting with a letter); call it ${id}.`;
}
