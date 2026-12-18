/**
 * The desktop helper's WIRE CONTRACT (docs/feat/desktop-control-d2.md Tests):
 * ONE table of assertions run against TWO targets over a real child process and
 * the real protocol — the D1 fake (`fixtures/fake-desktop-helper.ts`, always)
 * and the real macOS helper (opt-in: `TENTACLE_DESKTOP_HELPER=<path>`, on a Mac
 * with both TCC grants; decision 8 makes the variable the switch AND the path).
 *
 * It deliberately does NOT go through `desktop-link.ts`: the contract is between
 * the two helpers and the wire, and a link bug must not be able to hide a helper
 * bug (or vice versa). Everything here is a fact about stdout/stdin/exit code.
 *
 * Every case names the mutation that makes it red (AGENTS §9).
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_NEVER_CAPTURE } from "@tentacle/config";
import {
  DESKTOP_HELPER_PROTOCOL,
  DesktopPageResult,
  DesktopProbeResult,
  DesktopShotResult,
  DesktopTreeResult,
  DesktopWindowsResult,
  parseDesktopReply,
} from "@tentacle/tools";

const FIXTURE = join(import.meta.dir, "fixtures", "fake-desktop-helper.ts");
const REAL = process.env.TENTACLE_DESKTOP_HELPER;

const MAX_EDGE = 512;
const CALL_MS = 15_000;

interface Helper {
  reply(atMs?: number): Promise<Record<string, unknown>>;
  send(line: string): void;
  closeInput(): void;
  readonly exited: Promise<number>;
  kill(): void;
}

/** A helper as a child process: JSON lines in, JSON lines out, nothing else. */
function spawnHelper(cmd: readonly string[], env?: Record<string, string>): Helper {
  const proc = Bun.spawn(cmd as string[], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
    env: { ...process.env, ...env },
  });
  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  const queue: string[] = [];
  let closed = false;
  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        let text = decoder.decode(value, { stream: true });
        for (;;) {
          const at = text.indexOf("\n");
          if (at < 0) break;
          const line = text.slice(0, at);
          text = text.slice(at + 1);
          if (line.trim() !== "") queue.push(line);
        }
        // A trailing partial line is a broken helper: the wire is line-based.
      }
    } catch {
      // the child died; `closed` below is the signal
    } finally {
      closed = true;
    }
  })();
  const send = (line: string): void => {
    proc.stdin.write(line.endsWith("\n") ? line : `${line}\n`);
    proc.stdin.flush?.();
  };
  return {
    async reply(atMs = CALL_MS) {
      // Poll the condition the assertion reads, throwing on the deadline: never
      // a fixed sleep (AGENTS §9).
      const deadline = Date.now() + atMs;
      while (Date.now() < deadline) {
        const line = queue.shift();
        if (line !== undefined) {
          try {
            return JSON.parse(line) as Record<string, unknown>;
          } catch {
            throw new Error(`the helper wrote a non-JSON line: ${line.slice(0, 120)}`);
          }
        }
        if (closed) throw new Error("the helper closed its stdout with no reply pending");
        await new Promise((r) => setTimeout(r, 5));
      }
      throw new Error(`no reply within ${atMs} ms`);
    },
    send,
    closeInput: () => void proc.stdin.end(),
    exited: proc.exited,
    kill: () => proc.kill(),
  };
}

const request = (id: number, body: Record<string, unknown>): string =>
  JSON.stringify({ id, ...body });

const errorOf = (reply: Record<string, unknown>): { code: string } => {
  if (reply.ok !== false) throw new Error(`expected a failure, got ${JSON.stringify(reply)}`);
  const error = reply.error as { code?: unknown } | undefined;
  return { code: String(error?.code) };
};

const resultOf = (reply: Record<string, unknown>): unknown => {
  if (reply.ok !== true) throw new Error(`expected an ok reply, got ${JSON.stringify(reply)}`);
  return reply.result;
};

interface Target {
  readonly name: string;
  readonly cmd?: readonly string[];
  readonly env?: Record<string, string>;
  /** The OS this helper reports: the fake claims darwin; the real one its own host. */
  readonly os: DesktopProbeResult["os"];
  /** TCC grants exist on macOS only, so `grants` is asserted on darwin and absent elsewhere. */
  readonly grants: boolean;
  /** The real helper needs both grants; the fake answers `ok` by construction. */
  readonly why?: string;
}

