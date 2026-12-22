/**
 * feat/tui-inline-attachment: the image is a token in the input, not a row
 * above it. Frames are the real `App` through ink-testing-library (the
 * `app.test.tsx` pattern); the assertions are the ones the owner asked for:
 * the 📎 row is gone, the token is in the input, one Backspace removes it, the
 * model gets the tokens in place and the refs in token order, and the upload
 * progress moved to the status line.
 */
import { describe, expect, test } from "bun:test";
import type { AttachmentRef } from "@tentacle/core";
import { render } from "ink-testing-library";
import { App, type SessionController } from "../src/App.tsx";
import type { FileProbe, ProbedFile } from "../src/attach-files.ts";
import type { SessionEvent } from "../src/state.ts";
import { inertSession } from "./session-stub.ts";

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const ENTER = "\r";
const PASTE_START = "\u001b[200~";
const PASTE_END = "\u001b[201~";
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping ANSI SGR codes
const strip = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, "");

const PNG = new Uint8Array([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0,
  0,
]);
const PNG2 = new Uint8Array([...PNG, 1]);

function probeOf(files: Record<string, Uint8Array>): FileProbe {
  return {
    async read(path: string): Promise<ProbedFile | null> {
      const bytes = files[path];
      return bytes === undefined ? null : { kind: "file", size: bytes.length, bytes };
    },
  };
}

interface Sent {
  readonly prompt: string;
  readonly attachments: readonly AttachmentRef[] | undefined;
}

function fakeSession(
  opts: {
    readonly attach?: (
      bytes: Uint8Array,
      meta: { mimeType: string; name?: string },
      o?: { signal?: AbortSignal; onProgress?: (sent: number, size: number) => void },
    ) => Promise<AttachmentRef>;
  } = {},
): SessionController & {
  sent: Sent[];
  uploaded: { meta: { mimeType: string; name?: string } }[];
} {
  const sent: Sent[] = [];
  const uploaded: { meta: { mimeType: string; name?: string } }[] = [];
  return {
    ...inertSession(),
    sent,
    uploaded,
    send(prompt, _signal, o) {
      sent.push({ prompt, attachments: o?.attachments });
      return (async function* (): AsyncIterable<SessionEvent> {
        yield { type: "text", delta: "ok" };
        yield { type: "turn_end", reason: "end_turn" as never };
      })();
    },
    imageInput: () => ({ kind: "upload" as const, maxBytes: 4 * 1024 * 1024 }),
    attachImage: async (bytes, meta, o) => {
      if (opts.attach !== undefined) {
        return opts.attach(bytes, meta, o);
      }
      uploaded.push({ meta });
      const ref: AttachmentRef = {
        id: Array.from(bytes)
          .map((b) => b.toString(16).padStart(2, "0"))
          .join("")
          .padEnd(64, "0")
          .slice(0, 64),
        mimeType: meta.mimeType,
        size: bytes.length,
        ...(meta.name !== undefined ? { name: meta.name } : {}),
      };
      o?.onProgress?.(bytes.length, bytes.length);
      return ref;
    },
  };
}

function mount(
  session: SessionController,
  opts: { files?: Record<string, Uint8Array>; columns?: number } = {},
) {
  const app = render(
    <App
      createSession={() => session}
      model="m"
      cwd="/tmp/work"
      columns={opts.columns ?? 100}
      fileProbe={probeOf(opts.files ?? {})}
      home="/home/u"
      localCwd="/work"
    />,
  );
  const frame = (): string => strip(app.lastFrame() ?? "");
  const inputLine = (): string =>
    frame()
      .split("\n")
      .find((line) => line.includes("❯")) ?? "";
  const paste = async (text: string): Promise<void> => {
    app.stdin.write(`${PASTE_START}${text}${PASTE_END}`);
    await delay(150);
  };
  // The input box's content rows, from the `❯` row to the bottom rule.
  const inputRows = (): string[] => {
    const lines = frame().split("\n");
    const start = lines.findIndex((line) => line.includes("❯"));
    if (start < 0) return [];
    const rows: string[] = [];
    for (let i = start; i < lines.length; i++) {
      const line = lines[i] ?? "";
      if (line.startsWith("─")) break;
      rows.push(line);
    }
    return rows;
  };
  return { app, frame, inputLine, inputRows, paste };
}

const A = "/tmp/a.png";
const B = "/tmp/b.png";
const SHOT = "/Users/u/Desktop/Screenshot 2026-11-06 at 17.09.08.png";
const PUA_FIRST = "\uE000";
const PUA_BRANCH = "\uE0A0";
const PUA_FOLDER = "\uF115";

