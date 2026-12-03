import { describe, expect, test } from "bun:test";
import {
  type BackgroundJob,
  DISMISSED,
  type JobController,
  PermissionBroker,
  type PermissionResponse,
} from "@tentacle/core";
import { render } from "ink-testing-library";
import { App, type AppProps, type SessionController } from "../src/App.tsx";
import { ARM_MS } from "../src/permission-reply.ts";
import { SEND_NOW_HINT } from "../src/send-now.ts";
import type { SessionEvent } from "../src/state.ts";
import type { SessionActivity } from "../src/turn-feed.ts";
import { queuedRow } from "./queued-row.ts";
import { inertSession } from "./session-stub.ts";

// The `Ctrl+X Ctrl+S` chord over a fake controller (docs/feat/send-now-c.md).
const CTRL_X = "\x18";
const CTRL_S = "\x13";
const ESC = "\x1b";
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rpcError = (code: number, message: string) => Object.assign(new Error(message), { code });
const METHOD_NOT_FOUND = -32601;
const NO_TURN_RUNNING = -32008;
const CANCELLED = -32010;

interface SendNowCall {
  readonly messages: readonly { readonly id: string; readonly text: string }[];
  readonly target: string;
  readonly signal?: AbortSignal;
}

/** Ends a held turn; `steers`: texts it injects first, `reset`: a resync before its end. */
type Release = (opts?: { steers?: readonly string[]; reset?: boolean }) => void;

/**
 * A remote-like session. A prompt starting with "go" holds its turn open until
 * released (the fake daemon's cancel, or the test) or aborted; any other
 * prompt answers at once. `sendNow` is the test's script.
 */
function fakeSession(script: {
  readonly sendNow?: (call: SendNowCall, release: Release) => Promise<AsyncIterable<SessionEvent>>;
  readonly enqueue?: () => Promise<void>;
  readonly compact?: () => Promise<{ before: number; after: number }>;
}) {
  const log = {
    sends: [] as string[],
    enqueues: [] as { text: string; id: string | undefined }[],
    sendNows: [] as SendNowCall[],
    aborted: [] as string[],
  };
  let release: Release = () => {};
  let listener: ((a: SessionActivity) => void) | null = null;
  const ctrl: SessionController = {
    ...inertSession(),
    watch(l) {
      listener = l;
      return () => {
        listener = null;
      };
    },
    async *send(prompt, signal) {
      log.sends.push(prompt);
      yield { type: "text", delta: `reply to ${prompt}` };
      let opts: { steers?: readonly string[]; reset?: boolean } = {};
      if (prompt.startsWith("go")) {
        await new Promise<void>((resolve) => {
          release = (o = {}) => {
            opts = o;
            resolve();
          };
          signal?.addEventListener("abort", () => {
            log.aborted.push(prompt);
            resolve();
          });
        });
      }
      for (const text of opts.steers ?? []) {
        yield { type: "steer", text };
      }
      if (opts.reset) {
        yield { type: "history_reset", messages: [{ role: "user", content: prompt }] };
      }
      yield { type: "turn_end", reason: signal?.aborted ? "cancelled" : "end_turn" };
    },
    enqueue(text, id) {
      log.enqueues.push({ text, id });
      return script.enqueue ? script.enqueue() : Promise.resolve();
    },
  };
  const { sendNow, compact } = script;
  if (compact) {
    ctrl.compact = compact;
  }
  if (sendNow) {
    ctrl.sendNow = (messages, target, signal) => {
      const call = { messages, target, ...(signal ? { signal } : {}) };
      log.sendNows.push(call);
      return sendNow(call, (o) => release(o));
    };
  }
  return {
    ctrl,
    log,
    release: (o?: { steers?: readonly string[]; reset?: boolean }) => release(o),
    /** Another device ended this session: the activity that swaps the view. */
    raiseClosed: () => listener?.({ kind: "closed", reason: "deleted" } as SessionActivity),
  };
}

/** The successor the fake daemon starts: its prompt, an answer, its end. */
async function* successor(prompt: string): AsyncGenerator<SessionEvent> {
  yield { type: "user_message", text: prompt };
  yield { type: "text", delta: "answered now" };
  yield { type: "turn_end", reason: "end_turn" };
}

/** An iterable whose first step rejects (a successor cancelled before it started). */
const rejecting = (error: Error): AsyncIterable<SessionEvent> => ({
  [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(error) }),
});

/** Start a held turn ("go"), queue `rows`, return the app. */
async function startWithRows(
  ctrl: SessionController,
  rows: readonly string[],
  extra: { readonly createSession?: () => SessionController } & Partial<AppProps> = {},
) {
  const { createSession } = extra;
  const app = render(
    <App createSession={createSession ?? (() => ctrl)} model="m" cwd="/tmp/work" {...extra} />,
  );
  await delay(30);
  app.stdin.write("go");
  await delay(20);
  app.stdin.write("\r");
  await delay(60);
  for (const row of rows) {
    app.stdin.write(row);
    await delay(20);
    app.stdin.write("\r");
    await delay(30);
  }
  return { ...app, frame: () => app.lastFrame() ?? "" };
}

async function chord(stdin: { write(data: string): void }) {
  stdin.write(CTRL_X);
  await delay(20);
  stdin.write(CTRL_S);
  await delay(60);
}

const count = (haystack: string, needle: string) => haystack.split(needle).length - 1;

