/**
 * The build-time Bun floor (docs/fix/deps-cve-0512.md). Bun is compiled into
 * every binary we ship, so a build on an old Bun ships its vulnerabilities. The
 * compile scripts call this before building, with the root `package.json`
 * `engines.bun`. Pure and dependency-free: `apps/*` import it by relative path.
 */

const CORE = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/;

function core(version: string, what: string): readonly number[] {
  const match = CORE.exec(version);
  if (match === null) {
    throw new Error(`${what}: not an x.y.z version: ${JSON.stringify(version)}`);
  }
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/**
 * The refusal text when `actual` is below the floor `engines` (`>=x.y.z`),
 * else `undefined`. A pre-release suffix is ignored (core compare). Throws on
 * an `engines` of any other shape, so a malformed manifest never passes.
 */
export function bunFloorViolation(actual: string, engines: string): string | undefined {
  if (!/^>=\d+\.\d+\.\d+$/.test(engines)) {
    throw new Error(`engines.bun must be ">=x.y.z", got ${JSON.stringify(engines)}`);
  }
  const floor = engines.slice(2);
  const wanted = core(floor, "engines.bun");
  const running = core(actual, "Bun version");
  for (let i = 0; i < wanted.length; i++) {
    const difference = (running[i] ?? 0) - (wanted[i] ?? 0);
    if (difference > 0) {
      return undefined;
    }
    if (difference < 0) {
      return `refusing to build with Bun ${actual}: Bun >= ${floor} is required (the runtime is compiled into the binary). Upgrade with \`bun upgrade\`, then build again.`;
    }
  }
  return undefined;
}
