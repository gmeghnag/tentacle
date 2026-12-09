/**
 * The mailbox policy (docs/feat/web-relay-mailbox.md §3), pure, injected clock:
 * one receiver ever per `rv`, a bounded number of deliveries, expiry at the
 * TTL, per-IP and global caps, and a reopened `rv` after expiry is new.
 */
import { describe, expect, test } from "bun:test";
import {
  WEB_MAILBOX_CLOSE_EXPIRED,
  WEB_MAILBOX_MAX_DEPOSITS,
  WEB_MAILBOX_TTL_MS,
} from "@tentacle/protocol";
import { MailboxCore, type MailboxLimits } from "../src/mailbox-core.ts";

const RV = "A".repeat(22);
const RV2 = "B".repeat(22);
const IP = "203.0.113.1";

function core(limits: Partial<MailboxLimits> = {}) {
  let now = 1_000_000;
  const mailbox = new MailboxCore({ now: () => now, limits });
  return {
    mailbox,
    advance(ms: number) {
      now += ms;
    },
  };
}

describe("mailbox core", () => {
  test("a second receiver on a live rv is taken; the first is untouched", () => {
    const { mailbox } = core();
    expect(mailbox.open({ socket: "s1", ip: IP, rv: RV })).toEqual({ ok: true });
    expect(mailbox.open({ socket: "s2", ip: IP, rv: RV })).toEqual({ ok: false, reason: "taken" });
    expect(mailbox.deposit({ ip: IP, rv: RV })).toEqual({ ok: true, deliver: "s1", last: false });
  });

  test("after the receiver closed: a new receiver is refused spent, a deposit spent", () => {
    const { mailbox } = core();
    mailbox.open({ socket: "s1", ip: IP, rv: RV });
    mailbox.receiverClosed("s1");
    expect(mailbox.open({ socket: "s2", ip: IP, rv: RV })).toEqual({ ok: false, reason: "spent" });
    expect(mailbox.deposit({ ip: IP, rv: RV })).toEqual({ ok: false, reason: "spent" });
  });

  test("a deposit to an rv nobody opened is unknown", () => {
    const { mailbox } = core();
    expect(mailbox.deposit({ ip: IP, rv: RV })).toEqual({ ok: false, reason: "unknown" });
  });

  test("the MAX-th delivery is the last; any further is spent", () => {
    const { mailbox } = core();
    mailbox.open({ socket: "s1", ip: IP, rv: RV });
    for (let i = 1; i < WEB_MAILBOX_MAX_DEPOSITS; i++) {
      expect(mailbox.deposit({ ip: IP, rv: RV })).toEqual({ ok: true, deliver: "s1", last: false });
    }
    expect(mailbox.deposit({ ip: IP, rv: RV })).toEqual({ ok: true, deliver: "s1", last: true });
    expect(mailbox.deposit({ ip: IP, rv: RV })).toEqual({ ok: false, reason: "spent" });
  });

  test("sweep at the TTL: live one ms before, closed 4410 and dropped at it", () => {
    const { mailbox, advance } = core();
    mailbox.open({ socket: "s1", ip: IP, rv: RV });
    advance(WEB_MAILBOX_TTL_MS - 1);
    expect(mailbox.sweep()).toEqual([]);
    expect(mailbox.deposit({ ip: IP, rv: RV }).ok).toBe(true);
    advance(1);
    expect(mailbox.sweep()).toEqual([{ socket: "s1", code: WEB_MAILBOX_CLOSE_EXPIRED }]);
    expect(mailbox.snapshot().entries).toBe(0);
    expect(mailbox.deposit({ ip: IP, rv: RV })).toEqual({ ok: false, reason: "unknown" });
    // The receiver's own close after the sweep is a no-op.
    mailbox.receiverClosed("s1");
    expect(mailbox.snapshot()).toEqual({ entries: 0, live: 0, mailboxes: [] });
  });

  test("expired but not yet swept: a deposit is unknown and the next sweep still closes it", () => {
    const { mailbox, advance } = core();
    mailbox.open({ socket: "s1", ip: IP, rv: RV });
    advance(WEB_MAILBOX_TTL_MS);
    expect(mailbox.deposit({ ip: IP, rv: RV })).toEqual({ ok: false, reason: "unknown" });
    expect(mailbox.sweep()).toEqual([{ socket: "s1", code: WEB_MAILBOX_CLOSE_EXPIRED }]);
  });

  test("a spent tombstone is dropped at expiry; reopening the rv then is a new mailbox", () => {
    const { mailbox, advance } = core();
    mailbox.open({ socket: "s1", ip: IP, rv: RV });
    mailbox.deposit({ ip: IP, rv: RV });
    mailbox.receiverClosed("s1");
    advance(WEB_MAILBOX_TTL_MS);
    expect(mailbox.sweep()).toEqual([]);
    expect(mailbox.open({ socket: "s2", ip: IP, rv: RV })).toEqual({ ok: true });
    expect(mailbox.snapshot().mailboxes).toEqual([
      { live: true, deposits: 0, spent: false, expiresAt: 1_000_000 + 2 * WEB_MAILBOX_TTL_MS },
    ]);
  });

  test("open rate per IP per minute", () => {
    const { mailbox, advance } = core({ mailboxOpensPerMinutePerIp: 2 });
    mailbox.open({ socket: "s1", ip: IP, rv: RV });
    mailbox.open({ socket: "s2", ip: IP, rv: RV2 });
    expect(mailbox.open({ socket: "s3", ip: IP, rv: "C".repeat(22) })).toEqual({
      ok: false,
      reason: "rate",
    });
    expect(mailbox.open({ socket: "s4", ip: "198.51.100.1", rv: "C".repeat(22) }).ok).toBe(true);
    advance(60_000);
    expect(mailbox.open({ socket: "s5", ip: IP, rv: "D".repeat(22) }).ok).toBe(true);
  });

  test("deposit rate per IP per minute, charged before the lookup", () => {
    const { mailbox } = core({ mailboxDepositsPerMinutePerIp: 2 });
    mailbox.open({ socket: "s1", ip: IP, rv: RV });
    expect(mailbox.deposit({ ip: "p", rv: RV2 }).ok).toBe(false);
    expect(mailbox.deposit({ ip: "p", rv: RV }).ok).toBe(true);
    expect(mailbox.deposit({ ip: "p", rv: RV })).toEqual({ ok: false, reason: "rate" });
  });

  test("per-IP live cap: busy until one closes", () => {
    const { mailbox } = core({ mailboxesPerIp: 1 });
    mailbox.open({ socket: "s1", ip: IP, rv: RV });
    expect(mailbox.open({ socket: "s2", ip: IP, rv: RV2 })).toEqual({ ok: false, reason: "busy" });
    mailbox.receiverClosed("s1");
    expect(mailbox.open({ socket: "s3", ip: IP, rv: RV2 }).ok).toBe(true);
  });

  test("global cap counts tombstones", () => {
    const { mailbox } = core({ mailboxes: 1 });
    mailbox.open({ socket: "s1", ip: IP, rv: RV });
    mailbox.receiverClosed("s1");
    expect(mailbox.open({ socket: "s2", ip: "198.51.100.1", rv: RV2 })).toEqual({
      ok: false,
      reason: "busy",
    });
  });
});
