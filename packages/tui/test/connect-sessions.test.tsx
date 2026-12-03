import { describe, expect, test } from "bun:test";
import { render } from "ink-testing-library";
import { App, type SessionController, type SessionDirectory } from "../src/App.tsx";
import type { SessionsView } from "../src/sessions-panel.ts";
import type { SessionEvent } from "../src/state.ts";
import type { SessionActivity } from "../src/turn-feed.ts";
import { inertSession } from "./session-stub.ts";

// docs/feat/connect-sessions.md, TUI side: quit detaches on `connect`,
// `/sessions` switches through ONE swap path, `/close` ends and quits, `/clear`
// stays close + new (owner QN1), a session closed elsewhere hands the next
// prompt to a fresh one. Fake controllers and a fake directory.

const ESC = "\x1b";
const DOWN = "\x1b[B";
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rpcError = (code: number, message: string) => Object.assign(new Error(message), { code });
const METHOD_NOT_FOUND = -32601;

interface Fake {
  readonly ctrl: SessionController;
  readonly name: string;
  readonly log: string[];
  readonly raise: (a: SessionActivity) => void;
  /** Resolves the hanging send of "hang" (its signal is observed). */
  aborted: () => boolean;
}

/** A controller that logs what the App does to it; "hang" never ends by itself. */
function fake(
  name: string,
  journal: string[],
  o: { readonly detach?: () => Promise<void>; readonly staying?: number } = {},
): Fake {
  const log: string[] = [];
  let listener: ((a: SessionActivity) => void) | null = null;
  let abortedFlag = false;
  const note = (what: string) => {
    log.push(what);
    journal.push(`${name}.${what}`);
  };
  const ctrl: SessionController = {
    ...inertSession(),
    sessionId: name,
    async *send(prompt, signal) {
      note(`send:${prompt}`);
      if (prompt === "hang") {
        signal?.addEventListener("abort", () => {
          abortedFlag = true;
        });
        yield { type: "text", delta: "partial" } as SessionEvent;
        await new Promise(() => {});
      }
      yield { type: "text", delta: `${name} replies to ${prompt}` } as SessionEvent;
      yield { type: "turn_end", reason: "end_turn" } as SessionEvent;
    },
    close() {
      note("close");
    },
    clear() {
      note("clear");
      return Promise.resolve({ before: 2, after: 0 });
    },
    detach() {
      note("detach");
      return o.detach ? o.detach() : Promise.resolve();
    },
    watch(l) {
      note("watch");
      listener = l;
      return () => {
        if (listener === l) {
          listener = null;
          note("unwatch");
        }
      };
    },
    open() {
      note("open");
      return Promise.resolve();
    },
    stayingRows: () => o.staying ?? 0,
  };
  return { ctrl, name, log, raise: (a) => listener?.(a), aborted: () => abortedFlag };
}

function directory(
  view: SessionsView,
  journal: string[],
  next: Map<string, Fake>,
  every: SessionsView = view,
) {
  const dir: SessionDirectory = {
    list: () => Promise.resolve(view),
    all: () => {
      journal.push("dir.all");
      return Promise.resolve(every);
    },
    open: (id, reopen) => {
      journal.push(`dir.open:${id}:${reopen}`);
      const f = next.get(id);
      if (!f) throw new Error(`no fake for ${id}`);
      return f.ctrl;
    },
    remove: (id) => {
      journal.push(`dir.remove:${id}`);
      return Promise.resolve();
    },
  };
  return dir;
}

const entry = (id: string, o: Partial<SessionsView["sessions"][number]> = {}) => ({
  id,
  title: `title ${id}`,
  updatedAt: Date.now(),
  running: false,
  attached: 0,
  archived: false,
  ...o,
});

/** Mount with a sequence of controllers handed out by `createSession`. */
async function mount(fakes: Fake[], extra: Record<string, unknown> = {}) {
  const queue = [...fakes];
  const exits: string[] = [];
  const notices = { onNotice: () => () => exits.push("unmounted") };
  const app = render(
    <App
      createSession={() => {
        const f = queue.shift();
        if (!f) throw new Error("no more fakes");
        return f.ctrl;
      }}
      model="m"
      cwd="/tmp/work"
      notices={notices}
      {...extra}
    />,
  );
  await delay(30);
  return { app, exits };
}

async function type(stdin: { write(d: string): void }, text: string) {
  stdin.write(text);
  await delay(20);
  stdin.write("\r");
  await delay(40);
}

