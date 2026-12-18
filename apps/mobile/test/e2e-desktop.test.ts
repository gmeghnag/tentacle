/**
 * Flow 51's harness (docs/feat/desktop-control-d4.md S5): the hooks it calls are
 * served, and the fake helper it installs is found, probed and captured through
 * the REAL desktop link, then gone once removed.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDesktopLink } from "../../../packages/cli/src/desktop-link.ts";
import { posixOnly } from "../../../scripts/test/support/posix-only.ts";
import { desktopOps, setDesktopHelper } from "../e2e/desktop-fixture.ts";
import { hookFor, queryOf } from "../e2e/hooks.ts";
import { FLOWS } from "../e2e/run.ts";

const REPO = join(import.meta.dir, "..", "..", "..");

describe("flow 51's harness", () => {
  test("the flow runs and its hooks are served", () => {
    expect(FLOWS).toContain("51-desktop-control");
    expect(FLOWS).toContain("63-desktop-whole-pc");
    expect(FLOWS).toContain("51b-desktop-live-box");
    expect(hookFor("/desktop-helper")).toBe("desktop-helper");
    expect(hookFor("/desktop-ops")).toBe("desktop-ops");
    // The server passes only the keys it names: a dropped `state` is a 500.
    expect(queryOf(new URL("http://h/desktop-helper?state=on"))).toEqual({ state: "on" });
    expect(queryOf(new URL("http://h/desktop-helper?state=live"))).toEqual({ state: "live" });
  });

  // The fixture installs a `#!/bin/sh` wrapper named `tentacle-desktop`; win32 looks for
  // `tentacle-desktop.exe`, and flow 51 runs on the Mac simulator only.
  posixOnly("bin")(
    "the installed helper probes ok, captures the run's picture and is removable",
    async () => {
      // A space in the path: the wrapper script quotes it.
      const runDir = mkdtempSync(join(tmpdir(), "flow 51 "));
      const configDir = join(runDir, "config");
      const paths = { repo: REPO, runDir, configDir };
      const link = () => createDesktopLink({ configDir, execPath: join(runDir, "bun") });
      try {
        setDesktopHelper(paths, "on");
        const live = link();
        try {
          expect(await live.ready()).toMatchObject({ offered: true, actions: true });
          expect(await live.call("shot", { window: "w-notes", maxEdge: 320 })).toMatchObject({
            app: "Notes",
            width: 320,
            height: 200,
          });
          // Flow 63: the whole computer is offered only with someone at it.
          expect(await live.call("presence", {})).toMatchObject({
            onConsole: true,
            screenLocked: false,
          });
          // Only flow 51b's `live` helper streams: flow 51 keeps its thumbnail.
          expect(await live.call("probe", {})).not.toHaveProperty("stream");
          await live.call("arm", { token: "t1", session: "s1" });
          expect(desktopOps(runDir)).toEqual(["arm t1 s1"]);
        } finally {
          live.dispose();
        }
        setDesktopHelper(paths, "live");
        const streaming = link();
        try {
          expect(await streaming.call("probe", {})).toMatchObject({ stream: true });
        } finally {
          streaming.dispose();
        }
        setDesktopHelper(paths, "off");
        const gone = link();
        expect(await gone.ready()).toEqual({ offered: false, reason: "no helper installed" });
        gone.dispose();
      } finally {
        rmSync(runDir, { recursive: true, force: true });
      }
    },
  );
});
