/**
 * fix/desktop-app-identity: which app a window belongs to must not depend on the
 * language macOS shows its name in. Every case runs the REAL toolset as the
 * daemon builds it (`desktopToolsetOf`: lease store, config defaults, rules) over
 * a fake helper that answers like the real one on an Italian or a Japanese Mac.
 * The localized names are Apple's own (`InfoPlist.loctable`, macOS 27).
 */
import { describe, expect, test } from "bun:test";
import { DEFAULT_NEVER_CAPTURE } from "@tentacle/config";
import type { PermissionRequest, PermissionRequester, Tool, ToolContext } from "@tentacle/core";
import type { DesktopHelperEvent, DesktopHelperOp } from "@tentacle/tools";
import { desktopToolsetOf } from "../src/desktop-link.ts";

const bounds = { x: 0, y: 0, w: 800, h: 600 };
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

/** What the image store hands back for a picture it kept. */
const STORED = {
  ref: { id: "ab".repeat(32), mimeType: "image/png", size: 1, name: "shot" },
  width: 1,
  height: 1,
};

interface FakeWindow {
  readonly id: string;
  readonly app: string;
  readonly identity?: unknown;
  readonly host?: { readonly app: string; readonly identity?: unknown };
}

function harness(
  input: {
    readonly windows?: readonly FakeWindow[];
    /** Per launch string, what the helper resolves it to (absent: no such app). */
    readonly apps?: Readonly<Record<string, { readonly name: string; readonly identity: unknown }>>;
    readonly resolveError?: Error;
    /** What a `shot`/`tree` claims to be of (default: the window asked for). */
    readonly reply?: { readonly app: string; readonly identity?: unknown };
    readonly own?: readonly string[];
    readonly browserLinked?: boolean;
  } = {},
) {
  const calls: { readonly op: DesktopHelperOp; readonly args: Record<string, unknown> }[] = [];
  const asked: PermissionRequest[] = [];
  let emit: (event: DesktopHelperEvent) => void = () => {};
  const windows = (input.windows ?? []).map((w) => ({
    title: "a title",
    bounds,
    focused: false,
    minimized: false,
    ...w,
  }));
  const call = async (op: DesktopHelperOp, args: Record<string, unknown>): Promise<unknown> => {
    calls.push({ op, args });
    const of = input.reply ?? windows.find((w) => w.id === args.window);
    const owner = { window: args.window, app: of?.app ?? "", identity: of?.identity };
    if (op === "windows") return { windows, displays: [] };
    if (op === "shot") return { ...owner, data: PNG, width: 1, height: 1 };
    if (op === "tree") return { ...owner, pid: 7, nodes: [{ i: 0, name: "SECRET ROW" }] };
    if (op === "resolve") {
      if (input.resolveError !== undefined) throw input.resolveError;
      const app = input.apps?.[String(args.app)];
      return app === undefined ? {} : { app };
    }
    if (op === "launch") return { name: input.apps?.[String(args.app)]?.name };
    return {};
  };
  const set = desktopToolsetOf(
    {
      call,
      onEvent: (listener: (event: DesktopHelperEvent) => void) => {
        emit = listener;
        return () => {};
      },
      onExit: () => () => {},
    } as never,
    [...DEFAULT_NEVER_CAPTURE, ...(input.own ?? [])],
    {
      actions: true,
      cwd: "/project",
      os: "darwin",
      browserLinked: async () => input.browserLinked === true,
    },
  );
  // The person always takes the widest answer an ask offers.
  const ask: PermissionRequester = async (request) => {
    asked.push(request);
    return { allowed: true, scope: request.desktopSession === true ? "session" : "once" } as never;
  };
  const tools = set.tools({ maxEdge: 1568, maxImageBytes: 5_000_000, ask, auto: () => true });
  const run = async (name: string, args: Record<string, unknown>, turn = "t1") => {
    const tool = tools.find((t) => t.name === name) as Tool<never> | undefined;
    if (tool === undefined) throw new Error(`no tool ${name}`);
    const ctx = {
      sessionId: "s1",
      turnId: turn,
      signal: new AbortController().signal,
      env: {},
      toolCallId: "c1",
      images: { putTool: async () => ({ high: STORED, low: STORED, label: "shot" }) },
    } as unknown as ToolContext;
    const result = await tool.execute(args as never, ctx);
    return { text: String(result.content), failed: result.isError === true };
  };
  const count = (op: DesktopHelperOp): number => calls.filter((c) => c.op === op).length;
  return { run, asked, calls, count, set, emit: (event: DesktopHelperEvent) => emit(event) };
}