describe("connect: quit detaches", () => {
  test("(a) RED: /exit mid-own-turn with detachOnQuit exits at once and aborts nothing", async () => {
    // Mutation: drop `detachOnQuit` from the /exit call site → "Stopping the turn…" + an abort.
    const journal: string[] = [];
    const a = fake("A", journal);
    const { app, exits } = await mount([a], { detachOnQuit: true });
    await type(app.stdin, "hang");
    expect(app.lastFrame() ?? "").toContain("Working…");
    await type(app.stdin, "/quit");
    await delay(30);
    expect(exits).toEqual(["unmounted"]);
    expect(a.aborted()).toBe(false);
    expect(a.log).not.toContain("close");
    expect(a.log).not.toContain("detach");
    app.unmount();
  });

  test("without detachOnQuit (worker/pods) /exit mid-turn still stops first", async () => {
    const journal: string[] = [];
    const a = fake("A", journal);
    const { app, exits } = await mount([a]);
    await type(app.stdin, "hang");
    await type(app.stdin, "/quit");
    expect(exits).toEqual([]);
    expect(a.aborted()).toBe(true);
    app.unmount();
  });
});

describe("/sessions", () => {
  test("(d) RED: no directory → it says the runtime cannot list", async () => {
    const { app } = await mount([fake("A", [])]);
    await type(app.stdin, "/sessions");
    expect(app.lastFrame() ?? "").toContain(
      "tentacle\nm · /tmp/work\n/help for commands\n\n❯ /sessions\n\n○ Sessions isn't available in this session\n\n\n\n\n\n\n\n\n\n\n\n\n──────────────────────────────────────────────────────────────────────────────────────────────── m ─\n❯  Type a task or /command\n────────────────────────────────────────────────────────────────────────────────────────────────────\n/tmp/work · ctx –/128k                                               ⏵⏵ auto-accept off (shift+tab)",
    );
    app.unmount();
  });

  test("(b) RED: the rows; Enter on another row → detach THEN open, the new one watched and opened, its history on screen", async () => {
    // Mutation: open before detach → the order assertion fails.
    const journal: string[] = [];
    const a = fake("A", journal);
    const b = fake("B", journal);
    const view = {
      sessions: [entry("A", { attached: 1 }), entry("B", { running: false })],
      more: false,
    };
    const { app } = await mount([a], {
      detachOnQuit: true,
      sessions: directory(view, journal, new Map([["B", b]])),
    });
    await type(app.stdin, "first");
    await type(app.stdin, "/sessions");
    let frame = app.lastFrame() ?? "";
    expect(frame).toContain("title A");
    expect(frame).toContain("current");
    expect(frame).toContain("title B");
    journal.length = 0;
    app.stdin.write(DOWN);
    await delay(30);
    app.stdin.write("\r");
    await delay(60);
    expect(journal).toEqual(["A.unwatch", "A.detach", "dir.open:B:false", "B.watch", "B.open"]);
    b.raise({
      kind: "history",
      reason: null,
      messages: [
        { role: "user", content: "b question" },
        { role: "assistant", content: "b answer" },
      ],
    } as SessionActivity);
    await delay(60);
    frame = app.lastFrame() ?? "";
    expect(frame).toContain("b answer");
    expect(frame).not.toContain("A replies to first");
    // The next prompt goes to B.
    await type(app.stdin, "next");
    expect(b.log).toContain("send:next");
    expect(a.log).not.toContain("send:next");
    app.unmount();
  });

  test("(b2) a rejected detach (older daemon) → the notice; A unchanged and still watched; nothing opened", async () => {
    const journal: string[] = [];
    const a = fake("A", journal, {
      detach: () => Promise.reject(rpcError(METHOD_NOT_FOUND, "method not found")),
    });
    const b = fake("B", journal);
    const view = { sessions: [entry("A"), entry("B")], more: false };
    const { app } = await mount([a], {
      detachOnQuit: true,
      sessions: directory(view, journal, new Map([["B", b]])),
    });
    await type(app.stdin, "/sessions");
    app.stdin.write(DOWN);
    await delay(30);
    app.stdin.write("\r");
    await delay(60);
    expect(journal).not.toContain("dir.open:B:false");
    expect(app.lastFrame() ?? "").toContain(
      "tentacle\nm · /tmp/work\n/help for commands\n\n❯ /sessions\n\n○ Can't switch sessions on one connection\n  ⎿ /detach here, then tentacle attach B\n\n\n\n\n\n\n\n\n\n\n\n──────────────────────────────────────────────────────────────────────────────────────────────── m ─\n❯  Type a task or /command\n────────────────────────────────────────────────────────────────────────────────────────────────────\n/tmp/work · ctx –/128k                                               ⏵⏵ auto-accept off (shift+tab)",
    );
    expect(a.log.filter((x) => x === "watch")).toHaveLength(2); // re-watched
    await type(app.stdin, "still here");
    expect(a.log).toContain("send:still here");
    app.unmount();
  });

  test("(c) Enter while another device's turn streams → refused, no detach", async () => {
    const journal: string[] = [];
    const a = fake("A", journal);
    const view = { sessions: [entry("A"), entry("B")], more: false };
    const { app } = await mount([a], {
      detachOnQuit: true,
      sessions: directory(view, journal, new Map()),
    });
    let wake: () => void = () => {};
    const events: AsyncIterable<SessionEvent> = {
      async *[Symbol.asyncIterator]() {
        yield { type: "user_message", text: "theirs" } as SessionEvent;
        await new Promise<void>((r) => {
          wake = r;
        });
      },
    };
    a.raise({ kind: "turn", turnId: "F", events, cancel: () => {} } as SessionActivity);
    await delay(40);
    await type(app.stdin, "/sessions");
    app.stdin.write(DOWN);
    await delay(30);
    app.stdin.write("\r");
    await delay(40);
    expect(app.lastFrame() ?? "").toContain("Can't switch while a turn is running");
    expect(a.log).not.toContain("detach");
    wake();
    app.unmount();
  });

  test("x twice deletes a non-current row through the directory, then re-lists", async () => {
    const journal: string[] = [];
    const a = fake("A", journal);
    const view = { sessions: [entry("A"), entry("B")], more: false };
    const { app } = await mount([a], {
      detachOnQuit: true,
      sessions: directory(view, journal, new Map()),
    });
    await type(app.stdin, "/sessions");
    app.stdin.write(DOWN);
    await delay(30);
    app.stdin.write("x");
    await delay(30);
    expect(app.lastFrame() ?? "").toContain("press x again to delete title B");
    expect(journal).not.toContain("dir.remove:B");
    app.stdin.write("x");
    await delay(40);
    expect(journal).toContain("dir.remove:B");
    app.stdin.write(ESC);
    app.unmount();
  });

  test("QN2: switching with rows of mine still on the daemon says so", async () => {
    const journal: string[] = [];
    const a = fake("A", journal, { staying: 2 });
    const b = fake("B", journal);
    const view = { sessions: [entry("A"), entry("B")], more: false };
    const { app } = await mount([a], {
      detachOnQuit: true,
      sessions: directory(view, journal, new Map([["B", b]])),
    });
    await type(app.stdin, "/sessions");
    app.stdin.write(DOWN);
    await delay(30);
    app.stdin.write("\r");
    await delay(60);
    expect(app.lastFrame() ?? "").toContain(
      "○ 2 queued messages stay on the old session\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n──────────────────────────────────────────────────────────────────────────────────────────────── m ─\n❯  Type a task or /command\n────────────────────────────────────────────────────────────────────────────────────────────────────\n/tmp/work · ctx –/128k                                               ⏵⏵ auto-accept off (shift+tab)",
    );
    app.unmount();
  });
});

