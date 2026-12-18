/** docs/fix/live-video-diagnostics.md: the daemon's live-stream log lines, byte exact. */
import { expect, test } from "bun:test";
import {
  type LiveReportFields,
  liveConnectedLine,
  liveReportLine,
  liveStartLine,
  liveStopLine,
  liveSummaryLine,
} from "../src/desktop-live-log.ts";

const SID = "0a1b2c3d-4e5f-6789";

test("start, answered and refused", () => {
  expect(liveStartLine(SID, "hd")).toBe("live start session=0a1b2c3d quality=hd result=answered");
  expect(liveStartLine(SID, "auto", "gone")).toBe(
    "live start session=0a1b2c3d quality=auto result=refused reason=gone",
  );
  expect(liveStartLine(SID, "auto", "gone", "no-such-window")).toBe(
    "live start session=0a1b2c3d quality=auto result=refused reason=gone detail=no-such-window",
  );
  expect(liveStartLine(SID, "auto", "gone", "a b\nforged")).toBe(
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

// docs/fix/live-video-not-rendered.md: decoded frames in a box 0 high looked like
// a working stream. Mutation: drop the element's fields → red; add them to the
// stop line too → red.
test("the summary says whether the picture was visible; the stop line does not", () => {
  const end = { reason: "lease-ended", afterMs: 16_900, connected: true };
  const stats: LiveReportFields = {
    vis: "visible",
    ch: 0,
    cw: 354,
    vh: 488,
    vw: 586,
    paused: false,
    ready: 4,
    decoded: 351,
    pc: "connected",
    ice: "completed",
  };
  expect(liveSummaryLine(SID, end, stats)).toBe(
    "live summary session=0a1b2c3d reason=lease-ended after=16.9s connected=yes decoded=351 ready=4 paused=false vw=586 vh=488 cw=354 ch=0 vis=visible",
  );
  expect(liveStopLine(SID, { ...end, stats })).toBe(
    "live stop session=0a1b2c3d reason=lease-ended after=16.9s connected=yes decoded=351",
  );
  // A value that is not a bounded token or number is never written.
  expect(liveSummaryLine(SID, end, { ch: -1, cw: 1.5, vis: "a b" })).toBe(
    "live summary session=0a1b2c3d reason=lease-ended after=16.9s connected=yes",
  );
});

// Owner 2026-12-17: the ONE end summary carries the player's numbers in a
// fixed order. Mutation: emit every report field (pc/ice/...) → red.
test("the summary: fixed order, no connection states, missing ones omitted", () => {
  expect(
    liveSummaryLine(
      SID,
      { reason: "lease-ended", afterMs: 61_000, connected: true },
      { bytes: 900, decoded: 40, dropped: 2, pc: "closed", vw: 1172 },
    ),
  ).toBe(
    "live summary session=0a1b2c3d reason=lease-ended after=61.0s connected=yes decoded=40 dropped=2 bytes=900 vw=1172",
  );
  expect(liveSummaryLine(SID, { reason: "detached", afterMs: 0, connected: false })).toBe(
    "live summary session=0a1b2c3d reason=detached after=0.0s connected=no",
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
