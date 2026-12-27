/**
 * The sensor link (docs/feat/mobile-sensors.md, Implementation — S5, Design 7):
 * the open order, its own diagnoser, the error and status projections.
 */
import { describe, expect, test } from "bun:test";
import { ChannelError } from "@tentacle/client";
import { DomainErrorCode, JsonRpcErrorCode } from "@tentacle/protocol";
import { RpcError } from "@tentacle/transport";
import type { ComputerLink } from "../src/connection.ts";
import { createLinkDiagnoser } from "../src/link-diagnosis.ts";
import {
  SensorCallTimeout,
  callErrorKind,
  openSensorLink,
  sensorStatusOf,
} from "../src/sensor-link.ts";

const fakeOpened = (log: string[]) =>
  ({
    client: {},
    holdWhile: () => {
      log.push("hold");
      return () => log.push("release");
    },
    suspend: () => log.push("suspend"),
    resume: () => log.push("resume"),
    onStatus: () => () => {},
    close: async () => {
      log.push("close");
    },
  }) as unknown as ComputerLink;

describe("openSensorLink", () => {
  test("open ⇒ hold ⇒ suspend in the background; no client on the link", async () => {
    const log: string[] = [];
    const { link, release } = await openSensorLink({} as never, {} as never, {
      hold: true,
      background: true,
      open: async () => {
        log.push("open");
        return fakeOpened(log);
      },
    });
    expect(log).toEqual(["open", "hold", "suspend"]);
    expect(release).not.toBeNull();
    expect(Object.keys(link)).not.toContain("client");
  });

  test("no hold, foreground ⇒ neither hold nor suspend", async () => {
    const log: string[] = [];
    const { release } = await openSensorLink({} as never, {} as never, {
      hold: false,
      background: false,
      open: async () => fakeOpened(log),
    });
    expect(log).toEqual([]);
    expect(release).toBeNull();
  });

  test("a failed sensor dial records on ITS diagnoser, never the main one (F-S5-23)", async () => {
    const main = createLinkDiagnoser();
    const own = createLinkDiagnoser();
    let given: unknown;
    const failed = openSensorLink({} as never, {} as never, {
      hold: false,
      background: true,
      diagnosis: own,
      open: async (_c, deps) => {
        given = deps.diagnosis;
        deps.diagnosis?.observe({
          opened: true,
          error: new ChannelError("unauthorized", "denied"),
        });
        throw new ChannelError("unauthorized", "denied");
      },
    });
    await expect(failed).rejects.toBeInstanceOf(ChannelError);
    expect(given).toBe(own);
    expect(own.current()).toBe("revoked");
    expect(main.current()).toBe("ok");
  });
});

describe("projections", () => {
  test("callErrorKind", () => {
    expect(callErrorKind(new SensorCallTimeout())).toBe("timeout");
    expect(callErrorKind(new RpcError(JsonRpcErrorCode.MethodNotFound, "x"))).toBe(
      "method-not-found",
    );
    expect(callErrorKind(new RpcError(JsonRpcErrorCode.InvalidParams, "x"))).toBe("invalid-params");
    expect(callErrorKind(new RpcError(DomainErrorCode.Unauthorized, "x"))).toBe("unauthorized");
    expect(callErrorKind(new RpcError(-32603, "x"))).toBe("other");
    expect(callErrorKind(new Error("not connected to the daemon"))).toBe("link");
  });

  test("sensorStatusOf: stopped carries the link's own revoked verdict", () => {
    const d = createLinkDiagnoser();
    expect(sensorStatusOf({ state: "up" }, d)).toEqual({ kind: "up" });
    expect(sensorStatusOf({ state: "reconnecting", attempt: 1, nextAtMs: 0 }, d)).toEqual({
      kind: "down",
    });
    expect(sensorStatusOf({ state: "stopped", reason: "x" }, d)).toEqual({
      kind: "stopped",
      revoked: false,
    });
    d.observe({ opened: true, error: new ChannelError("unauthorized", "denied") });
    expect(sensorStatusOf({ state: "stopped", reason: "x" }, d)).toEqual({
      kind: "stopped",
      revoked: true,
    });
  });
});
