/** docs/fix/live-video-diagnostics.md: the daemon's live-stream log lines, byte exact. */
import { expect, test } from "bun:test";
import {
  type LiveReportFields,
  liveConnectedLine,
  liveReportLine,
  liveStartLine,
  liveStopLine,
} from "../src/desktop-live-log.ts";

const SID = "0a1b2c3d-4e5f-6789";

test("start, answered and refused", () => {
  expect(liveStartLine(SID, "hd")).toBe("live start session=0a1b2c3d quality=hd result=answered");
  expect(liveStartLine(SID, "auto", "gone")).toBe(
    "live start session=0a1b2c3d quality=auto result=refused reason=gone",
  );
});

test("connected, with and without a size", () => {
  expect(liveConnectedLine(SID, "hd", 1172, 976)).toBe(
    "live connected session=0a1b2c3d quality=hd size=1172x976",
  );
  expect(liveConnectedLine(SID, "auto")).toBe("live connected session=0a1b2c3d quality=auto");
});

test("stop, with and without a detail", () => {
  expect(
    liveStopLine(SID, { reason: "failed", detail: "ice", afterMs: 12_540, connected: true }),
  ).toBe("live stop session=0a1b2c3d reason=failed detail=ice after=12.5s connected=yes");
  expect(liveStopLine(SID, { reason: "lost", afterMs: 0, connected: false })).toBe(
    "live stop session=0a1b2c3d reason=lost after=0.0s connected=no",
  );
});

test("free text never reaches a line", () => {
  const line = liveStopLine(SID, {
    reason: "failed\nforged line",
    detail: "tok_SECRET value",
    afterMs: 1000,
    connected: true,
  });
  expect(line).toBe("live stop session=0a1b2c3d reason=unknown after=1.0s connected=yes");
  expect(liveStartLine("a b\nc", "auto")).toBe(
    "live start session=a?b?c quality=auto result=answered",
  );
});

test("a report: known members only, in a fixed order, missing ones omitted", () => {
  const report = {
    vis: "visible",
    decoded: 120,
    paused: false,
    ready: 4,
    pc: "connected",
    cw: 390,
    ch: 0,
    leaseId: "lease-SECRET",
    token: "token-SECRET",
    ice: "not an enum!",
  } as LiveReportFields;
  expect(liveReportLine(SID, report)).toBe(
    "live report session=0a1b2c3d decoded=120 pc=connected ready=4 paused=false cw=390 ch=0 vis=visible",
  );
});
