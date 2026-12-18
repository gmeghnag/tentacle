import { appendFileSync, readFileSync } from "node:fs";
import { DESKTOP_HELPER_PROTOCOL } from "@tentacle/tools";

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

/** The windows this fake "has": id → app. A real id is a decimal CGWindowID. */
const WINDOWS: Readonly<Record<string, string>> = {
  "w-notes": "Notes",
  "w-chrome": "Google Chrome",
};

/** The picture a `shot` answers: `FAKE_DESKTOP_SHOT` (a PNG file), else one pixel. */
const picture = (): { data: string; width: number; height: number } => {
  const path = process.env.FAKE_DESKTOP_SHOT;
  if (path === undefined || path === "") return { data: PNG, width: 1, height: 1 };
  const bytes = readFileSync(path);
  // A PNG's IHDR: width and height at bytes 16 and 20.
  return {
    data: bytes.toString("base64"),
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
  };
};

/** OD6: the page the fake's browser window reports (`FAKE_DESKTOP_URL`), else none. */
const PAGE_URL = process.env.FAKE_DESKTOP_URL ?? "";
/**
 * Review round 1, finding 1: the page BECOMES a vault after a `tree` is read —
 * the tree ask's own race, which the journey must cross too.
 */
const BECOME_VAULT_AFTER_TREE = process.env.FAKE_DESKTOP_BECOME_VAULT_AFTER_TREE === "1";
const VAULT_URL = "https://vault.bitwarden.com/#/vault";
let pageUrl = PAGE_URL;

const mode = process.env.FAKE_DESKTOP ?? "ok";
const write = (value: unknown): void => {
  process.stdout.write(`${JSON.stringify(value)}\n`);
};

/** The probe's own grant report (D2 decision 3): both true unless a mode says otherwise. */
const grants = mode === "no-grant-ax" ? { screenRecording: true, accessibility: false } : null;

/** d3b (O4): the two controls a live kill switch needs; `no-controls` has neither. */
const controls = (): { hotkey: boolean; inputTap: boolean } =>
  mode === "no-controls" ? { hotkey: false, inputTap: false } : { hotkey: true, inputTap: true };

/**
 * The token set the real helper keeps (d3b): token → the session it belongs to.
 * A token is armed only by TS, for one session at a time.
 */
const tokens = new Map<string, string>();

/** A person's indicator act owed to the next request (see the arm case). */
let pendingEvent = "";

/** One line per request this fake ACCEPTED, so a test can prove one was never sent. */
const opLog = (op: string, extra = ""): void => {
  const path = process.env.FAKE_DESKTOP_LOG;
  if (path === undefined || path === "") return;
  try {
    appendFileSync(path, `${op}${extra === "" ? "" : ` ${extra}`}\n`);
  } catch {
    // a log that cannot be written is not a protocol failure
  }
};

/** A crash mode must not eat its own last line: flush before exiting. */
const exitAfterFlush = (): void => {
  const out = process.stdout as unknown as { flush?: () => void };
  out.flush?.();
  setTimeout(() => process.exit(0), 30);
};

process.stderr.write(`fake-desktop-helper: ${mode}\n`);

let answered = 0;