describe("closed elsewhere → a fresh session", () => {
  test("(e) RED: closed{deleted} while idle → the notice, and the next prompt goes to a NEW controller", async () => {
    // Mutation: notice only (no swap) → A gets the prompt.
    const journal: string[] = [];
    const a = fake("A", journal);
    const fresh = fake("N", journal);
    const { app } = await mount([a, fresh], { detachOnQuit: true });
    await type(app.stdin, "before");
    a.raise({ kind: "closed", reason: "deleted" });
    await delay(40);
    const frame = app.lastFrame() ?? "";
    expect(frame).toContain(
      "tentacle\nm · /tmp/work\n/help for commands\n\n❯ before\n\n● A replies to before\n\n○ Warning · Deleted on another device · your next message starts a new session\n\n\n\n\n\n\n\n\n\n\n──────────────────────────────────────────────────────────────────────────────────────────────── m ─\n❯  Type a task or /command\n────────────────────────────────────────────────────────────────────────────────────────────────────\n/tmp/work · ctx –/128k                                               ⏵⏵ auto-accept off (shift+tab)",
    );
    expect(frame).toContain("your next message starts a new session");
    expect(frame).toContain("A replies to before"); // the transcript stays as scrollback
    await type(app.stdin, "after");
    expect(fresh.log).toContain("send:after");
    expect(a.log).not.toContain("send:after");
    app.unmount();
  });
});

