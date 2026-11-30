/**
 * The desktop helper, faked for `packages/cli/test/desktop-link.test.ts`
 * (docs/feat/desktop-control-d1.md B/Tests) and the wire contract
 * (`desktop-helper-contract.test.ts`, D2): a real child process speaking the
 * real wire protocol, its behaviour picked by `FAKE_DESKTOP`. Run by `bun`;
 * never installed anywhere (D1 ships no native helper).
 *
 * Modes: ok (default), locked, no-grant-ax, mismatch, hang, garbage, oversize,
 * crash-after-1, crash-after-2, shot-error. Everything it prints is one JSON
 * line on stdout; the marker it prints on stderr is how the link test proves the
 * log file received it.
 *
 * It answers FACTS the way the real helper does, not the way the link finds
 * convenient: `shot`/`tree` echo the window that was ASKED for (an id it does
 * not have is `no_such_window`), and a tree carries a password node with no
 * `value` — otherwise the contract table would pass on a fibbing fake.
 */
// A module, so a top-level `await` is legal (and nothing here is a script).
export {};

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

/** The windows this fake "has": id → app. A real id is a decimal CGWindowID. */
const WINDOWS: Readonly<Record<string, string>> = {
  "w-notes": "Notes",
  "w-chrome": "Google Chrome",
};

const mode = process.env.FAKE_DESKTOP ?? "ok";
const write = (value: unknown): void => {
  process.stdout.write(`${JSON.stringify(value)}\n`);
};

/** The probe's own grant report (D2 decision 3): both true unless a mode says otherwise. */
const grants = mode === "no-grant-ax" ? { screenRecording: true, accessibility: false } : null;

/** A crash mode must not eat its own last line: flush before exiting. */
const exitAfterFlush = (): void => {
  const out = process.stdout as unknown as { flush?: () => void };
  out.flush?.();
  setTimeout(() => process.exit(0), 30);
};

process.stderr.write(`fake-desktop-helper: ${mode}\n`);

let answered = 0;

function handle(line: string): boolean {
  let request: { id?: unknown; op?: unknown; window?: unknown };
  try {
    request = JSON.parse(line) as { id?: unknown; op?: unknown; window?: unknown };
  } catch {
    // An unparseable line has no id: answer id 0 and keep serving (the real
    // helper does the same — one bad frame must not kill the daemon's child).
    write({ id: 0, ok: false, error: { code: "bad_request", message: "unparseable line" } });
    return true;
  }
  const id = typeof request.id === "number" ? request.id : 0;
  answered += 1;
  if (mode === "hang") return true;
  if (mode === "garbage") {
    process.stdout.write("{not json\n");
    return true;
  }
  if (mode === "oversize") {
    process.stdout.write(
      `${JSON.stringify({ id, ok: true, result: { pad: "x".repeat(4 * 1024) } })}\n`,
    );
    return true;
  }
  if (mode === "mismatch") {
    write({ id, ok: true, result: { protocol: 2, os: "darwin", state: "ok" } });
    return true;
  }
  if (mode === "locked") {
    write({ id, ok: true, result: { protocol: 1, os: "darwin", state: "locked" } });
    return true;
  }
  const ok = (result: unknown): void => write({ id, ok: true, result });
  const asked = typeof request.window === "string" ? request.window : "";
  const askedApp = WINDOWS[asked];
  switch (request.op) {
    case "probe":
      if (grants !== null) {
        ok({
          protocol: 1,
          os: "darwin",
          state: "no_permission",
          detail: "Accessibility",
          grants,
        });
        break;
      }
      ok({
        protocol: 1,
        os: "darwin",
        state: "ok",
        grants: { screenRecording: true, accessibility: true },
        extra: "dropped by the strip schema",
      });
      break;
    case "windows":
      ok({
        windows: [
          {
            id: "w-notes",
            app: "Notes",
            title: "Notes — scratch",
            bounds: { x: 0, y: 0, w: 800, h: 600 },
            focused: true,
            minimized: false,
          },
          {
            id: "w-chrome",
            app: "Google Chrome",
            title: "example.com",
            bounds: { x: 810, y: 0, w: 1200, h: 900 },
            focused: false,
            minimized: true,
          },
        ],
        displays: [{ id: "d1", bounds: { x: 0, y: 0, w: 1920, h: 1080 }, scale: 2 }],
      });
      break;
    case "shot":
      if (mode === "shot-error" || askedApp === undefined) {
        write({
          id,
          ok: false,
          error: { code: "no_such_window", message: `${asked === "" ? "no id" : asked} is gone` },
        });
        break;
      }
      ok({ window: asked, app: askedApp, data: PNG, width: 1, height: 1 });
      break;
    case "tree":
      if (askedApp === undefined) {
        write({ id, ok: false, error: { code: "no_such_window", message: `${asked} is gone` } });
        break;
      }
      ok({
        window: asked,
        app: askedApp,
        nodes: [
          { i: 0, depth: 0, role: "window", name: askedApp },
          // A password field: `password: true` and NO value (D1 defence in depth).
          { i: 1, depth: 1, role: "AXSecureTextField", name: "Password", password: true },
        ],
        truncated: false,
      });
      break;
    default:
      write({
        id,
        ok: false,
        error: { code: "bad_request", message: `unknown op ${String(request.op)}` },
      });
  }
  if (mode === "crash-after-1" && answered >= 1) {
    return false;
  }
  if (mode === "crash-after-2" && answered >= 2) return false;
  return true;
}

const decoder = new TextDecoder();
let buffer = "";
// `getReader()`, not `for await`: the async-iterator method on `ReadableStream`
// is a lib/bun-types detail, while `read()` is plain WHATWG everywhere.
let reading = true;
const reader = Bun.stdin.stream().getReader();
while (reading) {
  const { done, value } = await reader.read();
  if (done) break;
  buffer += decoder.decode(value, { stream: true });
  const lines = buffer.split("\n");
  buffer = lines.pop() ?? "";
  for (const line of lines) {
    if (line.trim() === "") continue;
    if (!handle(line)) {
      reading = false;
      break;
    }
  }
}
if (!reading) exitAfterFlush();
