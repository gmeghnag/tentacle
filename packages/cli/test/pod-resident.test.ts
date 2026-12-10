import { describe, expect, test } from "bun:test";
import { podDaemonCommand } from "../src/engine-runtime.ts";
import {
  POD_DAEMON_MODES,
  POD_DAEMON_SUBCOMMAND,
  renamedServe,
  residentCommand,
  residentStatusCommand,
  residentStopCommand,
  runResidentMode,
} from "../src/pod-resident.ts";

describe("the pod daemon's log (feat/cli-voice-pod-daemon, eval Q4)", () => {
  test("a resident line goes to the injected err sink: the time, the event, no tag", async () => {
    const err: string[] = [];
    // A socket under a file (not a directory): the resident cannot bind, so it logs and exits 1.
    const code = await runResidentMode(
      {} as never,
      { flags: new Map([["socket", "/dev/null/x.sock"]]), bools: new Set(["resident"]) },
      { out: () => {}, err: (t) => err.push(t) },
    );
    expect(code).toBe(1);
    const text = err.join("");
    expect(text).toMatch(/^\d\d:\d\d:\d\d [a-z][a-z0-9-]*( |\n)/m);
    expect(text).not.toMatch(/^\[[a-z]/m);
    expect(text).toContain(" resident-error why=");
  });

  test("renamedServe is a voice error (exit 2's line), never an `[error]` tag", () => {
    expect(renamedServe(["serve"])).toBe(
      "Error · `tentacle serve` is now `tentacle daemon`\n  ⎿ same flags\n",
    );
  });
});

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