describe("/close and /clear", () => {
  test("D3 (f): /close answers one line — nothing closed, no exit", async () => {
    // docs/eval/session-verbs.md D3: `/close` is gone, `/quit` ends. Mutation:
    // register `/close` as a second name for quitting again → a.log has "close"
    // and the TUI unmounts.
    const journal: string[] = [];
    const a = fake("A", journal);
    const { app, exits } = await mount([a], { detachOnQuit: true });
    await type(app.stdin, "/close");
    await delay(30);
    expect(a.log).not.toContain("close");
    expect(exits).toEqual([]);
    expect(app.lastFrame() ?? "").toContain("/close is now /quit");
    app.unmount();
  });

  test("(g) QN1: /clear on connect RESETS in place — no close, no second session, never a detach", async () => {
    // docs/feat/remove-in-process.md: `/clear` is ONE path (`session/clear`) for
    // every session, `connect`'s included; the close + new-session branch existed
    // only for a session that had no `clear`. Mutation: restore that branch →
    // `A.close` and a fresh `send` on N.
    const journal: string[] = [];
    const a = fake("A", journal);
    const n = fake("N", journal);
    const mounted = await mount([a, n], { detachOnQuit: true });
    const { app } = mounted;
    await delay(40);
    await type(app.stdin, "/clear");
    expect(a.log).toContain("clear");
    expect(a.log).not.toContain("close");
    expect(a.log).not.toContain("detach");
    // The SAME session keeps serving: nothing swapped to the second fake.
    await type(app.stdin, "fresh");
    expect(a.log).toContain("send:fresh");
    expect(n.log).toEqual([]);
    app.unmount();
  });
});