const TARGETS: readonly Target[] = [
  {
    name: "the fake helper (always)",
    cmd: [process.execPath, FIXTURE],
    env: { FAKE_DESKTOP: "ok" },
    os: "darwin",
    grants: true,
  },
  REAL === undefined
    ? {
        name: "the real helper (TENTACLE_DESKTOP_HELPER not set)",
        // A helper exists only where the wire's three OSes run: this host's own.
        os: process.platform as DesktopProbeResult["os"],
        grants: process.platform === "darwin",
      }
    : {
        name: `the real helper at ${REAL}`,
        cmd: [REAL],
        // Windows has no TCC: the helper reports its own host and no grants.
        os: process.platform as DesktopProbeResult["os"],
        grants: process.platform === "darwin",
      },
];

for (const target of TARGETS) {
  const t = target.cmd === undefined ? test.skip : test;
  const start = (): Helper => {
    if (target.cmd === undefined) throw new Error("skipped target");
    return spawnHelper(target.cmd, target.env);
  };

  describe(`wire contract — ${target.name}`, () => {
    // Mutation: make `grants` required on the TS side → this table cannot serve
    // both helpers; make `ok` accept one grant → a half-broken group → red.
    // OS-aware: the fake claims darwin, the real helper its own host, and TCC
    // grants only exist on macOS — Windows has none to report.
    t("probe: this protocol, this OS, ok (both grants on darwin)", async () => {
      const helper = start();
      try {
        helper.send(request(1, { op: "probe", protocol: DESKTOP_HELPER_PROTOCOL }));
        const probe = DesktopProbeResult.parse(resultOf(await helper.reply()));
        expect(probe.protocol).toBe(DESKTOP_HELPER_PROTOCOL);
        expect(probe.os).toBe(target.os);
        expect(probe.state).toBe("ok");
        if (target.grants) {
          expect(probe.grants).toEqual({ screenRecording: true, accessibility: true });
        } else {
          expect(probe.grants).toBeUndefined();
        }
      } finally {
        helper.kill();
      }
    });

    // feat/never-capture-origins OD6: the new read op — the facts a never-capture
    // decision needs. Mutation: read the address bar (what the person is TYPING)
    // or answer for another window → the TS side refuses everything → red.
    t("page: parses, and answers about the window it was asked for", async () => {
      const helper = start();
      try {
        helper.send(request(90, { op: "windows" }));
        const windows = DesktopWindowsResult.parse(resultOf(await helper.reply()));
        const first = windows.windows[0];
        if (first === undefined) throw new Error("no window");
        helper.send(request(91, { op: "page", window: first.id }));
        const page = DesktopPageResult.parse(resultOf(await helper.reply()));
        expect(page.window).toBe(first.id);
        expect(page.app).toBe(first.app);
        expect(typeof page.title).toBe("string");
        // A window that is not a browser exposes no url: then the field is absent
        // (never null, which the schema refuses as a malformed reply).
        if (page.url !== undefined) expect(page.url.length).toBeGreaterThan(0);
      } finally {
        helper.kill();
      }
    });

    // Mutation: report one window per app, or a repeated id → the tool's id
    // re-check cannot tell two windows apart → red.
    t("windows: parses, ids non-empty and unique", async () => {
      const helper = start();
      try {
        helper.send(request(2, { op: "windows" }));
        const windows = DesktopWindowsResult.parse(resultOf(await helper.reply()));
        expect(windows.windows.length).toBeGreaterThan(0);
        const ids = windows.windows.map((w) => w.id);
        for (const id of ids) expect(id.trim()).not.toBe("");
        expect(new Set(ids).size).toBe(ids.length);
      } finally {
        helper.kill();
      }
    });

    // Mutation: read the window's frame with the wire parser (`x/y/w/h`) instead
    // of CoreGraphics' (`X/Y/Width/Height`) → every acting op says
    // `no_such_window` for a window `windows` lists (desktop-window-bounds) → red
    // on the real helper. Focuses the window that is already focused, with
    // `expect` = the bounds `windows` reported, so `moved` would show too.
    t("focus: an armed op reaches a listed window (not no_such_window, not moved)", async () => {
      const helper = start();
      try {
        helper.send(request(20, { op: "windows" }));
        const windows = DesktopWindowsResult.parse(resultOf(await helper.reply()));
        const live = windows.windows.filter((w) => !w.minimized);
        const window = live.find((w) => w.focused) ?? live[0];
        if (window === undefined) throw new Error("no non-minimized window to focus");
        const token = "contract-focus-token";
        helper.send(
          request(21, {
            op: "arm",
            token,
            kind: "once",
            window: window.id,
            session: "contract-session",
            expiresInMs: 60_000,
          }),
        );
        expect(resultOf(await helper.reply())).toEqual({ token });
        try {
          helper.send(
            request(22, { op: "focus", token, window: window.id, expect: window.bounds }),
          );
          const reply = await helper.reply();
          const result = resultOf(reply) as { window?: unknown };
          expect(result.window).toBe(window.id);
        } finally {
          helper.send(request(23, { op: "disarm", token }));
          await helper.reply();
        }
      } finally {
        helper.kill();
      }
    });

    // Mutation: echo the id we did not ask for (or a stale app) → the tool's
    // re-check is what protects `neverCapture`, so this must hold → red.
    t("shot: echoes the window and app, real image magic, long edge capped", async () => {
      const helper = start();
      try {
        helper.send(request(3, { op: "windows" }));
        const windows = DesktopWindowsResult.parse(resultOf(await helper.reply()));
        const never = new Set(DEFAULT_NEVER_CAPTURE.map((n) => n.trim().toLowerCase()));
        // The LAST eligible window, not the first: the fake's first window is the
        // one a hard-coded reply would echo, so asking for a different one is
        // what makes the echo assertion bite (AGENTS §9 non-vacuity).
        const window = windows.windows.findLast((w) => !never.has(w.app.trim().toLowerCase()));
        if (window === undefined) throw new Error("every reported window is never-capture");
        helper.send(request(4, { op: "shot", window: window.id, maxEdge: MAX_EDGE }));
        const shot = DesktopShotResult.parse(resultOf(await helper.reply()));
        expect(shot.window).toBe(window.id);
        expect(shot.app).toBe(window.app);
        const head = Buffer.from(shot.data, "base64").subarray(0, 8);
        const png = head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47;
        const jpeg = head[0] === 0xff && head[1] === 0xd8;
        expect(png || jpeg).toBe(true);
        expect(Math.max(shot.width, shot.height)).toBeLessThanOrEqual(MAX_EDGE);
      } finally {
        helper.kill();
      }
    });

    // Mutation: send `value` for a password field → the model reads a secret
    // straight off the tree (D1's drop is defence in depth, not the only one) → red.
    t("tree: parses and a password node never carries a value", async () => {
      const helper = start();
      try {
        helper.send(request(5, { op: "windows" }));
        const windows = DesktopWindowsResult.parse(resultOf(await helper.reply()));
        const first = windows.windows[0];
        if (first === undefined) throw new Error("no window to walk");
        helper.send(request(6, { op: "tree", window: first.id, maxNodes: 200 }));
        const tree = DesktopTreeResult.parse(resultOf(await helper.reply()));
        expect(tree.window).toBe(first.id);
        for (const node of tree.nodes) {
          if (node.password === true) expect(node.value).toBeUndefined();
        }
      } finally {
        helper.kill();
      }
    });

    // docs/fix/desktop-windows-usability.md: what the default list hands the
    // model must resolve. Mutation: report an off-screen window as on screen, or
    // lose a panel's AX window → `no_such_window` → red.
    t("every on-screen window of a sensible size is resolvable by a read op", async () => {
      const helper = start();
      try {
        helper.send(request(30, { op: "windows" }));
        const windows = DesktopWindowsResult.parse(resultOf(await helper.reply()));
        const never = new Set(DEFAULT_NEVER_CAPTURE.map((n) => n.trim().toLowerCase()));
        const listable = windows.windows.filter(
          (w) =>
            !w.minimized &&
            w.bounds.w >= 100 &&
            w.bounds.h >= 100 &&
            !never.has(w.app.trim().toLowerCase()),
        );
        expect(listable.length).toBeGreaterThan(0);
        for (const [index, window] of listable.entries()) {
          helper.send(request(31 + index, { op: "tree", window: window.id, maxNodes: 1 }));
          const tree = DesktopTreeResult.parse(resultOf(await helper.reply()));
          expect(tree.window).toBe(window.id);
        }
      } finally {
        helper.kill();
      }
    });

    // Mutation: answer a closed or unknown window with an empty tree/shot → the
    // model is told a window exists that does not → red.
    t("a window that does not exist is no_such_window, for both ops", async () => {
      const helper = start();
      try {
        helper.send(request(7, { op: "shot", window: "0", maxEdge: MAX_EDGE }));
        expect(errorOf(await helper.reply())).toEqual({ code: "no_such_window" });
        helper.send(request(8, { op: "tree", window: "0", maxNodes: 50 }));
        expect(errorOf(await helper.reply())).toEqual({ code: "no_such_window" });
      } finally {
        helper.kill();
      }
    });

    // Mutation: exit on an unknown op → one bad frame kills the daemon's helper → red.
    t("an unknown op is bad_request and the helper keeps serving", async () => {
      const helper = start();
      try {
        helper.send(request(9, { op: "click", window: "1" }));
        expect(errorOf(await helper.reply())).toEqual({ code: "bad_request" });
        helper.send(request(10, { op: "probe", protocol: DESKTOP_HELPER_PROTOCOL }));
        expect(DesktopProbeResult.parse(resultOf(await helper.reply())).state).toBe("ok");
      } finally {
        helper.kill();
      }
    });

    // Mutation: die on an unparseable line → red (same reason as above).
    t("a garbage line is bad_request and the helper keeps serving", async () => {
      const helper = start();
      try {
        helper.send('{"id": 11, "op": "probe"');
        expect(errorOf(await helper.reply())).toEqual({ code: "bad_request" });
        helper.send(request(12, { op: "probe", protocol: DESKTOP_HELPER_PROTOCOL }));
        expect(DesktopProbeResult.parse(resultOf(await helper.reply())).state).toBe("ok");
      } finally {
        helper.kill();
      }
    });

    // Mutation: answer from one shared buffer without the request id → two
    // concurrent ops swap their results → red.
    t("two requests in flight are both answered, each with its own id", async () => {
      const helper = start();
      try {
        helper.send(request(13, { op: "probe", protocol: DESKTOP_HELPER_PROTOCOL }));
        helper.send(request(14, { op: "windows" }));
        const first = await helper.reply();
        const second = await helper.reply();
        expect(new Set([first.id, second.id])).toEqual(new Set([13, 14]));
        // Both are well-formed for their op, whichever order they arrive in.
        const probe = [first, second].find((r) => r.id === 13);
        const windows = [first, second].find((r) => r.id === 14);
        expect(DesktopProbeResult.parse(resultOf(probe ?? {})).protocol).toBe(
          DESKTOP_HELPER_PROTOCOL,
        );
        expect(DesktopWindowsResult.parse(resultOf(windows ?? {})).windows.length).toBeGreaterThan(
          0,
        );
      } finally {
        helper.kill();
      }
    });

    // Mutation: leave a stdin reader that never sees EOF → the wrapper outlives
    // its daemon (the `dispose` path relies on this) → red.
    t("stdin EOF exits 0, promptly", async () => {
      const helper = start();
      helper.send(request(15, { op: "probe", protocol: DESKTOP_HELPER_PROTOCOL }));
      await helper.reply();
      const started = Date.now();
      helper.closeInput();
      const code = await Promise.race([
        helper.exited,
        new Promise<number>((r) => setTimeout(() => r(-1), 2000)),
      ]);
      expect(code).toBe(0);
      expect(Date.now() - started).toBeLessThan(2000);
    });
  });
}