const TERMINAL = { id: "com.apple.Terminal", file: "Terminal" };
const PASSWORDS = { id: "com.apple.Passwords", file: "Passwords" };
const KEYCHAIN = { id: "com.apple.keychainaccess", file: "Keychain Access" };

describe("a terminal is a terminal in every language", () => {
  // Mutation: leave the identity out of `windowNames` → one ask, then the
  // terminal is lent and the second line is typed with nobody asked.
  for (const app of ["Terminale", "ターミナル", "終端機"]) {
    test(`«${app}» asks EVERY time and is never lent`, async () => {
      const h = harness({ windows: [{ id: "1", app, identity: TERMINAL }] });
      await h.run("desktop_type", { window: "1", text: "y" });
      await h.run("desktop_type", { window: "1", text: "y" }, "t2");
      expect(h.asked.length).toBe(2);
      expect(h.asked.map((a) => a.desktopSession === true)).toEqual([false, false]);
    });
  }

  // Mutation: classify only the launch string → JetBrains' «Aqua» is lent.
  test("a launch is judged by what the app IS, looked up before the decision", async () => {
    const h = harness({
      apps: {
        Aqua: { name: "Aqua", identity: { id: "com.jetbrains.aqua", file: "Aqua" } },
      },
    });
    await h.run("desktop_launch", { app: "Aqua" });
    await h.run("desktop_launch", { app: "Aqua" }, "t2");
    expect(h.asked.length).toBe(2);
    expect(h.calls.map((c) => c.op).slice(0, 3)).toEqual(["resolve", "arm", "launch"]);
  });

  // Mutation: swallow the lookup's failure → the app is launched unidentified.
  test("a launch whose lookup fails is not done and asks nobody", async () => {
    const h = harness({ resolveError: new Error("boom") });
    const result = await h.run("desktop_launch", { app: "Notes" });
    expect(result.failed).toBe(true);
    expect(h.asked.length).toBe(0);
    expect(h.count("launch")).toBe(0);
  });
});

