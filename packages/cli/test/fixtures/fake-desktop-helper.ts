import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DESKTOP_HELPER_PROTOCOL } from "@tentacle/tools";

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

/** The windows this fake "has": id → app. A real id is a decimal CGWindowID. */
const WINDOWS: Readonly<Record<string, string>> = {
  "w-notes": "Notes",
  "w-chrome": "Google Chrome",
};

/** What each app is, as the real helper always says. */
const IDENTITIES: Readonly<Record<string, unknown>> = {
  Notes: { id: "com.apple.Notes", file: "Notes" },
  "Google Chrome": { id: "com.google.Chrome", file: "Google Chrome", web: true },
  Mail: { id: "com.apple.mail", file: "Mail" },
  Terminal: { id: "com.apple.Terminal", file: "Terminal" },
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
/**
 * Review round 9: the person moves the browser while the tools wait. A file holds the
 * address (read on every op). A look taken of the vault gives its secret, and the browser
 * leaves it right after: only a check BEFORE the look can tell.
 */
const URL_FILE = process.env.FAKE_DESKTOP_URL_FILE ?? "";
const pageNow = (): string => (URL_FILE === "" ? pageUrl : readFileSync(URL_FILE, "utf8"));
const lookedAt = (askedApp: string | undefined): boolean => {
  if (URL_FILE === "" || askedApp !== "Google Chrome" || pageNow() !== VAULT_URL) return false;
  writeFileSync(URL_FILE, "https://notes.example/page");
  return true;
};

/** How long nobody has touched this computer: a file the test rewrites, else a second. */
const IDLE_FILE = process.env.FAKE_DESKTOP_IDLE_FILE ?? "";
const idleMs = (): number => (IDLE_FILE === "" ? 1_000 : Number(readFileSync(IDLE_FILE, "utf8")));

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

// ---- a person's own view (flow 51c, docs/feat/desktop-live-view-phone.md step D) ----
// Everything here is behind `FAKE_DESKTOP_VIEW=1`: no other user of this fake changes.

const views = process.env.FAKE_DESKTOP_VIEW === "1";
/**
 * Flow 51d (docs/fix/live-video-encoder.md): a LEASE's picture is REAL (the same sender),
 * and a person's `touch` does what the Mac helper does at a keystroke: the acting token
 * goes, the stream and a hold stay (a view-latch hold, dropped only by `disarm`), and
 * `stopped{user-input}` says so. `FAKE_DESKTOP_PAUSE=1` makes the helper one that pauses.
 */
const kept = process.env.FAKE_DESKTOP_KEPT === "1";
const pauses = process.env.FAKE_DESKTOP_PAUSE === "1";
/** feat/desktop-whole-pc P1: a helper that also judges by the open questions (`asking`). */
const judges = process.env.FAKE_DESKTOP_JUDGE === "1";
/** Tokens whose picture the helper keeps after a touch: no acting right, the stream goes on. */
const holds = new Set<string>();
/** A person's view-only tokens, in their OWN set as in the real helper: they never act. */
const viewTokens = new Set<string>();
const VIEW_WINDOWS: readonly (readonly [id: string, app: string, title: string])[] = [
  ["w-mail", "Mail", "Inbox"],
  ["w-mail-2", "Mail", "Trip to the lake"],
  ["w-terminal", "Terminal", "build — zsh"],
];

/** The running sender: `FAKE_DESKTOP_SENDER` (a program) plays `FAKE_DESKTOP_VIDEO`. */
let sender: { token: string; stop: () => void } | null = null;
function stopSender(): void {
  sender?.stop();
  sender = null;
}

/** Start the sender on the phone's offer; its one answer line, or `null`. */
async function startSender(token: string, offer: string): Promise<string | null> {
  stopSender();
  const program = process.env.FAKE_DESKTOP_SENDER ?? "";
  if (program === "") return null;
  const child = Bun.spawn([program, "-test.run", "^TestE2ESender$"], {
    // Its `TestMain` builds the sidecar first, which works only from its module.
    cwd: join(import.meta.dir, "..", "..", "..", "..", "native", "media-sidecar"),
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit", // the helper's log
    env: { ...process.env, TENTACLE_E2E_SENDER: process.env.FAKE_DESKTOP_VIDEO ?? "" },
  });
  // Its input closing ends it, and it cleans up after itself; a kill would not.
  sender = { token, stop: () => void child.stdin.end() };
  child.stdin.write(`${JSON.stringify({ sdp: offer })}\n`);
  child.stdin.flush();
  const out = child.stdout.getReader();
  const text = new TextDecoder();
  let seen = "";
  for (;;) {
    const { done, value } = await out.read();
    if (done) {
      process.stderr.write(`fake-desktop-helper: no answer from the sender: ${seen}\n`);
      return null;
    }
    seen += text.decode(value, { stream: true });
    const line = seen.split("\n").find((l, i, all) => i < all.length - 1 && l.startsWith("{"));
    if (line !== undefined) {
      out.releaseLock();
      return (JSON.parse(line) as { answer: string }).answer;
    }
  }
}

/**
 * What a person does at the computer, one word per line of `FAKE_DESKTOP_EVENTS`:
 * `hotkey` (⌃⌥⎋), `hidden` / `screen-locked` / `visible` (the picture), `locked` /
 * `unlocked` and `empty` (what the next list of windows says).
 */
let screen: "ok" | "locked" | "empty" = "ok";
function personDid(what: string): void {
  if (what === "touch") {
    for (const token of [...tokens.keys()]) {
      if (sender?.token !== token) continue;
      tokens.delete(token);
      holds.add(token);
      write({
        event: "stopped",
        token,
        reason: "user-input",
        ...(pauses ? { input: "pointer" } : {}),
      });
    }
  }
  if (what === "locked" || what === "empty") screen = what;
  if (what === "unlocked") screen = "ok";
  for (const token of [...viewTokens]) {
    if (what === "hotkey") {
      viewTokens.delete(token);
      stopSender();
      write({ event: "stopped", token, reason: "hotkey" });
    }
    if (what === "hidden") {
      write({ event: "stream", token, state: "hidden", reason: "window-hidden" });
    }
    if (what === "screen-locked") {
      write({ event: "stream", token, state: "hidden", reason: "screen-locked" });
    }
    if (what === "visible") write({ event: "stream", token, state: "visible" });
  }
}
/** Lines the helper says unasked, verbatim, as a test appends them to the file. */
const saysPath = process.env.FAKE_DESKTOP_SAYS_FILE ?? "";
if (saysPath !== "") {
  let said = 0;
  setInterval(() => {
    const lines = readFileSync(saysPath, "utf8").split("\n").slice(0, -1);
    for (const line of lines.slice(said)) process.stdout.write(`${line}\n`);
    said = lines.length;
  }, 50).unref();
}
const eventsPath = process.env.FAKE_DESKTOP_EVENTS ?? "";
if ((views || kept) && eventsPath !== "") {
  let read = 0;
  setInterval(() => {
    if (!existsSync(eventsPath)) return;
    const lines = readFileSync(eventsPath, "utf8").split("\n").slice(0, -1);
    for (const line of lines.slice(read)) personDid(line);
    read = lines.length;
  }, 100).unref();
}
process.on("exit", stopSender);

/**
 * feat/desktop-whole-pc P1: the person's key lands while an acting step runs. The
 * file names the steps, spaced (`launch`, `focus`, `input`, or `windows`: a key BEFORE
 * the step, while its window is looked up and a token is held): each name is used once,
 * at the next step of that kind. The helper drops the token and says
 * `stopped{user-input}`, as the real tap does. A launch has already opened its app;
 * a focus or an input is cut short (`stopped`).
 */
const KEY_AT_FILE = process.env.FAKE_DESKTOP_KEY_AT_FILE ?? "";
const keysUsed = new Map<string, number>();
/** `true`: the step was cut short and refused; the caller stops there. */
function keyDuringStep(
  step: "launch" | "focus" | "input" | "windows",
  token: string,
  refuse: (code: string, message: string) => void,
): boolean {
  if (KEY_AT_FILE === "") return false;
  const wanted = readFileSync(KEY_AT_FILE, "utf8").trim().split(/\s+/);
  const used = keysUsed.get(step) ?? 0;
  if (wanted.filter((w) => w === step).length <= used) return false;
  keysUsed.set(step, used + 1);
  tokens.delete(token);
  write({ event: "stopped", token, reason: "user-input", input: "key" });
  if (step === "launch" || step === "windows") return false;
  refuse("stopped", "user-input");
  return true;
}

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
    app?: unknown;
    window?: unknown;
    token?: unknown;
    session?: unknown;
    input?: unknown;
    kind?: unknown;
    offer?: unknown;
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
        controls: {
          ...controls(),
          ...(pauses ? { pause: true } : {}),
          ...(judges ? { judge: true } : {}),
        },
        // Live video (flow 51b): advertised only when asked, so every other user
        // of this fake keeps the thumbnail.
        ...(process.env.FAKE_DESKTOP_STREAM === "1" ? { stream: true } : {}),
        ...(views ? { view: true } : {}),
        extra: "dropped by the strip schema",
      });
      break;
    case "arm": {
      // O13 (d3b): nothing is armed on a helper nothing can stop.
      if (!controls().hotkey || !controls().inputTap) {
        refuse("not_armed", "kill switch unavailable");
        break;
      }
      if (views && request.kind === "view") {
        viewTokens.add(token);
        opLog("arm-view", `${token} ${asked}`);
        ok({ token });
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
    case "asking": {
      const asking = request as { question?: unknown; open?: unknown };
      opLog("asking", `${String(asking.question)} ${String(asking.open)}`);
      ok({});
      break;
    }
    case "pause_show":
    case "pause_clear":
      opLog(String(request.op), String((request as { pause?: unknown }).pause ?? ""));
      ok({});
      break;
    case "disarm":
      holds.delete(token);
      tokens.delete(token);
      viewTokens.delete(token);
      if (sender?.token === token) stopSender();
      opLog("disarm", token);
      ok({});
      break;
    case "windows":
      for (const held of [...tokens.keys()].slice(0, 1)) keyDuringStep("windows", held, refuse);
      if (screen === "locked") {
        refuse("locked", "screen locked");
        break;
      }
      if (screen === "empty") {
        ok({ windows: [], displays: [] });
        break;
      }
      ok({
        windows: [
          {
            id: "w-notes",
            app: "Notes",
            identity: IDENTITIES.Notes,
            title: "Notes — scratch",
            bounds: { x: 0, y: 0, w: 800, h: 600 },
            focused: true,
            minimized: false,
          },
          {
            id: "w-chrome",
            app: "Google Chrome",
            identity: IDENTITIES["Google Chrome"],
            title: "example.com",
            bounds: { x: 810, y: 0, w: 1200, h: 900 },
            focused: false,
            minimized: true,
          },
          ...(views
            ? VIEW_WINDOWS.map(([window, app, title]) => ({
                id: window,
                app,
                identity: IDENTITIES[app],
                title,
                bounds: { x: 0, y: 0, w: 1056, h: 672 },
                focused: false,
                minimized: false,
              }))
            : []),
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
      if (lookedAt(askedApp)) opLog("leak", "shot");
      ok({ window: asked, app: askedApp, identity: IDENTITIES[askedApp], ...picture() });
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
        pages: askedApp === "Google Chrome" && pageNow() !== "" ? [pageNow()] : [],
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
        identity: IDENTITIES[askedApp],
        pid: 4242,
        nodes: [
          { i: 0, depth: 0, role: "window", name: askedApp },
          // A password field: `password: true` and NO value (D1 defence in depth).
          { i: 1, depth: 1, role: "AXSecureTextField", name: "Password", password: true },
          ...(lookedAt(askedApp)
            ? [{ i: 2, depth: 1, role: "AXStaticText", name: "hunter2-vault-secret" }]
            : []),
        ],
        truncated: false,
      });
      if (BECOME_VAULT_AFTER_TREE) pageUrl = VAULT_URL;
      break;
    // Which app a launch of this name would start: an ordinary one.
    case "resolve": {
      const name = typeof request.app === "string" ? request.app : "";
      ok({ app: { name, identity: { id: `com.example.${name}`, file: name } } });
      break;
    }
    // feat/desktop-whole-pc: someone is at this computer. Opt-in: without it this
    // fake is an older helper (`bad_request`), and the consent is never offered.
    case "presence":
      if (process.env.FAKE_DESKTOP_PRESENT !== "1") {
        refuse("bad_request", "unknown op presence");
        break;
      }
      ok({ onConsole: true, screenLocked: false, hidIdleMs: idleMs() });
      break;
    // ---- the ACTING ops (d3b): every one needs a token this helper holds ----
    case "input":
      if (!held()) break;
      // The ATTEMPT is logged before anything else: a retried `input` logs twice,
      // which is exactly what d3b's no-retry test reads.
      opLog("input", `${token} ${asked}`);
      if (keyDuringStep("input", token, refuse)) break;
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
      if (mode === "typed-short") {
        // A text cut short by a stop: 23 of its units went in.
        write({ id, ok: false, error: { code: "stopped", message: "", typed: 23 } });
        break;
      }
      if (mode === "return-left") {
        // A Stop between a name and its Return: the name is in, Return was not pressed.
        const error = { code: "stopped", message: "", typed: 4, returnLeft: true };
        write({ id, ok: false, error });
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
      if (keyDuringStep("focus", token, refuse)) break;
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
      keyDuringStep("launch", token, refuse);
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
      if (viewTokens.has(token)) {
        opLog("stream_start", token);
        const offer = typeof request.offer === "string" ? request.offer : "";
        void startSender(token, offer).then((answer) => {
          if (answer === null) refuse("stream_failed", "the sender gave no answer");
          else ok({ answer });
        });
        break;
      }
      if (kept && (tokens.has(token) || holds.has(token))) {
        opLog("stream_start", token);
        const offer = typeof request.offer === "string" ? request.offer : "";
        void startSender(token, offer).then((answer) => {
          if (answer === null) refuse("stream_failed", "the sender gave no answer");
          else ok({ answer });
        });
        break;
      }
      if (!held()) break;
      opLog("stream_start", token);
      if (mode === "hang-stream") break; // never answer: the link's deadline fires
      ok({ answer: "v=0 fake answer" });
      break;
    case "stream_stop":
      // Idempotent, no live token needed (OD-C5).
      if (sender?.token === token) stopSender();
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