// docs/fix/desktop-sheet-dialog.md T3: a click for a window LANDS on the button of
// its sheet. The proof is what the FIXTURE app prints, never the helper's reply.
// It opens a window and moves the pointer: a test Mac only.
const sheetTests = REAL !== undefined && process.platform === "darwin";
describe.skipIf(!sheetTests)("a real sheet — the real macOS helper", () => {
  let dir = "";
  let app = "";

  /** Compiled once, by the first test that needs it. */
  async function fixtureApp(): Promise<string> {
    if (app !== "") return app;
    dir = await mkdtemp(join(tmpdir(), "sheet-fixture-"));
    const target = join(dir, "SheetFixture");
    const source = join(import.meta.dir, "fixtures", "SheetFixture.swift");
    const built = Bun.spawnSync(["swiftc", source, "-o", target]);
    if (built.exitCode !== 0) throw new Error(`swiftc failed: ${built.stderr.toString()}`);
    app = target;
    return app;
  }

  afterAll(async () => {
    if (dir !== "") await rm(dir, { recursive: true, force: true });
  });

  /**
   * Click «削除» (delete) for the DOCUMENT window: refused first with the button's
   * facts, then sent again naming them. Resolves to the fixture's next line.
   */
  async function clickDelete(mode: "sheet" | "nested", by: "at" | "node"): Promise<string> {
    if (REAL === undefined) throw new Error("skipped");
    const proc = Bun.spawn([await fixtureApp(), mode], { stdout: "pipe", stderr: "ignore" });
    const lines = proc.stdout.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const nextLine = async (): Promise<string> => {
      const deadline = Date.now() + CALL_MS;
      while (!text.includes("\n")) {
        const chunk = await Promise.race([
          lines.read(),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error("the fixture said nothing")), deadline - Date.now()),
          ),
        ]);
        if (chunk.done) throw new Error("the fixture ended");
        text += decoder.decode(chunk.value, { stream: true });
      }
      const at = text.indexOf("\n");
      const line = text.slice(0, at);
      text = text.slice(at + 1);
      return line;
    };
    const helper = spawnHelper([REAL]);
    const token = "contract-sheet-token";
    try {
      const window = /^window (\d+)$/.exec(await nextLine())?.[1];
      if (window === undefined) throw new Error("the fixture named no window");
      helper.send(
        request(1, {
          op: "arm",
          token,
          kind: "once",
          window,
          app: "SheetFixture",
          session: "contract-session",
          expiresInMs: 60_000,
        }),
      );
      resultOf(await helper.reply());
      const maxNodes = 100;
      helper.send(request(2, { op: "tree", window, maxNodes }));
      const tree = DesktopTreeResult.parse(resultOf(await helper.reply()));
      const node = tree.nodes.find((n) => n.role === "AXButton" && n.name === "削除");
      const b = node?.bounds;
      if (node === undefined || b === undefined) throw new Error("no 削除 button in the tree");
      const ref = {
        i: node.i,
        pid: tree.pid,
        role: node.role,
        name: node.name,
        bounds: b,
        maxNodes,
      };
      const click = (id: number, choice?: unknown): string =>
        request(id, {
          op: "input",
          token,
          window,
          input: {
            kind: "mouse",
            action: "click",
            x: b.x + b.w / 2,
            y: b.y + b.h / 2,
            ...(choice !== undefined ? { choice } : {}),
            ...(by === "node" ? { node: ref } : {}),
          },
        });
      helper.send(click(3));
      const refused = parseDesktopReply(JSON.stringify(await helper.reply()));
      const choice = refused !== null && !refused.ok ? refused.error.choice : undefined;
      expect(choice).toEqual({
        dialog: expect.any(String),
        buttons: 3,
        presses: [{ label: "削除", id: "action-button-3", default: false, cancel: false }],
        text: expect.stringContaining("この書類を保存しますか?"),
      });
      const { text: _, ...named } = choice ?? { text: "" };
      helper.send(click(4, named));
      resultOf(await helper.reply());
      return await nextLine();
    } finally {
      helper.kill();
      proc.kill();
    }
  }

  // Mutation: compare window numbers only, at either gate → `not_focused` or
  // `covered`, nothing is pressed → red (the helper of 2026-12-18 is red here).
  test("a click at a point lands on the sheet's button", async () => {
    expect(await clickDelete("sheet", "at")).toBe("pressed 削除");
  }, 120_000);

  test("a click at a point lands on a sheet of a sheet", async () => {
    expect(await clickDelete("nested", "at")).toBe("pressed 削除");
  }, 120_000);

  test("a click by node lands on the sheet's button", async () => {
    expect(await clickDelete("sheet", "node")).toBe("pressed 削除");
  }, 120_000);
});