describe("never-capture holds in every language", () => {
  const cases = [
    { app: "Password", identity: PASSWORDS },
    { app: "パスワード", identity: PASSWORDS },
    { app: "Accesso Portachiavi", identity: KEYCHAIN },
    { app: "キーチェーンアクセス", identity: KEYCHAIN },
    // A version or an edition in the name: only the id is on the list.
    { app: "1Password 7", identity: { id: "com.agilebits.onepassword7", file: "1Password 7" } },
    { app: "Keeper", identity: { id: "com.callpod.keepermac.lite", file: "Keeper" } },
    { app: "Pass", identity: { id: "me.proton.pass.electron", file: "Pass" } },
    { app: "Portachiavi", identity: { id: "in.sinew.Enpass-Desktop", file: "Portachiavi" } },
  ];
  // Mutation: leave the identity out of `windowNames` → listed, captured → red.
  for (const { app, identity } of cases) {
    test(`«${app}» (${identity.id}) is not listed, not captured, not read`, async () => {
      const h = harness({ windows: [{ id: "1", app, identity }] });
      const list = await h.run("desktop_windows", { all: true });
      expect(list.text).not.toContain("a title");
      expect((await h.run("desktop_shot", { window: "1" })).failed).toBe(true);
      expect((await h.run("desktop_tree", { window: "1" })).failed).toBe(true);
      expect((await h.run("desktop_type", { window: "1", text: "x" })).failed).toBe(true);
      expect(h.count("shot") + h.count("tree") + h.count("input")).toBe(0);
    });
  }

  // The id was reused between the list and the read. Mutation: check the reply's
  // display name alone → the password manager's rows reach the model → red.
  test("a reply from a never-captured app is dropped whatever it is called", async () => {
    const h = harness({
      windows: [{ id: "1", app: "Password", identity: { id: "org.example.p", file: "p" } }],
      reply: { app: "Password", identity: PASSWORDS },
    });
    const tree = await h.run("desktop_tree", { window: "1" });
    expect(tree.failed).toBe(true);
    expect(tree.text).not.toContain("SECRET ROW");
    expect((await h.run("desktop_shot", { window: "1" })).failed).toBe(true);
    // The control: the same window, answered by its own app, is captured.
    const same = harness({
      windows: [{ id: "1", app: "Password", identity: { id: "org.example.p", file: "p" } }],
    });
    expect((await same.run("desktop_shot", { window: "1" })).failed).toBe(false);
  });

  // A save panel shows what its app is doing. Mutation: leave the host's identity
  // out of `windowNames`, or of `isUnidentified` → the panel is captured → red.
  for (const identity of [PASSWORDS, {}]) {
    test(`a panel working for ${JSON.stringify(identity)} is never captured either`, async () => {
      const panel = { id: "com.apple.appkit.xpc.openAndSavePanelService", file: "panel" };
      const h = harness({
        windows: [{ id: "1", app: "Pannello", identity: panel, host: { app: "Codici", identity } }],
      });
      expect((await h.run("desktop_tree", { window: "1" })).failed).toBe(true);
      expect(h.count("tree")).toBe(0);
    });
  }

  // The person writes the name THEY see. Mutation: match identities only → red.
  for (const entry of ["Calcolatrice", "Calculator", "com.apple.calculator"]) {
    test(`a person's own entry «${entry}» covers the calculator`, async () => {
      const identity = { id: "com.apple.calculator", file: "Calculator" };
      const h = harness({
        windows: [{ id: "1", app: "Calcolatrice", identity }],
        own: [entry],
      });
      expect((await h.run("desktop_shot", { window: "1" })).failed).toBe(true);
      expect(h.count("shot")).toBe(0);
    });
  }

  // Fail closed. Mutation: treat `{}` as an app with no id → captured → red.
  for (const identity of [{}, { id: 7 }, { web: true }, "x"]) {
    test(`an app that cannot be identified (${JSON.stringify(identity)}) is treated as one`, async () => {
      const h = harness({ windows: [{ id: "1", app: "Qualcosa", identity }] });
      expect((await h.run("desktop_windows", { all: true })).text).not.toContain("Qualcosa");
      const act = await h.run("desktop_type", { window: "1", text: "x" });
      expect(act.text).toContain("could not be identified");
      expect((await h.run("desktop_shot", { window: "1" })).failed).toBe(true);
      expect(h.count("shot") + h.count("input")).toBe(0);
    });
  }

  // …but a program with no bundle id is identified by its file: still usable.
  test("a program with no bundle id is identified by its file name", async () => {
    const h = harness({ windows: [{ id: "1", app: "python3", identity: { file: "python3.12" } }] });
    expect((await h.run("desktop_tree", { window: "1" })).text).toContain("SECRET ROW");
  });
});

describe("a browser is a browser whatever its name", () => {
  const declared = { id: "org.example.newbrowser", file: "Nuovo", web: true };
  // Mutation: ignore `web`, or drop the ids → lent after one ask → red.
  for (const [app, identity] of [
    ["Nuovo", declared],
    ["DuckDuckGo", { id: "com.duckduckgo.macos.browser", file: "DuckDuckGo" }],
    ["Orion", { id: "com.kagi.kagimacOS", file: "Orion" }],
    ["Zen", { id: "app.zen-browser.zen", file: "Zen" }],
    ["Dia", { id: "company.thebrowser.dia", file: "Dia" }],
    ["Comet", { id: "ai.perplexity.comet", file: "Comet" }],
    ["ChatGPT Atlas", { id: "com.openai.atlas", file: "ChatGPT Atlas" }],
    ["Tor Browser", { id: "org.mozilla.tor", file: "Tor Browser" }],
  ] as const) {
    test(`«${app}» asks for every act and is never lent one`, async () => {
      const h = harness({ windows: [{ id: "1", app, identity }] });
      await h.run("desktop_type", { window: "1", text: "x" });
      await h.run("desktop_type", { window: "1", text: "x" }, "t2");
      expect(h.asked.length).toBe(2);
      expect(h.asked.some((a) => a.desktopSession === true)).toBe(false);
    });
  }

  // iTerm declares http and https too (measured). Mutation: let the declaration
  // win → with the browser tools linked it would be judged as a web page → red.
  test("a terminal that declares web links stays a terminal", async () => {
    const identity = { id: "com.googlecode.iterm2", file: "iTerm", web: true };
    const h = harness({ windows: [{ id: "1", app: "iTerm2", identity }], browserLinked: true });
    await h.run("desktop_type", { window: "1", text: "x" });
    expect(JSON.stringify(h.asked[0])).toContain("terminal or an editor");
  });

  // Mutation: match `com.google.chrome.` whole → every Chrome web app is a browser.
  test("a web app installed from Chrome stays an ordinary app", async () => {
    const identity = { id: "com.google.Chrome.app.abcdef", file: "Mail" };
    const h = harness({ windows: [{ id: "1", app: "Mail", identity }], browserLinked: true });
    await h.run("desktop_type", { window: "1", text: "x" });
    await h.run("desktop_type", { window: "1", text: "x" }, "t2");
    expect(h.asked.length).toBe(1);
  });
});

