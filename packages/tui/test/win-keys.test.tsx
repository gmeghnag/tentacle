/**
 * docs/fix/windows-tui-keys A — Ctrl+Backspace on Windows
 * (fix/windows-tui-keys). The Windows console's VT input sends `0x7f` for plain
 * Backspace and `0x08` for Ctrl+Backspace, so on win32 a BARE `0x08` must delete
 * the previous word — while on every other platform it keeps deleting one char
 * (Ctrl+H, or a terminal that sends `^H` for Backspace), and the meta rows
 * (Option/Alt+Backspace) are unchanged everywhere.
 *
 * The platform is passed as DATA (`hostPlatform`, `InputContext.platform`): no
 * `process.platform` conditional or skip here (scripts/test/posix-only.test.ts).
 * Bytes go through Ink's OWN parser (`useInput`), as the Repro did, so the table
 * pins the byte→key mapping and the routing together.
 */
import { describe, expect, test } from "bun:test";
import { PermissionBroker, type PermissionRequest } from "@tentacle/core";
import { Text, useInput } from "ink";
import { render } from "ink-testing-library";
import { App, type SessionController } from "../src/App.tsx";
import { type InputAction, resolveLineInput } from "../src/input-actions.ts";
import { inertSession } from "./session-stub.ts";

// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping ANSI SGR codes
const strip = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, "");