describe("Ctrl+X Ctrl+S — send the queued messages now", () => {
  test("T-C2: sendNow names exactly my rows, with the ids enqueue got", async () => {
    const { ctrl, log } = fakeSession({
      sendNow: async (call, release) => {
        release();
        return successor(call.messages.map((m) => m.text).join("\n\n"));
      },
    });
    const { stdin, unmount } = await startWithRows(ctrl, ["alpha", "bravo"]);
    expect(log.enqueues.map((e) => e.text)).toEqual(["alpha", "bravo"]);
    await chord(stdin);
    expect(log.sendNows).toHaveLength(1);
    const ids = log.enqueues.map((e) => e.id);
    expect(ids.every((id) => typeof id === "string" && id.length > 0)).toBe(true);
    expect(log.sendNows[0]?.messages).toEqual([
      { id: ids[0] ?? "?", text: "alpha" },
      { id: ids[1] ?? "?", text: "bravo" },
    ]);
    expect(log.sendNows[0]?.target).toBe("turn");
    unmount();
  });

  test("T19h (clear-keeps-jobs M3): a `/clear` that stopped the turn is not dropped silently when a send-now takes over", async () => {
    // Mutation: drop the notice in the settle block's send-now branch → silent.
    const { ctrl, log } = fakeSession({
      sendNow: async (call, release) => {
        await delay(120); // the daemon is slow to accept: still pending at the `/clear`
        release(); // ... then it cancels the old turn and starts the successor
        return successor(call.messages.map((m) => m.text).join("\n\n"));
      },
    });
    let clears = 0;
    ctrl.clear = () => {
      clears += 1;
      return Promise.resolve({ before: 2, after: 1 });
    };
    const { stdin, lastFrame, unmount } = await startWithRows(ctrl, ["alpha"]);
    await chord(stdin);
    expect(log.sendNows).toHaveLength(1);
    stdin.write("/clear");
    await delay(20);
    stdin.write("\r");
    await delay(400);
    expect(clears).toBe(0);
    expect(lastFrame() ?? "").toContain("/clear not run");
    unmount();
  });

  test("T-C3: with no queued row the chord does nothing (D2)", async () => {
    const { ctrl, log } = fakeSession({
      sendNow: async () => {
        throw new Error("must not be called");
      },
    });
    const { stdin, lastFrame, unmount } = await startWithRows(ctrl, []);
    await chord(stdin);
    expect(log.sendNows).toHaveLength(0);
    expect(log.aborted).toEqual([]);
    expect(lastFrame() ?? "").not.toContain("send-now");
    expect(lastFrame() ?? "").toContain("Working…"); // the turn still runs
    unmount();
  });

  // Follow-up 2 (review finding 4): the chord no longer dismisses the dialog
  // itself. An accepted send-now aborts the turn daemon-side, which withdraws
  // the ask (its signal aborts → DISMISSED, nothing sent); a refused one leaves
  // the turn running and the dialog answerable — never an orphaned ask.
  const ask = (permissions: PermissionBroker, signal?: AbortSignal) => {
    const answered: { response?: PermissionResponse } = {};
    void permissions
      .request(
        { tool: "shell", level: "ask", title: "Run a shell command", detail: "ls", input: {} },
        signal ? { signal } : undefined,
      )
      .then((r) => {
        answered.response = r;
      });
    return answered;
  };

  test("T-C4: with the permission dialog up, the chord sends; the daemon's withdrawal closes the dialog (no deny)", async () => {
    const permissions = new PermissionBroker();
    const withdraw = new AbortController(); // the daemon settling the ask `cancelled`
    const { ctrl, log } = fakeSession({
      sendNow: async (call, release) => {
        withdraw.abort();
        release();
        return successor(call.messages.map((m) => m.text).join("\n\n"));
      },
    });
    const { stdin, lastFrame, unmount } = await startWithRows(ctrl, ["alpha"], { permissions });
    const answered = ask(permissions, withdraw.signal);
    await delay(40);
    expect(lastFrame() ?? "").toContain("Run a shell command");
    await chord(stdin);
    expect(log.sendNows).toHaveLength(1);
    expect(answered.response).toBe(DISMISSED);
    expect(lastFrame() ?? "").not.toContain("Run a shell command");
    unmount();
  });

  test("T-C4d (review R2-3): MethodNotFound with the dialog up → the fallback stops the turn and dismisses the dialog (no deny)", async () => {
    const permissions = new PermissionBroker();
    const { ctrl, log } = fakeSession({
      sendNow: async () => {
        throw rpcError(METHOD_NOT_FOUND, "method not found");
      },
    });
    const { stdin, lastFrame, unmount } = await startWithRows(ctrl, ["alpha"], { permissions });
    const answered = ask(permissions); // an older daemon may never withdraw it
    await delay(40);
    await chord(stdin);
    await delay(40);
    expect(log.aborted).toEqual(["go"]);
    expect(answered.response).toBe(DISMISSED);
    expect(lastFrame() ?? "").not.toContain("Run a shell command");
    unmount();
  });

  test("T-C4c: the send-now is refused with the dialog up → the dialog stays answerable (no orphaned ask)", async () => {
    const permissions = new PermissionBroker();
    const { ctrl, log } = fakeSession({
      sendNow: async () => {
        throw rpcError(-32003, "this session was closed");
      },
    });
    const { stdin, lastFrame, unmount } = await startWithRows(ctrl, ["alpha"], { permissions });
    const answered = ask(permissions);
    await delay(40);
    await chord(stdin);
    expect(log.sendNows).toHaveLength(1);
    expect(answered.response).toBeUndefined();
    expect(lastFrame() ?? "").toContain("Run a shell command");
    // Past the arming window (docs/fix/quit-enter-ask.md): `y` is an approval.
    await delay(ARM_MS + 100);
    stdin.write("y");
    await delay(30);
    expect(answered.response).toEqual({ allowed: true, scope: "once" });
    unmount();
  });

  test("T-C4b: dialog up and no queued row → the dialog stays", async () => {
    const permissions = new PermissionBroker();
    const { ctrl, log } = fakeSession({ sendNow: async () => successor("x") });
    const { stdin, lastFrame, unmount } = await startWithRows(ctrl, [], { permissions });
    let answered = false;
    const ask = { tool: "shell", level: "ask", title: "Run a shell command", input: {} } as const;
    void permissions.request(ask).then(() => {
      answered = true;
    });
    await delay(40);
    await chord(stdin);
    expect(answered).toBe(false);
    expect(log.sendNows).toHaveLength(0);
    expect(lastFrame() ?? "").toContain("Run a shell command");
    unmount();
  });

  // docs/feat/permission-reply.md fix round 1 F3: the chord with the reply
  // field open. The chord is read before the dialog: its keys never reach the
  // field; a draft goes back to the input exactly once when the ask closes.
  const askReply = (permissions: PermissionBroker, signal?: AbortSignal) => {
    const answered: { response?: PermissionResponse } = {};
    void permissions
      .request(
        {
          tool: "shell",
          level: "ask",
          title: "Run a shell command",
          detail: "ls",
          input: {},
          reply: { maxChars: 2000 },
        },
        signal ? { signal } : undefined,
      )
      .then((r) => {
        answered.response = r;
      });
    return answered;
  };
  const typeReply = async (stdin: { write(data: string): void }, text: string) => {
    stdin.write("t");
    await delay(20);
    stdin.write(text);
    await delay(30);
  };

  test("R-C1: reply field open, nothing queued → the chord changes nothing: the field and its draft stay", async () => {
    const permissions = new PermissionBroker();
    const { ctrl, log } = fakeSession({ sendNow: async () => successor("x") });
    const { stdin, lastFrame, unmount } = await startWithRows(ctrl, [], { permissions });
    const answered = askReply(permissions);
    await delay(40);
    await typeReply(stdin, "zebra words");
    await chord(stdin);
    expect(answered.response).toBeUndefined();
    expect(log.sendNows).toHaveLength(0);
    const frame = lastFrame() ?? "";
    expect(frame).toContain("Tell the agent why");
    expect(frame).toContain("zebra words");
    expect(frame).not.toContain("zebra words\x18");
    stdin.write("\r");
    await delay(30);
    expect(answered.response).toMatchObject({ allowed: false, message: "zebra words" });
    unmount();
  });

  test("R-C2: reply field open, accepted send-now → the withdrawal puts the draft back in the input exactly once", async () => {
    const permissions = new PermissionBroker();
    const withdraw = new AbortController();
    const { ctrl, log } = fakeSession({
      sendNow: async (call, release) => {
        withdraw.abort();
        release();
        return successor(call.messages.map((m) => m.text).join("\n\n"));
      },
    });
    const { stdin, lastFrame, unmount } = await startWithRows(ctrl, ["alpha"], { permissions });
    const answered = askReply(permissions, withdraw.signal);
    await delay(40);
    await typeReply(stdin, "zebra words");
    await chord(stdin);
    await delay(40);
    expect(log.sendNows).toHaveLength(1);
    expect(answered.response).toBe(DISMISSED);
    const frame = lastFrame() ?? "";
    expect(frame).not.toContain("Tell the agent why");
    expect(count(frame, "zebra words")).toBe(1);
    expect(frame).toContain("your reply was not sent (the request was withdrawn)");
    unmount();
  });

  test("R-C3: reply field open, the fallback (MethodNotFound) dismisses the ask → the draft back exactly once", async () => {
    const permissions = new PermissionBroker();
    const { ctrl, log } = fakeSession({
      sendNow: async () => {
        throw rpcError(METHOD_NOT_FOUND, "method not found");
      },
    });
    const { stdin, lastFrame, unmount } = await startWithRows(ctrl, ["alpha"], { permissions });
    const answered = askReply(permissions);
    await delay(40);
    await typeReply(stdin, "zebra words");
    await chord(stdin);
    await delay(40);
    expect(log.aborted).toEqual(["go"]);
    expect(answered.response).toBe(DISMISSED);
    const frame = lastFrame() ?? "";
    expect(count(frame, "zebra words")).toBe(1);
    expect(frame).toContain("your reply was not sent (the request was withdrawn)");
    unmount();
  });

  test("T-C5: MethodNotFound → one notice, abort, then send the joined texts; later chords skip the request", async () => {
    const { ctrl, log } = fakeSession({
      sendNow: async () => {
        throw rpcError(METHOD_NOT_FOUND, "method not found");
      },
    });
    const saved: string[] = [];
    const saveFile = async (_path: string, content: string) => {
      saved.push(content);
    };
    const { stdin, frames, lastFrame, unmount } = await startWithRows(ctrl, ["alpha", "bravo"], {
      saveFile,
    });
    await chord(stdin);
    await delay(60);
    expect(log.aborted).toEqual(["go"]);
    expect(log.sends).toEqual(["go", "alpha\n\nbravo"]);
    expect(lastFrame() ?? "").toContain("this daemon can't send-now atomically");
    // A later turn: straight to the fallback, no request, no second notice.
    stdin.write("go2");
    await delay(20);
    stdin.write("\r");
    await delay(60);
    stdin.write("charlie");
    await delay(20);
    stdin.write("\r");
    await delay(30);
    await chord(stdin);
    await delay(60);
    expect(log.sendNows).toHaveLength(1);
    expect(log.aborted).toEqual(["go", "go2"]);
    expect(log.sends).toEqual(["go", "alpha\n\nbravo", "go2", "charlie"]);
    expect(frames.join("\n")).toContain("reply to charlie");
    // The whole transcript (the first notice may have scrolled off screen).
    stdin.write("/save");
    await delay(20);
    stdin.write("\r");
    await delay(40);
    expect(saved).toHaveLength(1);
    expect(count(saved[0] ?? "", "can't send-now atomically")).toBe(1);
    unmount();
  });

  test("T-C5b: a daemon that answers MethodNotFound takes the fallback", async () => {
    // The only fallback left (docs/feat/remove-in-process.md: a controller with no
    // `sendNow` is impossible — the member is required). Mutation: drop the
    // `latchedUnsupported` arm of `planSendNow` → no abort, no notice.
    const { ctrl, log } = fakeSession({
      sendNow: async () => {
        throw rpcError(METHOD_NOT_FOUND, "method not found");
      },
    });
    const { stdin, lastFrame, unmount } = await startWithRows(ctrl, ["alpha"]);
    await chord(stdin);
    await delay(60);
    expect(log.aborted).toEqual(["go"]);
    expect(log.sends).toEqual(["go", "alpha"]);
    expect(lastFrame() ?? "").toContain("this daemon can't send-now atomically");
    unmount();
  });

  test("T-C5c: the fallback notice is once per SESSION — the session after a swap says it again", async () => {
    // The swap that resets this latch is a REAL one (`useSessionLink.ts:530-531`):
    // since docs/feat/remove-in-process.md a `/clear` resets in place and swaps
    // nothing, so the activity that moves the view is a session closed elsewhere.
    // Mutation: drop `fallbackNoticedRef.current = false` in `swapSession` → the
    // second session stays silent (`count` becomes 0).
    const first = fakeSession({
      sendNow: async () => {
        throw rpcError(METHOD_NOT_FOUND, "method not found");
      },
    });
    const second = fakeSession({
      sendNow: async () => {
        throw rpcError(METHOD_NOT_FOUND, "method not found");
      },
    });
    const order = [second.ctrl, first.ctrl];
    const { stdin, frame, unmount } = await startWithRows(first.ctrl, ["alpha"], {
      createSession: () => order.pop() ?? second.ctrl,
    });
    await chord(stdin);
    await delay(60);
    expect(first.log.sends).toEqual(["go", "alpha"]);
    const beforeSwap = count(frame(), "can't send-now atomically");
    expect(beforeSwap).toBe(1);
    // Another device ended the session: the view swaps to a fresh one (the
    // transcript is kept as scrollback, so the old notice stays on screen).
    first.raiseClosed();
    await delay(120);
    for (const keys of ["go2", "charlie"]) {
      stdin.write(keys);
      await delay(20);
      stdin.write("\r");
      await delay(60);
    }
    await chord(stdin);
    await delay(60);
    expect(second.log.sends).toEqual(["go2", "charlie"]);
    // The NEW session said it too — proof the latch reset with the swap.
    // Mutation: drop `fallbackNoticedRef.current = false` → this stays at 1.
    expect(count(frame(), "can't send-now atomically")).toBe(beforeSwap + 1);
    unmount();
  });

  test("T-C5d: the MethodNotFound latch is per session — the session after a swap asks the daemon again", async () => {
    // Mutation: drop `sendNowUnsupportedRef.current = false` in `swapSession` →
    // the second session never asks (sendNows stays 1).
    const fail = () => {
      throw rpcError(METHOD_NOT_FOUND, "method not found");
    };
    const first = fakeSession({ sendNow: async () => fail() });
    const second = fakeSession({ sendNow: async () => fail() });
    const order = [second.ctrl, first.ctrl];
    const { stdin, unmount } = await startWithRows(first.ctrl, ["alpha"], {
      createSession: () => order.pop() ?? second.ctrl,
    });
    await chord(stdin);
    await delay(60);
    expect(first.log.sendNows).toHaveLength(1);
    first.raiseClosed();
    await delay(120);
    for (const keys of ["go2", "charlie"]) {
      stdin.write(keys);
      await delay(20);
      stdin.write("\r");
      await delay(60);
    }
    await chord(stdin);
    await delay(60);
    expect(second.log.sendNows).toHaveLength(1);
    expect(second.log.sends).toEqual(["go2", "charlie"]);
    unmount();
  });

  test("T-C6: the successor is cancelled before it started → the texts are back in the input", async () => {
    const { ctrl, log } = fakeSession({
      sendNow: async (_call, release) => {
        release();
        return rejecting(rpcError(CANCELLED, "send-now cancelled before it started"));
      },
    });
    const { stdin, lastFrame, unmount } = await startWithRows(ctrl, ["alpha", "bravo"]);
    await chord(stdin);
    await delay(40);
    expect(lastFrame() ?? "").not.toMatch(queuedRow("alpha"));
    // The input holds exactly "alpha\n\nbravo": Enter sends it as one prompt.
    stdin.write("\r");
    await delay(60);
    expect(log.sends).toEqual(["go", "alpha\n\nbravo"]);
    unmount();
  });

  test("T-C6b: Esc while the request is in flight cancels through the new turn's signal", async () => {
    let call: SendNowCall | null = null;
    const { ctrl, log } = fakeSession({
      sendNow: (c) => {
        call = c;
        return new Promise(() => {}); // the ack never comes
      },
    });
    const { stdin, unmount } = await startWithRows(ctrl, ["alpha"]);
    await chord(stdin);
    stdin.write(ESC);
    await delay(60);
    expect((call as SendNowCall | null)?.signal?.aborted).toBe(true);
    // The old turn's own signal was not used: the daemon already cancelled it.
    expect(log.aborted).toEqual([]);
    unmount();
  });

  test("T-C7: the successor streams → one user bubble with the daemon's prompt, rows gone", async () => {
    const { ctrl, unmount, stdin, lastFrame } = await (async () => {
      const s = fakeSession({
        sendNow: async (call, release) => {
          release();
          return successor(call.messages.map((m) => m.text).join("\n\n"));
        },
      });
      const app = await startWithRows(s.ctrl, ["alpha", "bravo"]);
      return { ctrl: s.ctrl, ...app };
    })();
    void ctrl;
    await chord(stdin);
    await delay(60);
    const frame = lastFrame() ?? "";
    expect(frame).toContain("answered now");
    expect(frame).not.toMatch(queuedRow("alpha"));
    expect(count(frame, "alpha")).toBe(1);
    expect(count(frame, "bravo")).toBe(1);
    unmount();
  });

  test("T-C7b: rows stay up until the new turn starts; then only the ones typed after the chord", async () => {
    let ack: () => void = () => {};
    const { ctrl, log } = fakeSession({
      sendNow: (call, release) => {
        release(); // the daemon cancels the old turn at once; its ack is slow
        return new Promise((resolve) => {
          ack = () =>
            resolve(
              (async function* (): AsyncGenerator<SessionEvent> {
                yield { type: "user_message", text: call.messages.map((m) => m.text).join("\n\n") };
                await delay(5000); // the new turn keeps running
              })(),
            );
        });
      },
    });
    const { stdin, lastFrame, unmount } = await startWithRows(ctrl, ["alpha"]);
    await chord(stdin);
    // The old turn is over, the ack is not here: still shown running, the row up.
    expect(lastFrame() ?? "").toContain("Working…");
    expect(lastFrame() ?? "").toMatch(queuedRow("alpha"));
    stdin.write("charlie");
    await delay(20);
    stdin.write("\r");
    await delay(30);
    expect(log.enqueues.map((e) => e.text)).toEqual(["alpha", "charlie"]);
    ack();
    await delay(60);
    const frame = lastFrame() ?? "";
    expect(frame).not.toMatch(queuedRow("alpha"));
    expect(frame).toMatch(queuedRow("charlie"));
    expect(log.sends).toEqual(["go"]);
    unmount();
  });

  test("T-C11: an enqueue refused after the chord took its row says nothing (the text went with the send-now)", async () => {
    const { ctrl } = fakeSession({
      enqueue: () =>
        new Promise((_resolve, reject) => {
          setTimeout(() => reject(rpcError(NO_TURN_RUNNING, "no turn is running")), 120);
        }),
      sendNow: async (call, release) => {
        release();
        return (async function* (): AsyncGenerator<SessionEvent> {
          yield { type: "user_message", text: call.messages.map((m) => m.text).join("\n\n") };
          await delay(5000);
        })();
      },
    });
    const { stdin, lastFrame, unmount } = await startWithRows(ctrl, ["alpha"]);
    await chord(stdin); // before the refusal (120 ms after the enqueue)
    await delay(120);
    expect(lastFrame() ?? "").toContain("alpha"); // the new turn's bubble
    expect(lastFrame() ?? "").not.toContain("not queued");
    unmount();
  });

  // Follow-up 1: `NoTurnRunning` is the DAEMON's fact (the client no longer
  // refuses locally): every text was delivered and nothing awaits an answer.
  // The TUI sends nothing and restores nothing — it only says so.
  test("T-C8: the daemon's NoTurnRunning → nothing re-sent, nothing restored; rows go with the old turn", async () => {
    const { ctrl, log, release } = fakeSession({
      sendNow: async () => {
        throw rpcError(NO_TURN_RUNNING, "no turn is running");
      },
    });
    const { stdin, lastFrame, unmount } = await startWithRows(ctrl, ["alpha", "bravo"]);
    await chord(stdin);
    expect(lastFrame() ?? "").toContain("nothing to send");
    release({ steers: ["alpha"] });
    await delay(80);
    expect(log.sends).toEqual(["go"]);
    expect(lastFrame() ?? "").not.toMatch(queuedRow("bravo"));
    stdin.write("\r"); // the input is empty: nothing was restored into it
    await delay(60);
    expect(log.sends).toEqual(["go"]);
    unmount();
  });

  test("T-C9: NoTurnRunning after the old turn already ended on screen → idle, rows gone, nothing sent", async () => {
    const { ctrl, log } = fakeSession({
      sendNow: async (_call, release) => {
        release();
        await delay(60); // the old turn's end is shown before the answer
        throw rpcError(NO_TURN_RUNNING, "no turn is running");
      },
    });
    const { stdin, lastFrame, unmount } = await startWithRows(ctrl, ["alpha"]);
    await chord(stdin);
    await delay(60);
    const frame = lastFrame() ?? "";
    expect(frame).not.toContain("Working…");
    expect(frame).not.toMatch(queuedRow("alpha"));
    expect(frame).toContain("nothing to send");
    stdin.write("\r");
    await delay(60);
    expect(log.sends).toEqual(["go"]);
    unmount();
  });

  /**
   * Rows alpha, bravo; chord; "charlie" typed while the request is out; then
   * the refusal `refuse(call)` builds (the old turn keeps running).
   */
  async function refusedWhileRunning(refuse: (call: SendNowCall) => Error) {
    let reject: (call: SendNowCall) => void = () => {};
    const s = fakeSession({
      sendNow: (call) =>
        new Promise((_resolve, rej) => {
          reject = (c) => rej(refuse(c));
        }),
    });
    const app = await startWithRows(s.ctrl, ["alpha", "bravo"]);
    await chord(app.stdin);
    app.stdin.write("charlie");
    await delay(20);
    app.stdin.write("\r");
    await delay(30);
    const call = s.log.sendNows[0];
    if (!call) throw new Error("no send-now");
    reject(call);
    await delay(40);
    return { ...s, ...app };
  }

  // Follow-up 2 (review finding 1): a refusal reports which texts the daemon
  // holds (`error.data.held`); only the others come back to the input.
  test("T-C10: TurnInProgress with `held` → only the unheld text is restored; held and later rows stay queued", async () => {
    const t = await refusedWhileRunning((call) =>
      Object.assign(rpcError(-32004, "a send-now is already waiting"), {
        data: { held: [call.messages[0]?.id] },
      }),
    );
    const frame = t.lastFrame() ?? "";
    expect(frame).toContain(
      "tentacle\nm · /tmp/work\n/help for commands\n\n❯ go\n\n● reply to go\n\n○ Warning · Couldn't send now\n  ⎿ a send-now is already waiting · your queued messages are back in the input\n\n\n\n\n❯ alpha\n❯ charlie\n  ctrl+x ctrl+s to send now\n\n⠼ Working… 0s · esc/ctrl+c to stop\n──────────────────────────────────────────────────────────────────────────────────────────────── m ─\n❯ bravo\n────────────────────────────────────────────────────────────────────────────────────────────────────\n/tmp/work · ctx –/128k                                               ⏵⏵ auto-accept off (shift+tab)",
    );
    expect(frame).toMatch(queuedRow("alpha")); // held by the daemon: still queued
    expect(frame).not.toMatch(queuedRow("bravo")); // not held: back in the input
    expect(frame).toMatch(queuedRow("charlie")); // typed after the chord: still the turn's
    expect(t.log.aborted).toEqual([]);
    t.release();
    await delay(60);
    t.stdin.write("\r");
    await delay(60);
    expect(t.log.sends).toEqual(["go", "bravo"]);
    t.unmount();
  });

  test("T-C10b: no `held` (an older daemon) → every sent text is restored (the documented fallback)", async () => {
    const t = await refusedWhileRunning(() => rpcError(-32004, "a send-now is already waiting"));
    expect(t.lastFrame() ?? "").toMatch(queuedRow("charlie"));
    t.release();
    await delay(60);
    t.stdin.write("\r");
    await delay(60);
    expect(t.log.sends).toEqual(["go", "alpha\n\nbravo"]);
    t.unmount();
  });
});