// Review R1: while a switch's detach is in flight the view is latched — a new
// switch, `/close`, `/clear` and a prompt are refused until it settles.
describe("an in-flight switch is latched (Review R1)", () => {
  /** A whose first detach waits on `release()` (like RemoteSession, a second call returns at once). */
  function gatedA(journal: string[]) {
    let release = (): void => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let calls = 0;
    const a = fake("A", journal, {
      detach: () => {
        calls += 1;
        return calls === 1 ? gate : Promise.resolve();
      },
    });
    return { a, release };
  }
  async function startSwitch(extraFakes: Map<string, Fake>, journal: string[], a: Fake) {
    const view = { sessions: [entry("A"), entry("B"), entry("C")], more: false };
    const mounted = await mount([a, fake("N", journal)], {
      detachOnQuit: true,
      sessions: directory(view, journal, extraFakes),
    });
    await type(mounted.app.stdin, "/sessions");
    mounted.app.stdin.write(DOWN);
    await delay(30);
    mounted.app.stdin.write("\r"); // choose B: A's detach is in flight
    await delay(40);
    return mounted;
  }

  test("RED: a second switch while the first detach is in flight is refused; only B is opened and followed", async () => {
    // Mutation: drop the latch check in the switch decision → C is opened too (and B leaks).
    const journal: string[] = [];
    const { a, release } = gatedA(journal);
    const b = fake("B", journal);
    const c = fake("C", journal);
    const { app } = await startSwitch(
      new Map([
        ["B", b],
        ["C", c],
      ]),
      journal,
      a,
    );
    await type(app.stdin, "/sessions");
    app.stdin.write(DOWN);
    await delay(30);
    app.stdin.write(DOWN);
    await delay(30);
    app.stdin.write("\r"); // choose C mid-switch
    await delay(40);
    expect(app.lastFrame() ?? "").toContain("A session switch is in progress");
    app.stdin.write(ESC); // the refusal leaves the panel open (like the busy refusal)
    await delay(30);
    release();
    await delay(60);
    expect(journal.filter((x) => x.startsWith("dir.open"))).toEqual(["dir.open:B:false"]);
    expect(a.log.filter((x) => x === "detach")).toHaveLength(1);
    // B is the one followed: the next prompt goes to it; C was never touched.
    await type(app.stdin, "hello");
    expect(b.log).toContain("send:hello");
    expect(b.log).not.toContain("detach");
    expect(c.log).toEqual([]);
    app.unmount();
  });

  test("D3: /close is inert even mid-switch; /quit ends the session it leaves", async () => {
    // Mutation: put `/close` back in SWITCH_GUARDED (a command that no longer
    // acts) → the notice is replaced by the switch refusal.
    const journal: string[] = [];
    const { a, release } = gatedA(journal);
    const b = fake("B", journal);
    const { app, exits } = await startSwitch(new Map([["B", b]]), journal, a);
    await type(app.stdin, "/close");
    expect(app.lastFrame() ?? "").toContain("/close is now /quit");
    expect(a.log).not.toContain("close");
    expect(exits).toEqual([]);
    release();
    await delay(60);
    await type(app.stdin, "/quit");
    await delay(40);
    expect(exits).toEqual(["unmounted"]);
    app.unmount();
  });

  test("RED: /clear during the switch is refused; a prompt typed then comes back to the input, never sent to A", async () => {
    const journal: string[] = [];
    const { a, release } = gatedA(journal);
    const b = fake("B", journal);
    const { app } = await startSwitch(new Map([["B", b]]), journal, a);
    await type(app.stdin, "/clear");
    expect(app.lastFrame() ?? "").toContain("A session switch is in progress");
    expect(a.log).not.toContain("close");
    await type(app.stdin, "typed meanwhile");
    expect(a.log).not.toContain("send:typed meanwhile");
    expect(app.lastFrame() ?? "").toContain("typed meanwhile"); // back in the input
    release();
    await delay(60);
    expect(journal.filter((x) => x.startsWith("dir.open"))).toEqual(["dir.open:B:false"]);
    app.unmount();
  });

  test("a refused detach clears the latch (the next switch is not refused as in progress)", async () => {
    const journal: string[] = [];
    let first = true;
    const a = fake("A", journal, {
      detach: () => {
        if (first) {
          first = false;
          return Promise.reject(rpcError(METHOD_NOT_FOUND, "method not found"));
        }
        return Promise.resolve();
      },
    });
    const b = fake("B", journal);
    const { app } = await startSwitch(new Map([["B", b]]), journal, a);
    await delay(30);
    expect(app.lastFrame() ?? "").toContain(
      "tentacle\nm · /tmp/work\n/help for commands\n\n❯ /sessions\n\n○ Can't switch sessions on one connection\n  ⎿ /detach here, then tentacle attach B\n\n\n\n\n\n\n\n\n\n\n\n──────────────────────────────────────────────────────────────────────────────────────────────── m ─\n❯  Type a task or /command\n────────────────────────────────────────────────────────────────────────────────────────────────────\n/tmp/work · ctx –/128k                                               ⏵⏵ auto-accept off (shift+tab)",
    );
    await type(app.stdin, "/sessions");
    app.stdin.write(DOWN);
    await delay(30);
    app.stdin.write("\r");
    await delay(60);
    expect(app.lastFrame() ?? "").not.toContain("A session switch is in progress");
    expect(journal).toContain("dir.open:B:false");
    app.unmount();
  });

  test("RED (R2-1): /sessions is refused mid-switch; after it, the panel's current is the NEW session (x on it refused)", async () => {
    // Mutation: drop "/sessions" from the switch-guarded commands → the panel opens mid-switch.
    const journal: string[] = [];
    const { a, release } = gatedA(journal);
    const b = fake("B", journal);
    const { app } = await startSwitch(new Map([["B", b]]), journal, a);
    await type(app.stdin, "/sessions");
    expect(app.lastFrame() ?? "").toContain("A session switch is in progress");
    expect(app.lastFrame() ?? "").not.toContain("Sessions (3)");
    release();
    await delay(60);
    await type(app.stdin, "/sessions");
    app.stdin.write(DOWN); // the B row: the session being viewed
    await delay(30);
    app.stdin.write("x");
    await delay(30);
    app.stdin.write("x");
    await delay(40);
    expect(journal).not.toContain("dir.remove:B");
    expect(app.lastFrame() ?? "").toContain("This is the session you are in");
    app.unmount();
  });

  test("RED (R2-1): the open panel follows the live session — a swap (closed elsewhere) moves `current`", async () => {
    // Mutation: drop the panel sync in `swapSession` → A stays "current", its x is refused.
    const journal: string[] = [];
    const a = fake("A", journal);
    const view = { sessions: [entry("A"), entry("B")], more: false };
    const { app } = await mount([a, fake("N", journal)], {
      detachOnQuit: true,
      sessions: directory(view, journal, new Map()),
    });
    await type(app.stdin, "/sessions");
    a.raise({ kind: "closed", reason: "closed" });
    await delay(40);
    app.stdin.write("x"); // cursor on A, no longer the session being viewed
    await delay(30);
    expect(app.lastFrame() ?? "").toContain("press x again to delete title A");
    expect(app.lastFrame() ?? "").not.toContain("This is the session you are in");
    app.unmount();
  });

  test("R2-4: a directory whose open throws clears the latch (notice + fresh session)", async () => {
    // Mutation: drop the latch release in the throw branch → /clear stays refused.
    const journal: string[] = [];
    const a = fake("A", journal);
    const { app } = await startSwitch(new Map(), journal, a); // no fake for B: open throws
    await delay(40);
    expect(app.lastFrame() ?? "").toContain(
      "tentacle\nm · /tmp/work\n/help for commands\n\n❯ /sessions\n\n○ Warning · Couldn't open the session\n  ⎿ no fake for B\n\n\n\n\n\n\n\n\n\n\n\n──────────────────────────────────────────────────────────────────────────────────────────────── m ─\n❯  Type a task or /command\n────────────────────────────────────────────────────────────────────────────────────────────────────\n/tmp/work · ctx –/128k                                               ⏵⏵ auto-accept off (shift+tab)",
    );
    await type(app.stdin, "/clear");
    expect(app.lastFrame() ?? "").not.toContain("A session switch is in progress");
    // The latch is clear: `/clear` reaches the FRESH session (A was detached).
    expect(journal).toContain("N.clear");
    expect(a.log).not.toContain("clear");
    app.unmount();
  });

  test("a target that fails to open clears the latch too (a fresh session takes the view)", async () => {
    const journal: string[] = [];
    const a = fake("A", journal);
    const b = fake("B", journal);
    b.ctrl.open = () => Promise.reject(new Error("gone"));
    const { app } = await startSwitch(new Map([["B", b]]), journal, a);
    await delay(40);
    expect(app.lastFrame() ?? "").toContain(
      "○ Warning · Couldn't open the session\n  ⎿ gone\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n──────────────────────────────────────────────────────────────────────────────────────────────── m ─\n❯  Type a task or /command\n────────────────────────────────────────────────────────────────────────────────────────────────────\n/tmp/work · ctx –/128k                                               ⏵⏵ auto-accept off (shift+tab)",
    );
    await type(app.stdin, "/close");
    expect(app.lastFrame() ?? "").not.toContain("A session switch is in progress");
    app.unmount();
  });
});

