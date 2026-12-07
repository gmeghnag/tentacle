/**
 * D8 (docs/feat/notices-wording.md): `/remote-control off` takes back a QUEUED
 * remote-control hop; `cancel` stays a silent alias and is named nowhere.
 */
import { describe, expect, test } from "bun:test";
import { command } from "../src/commands/remote-control.ts";
import {
  type HopSpec,
  REMOTE_CONTROL_USAGE,
  hopStep,
  parseRemoteControl,
} from "../src/hop-command.ts";
import { remoteLine } from "../src/remote-control-view.ts";

const DAEMON: HopSpec = { target: "daemon", keep: true };

const step = (raw: string, queued: HopSpec | null) =>
  hopStep({
    parse: parseRemoteControl(raw),
    available: true,
    hopping: false,
    hopQueued: queued !== null,
    hopQueuedSpec: queued,
    running: true,
    queued: 0,
  });

describe("/remote-control off with a hop waiting", () => {
  test("a queued remote control is cancelled", () => {
    expect(step("/remote-control off", DAEMON)).toEqual({ kind: "cancel" });
    expect(step("/remote-control cancel", DAEMON)).toEqual({ kind: "cancel" });
  });

  test("a queued `off`, a queued /move and a queued detach are not ours to cancel", () => {
    const off: HopSpec = { target: "local", keep: true, remoteOff: true };
    for (const waiting of [
      off,
      { target: "container", keep: true } as HopSpec,
      { ...DAEMON, detach: true } as HopSpec,
    ]) {
      expect(step("/remote-control off", waiting).kind).toBe("notice");
    }
  });

  test("with nothing waiting, `off` queues as before", () => {
    expect(step("/remote-control off", null).kind).toBe("queue");
  });

  test("no line names `cancel` as a command", () => {
    const queued = remoteLine({ kind: "queued" }).text;
    expect(queued).toBe(
      "remote control queued · runs when this turn ends (/remote-control off to cancel)",
    );
    expect(REMOTE_CONTROL_USAGE).toBe("Usage: /remote-control · /remote-control off");
    expect(command.description).toBe("let your phones follow and drive this session (off)");
  });
});