describe("a session grant follows the app, not its name", () => {
  const TEXTEDIT = { id: "com.apple.TextEdit", file: "TextEdit" };

  // Mutation: key the grant by the display name alone → a second ask → red.
  test("«Allow» on a launch covers the window under its translated name", async () => {
    const h = harness({
      windows: [{ id: "1", app: "テキストエディット", identity: TEXTEDIT }],
      apps: { TextEdit: { name: "テキストエディット", identity: TEXTEDIT } },
    });
    await h.run("desktop_launch", { app: "TextEdit" });
    await h.run("desktop_type", { window: "1", text: "ciao" });
    expect(h.asked.length).toBe(1);
  });

  // Mutation: also remember the name → the second app is lent unasked → red.
  test("another app with the same name is asked for on its own", async () => {
    const h = harness({
      windows: [
        { id: "1", app: "Note", identity: { id: "com.apple.Notes", file: "Notes" } },
        { id: "2", app: "Note", identity: { id: "org.example.note", file: "Note" } },
      ],
    });
    await h.run("desktop_type", { window: "1", text: "x" });
    await h.run("desktop_type", { window: "2", text: "x" });
    expect(h.asked.length).toBe(2);
  });

  // Mutation: remember a launch by name → the namesake is lent unasked → red.
  test("«Allow» on a launch does not cover a namesake", async () => {
    const h = harness({
      windows: [
        { id: "1", app: "TextEdit", identity: { id: "org.example.textedit", file: "TextEdit" } },
      ],
      apps: { TextEdit: { name: "TextEdit", identity: TEXTEDIT } },
    });
    await h.run("desktop_launch", { app: "TextEdit" });
    await h.run("desktop_type", { window: "1", text: "ciao" });
    expect(h.asked.length).toBe(2);
  });

  // Mutation: drop the name only → the stopped app is still lent next turn → red.
  test("a person's stop takes the grant back", async () => {
    const h = harness({ windows: [{ id: "1", app: "Modifica Testo", identity: TEXTEDIT }] });
    await h.run("desktop_type", { window: "1", text: "x" });
    const arms = h.calls.filter((c) => c.op === "arm");
    await h.run("desktop_type", { window: "1", text: "x" });
    expect(h.asked.length).toBe(1);
    const token = String(h.calls.filter((c) => c.op === "arm").at(-1)?.args.token);
    expect(arms.length).toBeGreaterThan(0);
    h.emit({ event: "stopped", token, reason: "hotkey" } as DesktopHelperEvent);
    await h.run("desktop_type", { window: "1", text: "x" }, "t2");
    expect(h.asked.length).toBe(2);
  });

  // One system service draws every app's save panel. Mutation: key a panel's
  // grant by its id → the second app's panel is lent unasked → red.
  test("a grant on one app's save panel does not lend another app's", async () => {
    const panel = { id: "com.apple.appkit.xpc.openAndSavePanelService", file: "Panel" };
    const of = (id: string, app: string): FakeWindow => ({
      id,
      app: `Pannello (${app})`,
      identity: panel,
      host: { app, identity: { id: `org.example.${app}`, file: app } },
    });
    const h = harness({ windows: [of("1", "Uno"), of("2", "Due")] });
    await h.run("desktop_type", { window: "1", text: "x" });
    await h.run("desktop_type", { window: "2", text: "x" });
    expect(h.asked.length).toBe(2);
  });
});