// Review round 3 (R3-1): "current" has ONE source — the live session id, read
// when it is used — and a delete's refresh never re-opens a closed panel.
describe("/sessions current is always the live session (Review R3-1)", () => {
  function gate() {
    let release = (): void => {};
    const p = new Promise<void>((r) => {
      release = r;
    });
    return { p, release };
  }

  test("RED (B1): the session closed elsewhere while the list loads — the loaded panel's x x never deletes the live one", async () => {
    // Mutation: the loader captures `current` when it opens → N's delete goes through.
    const journal: string[] = [];
    const a = fake("A", journal);
    const n = fake("N", journal);
    const listGate = gate();
    const dir: SessionDirectory = {
      list: async () => {
        await listGate.p;
        return { sessions: [entry("A"), entry("N")], more: false };
      },
      all: () => Promise.resolve({ sessions: [entry("A"), entry("N")], more: false }),
      open: () => {
        throw new Error("unused");
      },
      remove: (id) => {
        journal.push(`dir.remove:${id}`);
        return Promise.resolve();
      },
    };
    const { app } = await mount([a, n], { detachOnQuit: true, sessions: dir });
    await type(app.stdin, "/sessions"); // the list is in flight
    a.raise({ kind: "closed", reason: "closed" }); // the view swaps to N
    await delay(40);
    listGate.release();
    await delay(40);
    app.stdin.write(DOWN); // the N row: the session being viewed
    await delay(30);
    app.stdin.write("x");
    await delay(30);
    app.stdin.write("x");
    await delay(40);
    expect(journal).not.toContain("dir.remove:N");
    expect(app.lastFrame() ?? "").toContain("This is the session you are in");
    app.unmount();
  });

  test("RED (B3): a delete's refresh never re-opens a panel the switch closed; x x cannot delete the live session", async () => {
    // Mutation: the refresh re-opens the panel unconditionally → the panel is back after the switch.
    const journal: string[] = [];
    const a = fake("A", journal);
    const b = fake("B", journal);
    const removeGate = gate();
    const dir: SessionDirectory = {
      list: () => Promise.resolve({ sessions: [entry("A"), entry("B"), entry("C")], more: false }),
      all: () => Promise.resolve({ sessions: [entry("A"), entry("B"), entry("C")], more: false }),
      open: (id) => {
        journal.push(`dir.open:${id}`);
        return b.ctrl;
      },
      remove: async (id) => {
        journal.push(`dir.remove:${id}`);
        if (id === "C") await removeGate.p;
      },
    };
    const { app } = await mount([a], { detachOnQuit: true, sessions: dir });
    await type(app.stdin, "/sessions");
    app.stdin.write(DOWN);
    await delay(20);
    app.stdin.write(DOWN); // C
    await delay(30);
    app.stdin.write("x");
    await delay(30);
    app.stdin.write("x"); // C's delete in flight
    await delay(30);
    app.stdin.write("\x1b[A"); // B
    await delay(30);
    app.stdin.write("\r"); // switch A → B: the panel closes
    await delay(60);
    removeGate.release();
    await delay(60);
    expect(app.lastFrame() ?? "").not.toContain("Sessions (");
    // Keys now go to the input, never to a panel: nothing else is deleted.
    app.stdin.write("x");
    await delay(20);
    app.stdin.write("x");
    await delay(40);
    expect(journal.filter((x) => x.startsWith("dir.remove"))).toEqual(["dir.remove:C"]);
    app.unmount();
  });

  test("R4-1: a delete's re-list that fails after the panel closed leaves no notice", async () => {
    // Mutation: drop the `applies()` guard on the re-list error → the notice lands in the feed.
    const journal: string[] = [];
    const a = fake("A", journal);
    const listGate = gate();
    let calls = 0;
    const dir: SessionDirectory = {
      list: async () => {
        calls += 1;
        if (calls > 1) {
          await listGate.p;
          throw new Error("link down");
        }
        return { sessions: [entry("A"), entry("B")], more: false };
      },
      all: () => Promise.resolve({ sessions: [entry("A"), entry("B")], more: false }),
      open: () => {
        throw new Error("unused");
      },
      remove: (id) => {
        journal.push(`dir.remove:${id}`);
        return Promise.resolve();
      },
    };
    const { app } = await mount([a], { detachOnQuit: true, sessions: dir });
    await type(app.stdin, "/sessions");
    app.stdin.write(DOWN); // B
    await delay(30);
    app.stdin.write("x");
    await delay(30);
    app.stdin.write("x"); // B deleted; its re-list hangs
    await delay(40);
    app.stdin.write(ESC); // the panel closes
    await delay(40);
    listGate.release();
    await delay(60);
    expect(journal).toContain("dir.remove:B");
    expect(app.lastFrame() ?? "").not.toContain("Couldn't list sessions");
    app.unmount();
  });

  test("a delete's refresh updates a panel that is still open (rows reloaded, delete disarmed)", async () => {
    const journal: string[] = [];
    const a = fake("A", journal);
    let rows = [entry("A"), entry("B"), entry("C")];
    const dir: SessionDirectory = {
      list: () => Promise.resolve({ sessions: rows, more: false }),
      // One page: `all` (what a `/sessions <ref>` matches over) is `list` here.
      all: () => Promise.resolve({ sessions: rows, more: false }),
      open: () => {
        throw new Error("unused");
      },
      remove: (id) => {
        journal.push(`dir.remove:${id}`);
        rows = rows.filter((r) => r.id !== id);
        return Promise.resolve();
      },
    };
    const { app } = await mount([a], { detachOnQuit: true, sessions: dir });
    await type(app.stdin, "/sessions");
    app.stdin.write(DOWN);
    await delay(20);
    app.stdin.write(DOWN); // C
    await delay(30);
    app.stdin.write("x");
    await delay(30);
    app.stdin.write("x");
    await delay(60);
    const frame = app.lastFrame() ?? "";
    expect(frame).toContain("Sessions (2)");
    expect(frame).not.toContain("title C");
    app.stdin.write(ESC);
    app.unmount();
  });
});

