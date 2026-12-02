/**
 * Item C (docs/fix/connect-functest-batch.md): after `/compact` the session's
 * TITLE became the compaction summary in `/sessions` — the auto title is derived
 * from the FIRST user message, and after a compaction that message IS the
 * summary.
 *
 * Two cases, because `model.autoTitle` is now ON by default
 * (docs/feat/auto-title-default.md): with titles OFF the title is that FALLBACK
 * and must be pinned (C, the item's own path — a summary can never become it);
 * with titles ON (the default) the model's title from the first exchange must
 * survive the compaction (C2).
 *
 * The stack is the real one (`connect-functest-stack.tsx`): a real `serve`
 * daemon, the real `connectTui`, the real `App`, and the title read through the
 * TUI's OWN directory (`options.sessions.list()` — exactly what `/sessions`
 * paints).
 */
import { afterEach, expect, test } from "bun:test";
import {
  ENTER,
  type Mounted,
  SHIFT_TAB,
  type WireRequest,
  connectAndMount,
  delay,
  say,
  serveStack,
  strip,
  tempRoot,
} from "./connect-functest-stack.tsx";

const stops: (() => Promise<void>)[] = [];
let cleanup: (() => Promise<void>) | null = null;

afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
  await cleanup?.();
  cleanup = null;
});

/** What the compaction put at the head of the history (the summary's own prefix). */
const SUMMARY_HEAD = "Summary of the earlier conversation";

/** The title of the session `/sessions` paints (the TUI's own directory). */
async function titleOf(m: Mounted): Promise<string> {
  return (await m.options.sessions?.list())?.sessions[0]?.title ?? "";
}

/** Poll the condition the next assertion reads — never a sleep as a sync point (AGENTS §9). */
async function untilOk(check: () => Promise<boolean>, what: string, ms = 10_000): Promise<void> {
  const stop = Date.now() + ms;
  while (Date.now() < stop) {
    if (await check()) return;
    await delay(50);
  }
  throw new Error(`timed out: ${what}`);
}

/** The endpoint's requests are scripted by KIND, never by arrival order (a title, a compaction and a turn interleave). */
const isTitleCall = (r: WireRequest): boolean =>
  String(r.messages[0]?.content ?? "").includes("You name conversations");
const isCompactionCall = (r: WireRequest): boolean =>
  String(r.messages[0]?.content ?? "").includes("You compress a coding-assistant");

test("C: after /compact the title is the original message, never the summary", async () => {
  const { root, clean } = await tempRoot("c");
  cleanup = clean;
  // 1: the first reply; 2: the compaction's summary; anything later: a reply.
  const stack = await serveStack(
    root,
    (n) => (n === 1 ? say("happy to help") : n === 2 ? say("the gist of it") : say("ok")),
    // Titles OFF: this case is the FALLBACK title (derived from the first user
    // message) and its pin across a compaction, which the model titling on by
    // default would never reach — the title would be the model's own. Not a
    // weakening: the model path is the other case below (C2).
    { autoTitle: false },
  );
  stops.push(stack.stop);

  let before = "";
  let after = "";
  await connectAndMount(stack.url, async (m: Mounted) => {
    m.app.stdin.write(SHIFT_TAB);
    await delay(60);
    await m.type("fix the login bug in the parser");
    await delay(1500);
    before = await titleOf(m);
    // `/compact`: the daemon summarises and replaces the history.
    await m.type("/compact");
    await delay(2500);
    after = await titleOf(m);
    // `/sessions` as the user reads it (the panel paints `title`).
    await m.type("/sessions");
    await delay(400);
    const panel = m.frame();
    // Close the panel again so the app is left as it was.
    m.app.stdin.write("\u001b");
    await delay(150);
    expect(strip(panel)).toContain("fix the login bug");
    // ONE more turn, so the history the daemon now holds reaches the model:
    // its first message is the summary the compaction installed.
    await m.type("thanks");
    await delay(2000);
  });

  // The chat really WAS compacted (the summary is the new first message).
  const history = stack.requests.at(-1)?.messages ?? [];
  expect(history.some((msg) => String(msg.content).includes(SUMMARY_HEAD))).toBe(true);
  // The fallback title IS the first user message (exactly — no model call here).
  expect(before).toBe("fix the login bug in the parser");
  // After the compaction the SAME title — never the summary it wrote.
  expect(after).toBe(before);
  expect(after).not.toContain(SUMMARY_HEAD);
}, 60_000);

test("C2: the model's title from the first exchange survives /compact", async () => {
  const { root, clean } = await tempRoot("c2");
  cleanup = clean;
  // By KIND: the title call, the compaction and the turn arrive in no fixed order.
  const stack = await serveStack(root, (_n, request) =>
    isTitleCall(request)
      ? say("Login parser fix")
      : isCompactionCall(request)
        ? say("the gist of it")
        : say("happy to help"),
  );
  stops.push(stack.stop);

  let before = "";
  let after = "";
  await connectAndMount(stack.url, async (m: Mounted) => {
    m.app.stdin.write(SHIFT_TAB);
    await delay(60);
    await m.type("fix the login bug in the parser");
    // Titles are ON by default: the model names the session from the FIRST exchange.
    await untilOk(async () => (await titleOf(m)) === "Login parser fix", "the model title");
    before = await titleOf(m);
    await m.type("/compact");
    await delay(2500);
    after = await titleOf(m);
    // ONE more turn, so the compacted history reaches the model.
    await m.type("thanks");
    await delay(2000);
  });

  // The title really was the MODEL's, asked with the first exchange's text.
  const titleCall = stack.requests.find(isTitleCall);
  expect(String(titleCall?.messages[1]?.content ?? "")).toContain(
    "fix the login bug in the parser",
  );
  // The chat really WAS compacted (the summary is the new first message).
  const history = stack.requests.at(-1)?.messages ?? [];
  expect(history.some((msg) => String(msg.content).includes(SUMMARY_HEAD))).toBe(true);
  // The compaction neither renames the session after its summary nor drops the name.
  expect(before).toBe("Login parser fix");
  expect(after).toBe(before);
  expect(after).not.toContain(SUMMARY_HEAD);
  expect(after).not.toContain("the gist of it");
}, 60_000);
