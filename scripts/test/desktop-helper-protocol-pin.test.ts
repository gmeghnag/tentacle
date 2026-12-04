import { expect, test } from "bun:test";
import { DESKTOP_HELPER_PROTOCOL } from "../../packages/tools/src/desktop-wire.ts";

// v0.11.0 (01/12): the helper moved to protocol 2, but the macOS release smoke
// and install.sh's «keep the installed helper» case still pinned protocol 1.
// The release job failed, and install.sh would have replaced (and so un-granted)
// an up-to-date helper on every install. Every place that names the helper's
// protocol must name the one the CLI speaks.
const root = `${import.meta.dir}/../..`;
const files = [".github/workflows/build.yml", "scripts/install.sh", "scripts/install.ps1"];

test("every helper protocol pin equals DESKTOP_HELPER_PROTOCOL", async () => {
  for (const file of files) {
    const text = await Bun.file(`${root}/${file}`).text();
    const pins = [
      ...text.matchAll(/tentacle-desktop[^\n]*?protocol (\d+)|" protocol (\d+)"\)/g),
    ].map((m) => Number(m[1] ?? m[2]));
    expect({ file, found: pins.length > 0 }).toEqual({ file, found: true });
    for (const pin of pins) expect({ file, pin }).toEqual({ file, pin: DESKTOP_HELPER_PROTOCOL });
  }
});