/** A compaction the test settles: `resolve` / `reject` it; `started` counts the calls. */
function heldCompaction() {
  const state = { started: 0 };
  let resolveIt: (r: { before: number; after: number }) => void = () => {};
  let rejectIt: (e: unknown) => void = () => {};
  const compact = () =>
    new Promise<{ before: number; after: number }>((resolve, reject) => {
      state.started += 1;
      resolveIt = resolve;
      rejectIt = reject;
    });
  return {
    compact,
    state,
    resolve: (r = { before: 9, after: 2 }) => resolveIt(r),
    reject: (e: unknown) => rejectIt(e),
  };
}

/** Open the app, answer one prompt (the session exists), start `/compact`, queue `rows`. */
async function compactingWithRows(ctrl: SessionController, rows: readonly string[]) {
  const app = render(<App createSession={() => ctrl} model="m" cwd="/tmp/work" />);
  await delay(30);
  app.stdin.write("first");
  await delay(20);
  app.stdin.write("\r");
  await delay(60);
  app.stdin.write("/compact");
  await delay(20);
  app.stdin.write("\r");
  await delay(40);
  for (const row of rows) {
    app.stdin.write(row);
    await delay(20);
    app.stdin.write("\r");
    await delay(30);
  }
  return app;
}

describe("D3c — queue while /compact runs (docs/feat/send-now-d.md)", () => {
  test("T-D1: Enter during a compaction queues a row (with the send-now hint) instead of sending", async () => {
    const c = heldCompaction();
    const { ctrl, log } = fakeSession({ compact: c.compact });
    const { lastFrame, unmount } = await compactingWithRows(ctrl, ["hi"]);
    expect(c.state.started).toBe(1);
    expect(log.sends).toEqual(["first"]);
    expect(log.enqueues).toEqual([]); // no turn runs: nothing to enqueue to
    const frame = lastFrame() ?? "";
    expect(frame).toMatch(queuedRow("hi"));
    expect(frame).toContain(SEND_NOW_HINT);
    unmount();
  });

  test("T-D2: the compaction succeeds → the rows go out as ONE joined prompt, after its separator", async () => {
    const c = heldCompaction();
    const { ctrl, log } = fakeSession({ compact: c.compact });
    const { lastFrame, unmount } = await compactingWithRows(ctrl, ["A", "B"]);
    c.resolve();
    await delay(80);
    expect(log.sends).toEqual(["first", "A\n\nB"]);
    const frame = lastFrame() ?? "";
    expect(frame).not.toMatch(queuedRow("A"));
    // S3: the success's place marker is the separator rule (no transcript line);
    // an older result has no sizes, so it reads `compacted` alone.
    const separator = frame.indexOf("── compacted");
    expect(separator).toBeGreaterThan(-1);
    expect(frame).not.toContain("Context compacted");
    expect(frame.indexOf("reply to A")).toBeGreaterThan(separator);
    unmount();
  });

  test("T-D3: the compaction fails → the same one joined prompt, on the old history", async () => {
    const c = heldCompaction();
    const { ctrl, log } = fakeSession({ compact: c.compact });
    const { lastFrame, unmount } = await compactingWithRows(ctrl, ["A", "B"]);
    c.reject(new Error("model down"));
    await delay(80);
    expect(log.sends).toEqual(["first", "A\n\nB"]);
    expect(lastFrame() ?? "").toContain(
      "/help for commands\n\n❯ first\n\n● reply to first\n\n❯ /compact\n\n○ Warning · Couldn't compact\n  ⎿ model down\n\n❯ A\n\n  B\n\n● reply to A\n\n  B\n\n──────────────────────────────────────────────────────────────────────────────────────────────── m ─\n❯  Type a task or /command\n────────────────────────────────────────────────────────────────────────────────────────────────────\n/tmp/work · ctx –/128k                                               ⏵⏵ auto-accept off (shift+tab)",
    );
    unmount();
  });

  test("T-D3b: no row when it settles → nothing is sent", async () => {
    const c = heldCompaction();
    const { ctrl, log } = fakeSession({ compact: c.compact });
    const { unmount } = await compactingWithRows(ctrl, []);
    c.resolve();
    await delay(80);
    expect(log.sends).toEqual(["first"]);
    unmount();
  });

  test("T-D4: the chord during a compaction → sendNow(rows, compaction); its Cancelled sends nothing more", async () => {
    const c = heldCompaction();
    const { ctrl, log } = fakeSession({
      compact: c.compact,
      sendNow: async (call) => {
        // The daemon aborts the compaction, then acks the new turn.
        c.reject(rpcError(CANCELLED, "compaction cancelled"));
        await delay(10);
        return successor(call.messages.map((m) => m.text).join("\n\n"));
      },
    });
    const { stdin, lastFrame, unmount } = await compactingWithRows(ctrl, ["A", "B"]);
    await chord(stdin);
    await delay(60);
    expect(log.sendNows).toHaveLength(1);
    expect(log.sendNows[0]?.target).toBe("compaction");
    expect(log.sendNows[0]?.messages.map((m) => m.text)).toEqual(["A", "B"]);
    expect(log.sends).toEqual(["first"]); // the settle hook did not send them again
    const frame = lastFrame() ?? "";
    expect(frame).toContain("Compaction cancelled — sending now.");
    expect(frame).not.toContain("Compact failed");
    expect(frame).not.toContain("back in the input"); // nor restored: the send-now has them
    expect(frame).toContain("answered now");
    expect(frame).not.toMatch(queuedRow("A"));
    unmount();
  });

  test("T-D4b: the ack before the compaction's Cancelled → still one turn, nothing re-sent", async () => {
    const c = heldCompaction();
    const { ctrl, log } = fakeSession({
      compact: c.compact,
      sendNow: async (call) => {
        setTimeout(() => c.reject(rpcError(CANCELLED, "compaction cancelled")), 30);
        return successor(call.messages.map((m) => m.text).join("\n\n"));
      },
    });
    const { stdin, lastFrame, unmount } = await compactingWithRows(ctrl, ["A"]);
    await chord(stdin);
    await delay(80);
    expect(log.sends).toEqual(["first"]);
    const frame = lastFrame() ?? "";
    expect(frame).toContain("answered now");
    expect(frame).toContain("Compaction cancelled — sending now.");
    expect(frame).not.toContain("back in the input");
    unmount();
  });

  test("T-D5: a row typed after the chord is enqueued to the new turn (never sent again at the settle)", async () => {
    const c = heldCompaction();
    let ack: () => void = () => {};
    const { ctrl, log } = fakeSession({
      compact: c.compact,
      sendNow: async (call) => {
        c.reject(rpcError(CANCELLED, "compaction cancelled"));
        await new Promise<void>((r) => {
          ack = r;
        });
        return successor(call.messages.map((m) => m.text).join("\n\n"));
      },
    });
    const { stdin, lastFrame, unmount } = await compactingWithRows(ctrl, ["A"]);
    await chord(stdin);
    stdin.write("late");
    await delay(20);
    stdin.write("\r");
    await delay(40);
    expect(log.enqueues.map((e) => e.text)).toEqual(["late"]);
    expect(lastFrame() ?? "").toMatch(queuedRow("late"));
    ack();
    await delay(80);
    expect(log.sends).toEqual(["first"]);
    unmount();
  });

  test("T-D6b: after a refused send-now, a row typed while the compaction still runs goes out at its end", async () => {
    const c = heldCompaction();
    const { ctrl, log } = fakeSession({
      compact: c.compact,
      sendNow: async () => {
        throw rpcError(-32004, "a send-now is already waiting");
      },
    });
    const { stdin, lastFrame, unmount } = await compactingWithRows(ctrl, ["A"]);
    await chord(stdin);
    // The restored "A" is in the input: edit it and queue it again.
    stdin.write("C");
    await delay(20);
    stdin.write("\r");
    await delay(30);
    expect(lastFrame() ?? "").toMatch(queuedRow("AC"));
    c.resolve();
    await delay(80);
    expect(log.sends).toEqual(["first", "AC"]);
    unmount();
  });

  test("T-D6: the send-now is refused (no `held`) → the texts are back in the input; the settle sends nothing", async () => {
    const c = heldCompaction();
    const { ctrl, log } = fakeSession({
      compact: c.compact,
      sendNow: async () => {
        throw rpcError(-32004, "a send-now is already waiting");
      },
    });
    const { stdin, lastFrame, unmount } = await compactingWithRows(ctrl, ["A", "B"]);
    await chord(stdin);
    expect((lastFrame() ?? "").replace(/\s+/g, " ")).toContain(
      "tentacle m · /tmp/work /help for commands ❯ first ● reply to first ❯ /compact ○ Warning · Couldn't send now ⎿ a send-now is already waiting · your queued messages are back in the input ⠹ Compacting… 0s · esc/ctrl+c to stop ──────────────────────────────────────────────────────────────────────────────────────────────── m ─ ❯ A B ──────────────────────────────────────────────────────────────────────────────────────────────────── /tmp/work · ctx –/128k ⏵⏵ auto-accept off (shift+tab)",
    );
    c.resolve();
    await delay(80);
    expect(log.sends).toEqual(["first"]);
    stdin.write("\r");
    await delay(60);
    expect(log.sends).toEqual(["first", "A\n\nB"]);
    unmount();
  });

  test("T-D7: MethodNotFound (an older daemon) → the compaction is not cancelled; the rows go when it ends", async () => {
    const c = heldCompaction();
    const { ctrl, log } = fakeSession({
      compact: c.compact,
      sendNow: async () => {
        throw rpcError(METHOD_NOT_FOUND, "method not found");
      },
    });
    const { stdin, lastFrame, unmount } = await compactingWithRows(ctrl, ["A", "B"]);
    await chord(stdin);
    const frame = lastFrame() ?? "";
    expect(frame).toContain(
      "tentacle\nm · /tmp/work\n/help for commands\n\n❯ first\n\n● reply to first\n\n❯ /compact\n\n○ A compaction is running\n  ⎿ your queued messages go out when it ends\n\n\n\n❯ A\n❯ B\n  ctrl+x ctrl+s to send now\n⠹ Compacting… 0s · esc/ctrl+c to stop\n──────────────────────────────────────────────────────────────────────────────────────────────── m ─\n❯  Type a task or /command\n────────────────────────────────────────────────────────────────────────────────────────────────────\n/tmp/work · ctx –/128k                                               ⏵⏵ auto-accept off (shift+tab)",
    );
    expect(frame).toMatch(queuedRow("A"));
    expect(log.sends).toEqual(["first"]);
    c.resolve();
    await delay(80);
    expect(log.sends).toEqual(["first", "A\n\nB"]);
    // Latched: a later compaction's chord does not ask the daemon again.
    stdin.write("/compact");
    await delay(20);
    stdin.write("\r");
    await delay(40);
    stdin.write("C");
    await delay(20);
    stdin.write("\r");
    await delay(30);
    await chord(stdin);
    expect(log.sendNows).toHaveLength(1);
    c.resolve();
    await delay(80);
    expect(log.sends).toEqual(["first", "A\n\nB", "C"]);
    unmount();
  });

  test("T-D7b: the joined send is refused TurnInProgress (another client's turn took the slot) → back in the input", async () => {
    const c = heldCompaction();
    const { ctrl, log } = fakeSession({ compact: c.compact });
    const send = ctrl.send.bind(ctrl);
    ctrl.send = (prompt, signal, opts) => {
      if (prompt === "A") {
        log.sends.push(prompt);
        return rejecting(rpcError(-32004, "a turn is in progress"));
      }
      return send(prompt, signal, opts);
    };
    const { lastFrame, unmount } = await compactingWithRows(ctrl, ["A"]);
    c.resolve();
    await delay(80);
    expect(log.sends).toEqual(["first", "A"]);
    // One rule for every own prompt that loses the slot
    // (docs/feat/tui-foreign-turns.md C3): its bubble is withdrawn, the text
    // is back in the input, with the "another device" notice.
    const frame = lastFrame() ?? "";
    expect(frame).toContain(
      "tentacle\nm · /tmp/work\n/help for commands\n\n❯ first\n\n● reply to first\n\n❯ /compact\n\n── compacted ───────────────────────────────────────────────────────────────────────────────────────\n\n○ Another device started a turn · your message is back in the input\n\n\n\n\n\n\n──────────────────────────────────────────────────────────────────────────────────────────────── m ─\n❯ A\n────────────────────────────────────────────────────────────────────────────────────────────────────\n/tmp/work · ctx –/128k                                               ⏵⏵ auto-accept off (shift+tab)",
    );
    expect(frame).toContain("❯ A");
    expect(frame.split(/\n─{4,}/)[0]).not.toContain("❯ A"); // transcript part: not a bubble
    unmount();
  });

  test("T-D8: /compact while one runs is refused (one compaction at a time)", async () => {
    const c = heldCompaction();
    const { ctrl } = fakeSession({ compact: c.compact });
    const { stdin, lastFrame, unmount } = await compactingWithRows(ctrl, []);
    stdin.write("/compact");
    await delay(20);
    stdin.write("\r");
    await delay(40);
    expect(c.state.started).toBe(1);
    expect(lastFrame() ?? "").toContain("A compaction is already running");
    unmount();
  });

  test("T-D9: /clear during a compaction is refused → its rows stay queued, never lost, then go out", async () => {
    // docs/feat/remove-in-process.md removed the swap, so a `/clear` during a
    // compaction no longer has a "new session" to be sent to: `clearCommandStep`
    // refuses it (`compacting`), and the rows are untouched. Mutation: drop that
    // arm → the clear runs and the queued row is lost with the transcript.
    const c = heldCompaction();
    const { ctrl, log } = fakeSession({ compact: c.compact });
    const { stdin, lastFrame, unmount } = await compactingWithRows(ctrl, ["A"]);
    stdin.write("/clear");
    await delay(20);
    stdin.write("\r");
    await delay(40);
    expect(lastFrame() ?? "").toContain("Can't clear while a compaction is running");
    expect(lastFrame() ?? "").toMatch(queuedRow("A"));
    c.resolve();
    await delay(80);
    // Nothing was sent DURING the compaction; its end sends the row, as before.
    expect(log.sends).toEqual(["first", "A"]);
    unmount();
  });
});

