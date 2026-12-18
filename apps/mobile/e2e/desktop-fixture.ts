/**
 * Flow 51's computer (docs/feat/desktop-control-d4.md S5): the CLI tests' FAKE
 * desktop helper, installed where `serve` looks for the real one
 * (`<configDir>/desktop/bin/`). Never real input, never a real screen: the
 * "window" it captures is a PNG generated per run.
 *
 * `serve` probes its helper once, at start-up, so the harness restarts `serve`
 * after it installs or removes this.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pngFixture } from "./preview-fixtures.ts";

export interface DesktopFixturePaths {
  readonly repo: string;
  readonly runDir: string;
  readonly configDir: string;
}

const helperPath = (configDir: string): string =>
  join(configDir, "desktop", "bin", "tentacle-desktop");

const opsPath = (runDir: string): string => join(runDir, "desktop-ops.log");

const quoted = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

/** Install (`true`) or remove the fake helper; installing empties its op log. */
export function setDesktopHelper(paths: DesktopFixturePaths, on: boolean): string {
  const helper = helperPath(paths.configDir);
  if (!on) {
    rmSync(helper, { force: true });
    return helper;
  }
  const shot = join(paths.runDir, "desktop-window.png");
  writeFileSync(shot, pngFixture(320, 200));
  rmSync(opsPath(paths.runDir), { force: true });
  mkdirSync(dirname(helper), { recursive: true });
  const fixture = join(paths.repo, "packages", "cli", "test", "fixtures", "fake-desktop-helper.ts");
  writeFileSync(
    helper,
    `#!/bin/sh\nFAKE_DESKTOP_PRESENT=1 FAKE_DESKTOP_SHOT=${quoted(shot)} FAKE_DESKTOP_LOG=${quoted(opsPath(paths.runDir))} exec ${quoted(process.execPath)} ${quoted(fixture)}\n`,
  );
  chmodSync(helper, 0o755);
  return helper;
}

/** The requests the fake helper ACCEPTED, oldest first (`arm …`, `input …`). */
export function desktopOps(runDir: string): string[] {
  const path = opsPath(runDir);
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line !== "");
}