function handle(line: string): boolean {
  let request: {
    id?: unknown;
    op?: unknown;
    window?: unknown;
    token?: unknown;
    session?: unknown;
    input?: unknown;
  };
  try {
    request = JSON.parse(line) as typeof request;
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
    // A NEWER helper (d3b: one protocol past ours), so a mixed pair fails cleanly.
    write({
      id,
      ok: true,
      result: { protocol: DESKTOP_HELPER_PROTOCOL + 1, os: "darwin", state: "ok" },
    });
    return true;
  }
  if (mode === "locked") {
    write({
      id,
      ok: true,
      result: { protocol: DESKTOP_HELPER_PROTOCOL, os: "darwin", state: "locked" },
    });
    return true;
  }
  const ok = (result: unknown): void => write({ id, ok: true, result });
  const refuse = (code: string, message: string): void =>
    write({ id, ok: false, error: { code, message } });
  const token = typeof request.token === "string" ? request.token : "";
  const session = typeof request.session === "string" ? request.session : "";
  /** The token set's rule for every ACTING op (d3b): no token, no action. */
  const held = (): boolean => {
    if (token !== "" && tokens.has(token)) return true;
    refuse("not_armed", "kill switch unavailable");
    return false;
  };
  const asked = typeof request.window === "string" ? request.window : "";
  const askedApp = WINDOWS[asked];
  // A stop or a +10 min is a PERSON's act on the indicator, which exists only
  // once a token is armed: the first request after the arm delivers it (a real
  // helper's event tap fires on its own thread, later than the arm's reply).
  if (pendingEvent !== "" && request.op !== "arm") {
    const heldToken = [...tokens.keys()][0] ?? token;
    if (pendingEvent === "stop-after-arm") {
      tokens.clear();
      write({ event: "stopped", token: heldToken, reason: "hotkey" });
    } else {
      write({ event: "extend", token: heldToken });
    }
    pendingEvent = "";
  }
  switch (request.op) {
    case "probe":
      if (grants !== null) {
        ok({
          protocol: DESKTOP_HELPER_PROTOCOL,
          os: "darwin",
          state: "no_permission",
          detail: "Accessibility",
          grants,
        });
        break;
      }
      ok({
        protocol: DESKTOP_HELPER_PROTOCOL,
        // A test may claim another host (feat d5, OD13): the daemon must take the
        // chord table from THIS answer, never from its own `process.platform`.
        os: process.env.FAKE_DESKTOP_OS ?? "darwin",
        state: "ok",
        grants: { screenRecording: true, accessibility: true },
        controls: controls(),
        // feat/never-capture-origins OD6: this fake can say which page a window shows.
        // `FAKE_DESKTOP_NO_PAGE`: a helper from before that op.
        ...(process.env.FAKE_DESKTOP_NO_PAGE === "1" ? {} : { page: true }),
        // Live video (flow 51b): advertised only when asked, so every other user
        // of this fake keeps the thumbnail.
        ...(process.env.FAKE_DESKTOP_STREAM === "1" ? { stream: true } : {}),
        extra: "dropped by the strip schema",
      });
      break;
    case "arm": {
      // O13 (d3b): nothing is armed on a helper nothing can stop.
      if (!controls().hotkey || !controls().inputTap) {
        refuse("not_armed", "kill switch unavailable");
        break;
      }
      const owner = tokens.get(token);
      if (owner !== undefined && owner !== session) {
        refuse("busy", "armed for another session");
        break;
      }
      // ONE session at a time, whatever the token: a second session's arm is
      // `busy` until the first is disarmed or the person stops it.
      if ([...tokens.values()].some((held) => held !== session)) {
        refuse("busy", "armed for another session");
        break;
      }
      // A re-arm of a token this session already holds is an UPDATE (a new expiry).
      tokens.set(token, session);
      opLog("arm", `${token} ${session}`);
      ok({ token });
      if (mode === "stop-after-arm" || mode === "extend-after-arm") pendingEvent = mode;
      break;
    }
    case "disarm":
      tokens.delete(token);
      opLog("disarm", token);
      ok({});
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
      ok({ window: asked, app: askedApp, ...picture() });
      break;
    // feat/never-capture-origins OD6: which page a browser window shows. A read
    // op (no token); `pages` empty when the test names none.
    case "page":
      if (askedApp === undefined) {
        refuse("no_such_window", `${asked} is gone`);
        break;
      }
      ok({
        window: asked,
        app: askedApp,
        title: askedApp === "Google Chrome" ? "example.com" : "Notes — scratch",
        pages: askedApp === "Google Chrome" && pageUrl !== "" ? [pageUrl] : [],
      });
      break;
    case "tree":
      if (askedApp === undefined) {
        write({ id, ok: false, error: { code: "no_such_window", message: `${asked} is gone` } });
        break;
      }
      ok({
        window: asked,
        app: askedApp,
        pid: 4242,
        nodes: [
          { i: 0, depth: 0, role: "window", name: askedApp },
          // A password field: `password: true` and NO value (D1 defence in depth).
          { i: 1, depth: 1, role: "AXSecureTextField", name: "Password", password: true },
        ],
        truncated: false,
      });
      if (BECOME_VAULT_AFTER_TREE) pageUrl = VAULT_URL;
      break;
    // ---- the ACTING ops (d3b): every one needs a token this helper holds ----
    case "input":
      if (!held()) break;
      // The ATTEMPT is logged before anything else: a retried `input` logs twice,
      // which is exactly what d3b's no-retry test reads.
      opLog("input", `${token} ${asked}`);
      if (mode === "hang-input") break; // never answer: the link's deadline fires
      if (mode === "crash-on-input") return false; // the child dies mid-op
      if (mode === "dialog") {
        // fix/desktop-sheet-dialog D3: a dialog button nobody was told about.
        const discard = { label: "Delete", id: "DontSaveButton", default: false, cancel: false };
        const sheet = { dialog: "save-panel", buttons: 3, presses: [discard] };
        const choice = { ...sheet, text: "Keep this document?", done: 1 };
        write({ id, ok: false, error: { code: "dialog_choice", message: "", choice } });
        break;
      }
      if (askedApp === undefined) {
        refuse("no_such_window", `${asked} is gone`);
        break;
      }
      ok({ window: asked, app: askedApp });
      break;
    case "focus":
      if (!held()) break;
      opLog("focus", `${token} ${asked}`);
      ok({ window: asked, app: askedApp ?? "" });
      break;
    case "close":
      if (!held()) break;
      opLog("close", `${token} ${asked}`);
      ok({ window: asked });
      break;
    case "launch":
      if (!held()) break;
      opLog("launch", token);
      ok({});
      break;
    case "clipboard_read":
      if (!held()) break;
      opLog("clipboard_read", token);
      ok({ text: "CLIPBOARD-PLANTED" });
      break;
    case "clipboard_write":
      if (!held()) break;
      opLog("clipboard_write", token);
      ok({});
      break;
    // ---- live video (docs/feat/live-lv1c.md) ----
    case "stream_start":
      if (!held()) break;
      opLog("stream_start", token);
      if (mode === "hang-stream") break; // never answer: the link's deadline fires
      ok({ answer: "v=0 fake answer" });
      break;
    case "stream_stop":
      // Idempotent, no live token needed (OD-C5).
      opLog("stream_stop", token);
      ok({});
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