// Follow-up 1 (review F1, F2): a turn this TUI would start during its own
// compaction, and a compaction settling after `/clear` replaced its session.
const COMPACT_IN_PROGRESS = -32005;

/** `send` refuses like the real daemon while the held compaction runs. */
function refusingWhileCompacting() {
  const c = heldCompaction();
  let compacting = false;
  const s = fakeSession({
    compact: () => {
      compacting = true;
      return c.compact().finally(() => {
        compacting = false;
      });
    },
  });
  const send = s.ctrl.send.bind(s.ctrl);
  s.ctrl.send = (prompt, signal, opts) => {
    if (compacting) {
      s.log.sends.push(prompt);
      return rejecting(rpcError(COMPACT_IN_PROGRESS, "a compaction is in progress"));
    }
    return send(prompt, signal, opts);
  };
  return { ...s, c };
}

/** A JobController whose exits the test fires. */
class FakeJobs implements JobController {
  private readonly listeners = new Set<(job: BackgroundJob) => void>();
  start(): BackgroundJob {
    throw new Error("unused");
  }
  read(): undefined {
    return undefined;
  }
  kill(): boolean {
    return false;
  }
  list(): readonly BackgroundJob[] {
    return [];
  }
  dispose(): void {}
  onStart(): () => void {
    return () => {};
  }
  onExit(listener: (job: BackgroundJob) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  fire(job: BackgroundJob): void {
    for (const listener of this.listeners) {
      listener(job);
    }
  }
}

const jobExit: BackgroundJob = {
  id: "j1",
  command: "make",
  startedAt: 0,
  status: "exited",
  exitCode: 0,
};

/** Type each line + Enter. */
async function typeLines(stdin: { write(data: string): void }, lines: readonly string[]) {
  for (const line of lines) {
    stdin.write(line);
    await delay(20);
    stdin.write("\r");
    await delay(60);
  }
}

describe("D3c follow-up 1 — no turn of ours during our compaction; a stale settle is ignored", () => {
  test("T-D10 (review repro): /retry during a compaction → refused here, the row survives and goes out at its end", async () => {
    const { ctrl, log, c } = refusingWhileCompacting();
    const { stdin, lastFrame, unmount } = await compactingWithRows(ctrl, ["A"]);
    await typeLines(stdin, ["/retry"]);
    expect(log.sends).toEqual(["first"]); // no turn started during the compaction
    const frame = lastFrame() ?? "";
    expect(frame).toContain("A compaction is running");
    expect(frame).toMatch(queuedRow("A"));
    c.resolve();
    await delay(80);
    expect(log.sends).toEqual(["first", "A"]);
    unmount();
  });

  test("T-D10b: a /skill during a compaction → refused here, the row survives", async () => {
    const { ctrl, log, c } = refusingWhileCompacting();
    // The session's `/name` list (docs/feat/skills-hot-reload.md).
    ctrl.skills = async () => ({
      slash: [{ name: "review", description: "review it" }],
      skills: [],
      problems: [],
      moreProblems: 0,
    });
    const app = render(<App createSession={() => ctrl} model="m" cwd="/tmp/work" />);
    await delay(30);
    await typeLines(app.stdin, ["first", "/compact", "A", "/review now"]);
    expect(log.sends).toEqual(["first"]);
    expect(app.lastFrame() ?? "").toMatch(queuedRow("A"));
    c.resolve();
    await delay(80);
    expect(log.sends).toEqual(["first", "A"]);
    app.unmount();
  });

  test("T-D10c: a job exit during a compaction → no wake during it; the joined rows' turn takes the exit", async () => {
    const { ctrl, log, c } = refusingWhileCompacting();
    const jobs = new FakeJobs();
    const app = render(<App createSession={() => ctrl} model="m" cwd="/tmp/work" jobs={jobs} />);
    await delay(30);
    await typeLines(app.stdin, ["first", "/compact", "A"]);
    jobs.fire(jobExit);
    await delay(60);
    expect(log.sends).toEqual(["first"]);
    expect(app.lastFrame() ?? "").toMatch(queuedRow("A"));
    c.resolve();
    await delay(100);
    // The joined prompt's turn flushes the exit at its start: no extra wake.
    expect(log.sends).toEqual(["first", "A"]);
    app.unmount();
  });

  test("T-D10d: a job exit during a compaction with no rows → the wake fires once it ends", async () => {
    const { ctrl, log, c } = refusingWhileCompacting();
    const jobs = new FakeJobs();
    const app = render(<App createSession={() => ctrl} model="m" cwd="/tmp/work" jobs={jobs} />);
    await delay(30);
    await typeLines(app.stdin, ["first", "/compact"]);
    jobs.fire(jobExit);
    await delay(60);
    expect(log.sends).toEqual(["first"]);
    c.resolve();
    await delay(100);
    expect(log.sends).toEqual(["first", ""]); // the continuation, after the compaction
    app.unmount();
  });

  test("T-D11 (review F2): /compact → a swap → /compact; the OLD settle leaves the new compaction alone", async () => {
    // The swap that reaches the second session is a real one (docs/feat/
    // remove-in-process.md: `/clear` resets in place and swaps nothing), so the
    // activity that moves the view is a session closed elsewhere.
    const c1 = heldCompaction();
    const c2 = heldCompaction();
    const one = fakeSession({ compact: c1.compact });
    const two = fakeSession({ compact: c2.compact });
    const sessions = [one.ctrl, two.ctrl];
    const app = render(
      <App createSession={() => sessions.shift() ?? two.ctrl} model="m" cwd="/tmp/work" />,
    );
    await delay(30);
    await typeLines(app.stdin, ["first", "/compact"]);
    one.raiseClosed();
    await delay(120);
    await typeLines(app.stdin, ["/compact", "B"]);
    expect(c2.state.started).toBe(1);
    c1.resolve();
    await delay(80);
    expect(two.log.sends).toEqual([]); // B still waits for the NEW compaction
    expect(app.lastFrame() ?? "").toMatch(queuedRow("B"));
    c2.resolve();
    await delay(80);
    expect(two.log.sends).toEqual(["B"]);
    app.unmount();
  });

  test("T-D12 (review F5): a wake deferred during our compaction does not survive a SWAP into a new session", async () => {
    const one = fakeSession({ compact: heldCompaction().compact });
    const two = fakeSession({});
    const sessions = [one.ctrl, two.ctrl];
    const jobs = new FakeJobs();
    const app = render(
      <App
        createSession={() => sessions.shift() ?? two.ctrl}
        model="m"
        cwd="/tmp/work"
        jobs={jobs}
      />,
    );
    await delay(30);
    await typeLines(app.stdin, ["first", "/compact"]);
    jobs.fire(jobExit);
    await delay(40);
    one.raiseClosed();
    await delay(120);
    await typeLines(app.stdin, ["hello"]);
    await delay(150);
    expect(one.log.sends).toEqual(["first"]);
    expect(two.log.sends).toEqual(["hello"]); // no unasked "" continuation
    app.unmount();
  });
});