describe("short session ids (docs/feat/session-short-id.md)", () => {
  const A = "aaaa1111-0000-4000-8000-000000000001";
  const B = "bbbb2222-0000-4000-8000-000000000002";
  const C1 = "cccc3333-0000-4000-8000-000000000003";
  const C2 = "cccc3399-0000-4000-8000-000000000004";

  test("the /sessions column shows 6 characters, a colliding pair longer, and the id survives a long title", async () => {
    // Mutation: the old 8-character id → "bbbb2222" on screen; window-only shorts → "cccc33" twice.
    const journal: string[] = [];
    const a = fake(A, journal);
    const view = {
      sessions: [
        entry(A),
        entry(B, { title: `very long ${"title ".repeat(30)}end` }),
        entry(C1),
        entry(C2),
      ],
      more: false,
    };
    const { app } = await mount([a], {
      detachOnQuit: true,
      sessions: directory(view, journal, new Map()),
    });
    await type(app.stdin, "/sessions");
    const frame = app.lastFrame() ?? "";
    expect(frame).toContain("· bbbb22");
    expect(frame).not.toContain("bbbb2222");
    expect(frame).toContain("· aaaa11 ·");
    // The pair sharing 6 characters lengthens until each is unique (7 here).
    expect(frame).toContain("· cccc333");
    expect(frame).toContain("· cccc339");
    expect(frame).not.toContain("· cccc33 ");
    app.stdin.write(ESC);
    app.unmount();
  });

  test("/sessions <prefix> lists ALL pages, then detaches and opens the FULL id", async () => {
    // Mutation: match over `list()` (the first page) → B is not found, nothing switches.
    const journal: string[] = [];
    const a = fake(A, journal);
    const b = fake(B, journal);
    const firstPage = { sessions: [entry(A)], more: true };
    const every = { sessions: [entry(A), entry(B)], more: false };
    const { app } = await mount([a], {
      detachOnQuit: true,
      sessions: directory(firstPage, journal, new Map([[B, b]]), every),
    });
    journal.length = 0;
    await type(app.stdin, "/sessions BBBB");
    await delay(40);
    expect(journal).toEqual([
      "dir.all",
      `${A}.unwatch`,
      `${A}.detach`,
      `dir.open:${B}:false`,
      `${B}.watch`,
      `${B}.open`,
    ]);
    app.unmount();
  });

  test("/sessions <ambiguous|unknown|own> → a notice; nothing detached", async () => {
    const journal: string[] = [];
    const a = fake(A, journal);
    const view = { sessions: [entry(A), entry(C1, { cwd: "/w/one" }), entry(C2)], more: false };
    const { app } = await mount([a], {
      detachOnQuit: true,
      sessions: directory(view, journal, new Map()),
    });
    await type(app.stdin, "/sessions cccc");
    await delay(30);
    let frame = app.lastFrame() ?? "";
    expect(frame).toContain('session "cccc" is ambiguous');
    expect(frame).toContain("cccc333 · title cccc3333");
    expect(frame).toContain("cccc339 · title cccc3399");
    expect(frame).toContain("/w/one");
    await type(app.stdin, "/sessions ffff");
    await delay(30);
    frame = app.lastFrame() ?? "";
    expect(frame).toContain('No session matches "ffff"');
    await type(app.stdin, "/sessions aaaa");
    await delay(30);
    expect(app.lastFrame() ?? "").toContain("Already in that session");
    expect(a.log).not.toContain("detach");
    expect(journal.some((j) => j.startsWith("dir.open"))).toBe(false);
    app.unmount();
  });

  test("/sessions <prefix> while another device's turn streams → Enter's refusal, no detach", async () => {
    // Mutation: skip `sessionsChoose` and switch at once → A.detach is logged.
    const journal: string[] = [];
    const a = fake(A, journal);
    const b = fake(B, journal);
    const view = { sessions: [entry(A), entry(B)], more: false };
    const { app } = await mount([a], {
      detachOnQuit: true,
      sessions: directory(view, journal, new Map([[B, b]])),
    });
    let wake: () => void = () => {};
    const events: AsyncIterable<SessionEvent> = {
      async *[Symbol.asyncIterator]() {
        yield { type: "user_message", text: "theirs" } as SessionEvent;
        await new Promise<void>((r) => {
          wake = r;
        });
      },
    };
    a.raise({ kind: "turn", turnId: "F", events, cancel: () => {} } as SessionActivity);
    await delay(40);
    await type(app.stdin, "/sessions bbbb");
    await delay(30);
    expect(app.lastFrame() ?? "").toContain("Can't switch while a turn is running");
    expect(a.log).not.toContain("detach");
    wake();
    app.unmount();
  });
});
