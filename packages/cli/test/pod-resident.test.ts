import { describe, expect, test } from "bun:test";
import { podDaemonCommand } from "../src/engine-runtime.ts";
import {
  POD_DAEMON_MODES,
  POD_DAEMON_SUBCOMMAND,
  renamedServe,
  residentCommand,
  residentStatusCommand,
  residentStopCommand,
} from "../src/pod-resident.ts";

describe("the pod daemon's word (docs/feat/serve-to-daemon.md D2)", () => {
  test("stays `serve`: the POD's binary may be older than the laptop (P1)", () => {
    expect(POD_DAEMON_SUBCOMMAND).toBe("serve");
    // These argvs are run by the pod's own binary, which a newer laptop cannot update.
    expect(podDaemonCommand("t")[1]).toBe("serve");
    expect(residentCommand(["t"], { modelProxy: false })[1]).toBe("serve");
    expect(residentStatusCommand("t")[1]).toBe("serve");
    expect(residentStopCommand("t")[1]).toBe("serve");
  });

  test("renamedServe: a pod mode passes, `serve` alone is hinted", () => {
    for (const mode of POD_DAEMON_MODES) {
      expect(renamedServe(["serve", `--${mode}`])).toBeUndefined();
      expect(renamedServe(["serve", "--model-proxy", `--${mode}`])).toBeUndefined();
    }
    for (const args of [["serve"], ["serve", "--port", "1"], ["serve", "--model-proxy"]]) {
      expect(renamedServe(args)).toContain("tentacle daemon");
    }
    expect(renamedServe(["serve", "--token", "s3cret"])).not.toContain("s3cret");
    for (const args of [["daemon"], ["daemon", "--port", "1"], [], ["fix", "serve"]]) {
      expect(renamedServe(args)).toBeUndefined();
    }
  });
});
