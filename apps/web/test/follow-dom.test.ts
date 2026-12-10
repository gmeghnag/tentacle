/**
 * docs/fix/web-autoscroll.md Tests: the web transcript follows the bottom while
 * the person is there, stays put (and offers the jump) once they scrolled up.
 */
import { describe, expect, test } from "bun:test";
import { jumpPill, jumpPillText } from "../../mobile/src/follow.ts";
import { initialSeen, onJump, onLayout, onScroll } from "../src/follow-dom.ts";

const m = (offset: number, content: number, viewport: number) => ({ offset, content, viewport });
const known = { ...initialSeen, content: 1000, viewport: 500 };

/** A fake scroll element driven through the same pair Session uses. */
function fakeEl(viewport: number) {
  const el = { scrollTop: 0, scrollHeight: 0, clientHeight: viewport };
  let seen = initialSeen;
  const metrics = () => m(el.scrollTop, el.scrollHeight, el.clientHeight);
  return {
    el,
    follow: () => seen.follow,
    layout() {
      const r = onLayout(seen, metrics());
      seen = r.seen;
      if (r.scrollTo !== null) {
        el.scrollTop = r.scrollTo;
      }
    },
    scroll() {
      seen = onScroll(seen, metrics());
    },
    jump() {
      const r = onJump(seen, metrics());
      seen = r.seen;
      if (r.scrollTo !== null) {
        el.scrollTop = r.scrollTo;
      }
    },
  };
}

describe("follow-dom rule", () => {
  test("a: following + growth scrolls to content - viewport", () => {
    const r = onLayout(known, m(500, 1200, 500));
    expect(r.scrollTo).toBe(700);
    expect(r.seen.follow.following).toBe(true);
  });

  test("b: scrolled up → growth stays put, unseen, pill says New messages", () => {
    const s0 = onScroll(known, m(100, 1000, 500));
    expect(s0.follow.following).toBe(false);
    const r = onLayout(s0, m(100, 1200, 500));
    expect(r.scrollTo).toBeNull();
    expect(r.seen.follow.unseen).toBe(true);
    expect(jumpPill(r.seen.follow)).toBe(true);
    expect(jumpPillText(r.seen.follow)).toBe("New messages");
  });

  test("c: scrolling back within 48 px follows again, unseen cleared", () => {
    const up = onLayout(onScroll(known, m(0, 1000, 500)), m(0, 1200, 500)).seen;
    expect(up.follow.unseen).toBe(true);
    const back = onScroll(up, m(660, 1200, 500));
    expect(back.follow).toEqual({ following: true, unseen: false });
  });

  test("d: a same-size re-render neither scrolls nor marks unseen", () => {
    const r = onLayout(onScroll(known, m(0, 1000, 500)), m(0, 1000, 500));
    expect(r.scrollTo).toBeNull();
    expect(r.seen.follow.unseen).toBe(false);
    expect(onLayout(known, m(500, 1000, 500)).scrollTo).toBeNull();
  });

  test("e: viewport shrink re-pins a follower, leaves a reader", () => {
    expect(onLayout(known, m(500, 1000, 400)).scrollTo).toBe(600);
    const r = onLayout(onScroll(known, m(0, 1000, 500)), m(0, 1000, 400));
    expect(r.scrollTo).toBeNull();
    expect(r.seen.follow.unseen).toBe(false);
  });

  test("f: the first measurement from 0 lands at the end", () => {
    expect(onLayout(initialSeen, m(0, 2000, 500)).scrollTo).toBe(1500);
  });

  test("g: onJump follows again and scrolls to the end", () => {
    const r = onJump(onScroll(known, m(0, 1000, 500)), m(0, 1000, 500));
    expect(r.seen.follow).toEqual({ following: true, unseen: false });
    expect(r.scrollTo).toBe(500);
  });

  test("short content: scrolls to 0", () => {
    expect(onLayout(initialSeen, m(0, 300, 500)).scrollTo).toBe(0);
  });
});

describe("T2 streaming on a fake scroll element", () => {
  test("follows 20 deltas, then stays after the person scrolls up", () => {
    const f = fakeEl(500);
    f.el.scrollHeight = 800;
    f.layout();
    for (let i = 0; i < 20; i++) {
      f.el.scrollHeight += 40;
      f.layout();
      expect(f.el.scrollTop).toBe(f.el.scrollHeight - f.el.clientHeight);
    }
    f.el.scrollTop = 100;
    f.scroll();
    for (let i = 0; i < 20; i++) {
      f.el.scrollHeight += 40;
      f.layout();
      expect(f.el.scrollTop).toBe(100);
    }
    expect(jumpPill(f.follow())).toBe(true);
    f.jump();
    expect(f.el.scrollTop).toBe(f.el.scrollHeight - f.el.clientHeight);
    f.el.scrollHeight += 40;
    f.layout();
    expect(f.el.scrollTop).toBe(f.el.scrollHeight - f.el.clientHeight);
  });
});
