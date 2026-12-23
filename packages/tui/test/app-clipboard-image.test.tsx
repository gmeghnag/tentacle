/**
 * feat/tui-clipboard-image — an image-only clipboard reaches the TUI as an
 * EMPTY bracketed paste (Windows Terminal) or as an empty Ctrl+V text read.
 * The App must read the image, hand the temp PNG to the existing attachment
 * route, and show a notice when the clipboard has nothing usable.
 *
 * The session and the disk are fakes; the real `App`, key layers, attachment
 * route and frame are exercised (the `app.test.tsx` pattern).
 */
import { describe, expect, test } from "bun:test";
import type { AttachmentRef } from "@tentacle/core";
import { render } from "ink-testing-library";
import { App, type SessionController } from "../src/App.tsx";
import type { FileProbe, ProbedFile } from "../src/attach-files.ts";
import { NOTHING_TO_PASTE } from "../src/paste.ts";
import type { SessionEvent } from "../src/state.ts";
import { inertSession } from "./session-stub.ts";

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const PASTE_START = "\u001b[200~";
const PASTE_END = "\u001b[201~";
const CTRL_V = "\u0016";
// A space on purpose: a Windows temp dir can be under `C:\Users\John Doe\…`.
const CLIP = "/tmp/tentacle clipboard/clip.png";

const PNG = new Uint8Array([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0,
  0,
]);

function probeOf(files: Record<string, Uint8Array>): FileProbe {
  return {
    async read(path: string): Promise<ProbedFile | null> {
      const bytes = files[path];
      return bytes === undefined ? null : { kind: "file", size: bytes.length, bytes };
    },
  };
}

function fakeSession(): SessionController {
  return {
    ...inertSession(),
    send() {
      return (async function* (): AsyncIterable<SessionEvent> {
        yield { type: "text", delta: "ok" };
        yield { type: "turn_end", reason: "end_turn" as never };
      })();
    },
    imageInput: () => ({ kind: "upload" as const, maxBytes: 4 * 1024 * 1024 }),
    async attachImage(bytes: Uint8Array, meta: { mimeType: string; name?: string }) {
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
      return ref;
    },
  };
}

interface MountOpts {
  readonly files?: Record<string, Uint8Array>;
  readonly paste?: () => Promise<string>;
  readonly pasteImage?: () => Promise<string | null>;
}

function mount(opts: MountOpts = {}) {
  const app = render(
    <App
      createSession={() => fakeSession()}
      model="m"
      cwd="/tmp/work"
      columns={100}
      fileProbe={probeOf(opts.files ?? { [CLIP]: PNG })}
      home="/home/u"
      localCwd="/work"
      {...(opts.paste !== undefined ? { paste: opts.paste } : {})}
      {...(opts.pasteImage !== undefined ? { pasteImage: opts.pasteImage } : {})}
    />,
  );
  const frame = (): string => app.lastFrame() ?? "";
  const inputLine = (): string =>
    frame()
      .split("\n")
      .find((line) => line.includes("❯")) ?? "";
  return { app, frame, inputLine };
}

describe("clipboard image paste", () => {
  test("an EMPTY bracketed paste reads the image and inserts its [clip.png] token", async () => {
    let reads = 0;
    const m = mount({
      pasteImage: async () => {
        reads += 1;
        return CLIP;
      },
    });
    await delay(40);
    m.app.stdin.write(`${PASTE_START}${PASTE_END}`);
    await delay(150);
    expect(reads).toBe(1);
    expect(m.inputLine()).toContain("[clip.png]");
    m.app.unmount();
  });

  test("an empty paste with no clipboard image shows the notice, not silence", async () => {
    const m = mount({ pasteImage: async () => null });
    await delay(40);
    m.app.stdin.write(`${PASTE_START}${PASTE_END}`);
    await delay(150);
    expect(m.frame()).toContain(NOTHING_TO_PASTE);
    expect(m.inputLine()).not.toContain("[clip.png]");
    m.app.unmount();
  });

  test("Ctrl+V with an empty text read reads the image too", async () => {
    let reads = 0;
    const m = mount({
      paste: async () => "",
      pasteImage: async () => {
        reads += 1;
        return CLIP;
      },
    });
    await delay(40);
    m.app.stdin.write(CTRL_V);
    await delay(150);
    expect(reads).toBe(1);
    expect(m.inputLine()).toContain("[clip.png]");
    m.app.unmount();
  });

  test("a non-empty text paste never reads the clipboard image", async () => {
    let reads = 0;
    const m = mount({
      pasteImage: async () => {
        reads += 1;
        return CLIP;
      },
    });
    await delay(40);
    m.app.stdin.write(`${PASTE_START}hello${PASTE_END}`);
    await delay(150);
    expect(reads).toBe(0);
    expect(m.inputLine()).toContain("hello");
    m.app.unmount();
  });
});