/** Poll the condition the next assertion reads; a timeout THROWS (AGENTS §9). */
async function until(done: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400; i += 1) {
    if (done()) {
      return;
    }
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/**
 * Let Ink mount: `useInput` subscribes on an internal emitter in an effect, so a
 * chunk written before it is dropped. The repo's app tests all mount this way
 * (`permission-reply-app.test.tsx`); every CONDITION below is then polled, never
 * slept on.
 */
const settled = (): Promise<void> => new Promise((r) => setTimeout(r, 40));

const DEL_BACK: InputAction = { kind: "deleteBack" };
const DEL_WORD: InputAction = { kind: "deleteWord", dir: -1 };

/** One chunk through Ink's parser, resolved by the real router. */
function Probe({ platform, seen }: { platform: string; seen: InputAction[] }) {
  useInput((char, key) => {
    seen.push(resolveLineInput(char, key, { value: "one two", cursor: 7, platform }));
  });
  return <Text>x</Text>;
}

/** The action a byte sequence produces on `platform` (re-written until it lands). */
async function actionFor(platform: string, bytes: string): Promise<InputAction | undefined> {
  const seen: InputAction[] = [];
  const app = render(<Probe platform={platform} seen={seen} />);
  try {
    for (let i = 0; i < 100 && seen.length === 0; i += 1) {
      app.stdin.write(bytes);
      await new Promise((r) => setTimeout(r, 5));
    }
    if (seen.length === 0) {
      throw new Error(`no key delivered for ${JSON.stringify(bytes)}`);
    }
    return seen[0];
  } finally {
    app.unmount();
  }
}

const PLATFORMS = ["win32", "darwin", "linux"] as const;

const TABLE: readonly { bytes: string; name: string; win32: InputAction; other: InputAction }[] = [
  { bytes: "\x7f", name: "7f (plain Backspace)", win32: DEL_BACK, other: DEL_BACK },
  { bytes: "\b", name: "08 (Ctrl+Backspace)", win32: DEL_WORD, other: DEL_BACK },
  { bytes: "\x1b\x7f", name: "1b 7f (Alt+Backspace)", win32: DEL_WORD, other: DEL_WORD },
  { bytes: "\x1b\b", name: "1b 08 (Alt+Ctrl+Backspace)", win32: DEL_WORD, other: DEL_WORD },
  { bytes: "\x17", name: "17 (Ctrl+W)", win32: DEL_WORD, other: DEL_WORD },
];

describe("the Backspace byte table, per platform", () => {
  for (const row of TABLE) {
    for (const platform of PLATFORMS) {
      test(`${row.name} on ${platform}`, async () => {
        expect(await actionFor(platform, row.bytes)).toEqual(
          platform === "win32" ? row.win32 : row.other,
        );
      });
    }
  }
});

// --- the App seam: the routing sees the host platform the App was given ------

const noTurn: SessionController = {
  ...inertSession(),
  async *send() {
    yield { type: "turn_end", reason: "end_turn" };
  },
};

const REQ: PermissionRequest = {
  tool: "shell",
  level: "ask",
  title: "Run a shell command",
  detail: "rm -rf build",
  input: {},
  reply: { maxChars: 2000 },
};

/** The input line's row: the one carrying the draft (SGR stripped). */
function draftRow(frame: string): string {
  const rows = strip(frame).split("\n");
  const row = rows.find((r) => r.includes("one"));
  if (row === undefined) {
    throw new Error(`no input row in frame:\n${rows.join("\n")}`);
  }
  return row.trimEnd();
}

describe("the App hands the host platform to the router", () => {
  test("win32: 7f deletes one char, 08 deletes the previous word", async () => {
    const app = render(
      <App
        createSession={() => noTurn}
        permissions={new PermissionBroker()}
        model="m"
        cwd="/tmp/work"
        hostPlatform="win32"
      />,
    );
    try {
      await settled();
      app.stdin.write("one two");
      await until(() => draftRow(app.lastFrame() ?? "").endsWith("one two"), "the typed draft");
      app.stdin.write("\x7f");
      await until(() => draftRow(app.lastFrame() ?? "").endsWith("one tw"), "one char gone");
      app.stdin.write("\b");
      await until(() => draftRow(app.lastFrame() ?? "").endsWith("one"), "the word gone");
    } finally {
      app.unmount();
    }
  });

  test("darwin: 08 still deletes one char", async () => {
    const app = render(
      <App
        createSession={() => noTurn}
        permissions={new PermissionBroker()}
        model="m"
        cwd="/tmp/work"
        hostPlatform="darwin"
      />,
    );
    try {
      await settled();
      app.stdin.write("one two");
      await until(() => draftRow(app.lastFrame() ?? "").endsWith("one two"), "the typed draft");
      app.stdin.write("\x7f");
      await until(() => draftRow(app.lastFrame() ?? "").endsWith("one tw"), "one char gone");
      app.stdin.write("\b");
      await until(() => draftRow(app.lastFrame() ?? "").endsWith("one t"), "one char gone");
    } finally {
      app.unmount();
    }
  });

  /**
   * The permission reply field's context is built by `keys/layer-dialog.ts` from
   * the KeySnapshot, NOT by the line tail: a literal `process.platform` in
   * either place leaves one of the two editors on the old rule.
   */
  test("win32: the reply field's bare 08 deletes the previous word too", async () => {
    const permissions = new PermissionBroker();
    const app = render(
      <App
        createSession={() => noTurn}
        permissions={permissions}
        model="m"
        cwd="/tmp/work"
        hostPlatform="win32"
      />,
    );
    try {
      await settled();
      void permissions.request(REQ, { turnId: "own-1" });
      await until(() => (app.lastFrame() ?? "").includes("Run a shell command"), "the dialog");
      // The dialog's own render re-subscribes Ink's `useInput`; a chunk written
      // in that same tick is dropped (the repo's dialog tests mount the same
      // way). Every CONDITION below is polled.
      await settled();
      app.stdin.write("t");
      await until(() => (app.lastFrame() ?? "").includes("Tell the agent why"), "the reply field");
      app.stdin.write("one two");
      await until(() => draftRow(app.lastFrame() ?? "").endsWith("one two"), "the typed reply");
      app.stdin.write("\b");
      await until(
        () => draftRow(app.lastFrame() ?? "").endsWith("one"),
        "the word gone, not a char",
      );
    } finally {
      app.unmount();
    }
  });
});
