import { describe, expect, test } from "bun:test";
/**
 * docs/feat/remote-access-pair.md S1 — `/pair` at the App seam. Everything
 * effectful is a fake `PairFeed` (the shape `remote-control-app.test.tsx` uses
 * for the hop), so no `pairCommand`, no daemon and no registry is ever reached:
 * the pairing SECURITY lives in `pair.ts` and is pinned by `pair.test.ts`.
 *
 * What only this rig can prove (AGENTS §7 P1/P2):
 * - nothing is written raw to the terminal while Ink owns it (`process.stdout`/
 *   `stderr` spies see zero writes);
 * - the SAS confirm is a KEY (`y`), never a broker request — so auto-accept
 *   cannot add a phone;
 * - the QR and the paste line are laid out, and a `y` typed before the question
 *   appears is swallowed instead of answering it.
 */
import type { AutoAcceptMode } from "@tentacle/core";
import { render } from "ink-testing-library";
import {
  App,
  type AutoAcceptFeed,
  type PairFeed,
  type PairSink,
  type SessionController,
} from "../src/App.tsx";
import type { PairWindowView } from "../src/pair-view.ts";
import { inertSession } from "./session-stub.ts";

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const strip = (s: string | undefined) =>
  // biome-ignore lint/suspicious/noControlCharactersInRegex: SGR stripping
  (s ?? "").replace(/\x1b\[[0-9;]*m/g, "");

async function type(stdin: { write(d: string): void }, text: string, wait = 60) {
  stdin.write(text);
  await delay(20);
  stdin.write("\r");
  await delay(wait);
}

const PAYLOAD = "tentacle-pair://v1?h=203.0.113.5&p=4000&c=ABCDEFGHIJ&k=deadbeef";
/** A QR-shaped block (4 rows): `pairLines` only measures and paints it. */
const QR = [
  "█▀▀▀▀▀█ ▄▀ █▀▀▀▀▀█",
  "█ ███ █ ▀▄ █ ███ █",
  "█ ▀▀▀ █ ▄▀ █ ▀▀▀ █",
  "▀▀▀▀▀▀▀ ▀▄▀ ▀▀▀▀▀▀▀",
].join("\n");

const VIEW: PairWindowView = {
  payload: PAYLOAD,
  qr: QR,
  label: "work",
  cwd: "/tmp/work",
  expiresAt: Date.now() + 5 * 60_000,
};

const PROMPT = "Add “phone” (ABCD-EFGH)? [y/N]";

/** A `PairFeed` driven by hand: the test decides when a claim asks. */
function fakePair() {
  const starts: PairSink[] = [];
  const asked: string[] = [];
  const answers: boolean[] = [];
  let cancelled = 0;
  const feed: PairFeed = {
    start(sink) {
      starts.push(sink);
      sink.show(VIEW);
      return {
        cancel: () => {
          cancelled += 1;
        },
        done: new Promise<number>(() => {}),
      };
    },
  };
  const sink = (): PairSink | null => starts[0] ?? null;
  return {
    feed,
    /** Opened windows: one `start` per `/pair`. */
    windows: () => starts.length,
    cancelled: () => cancelled,
    asked,
    answers,
    /** A command one-liner (an outcome, an error): a notice, never a write. */
    emit: (text: string) => {
      sink()?.line(text);
    },
    /** A claim arrives: `pairCommand` asks the SAS question now. */
    claim: async (): Promise<void> => {
      const s = sink();
      if (s === null) {
        return;
      }
      asked.push(PROMPT);
      answers.push(await s.ask(PROMPT));
    },
  };
}

const autoAcceptOf = (on: AutoAcceptMode): AutoAcceptFeed => ({
  current: () => on,
  set: () => {},
  onChange: () => () => {},
});

function pairRig(opts: { feed?: boolean; autoAccept?: boolean } = {}) {
  const pair = fakePair();
  const session: SessionController = {
    ...inertSession(),
    sessionId: "s0",
    async *send() {
      yield { type: "turn_end", reason: "end_turn" };
    },
  };
  const app = render(
    <App
      createSession={() => session}
      model="m"
      cwd="/tmp/work"
      columns={80}
      {...(opts.feed === false ? {} : { pair: pair.feed })}
      autoAccept={autoAcceptOf(opts.autoAccept === true ? "on" : "off")}
    />,
  );
  return { app, pair };
}

describe("S1 `/pair`: a modal window over the same path a typed command takes", () => {
  test("`/pair` echoes, and the payload line and the QR are painted as data", async () => {
    const r = pairRig();
    await delay(40);
    await type(r.app.stdin, "/pair", 60);
    const frame = strip(r.app.lastFrame());
    expect(frame).toContain("❯ /pair");
    expect(frame).toContain(PAYLOAD);
    expect(frame).toContain("▀▀▀▀▀▀▀");
    expect(frame).toContain("project work (/tmp/work)");
    r.app.unmount();
  });

  test("`y` after the question answers YES; the answer is the key's, not the broker's", async () => {
    // Mutation: route the confirm through the broker → it answers with no key.
    const r = pairRig();
    await delay(40);
    await type(r.app.stdin, "/pair", 60);
    const asked = r.pair.claim();
    await delay(60);
    expect(strip(r.app.lastFrame())).toContain("ABCD-EFGH");
    r.app.stdin.write("y");
    await asked;
    expect(r.pair.answers).toEqual([true]);
    r.app.unmount();
  });

  test("a `y` typed BEFORE the question is swallowed, never banked as an answer", async () => {
    // Mutation: accept `y` in `showing` → the type-ahead answers the next claim.
    const r = pairRig();
    await delay(40);
    await type(r.app.stdin, "/pair", 60);
    r.app.stdin.write("y");
    await delay(60);
    expect(r.pair.asked).toEqual([]);
    const asked = r.pair.claim();
    await delay(60);
    expect(r.pair.answers).toEqual([]); // still pending: the early `y` answered nothing
    r.app.stdin.write("n");
    await asked;
    expect(r.pair.answers).toEqual([false]); // `n` is the decline
    r.app.unmount();
  });

  test("with auto-accept ON the confirm still waits for a key (P2)", async () => {
    const r = pairRig({ autoAccept: true });
    await delay(40);
    await type(r.app.stdin, "/pair", 60);
    const asked = r.pair.claim();
    await delay(80);
    expect(r.pair.answers).toEqual([]); // auto-accept added no device
    r.app.stdin.write("n");
    await asked;
    expect(r.pair.answers).toEqual([false]);
    r.app.unmount();
  });

  test("Esc cancels the window through the run's own `cancel`", async () => {
    const r = pairRig();
    await delay(40);
    await type(r.app.stdin, "/pair", 60);
    r.app.stdin.write("\u001b");
    await delay(60);
    expect(r.pair.cancelled()).toBe(1);
    r.app.unmount();
  });

  test("no feed: one line saying where to run it instead, and no window", async () => {
    const r = pairRig({ feed: false });
    await delay(40);
    await type(r.app.stdin, "/pair", 60);
    const frame = strip(r.app.lastFrame());
    expect(frame).toContain("/pair is not available here");
    expect(frame).not.toContain(PAYLOAD);
    expect(r.pair.windows()).toBe(0);
    r.app.unmount();
  });

  test("NOTHING is written to the terminal: stdout/stderr see zero writes (P1)", async () => {
    // Mutation: the feed's `line` writes `process.stderr` → the spy goes red and
    // the frame is corrupted mid-render (AGENTS §7).
    const outWrites: string[] = [];
    const errWrites: string[] = [];
    const realOut = process.stdout.write.bind(process.stdout);
    const realErr = process.stderr.write.bind(process.stderr);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      outWrites.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    process.stderr.write = ((chunk: string | Uint8Array) => {
      errWrites.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
    try {
      const r = pairRig();
      await delay(40);
      await type(r.app.stdin, "/pair", 60);
      const asked = r.pair.claim();
      await delay(40);
      r.app.stdin.write("y");
      await asked;
      // `pairCommand`'s outcome and its errors arrive as `line`s: the sink turns
      // them into notices. A write here would corrupt a live frame (§7 P1).
      r.pair.emit("[pair] cancelled.");
      r.pair.emit("[error] this daemon's record is not readable");
      await delay(40);
      r.app.unmount();
      await delay(20);
    } finally {
      process.stdout.write = realOut;
      process.stderr.write = realErr;
    }
    expect(outWrites).toEqual([]);
    expect(errWrites).toEqual([]);
  });
});