describe("tui-inline-attachment frames", () => {
  test("a pasted path is a token in the input, and the 📎 row is gone", async () => {
    const session = fakeSession();
    const m = mount(session, { files: { [A]: PNG } });
    await delay(40);
    await m.paste(A);
    expect(m.inputLine()).toContain("[a.png]");
    expect(m.frame()).not.toContain("📎");
    expect(m.frame()).not.toContain("a.png 29 B");
    expect(session.sent).toEqual([]);
    m.app.unmount();
  });

  test("two tokens are sent in TOKEN order, not paste order", async () => {
    const session = fakeSession();
    const m = mount(session, { files: { [A]: PNG, [B]: PNG2 } });
    await delay(40);
    await m.paste(A);
    // Move the cursor before the first token, then paste the second: the text
    // reads [b.png] [a.png] while the draft's chip list is [a, b].
    m.app.stdin.write("\u001b[D");
    await delay(60);
    await m.paste(B);
    expect(m.inputLine()).toContain("[b.png] [a.png]");
    m.app.stdin.write("\u001b[C"); // to the end, after the first token
    await delay(60);
    m.app.stdin.write(" look");
    await delay(40);
    m.app.stdin.write(ENTER);
    await delay(200);
    expect(session.sent).toHaveLength(1);
    expect(session.sent[0]?.prompt).toBe("[b.png] [a.png] look");
    expect(session.uploaded.map((u) => u.meta.name)).toEqual(["b.png", "a.png"]);
    expect(session.sent[0]?.attachments?.map((ref) => ref.name)).toEqual(["b.png", "a.png"]);
    m.app.unmount();
  });

  test("one Backspace removes the token and its image", async () => {
    const session = fakeSession();
    const m = mount(session, { files: { [A]: PNG } });
    await delay(40);
    await m.paste(A);
    expect(m.inputLine()).toContain("[a.png]");
    m.app.stdin.write("\x7f");
    await delay(100);
    expect(m.inputLine()).not.toContain("[a.png]");
    // The chip is gone too, not just its marker: a fresh paste of the same file
    // gets the plain label again (a leftover chip would make it `a.png #2`).
    await m.paste(A);
    expect(m.inputLine()).toContain("[a.png]");
    expect(m.inputLine()).not.toContain("#2");
    m.app.stdin.write("\x7f");
    await delay(100);
    m.app.stdin.write("hi");
    await delay(40);
    m.app.stdin.write(ENTER);
    await delay(180);
    expect(session.sent).toHaveLength(1);
    expect(session.sent[0]?.prompt).toBe("hi");
    expect(session.sent[0]?.attachments).toBeUndefined();
    expect(session.uploaded).toHaveLength(0);
    m.app.unmount();
  });

  test("Backspace deletes the letter before the cursor, not the token it is before", async () => {
    const session = fakeSession();
    const m = mount(session, { files: { [A]: PNG } });
    await delay(40);
    await m.paste(A);
    m.app.stdin.write(" rest");
    await delay(40);
    for (let k = 0; k < 6; k++) {
      m.app.stdin.write("\u001b[D");
      await delay(25);
    }
    m.app.stdin.write("see itt");
    await delay(40);
    expect(m.inputLine()).toContain("see itt[a.png] rest");
    m.app.stdin.write("\x7f");
    await delay(100);
    // The typo's last `t` goes; the token and its image stay.
    expect(m.inputLine()).toContain("see it[a.png] rest");
    m.app.stdin.write(ENTER);
    await delay(200);
    expect(session.sent[0]?.prompt).toBe("see it[a.png] rest");
    expect(session.sent[0]?.attachments?.map((ref) => ref.name)).toEqual(["a.png"]);
    m.app.unmount();
  });

  test("Ctrl+D deletes the token after the cursor", async () => {
    const session = fakeSession();
    const m = mount(session, { files: { [A]: PNG } });
    await delay(40);
    await m.paste(A);
    m.app.stdin.write("\u001b[D"); // before the token
    await delay(60);
    m.app.stdin.write("\x04"); // Ctrl+D: forward delete
    await delay(100);
    expect(m.inputLine()).not.toContain("[a.png]");
    m.app.stdin.write("hi");
    await delay(40);
    m.app.stdin.write(ENTER);
    await delay(200);
    expect(session.sent[0]?.prompt).toBe("hi");
    expect(session.sent[0]?.attachments).toBeUndefined();
    m.app.unmount();
  });

  test("pasted private-use glyphs stay visible and are sent intact", async () => {
    const session = fakeSession();
    const m = mount(session, { files: { [A]: PNG } });
    await delay(40);
    await m.paste(`main ${PUA_BRANCH} branch ${PUA_FOLDER} dir`);
    await m.paste(A);
    expect(m.inputLine()).toContain(`main ${PUA_BRANCH} branch ${PUA_FOLDER} dir`);
    expect(m.inputLine()).toContain("[a.png]");
    m.app.stdin.write(ENTER);
    await delay(200);
    expect(session.sent[0]?.prompt).toBe(`main ${PUA_BRANCH} branch ${PUA_FOLDER} dir [a.png]`);
    m.app.unmount();
  });

  test("a pasted U+E000 is not the marker the next attachment uses", async () => {
    const session = fakeSession();
    const m = mount(session, { files: { [A]: PNG } });
    await delay(40);
    await m.paste(PUA_FIRST);
    await m.paste(A);
    expect(m.inputLine()).toContain(PUA_FIRST);
    expect(m.inputLine()).toContain("[a.png]");
    m.app.stdin.write(ENTER);
    await delay(200);
    expect(session.sent[0]?.prompt).toBe(`${PUA_FIRST} [a.png]`);
    m.app.unmount();
  });

  test("history recalls the visible [label] text, not a dead marker", async () => {
    const session = fakeSession();
    const m = mount(session, { files: { [A]: PNG } });
    await delay(40);
    await m.paste(A);
    m.app.stdin.write(" look");
    await delay(40);
    m.app.stdin.write(ENTER);
    await delay(250);
    m.app.stdin.write("\u001b[A");
    await delay(80);
    expect(m.inputLine()).toContain("[a.png] look");
    m.app.stdin.write("!");
    await delay(40);
    m.app.stdin.write(ENTER);
    await delay(250);
    expect(session.sent[1]?.prompt).toBe("[a.png] look!");
    m.app.unmount();
  });

  test("up/down keeps the visual column across a token", async () => {
    const session = fakeSession();
    const m = mount(session, { files: { [A]: PNG }, columns: 80 });
    await delay(40);
    m.app.stdin.write("abcdefghij");
    await delay(40);
    await m.paste(A); // "abcdefghij [a.png]" (one display row)
    m.app.stdin.write("\\");
    await delay(40);
    m.app.stdin.write(ENTER); // newline
    await delay(40);
    m.app.stdin.write("abcdefghijklmnopqrstuvwxyz");
    await delay(40);
    m.app.stdin.write("\u001b[A"); // to the end of line 1
    await delay(60);
    m.app.stdin.write("\x05"); // Ctrl+E: end of line, reset the desired column
    await delay(40);
    m.app.stdin.write("\u001b[B"); // down: the same VISUAL column
    await delay(60);
    m.app.stdin.write("X");
    await delay(60);
    expect(m.frame()).toContain("abcdefghijklmnopqrXstuvwxyz");
    m.app.unmount();
  });

  test("a narrow terminal wraps the token whole", async () => {
    const session = fakeSession();
    const m = mount(session, { files: { [A]: PNG }, columns: 20 });
    await delay(40);
    m.app.stdin.write("abcdefghijkl");
    await delay(60);
    await m.paste(A);
    const lines = m.frame().split("\n");
    const tokenLine = lines.find((line) => line.includes("[a.png]"));
    expect(tokenLine).toBeDefined();
    expect(tokenLine?.trim()).toBe("[a.png]");
    m.app.unmount();
  });

  test("below 29 columns a long token shortens whole and the box height follows it", async () => {
    for (const columns of [24, 16]) {
      const session = fakeSession();
      const m = mount(session, { files: { [SHOT]: PNG }, columns });
      await delay(40);
      m.app.stdin.write("ab ");
      await delay(40);
      await m.paste(`'${SHOT}'`);
      const rows = m.inputRows();
      // 24 columns fit `ab [Screenshot…]` on one row; 16 wrap the token whole
      // onto the second row. Neither splits the label, and the rendered rows
      // are exactly what the layout measured.
      expect(rows).toHaveLength(columns === 24 ? 1 : 2);
      expect(rows.at(-1)).toContain("[Screenshot…]");
      expect(rows.join("\n")).not.toContain("17.09.08");
      m.app.unmount();
    }
  });

  test("upload progress is on the status line, not in the input box", async () => {
    const release: (() => void)[] = [];
    const session = fakeSession({
      attach: async (bytes, meta, o) => {
        o?.onProgress?.(Math.floor(bytes.length / 2), bytes.length);
        await new Promise<void>((resolve) => release.push(resolve));
        return {
          id: "c".repeat(64),
          mimeType: meta.mimeType,
          size: bytes.length,
          ...(meta.name !== undefined ? { name: meta.name } : {}),
        };
      },
    });
    const m = mount(session, { files: { [A]: PNG } });
    await delay(40);
    await m.paste(A);
    m.app.stdin.write(" x");
    await delay(40);
    m.app.stdin.write(ENTER);
    await delay(150);
    const lines = m.frame().split("\n");
    expect(lines.at(-1)).toMatch(/uploading a\.png \d+% \(1\/1\)/);
    expect(m.frame()).not.toContain("📎");
    for (const done of release.splice(0)) done();
    await delay(150);
    m.app.unmount();
  });
});
