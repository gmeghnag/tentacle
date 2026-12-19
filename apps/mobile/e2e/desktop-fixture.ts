/**
 * Flow 51's computer (docs/feat/desktop-control-d4.md S5): the CLI tests' FAKE
 * desktop helper, installed where `serve` looks for the real one
 * (`<configDir>/desktop/bin/`). Never real input, never a real screen: the
 * "window" it captures is a PNG generated per run.
 *
 * `serve` probes its helper once, at start-up, so the harness restarts `serve`
 * after it installs or removes this.
 */
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { liveWindowVideo } from "./live-window-video.ts";
import { pngFixture } from "./preview-fixtures.ts";

export interface DesktopFixturePaths {
  readonly repo: string;
  readonly runDir: string;
  readonly configDir: string;
}

const helperPath = (configDir: string): string =>
  join(configDir, "desktop", "bin", "tentacle-desktop");

const opsPath = (runDir: string): string => join(runDir, "desktop-ops.log");
const eventsPath = (runDir: string): string => join(runDir, "desktop-events.log");

/** Flow 51c's WebRTC sender: the media sidecar's own code, as a test binary. */
export const senderPath = (runDir: string): string => join(runDir, "desktop-sender");

/**
 * `on` · `live` (it also streams) · `view` (a person's view, with a real picture) ·
 * `view-off` (the same helper, `desktop.phoneView` off) · `off` (no helper).
 */
export const DESKTOP_STATES = ["on", "live", "view", "view-off", "kept", "off"] as const;
export type DesktopState = (typeof DESKTOP_STATES)[number];
export const isDesktopState = (value: string): value is DesktopState =>
  (DESKTOP_STATES as readonly string[]).includes(value);

/** What a person does at the computer (`personDid` in the fake helper). */
export const DESKTOP_EVENTS = [
  "hotkey",
  "hidden",
  "screen-locked",
  "visible",
  "locked",
  "unlocked",
  "empty",
  "touch",
] as const;

/** The running fake helper reads it within 100 ms. */
export function desktopEvent(runDir: string, name: string): void {
  if (!(DESKTOP_EVENTS as readonly string[]).includes(name)) {
    throw new Error(`the desktop event must be one of ${DESKTOP_EVENTS.join(", ")}`);
  }
  appendFileSync(eventsPath(runDir), `${name}\n`);
}

const quoted = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * Install (`on`), install with live video (`live`: it advertises `stream` and
 * never answers `stream_start`, so the phone's live page stays mounted until the
 * start's deadline — flow 51b), install for a person's view (`view`, `view-off`:
 * flow 51c) or remove (`off`) the fake helper; installing empties its logs.
 */
export function setDesktopHelper(paths: DesktopFixturePaths, state: DesktopState): string {
  const helper = helperPath(paths.configDir);
  if (state === "off") {
    rmSync(helper, { force: true });
    return helper;
  }
  const shot = join(paths.runDir, "desktop-window.png");
  writeFileSync(shot, pngFixture(320, 200));
  rmSync(opsPath(paths.runDir), { force: true });
  rmSync(eventsPath(paths.runDir), { force: true });
  mkdirSync(dirname(helper), { recursive: true });
  const fixture = join(paths.repo, "packages", "cli", "test", "fixtures", "fake-desktop-helper.ts");
  let live = state === "live" ? "FAKE_DESKTOP=hang-stream FAKE_DESKTOP_STREAM=1 " : "";
  if (state === "view" || state === "view-off") {
    const video = join(paths.runDir, "desktop-window.h264");
    writeFileSync(video, liveWindowVideo());
    live = `FAKE_DESKTOP_STREAM=1 FAKE_DESKTOP_VIEW=1 FAKE_DESKTOP_VIDEO=${quoted(video)} FAKE_DESKTOP_SENDER=${quoted(senderPath(paths.runDir))} FAKE_DESKTOP_EVENTS=${quoted(eventsPath(paths.runDir))} `;
  }
  if (state === "kept") {
    const video = join(paths.runDir, "desktop-window.h264");
    writeFileSync(video, liveWindowVideo());
    live = `FAKE_DESKTOP_STREAM=1 FAKE_DESKTOP_KEPT=1 FAKE_DESKTOP_PAUSE=1 FAKE_DESKTOP_VIDEO=${quoted(video)} FAKE_DESKTOP_SENDER=${quoted(senderPath(paths.runDir))} FAKE_DESKTOP_EVENTS=${quoted(eventsPath(paths.runDir))} `;
  }
  writeFileSync(
    helper,
    `#!/bin/sh\n${live}FAKE_DESKTOP_PRESENT=1 FAKE_DESKTOP_SHOT=${quoted(shot)} FAKE_DESKTOP_LOG=${quoted(opsPath(paths.runDir))} exec ${quoted(process.execPath)} ${quoted(fixture)}\n`,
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
