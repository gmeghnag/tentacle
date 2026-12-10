/**
 * docs/feat/model-artifacts.md S6b, T6b.4–5 — the opener's side effects, through
 * injected fakes: the file lands in ONE per-process temp dir under its planned
 * name with the CSP prefix as its first bytes, the spawn is `open <file>` with
 * every stdio stream ignored, nothing reaches `process.stdout`, the dir is
 * removed at exit, and a save never overwrites.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { artifactCsp } from "@tentacle/core";
import {
  type OsOpenDeps,
  QUIET_STDIO,
  type SceneOpenDeps,
  createArtifactOpener,
  createLinkOpener,
  createSceneOpener,
  osOpenDeps,
  wslPath,
} from "../src/os-open.ts";

interface Fake {
  readonly deps: OsOpenDeps;
  readonly files: Map<string, { bytes: Uint8Array; mode: number; flag: string }>;
  readonly spawns: { argv: readonly string[]; opts: unknown }[];
  readonly temps: string[];
  readonly removed: string[];
  exit: () => void;
}

/** How a fake spawn fails, per command: `missing` throws `ENOENT` (D8's case). */
interface Failure {
  readonly missing?: readonly string[];
  readonly codes?: Readonly<Record<string, number>>;
  readonly throws?: Readonly<Record<string, unknown>>;
}

function fake(over: Partial<OsOpenDeps> = {}, exitCode = 0, failure: Failure = {}): Fake {
  const files = new Map<string, { bytes: Uint8Array; mode: number; flag: string }>();
  const spawns: { argv: readonly string[]; opts: unknown }[] = [];
  const temps: string[] = [];
  const removed: string[] = [];
  const exits: (() => void)[] = [];
  const deps: OsOpenDeps = {
    platform: "darwin",
    tmpdir: () => "/T",
    downloads: () => "/home/u/Downloads",
    mkdtemp: (prefix) => {
      const dir = `${prefix}${temps.length}`;
      temps.push(dir);
      return dir;
    },
    writeFile: async (path, bytes, opts) => {
      if (opts.flag === "wx" && files.has(path)) {
        throw Object.assign(new Error("exists"), { code: "EEXIST" });
      }
      files.set(path, { bytes, mode: opts.mode, flag: opts.flag });
    },
    rm: (path) => removed.push(path),
    spawn: (argv, opts) => {
      spawns.push({ argv, opts });
      const cmd = argv[0] ?? "";
      if (failure.missing?.includes(cmd)) {
        throw Object.assign(new Error(`no ${cmd}`), { code: "ENOENT" });
      }
      const thrown = failure.throws?.[cmd];
      if (thrown !== undefined) {
        throw thrown;
      }
      return { exited: Promise.resolve(failure.codes?.[cmd] ?? exitCode) };
    },
    onExit: (fn) => exits.push(fn),
    // No test may depend on the host being WSL: the seams are pinned here.
    wsl: () => false,
    winPath: async () => {
      throw new Error("no wslpath in this fake");
    },
    ...over,
  };
  return {
    deps,
    files,
    spawns,
    temps,
    removed,
    exit: () => {
      for (const fn of exits) fn();
    },
  };
}

const HTML_PLAN = { kind: "open", file: "ab12cd34.html", wrap: "csp", network: false } as const;
const body = new TextEncoder().encode("<h1>hi</h1>");
/** What `openPlan` yields for an SVG: `.html` (the meta CSP is honoured there) + `csp`. */
const SVG_PLAN = { kind: "open", file: "ab12cd34.html", wrap: "csp", network: false } as const;
const SVG_BODY = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');

let stdout: ReturnType<typeof spyOn>;
beforeEach(() => {
  stdout = spyOn(process.stdout, "write");
});
afterEach(() => {
  stdout.mockRestore();
});

describe("T6b.4 — the temp file", () => {
  test("HTML is written with the CSP prefix as its FIRST bytes, 0600, in the 0700 temp dir", async () => {
    const f = fake();
    await createArtifactOpener(f.deps).open(HTML_PLAN, body);
    expect(f.temps).toEqual(["/T/tentacle-artifacts-0"]);
    const written = f.files.get("/T/tentacle-artifacts-0/ab12cd34.html");
    expect(written).toBeDefined();
    if (written) {
      const text = new TextDecoder().decode(written.bytes);
      expect(text.startsWith(artifactCsp())).toBe(true);
      expect(text.endsWith("<h1>hi</h1>")).toBe(true);
      expect(written.mode).toBe(0o600);
    }
  });

  // S6a review finding 1: an SVG goes through the SAME write path as HTML, and
  // its bytes must really carry the CSP — the name (`.html`) does not prove it.
  test("an SVG's file gets the CSP prefix as its first bytes, at the END of the write path", async () => {
    const f = fake();
    await createArtifactOpener(f.deps).open(SVG_PLAN, SVG_BODY);
    const written = f.files.get("/T/tentacle-artifacts-0/ab12cd34.html");
    expect(written).toBeDefined();
    if (written) {
      const text = new TextDecoder().decode(written.bytes);
      expect(text.startsWith(artifactCsp())).toBe(true);
      expect(text).toContain('xmlns="http://www.w3.org/2000/svg"');
    }
  });

  test("one temp dir per process, removed at exit", async () => {
    const f = fake();
    const opener = createArtifactOpener(f.deps);
    await opener.open(HTML_PLAN, body);
    await opener.open({ ...HTML_PLAN, file: "ffffffff.pdf", wrap: null }, body);
    expect(f.temps.length).toBe(1);
    f.exit();
    expect(f.removed).toEqual(["/T/tentacle-artifacts-0"]);
  });

  test("a plan file that is not `<hex8>.<ext>` is refused before any write", async () => {
    const f = fake();
    const opener = createArtifactOpener(f.deps);
    for (const file of ["../x.command", "ab12cd34.html/..", "x", null]) {
      await expect(opener.open({ ...HTML_PLAN, file }, body)).rejects.toThrow();
    }
    expect(f.files.size).toBe(0);
    expect(f.spawns.length).toBe(0);
  });

  test("a save-only plan is never written or spawned", async () => {
    const f = fake();
    await expect(
      createArtifactOpener(f.deps).open(
        { kind: "save-only", file: null, wrap: null, network: false },
        body,
      ),
    ).rejects.toThrow();
    expect(f.spawns.length).toBe(0);
  });
});

describe("T6b.5 — the spawn never touches the terminal", () => {
  test("`open <file>` on macOS, stdio all ignore, nothing written to stdout", async () => {
    const f = fake();
    await createArtifactOpener(f.deps).open(HTML_PLAN, body);
    expect(f.spawns).toEqual([
      {
        argv: ["open", "/T/tentacle-artifacts-0/ab12cd34.html"],
        opts: { stdio: ["ignore", "ignore", "ignore"] },
      },
    ]);
    expect(stdout).not.toHaveBeenCalled();
  });

  test("xdg-open elsewhere", async () => {
    const f = fake({ platform: "linux" });
    await createArtifactOpener(f.deps).open(HTML_PLAN, body);
    expect(f.spawns[0]?.argv[0]).toBe("xdg-open");
  });

  test("a failing opener rejects (the App says so) — still nothing on stdout", async () => {
    const f = fake({}, 1);
    await expect(createArtifactOpener(f.deps).open(HTML_PLAN, body)).rejects.toThrow("exit");
    expect(stdout).not.toHaveBeenCalled();
  });
});

describe("save to ~/Downloads", () => {
  test("writes the wrapped copy and never overwrites: `name (1).ext` on a clash", async () => {
    const f = fake();
    const opener = createArtifactOpener(f.deps);
    const first = await opener.save({ name: "report.html", wrap: "csp" }, body);
    const second = await opener.save({ name: "report.html", wrap: "csp" }, body);
    expect(first).toBe("/home/u/Downloads/report.html");
    expect(second).toBe("/home/u/Downloads/report (1).html");
    const saved = f.files.get(first);
    expect(saved?.flag).toBe("wx");
    expect(
      new TextDecoder().decode(saved?.bytes ?? new Uint8Array()).startsWith(artifactCsp()),
    ).toBe(true);
    expect(f.spawns.length).toBe(0);
  });

  test("a name with a path separator or a leading dot is refused", async () => {
    const f = fake();
    const opener = createArtifactOpener(f.deps);
    for (const name of ["../x.bin", "a/b.bin", ".zshrc", ""]) {
      await expect(opener.save({ name, wrap: null }, body)).rejects.toThrow();
    }
    expect(f.files.size).toBe(0);
  });
});

describe("createLinkOpener (docs/feat/tui-clickable-links.md §6)", () => {
  const url = "https://e.com/x?a=1&b=%22;rm%20-rf";

  for (const [platform, command] of [
    ["darwin", "open"],
    ["linux", "xdg-open"],
  ] as const) {
    test(`one argv spawn of ${command} on ${platform}, with quiet stdio`, async () => {
      const f = fake({ platform });
      await createLinkOpener({ ...f.deps, env: {} }).open(url);
      expect(f.spawns).toEqual([{ argv: [command, url], opts: QUIET_STDIO }]);
      expect(f.files.size).toBe(0);
    });
  }

  test("anything but a normalised http(s) URL is refused without a spawn", async () => {
    const f = fake();
    const opener = createLinkOpener({ ...f.deps, env: {} });
    for (const bad of [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "-a Calculator",
      "https://e.com",
      "https://e.com/a b",
    ]) {
      await expect(opener.open(bad)).rejects.toThrow("not an http(s) link");
    }
    expect(f.spawns).toEqual([]);
  });

  test("a non-zero exit rejects", async () => {
    const f = fake({}, 3);
    await expect(createLinkOpener({ ...f.deps, env: {} }).open(url)).rejects.toThrow(
      "open exited with code 3",
    );
  });

  test("a missing opener rejects, naming it", async () => {
    const f = fake({
      platform: "linux",
      spawn: () => {
        throw Object.assign(new Error("Executable not found in $PATH"), { code: "ENOENT" });
      },
    });
    const failure = createLinkOpener({ ...f.deps, env: {} }).open(url);
    await expect(failure).rejects.toMatchObject({ code: "ENOENT", path: "xdg-open" });
  });

  test("ssh follows the environment", () => {
    expect(createLinkOpener({ env: { SSH_CONNECTION: "x" } }).ssh).toBe(true);
    expect(createLinkOpener({ env: { SSH_TTY: "/dev/ttys001" } }).ssh).toBe(true);
    expect(createLinkOpener({ env: { SSH_CONNECTION: "" } }).ssh).toBe(false);
    expect(createLinkOpener({ env: {} }).ssh).toBe(false);
  });
});

/**
 * docs/feat/windows-wsl2.md D3–D8 — Windows through WSL2: `explorer.exe` first,
 * one argv spawn, the Linux tools only when it is missing.
 */
describe("WSL2 (docs/feat/windows-wsl2.md)", () => {
  const WIN = "\\\\wsl.localhost\\Ubuntu";
  /** A WSL host: the seam on, and a `wslpath` that just prefixes the Windows root. */
  const wsl = (exitCode = 0, failure: Failure = {}, over: Partial<OsOpenDeps> = {}): Fake =>
    fake(
      { platform: "linux", wsl: () => true, winPath: async (path) => `${WIN}${path}`, ...over },
      exitCode,
      failure,
    );

  test("a link is ONE spawn of explorer.exe, quiet stdio, the URL as one argument", async () => {
    const f = wsl();
    const url = "https://e.com/x?a=1&b=%22;rm%20-rf#frag";
    await createLinkOpener({ ...f.deps, env: {} }).open(url);
    expect(f.spawns).toEqual([{ argv: ["explorer.exe", url], opts: QUIET_STDIO }]);
  });

  test("a comma arrives as %2C — explorer.exe may split on it (D4)", async () => {
    const f = wsl();
    await createLinkOpener({ ...f.deps, env: {} }).open("https://e.com/a,b?x=1,2&y=%2C,z#f,");
    expect(f.spawns[0]?.argv).toEqual([
      "explorer.exe",
      "https://e.com/a%2Cb?x=1%2C2&y=%2C%2Cz#f%2C",
    ]);
  });

  test("nothing re-parses the argument: no shell, no cmd, no PowerShell, no wslview", async () => {
    const f = wsl();
    await createLinkOpener({ ...f.deps, env: {} }).open("https://e.com/a?x=1&y=%25PATH%25");
    const banned = ["sh", "bash", "cmd", "cmd.exe", "powershell", "powershell.exe", "wslview"];
    expect(f.spawns.filter((s) => banned.includes(s.argv[0] ?? ""))).toEqual([]);
    expect(f.spawns.length).toBe(1);
  });

  test("explorer.exe exits 1 even on success (U2, D5); 2 is a failure", async () => {
    const one = wsl(1);
    await createLinkOpener({ ...one.deps, env: {} }).open("https://e.com/");
    expect(one.spawns.length).toBe(1);
    const two = wsl(2);
    await expect(createLinkOpener({ ...two.deps, env: {} }).open("https://e.com/")).rejects.toThrow(
      "explorer.exe exited with code 2",
    );
  });

  test("interop off: explorer.exe missing ⇒ xdg-open with the ORIGINAL url", async () => {
    const f = wsl(0, { missing: ["explorer.exe"] });
    const url = "https://e.com/a,b?x=1";
    await createLinkOpener({ ...f.deps, env: {} }).open(url);
    expect(f.spawns.map((s) => s.argv)).toEqual([
      ["explorer.exe", "https://e.com/a%2Cb?x=1"],
      ["xdg-open", url],
    ]);
  });

  test("the fallback must exit 0 as well", async () => {
    const f = wsl(1, { missing: ["explorer.exe"] });
    await expect(createLinkOpener({ ...f.deps, env: {} }).open("https://e.com/")).rejects.toThrow(
      "xdg-open exited with code 1",
    );
  });

  test("neither opener on the machine ⇒ ENOENT naming BOTH (the notice says so)", async () => {
    const f = wsl(0, { missing: ["explorer.exe", "xdg-open"] });
    await expect(
      createLinkOpener({ ...f.deps, env: {} }).open("https://e.com/"),
    ).rejects.toMatchObject({ code: "ENOENT", path: "explorer.exe or xdg-open" });
  });

  // Review round 1, finding 1: with interop off (or the `WSLInterop` binfmt
  // entry unregistered) `explorer.exe` is still on PATH but unrunnable, so the
  // throw is `ENOEXEC` — the Linux fallback must fire there too, not only on
  // `ENOENT` (INSTALL.md's "with interop off, tentacle falls back").
  const UNRUNNABLE = {
    "explorer.exe": Object.assign(new Error("Exec format error"), {
      code: "ENOEXEC",
      path: "explorer.exe",
    }),
  };

  test("interop off with the tool still on PATH: ENOEXEC ⇒ xdg-open, like ENOENT", async () => {
    const f = wsl(0, { throws: UNRUNNABLE });
    const url = "https://e.com/a,b?x=1";
    await createLinkOpener({ ...f.deps, env: {} }).open(url);
    expect(f.spawns.map((s) => s.argv)).toEqual([
      ["explorer.exe", "https://e.com/a%2Cb?x=1"],
      ["xdg-open", url],
    ]);
  });

  test("an artifact on ENOEXEC: xdg-open gets the LINUX path back, not the Windows one", async () => {
    const f = wsl(0, { throws: UNRUNNABLE });
    await createArtifactOpener(f.deps).open(HTML_PLAN, body);
    expect(f.spawns.map((s) => s.argv)).toEqual([
      ["explorer.exe", `${WIN}/T/tentacle-artifacts-0/ab12cd34.html`],
      ["xdg-open", "/T/tentacle-artifacts-0/ab12cd34.html"],
    ]);
  });

  test("a broken xdg-open keeps its OWN errno: only the Windows tool widens", async () => {
    const f = wsl(0, {
      // Bun's spawn error carries `path` = the command name.
      throws: {
        ...UNRUNNABLE,
        "xdg-open": Object.assign(new Error("Exec format error"), {
          code: "ENOEXEC",
          path: "xdg-open",
        }),
      },
    });
    await expect(
      createLinkOpener({ ...f.deps, env: {} }).open("https://e.com/"),
    ).rejects.toMatchObject({ code: "ENOEXEC", path: "xdg-open" });
  });

  test("a non-ENOENT failure of explorer.exe rejects at once: one spawn, no fallback", async () => {
    const f = wsl(0, {
      throws: { "explorer.exe": Object.assign(new Error("cannot exec"), { code: "EACCES" }) },
    });
    await expect(createLinkOpener({ ...f.deps, env: {} }).open("https://e.com/")).rejects.toThrow(
      "cannot exec",
    );
    expect(f.spawns.length).toBe(1);
  });

  test("a non-http URL is refused before any spawn, on WSL too", async () => {
    const f = wsl();
    await expect(
      createLinkOpener({ ...f.deps, env: {} }).open("file:///etc/passwd"),
    ).rejects.toThrow("not an http(s) link");
    expect(f.spawns).toEqual([]);
  });

  test("an artifact: wslpath gets the Linux path, explorer.exe the converted one", async () => {
    const seen: string[] = [];
    const f = wsl(
      0,
      {},
      {
        winPath: async (path) => {
          seen.push(path);
          return `${WIN}${path}`;
        },
      },
    );
    await createArtifactOpener(f.deps).open(HTML_PLAN, body);
    expect(seen).toEqual(["/T/tentacle-artifacts-0/ab12cd34.html"]);
    expect(f.files.get("/T/tentacle-artifacts-0/ab12cd34.html")?.mode).toBe(0o600);
    expect(f.spawns).toEqual([
      {
        argv: ["explorer.exe", `${WIN}/T/tentacle-artifacts-0/ab12cd34.html`],
        opts: QUIET_STDIO,
      },
    ]);
  });

  test("no wslpath ⇒ xdg-open with the Linux path", async () => {
    const f = wsl(
      0,
      {},
      {
        winPath: async () => {
          throw Object.assign(new Error("no wslpath"), { code: "ENOENT" });
        },
      },
    );
    await createArtifactOpener(f.deps).open(HTML_PLAN, body);
    expect(f.spawns.map((s) => s.argv)).toEqual([
      ["xdg-open", "/T/tentacle-artifacts-0/ab12cd34.html"],
    ]);
  });

  test("a failed conversion, or a comma in the Windows path, rejects with no spawn (D4)", async () => {
    const conversions: ((path: string) => Promise<string>)[] = [
      async () => {
        throw new Error("wslpath exited with code 1");
      },
      async () => `${WIN}\\T\\te,mp\\ab12cd34.html`,
    ];
    for (const winPath of conversions) {
      const f = wsl(0, {}, { winPath });
      await expect(createArtifactOpener(f.deps).open(HTML_PLAN, body)).rejects.toThrow();
      expect(f.spawns).toEqual([]);
    }
  });
});

/**
 * docs/feat/windows-platform-core.md D5 — NATIVE win32: `explorer.exe`, one
 * argv, the WSL branch's argument rules, and NO Linux fallback (there is no
 * `xdg-open` on Windows: a fallback would just hide the real error).
 */
describe("native win32 (W2, D5)", () => {
  const win = (over: Partial<OsOpenDeps> = {}, exitCode = 0, failure: Failure = {}): Fake =>
    fake({ platform: "win32", wsl: () => false, ...over }, exitCode, failure);

  test("a link is ONE `explorer.exe <url>` spawn with quiet stdio (not xdg-open)", async () => {
    const f = win();
    await createLinkOpener({ ...f.deps, env: {} }).open("https://e.com/x?a=1");
    expect(f.spawns).toEqual([
      { argv: ["explorer.exe", "https://e.com/x?a=1"], opts: QUIET_STDIO },
      // Mutation: `osOpener` without the win32 row → this is `xdg-open`.
    ]);
    expect(f.files.size).toBe(0);
  });

  test("a comma arrives as %2C — explorer.exe may split on it", async () => {
    const f = win();
    await createLinkOpener({ ...f.deps, env: {} }).open("https://e.com/a,b");
    expect(f.spawns[0]?.argv).toEqual(["explorer.exe", "https://e.com/a%2Cb"]);
  });

  test("exit 1 is success (U3); 2 rejects, and neither falls back", async () => {
    for (const [code, rejects] of [
      [0, false],
      [1, false],
      [2, true],
    ] as const) {
      const f = win({}, code);
      const opening = createLinkOpener({ ...f.deps, env: {} }).open("https://e.com/");
      if (rejects) {
        await expect(opening).rejects.toThrow("explorer.exe exited with code 2");
      } else {
        await opening;
      }
      // ONE spawn either way: a native Windows host has no second opener.
      expect(f.spawns.map((s) => s.argv[0])).toEqual(["explorer.exe"]);
    }
  });

  test("a missing explorer.exe rejects as ENOENT naming explorer.exe", async () => {
    const f = win({}, 0, { missing: ["explorer.exe"] });
    await expect(
      createLinkOpener({ ...f.deps, env: {} }).open("https://e.com/"),
    ).rejects.toMatchObject({ code: "ENOENT", path: "explorer.exe" });
    expect(f.spawns.length).toBe(1); // attempted once, no xdg-open after it
  });

  test("an artifact path holding a comma is refused before the spawn", async () => {
    // The WSL branch's guard, applied to the path we would hand over (D4/D5).
    const f = win({ tmpdir: () => "C:\\Users\\u, x\\T" });
    await expect(createArtifactOpener(f.deps).open(HTML_PLAN, body)).rejects.toThrow("comma");
    expect(f.spawns).toEqual([]);
  });

  test("artifacts and saves join with BACKSLASHES: the flavour of deps.platform", async () => {
    const f = win({ tmpdir: () => "C:\\T", downloads: () => "C:\\Users\\u\\Downloads" });
    const opener = createArtifactOpener(f.deps);
    expect(await opener.save({ name: "report.html", wrap: "csp" }, body)).toBe(
      "C:\\Users\\u\\Downloads\\report.html",
    );
    await opener.open(HTML_PLAN, body);
    expect(f.spawns.at(-1)?.argv).toEqual([
      "explorer.exe",
      "C:\\T\\tentacle-artifacts-0\\ab12cd34.html",
    ]);
  });
});

/**
 * The mirror of the row above: an INJECTED darwin/linux platform joins with `/`
 * on any host (the Windows-PC baseline failed 8 tests on this alone).
 */
describe("a POSIX platform on any host (W2)", () => {
  test("the save path and the temp file are POSIX, even where `node:path` is win32", async () => {
    const f = fake({ platform: "linux", tmpdir: () => "/T", downloads: () => "/home/u/Downloads" });
    const opener = createArtifactOpener(f.deps);
    expect(await opener.save({ name: "report.html", wrap: null }, body)).toBe(
      "/home/u/Downloads/report.html",
    );
    await opener.open(HTML_PLAN, body);
    expect(f.spawns.at(-1)?.argv).toEqual(["xdg-open", "/T/tentacle-artifacts-0/ab12cd34.html"]);
  });
});

/**
 * Review round 1, finding 3 — the PRODUCTION wiring of the two WSL seams.
 * Every test above names its own fakes, so `wsl: () => isWsl()` could become
 * `() => false` (silently turning off all of D3–D8: links and artifacts lose
 * WSL support) and `winPath: wslPath` an identity, with the suite green. These
 * reach the real defaults and need no WSL host.
 */
describe("the production WSL seams (review round 1, finding 3)", () => {
  test("the default wsl seam IS the real detector, not a constant", () => {
    const { wsl } = osOpenDeps();
    expect(wsl({ platform: "linux", env: { WSL_DISTRO_NAME: "Ubuntu" }, readFile: () => "" })).toBe(
      true,
    );
    expect(wsl({ platform: "linux", env: {}, readFile: () => "6.6.0 (microsoft-standard)" })).toBe(
      true,
    );
    expect(wsl({ platform: "linux", env: {}, readFile: () => "Linux version 6.6.0" })).toBe(false);
  });

  test("the default winPath really runs wslpath: it converts, never echoes", async () => {
    const path = "/tmp/tentacle-wiring-check.html";
    let converted: string | null = null;
    try {
      converted = await osOpenDeps().winPath(path);
    } catch (error) {
      // No wslpath on this machine: the missing binary is left unwrapped.
      expect((error as { code?: unknown }).code).toBe("ENOENT");
    }
    // On a WSL host the conversion cannot equal the Linux path; elsewhere the
    // try above already pinned it to a real (failed) spawn.
    if (converted !== null) {
      expect(converted).not.toBe(path);
    }
  });

  test("wslpath: trims one trailing newline (CRLF too), and its own argv", async () => {
    const seen: (readonly string[])[] = [];
    const run = async (out: string, code: number) => {
      const runner = async (argv: readonly string[]) => {
        seen.push(argv);
        return { out, code };
      };
      return wslPath("/T/x.html", runner);
    };
    expect(await run("\\\\wsl.localhost\\Ubuntu\\T\\x.html\r\n", 0)).toBe(
      "\\\\wsl.localhost\\Ubuntu\\T\\x.html",
    );
    expect(await run("\\\\wsl.localhost\\Ubuntu\\T\\x.html\n", 0)).toBe(
      "\\\\wsl.localhost\\Ubuntu\\T\\x.html",
    );
    expect(seen).toEqual([
      ["wslpath", "-w", "/T/x.html"],
      ["wslpath", "-w", "/T/x.html"],
    ]);
  });

  test("wslpath: a non-zero exit rejects, even with output", async () => {
    const run = async () => ({ out: "\\\\wsl.localhost\\Ubuntu\\\n", code: 1 });
    await expect(wslPath("/T/x.html", run)).rejects.toThrow("wslpath exited with code 1");
  });

  test("wslpath: empty output rejects", async () => {
    const run = async () => ({ out: "\n", code: 0 });
    await expect(wslPath("/T/x.html", run)).rejects.toThrow("wslpath printed no path");
  });

  test("wslpath: a missing binary is not wrapped (code ENOENT survives)", async () => {
    const run = async () => {
      throw Object.assign(new Error("Executable not found in $PATH"), {
        code: "ENOENT",
        path: "wslpath",
      });
    };
    await expect(wslPath("/T/x.html", run)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

// --- T5: the scene opener (docs/feat/scene3d-tui-browser.md) ------------------
interface SceneFake {
  readonly deps: SceneOpenDeps;
  readonly files: Map<string, { bytes: Uint8Array; mode: number; flag: string }>;
  readonly dirs: { path: string; mode: number }[];
  readonly spawns: { argv: readonly string[]; opts: unknown }[];
  readonly unlinked: string[];
  readonly temps: string[];
  readonly exits: (() => void)[];
  readonly mtimes: Map<string, number>;
  readonly names: Map<string, Set<string>>;
  add(dir: string, name: string, mtimeMs: number): void;
}

function sceneFake(
  over: Partial<SceneOpenDeps> = {},
  opts: { readonly unwritableCache?: boolean } = {},
): SceneFake {
  const f = fake();
  const files = new Map<string, { bytes: Uint8Array; mode: number; flag: string }>();
  const dirs: { path: string; mode: number }[] = [];
  const spawns: { argv: readonly string[]; opts: unknown }[] = [];
  const unlinked: string[] = [];
  const temps: string[] = [];
  const exits: (() => void)[] = [];
  const mtimes = new Map<string, number>();
  const names = new Map<string, Set<string>>();
  const unwritable = (path: string): boolean =>
    opts.unwritableCache === true && path.startsWith("/CACHE");
  const join = (a: string, b: string): string => `${a.replace(/\/$/, "")}/${b}`;
  const deps: SceneOpenDeps = {
    ...f.deps,
    env: {},
    home: () => "/home/u",
    mkdir: async (path, o) => {
      if (unwritable(path)) {
        throw Object.assign(new Error("read-only"), { code: "EACCES" });
      }
      dirs.push({ path, mode: o.mode });
    },
    writeFile: async (path, bytes, o) => {
      if (unwritable(path)) {
        throw Object.assign(new Error("read-only"), { code: "EACCES" });
      }
      files.set(path, { bytes, mode: o.mode, flag: o.flag });
      const slash = path.lastIndexOf("/");
      const dir = path.slice(0, slash);
      const name = path.slice(slash + 1);
      if (!names.has(dir)) {
        names.set(dir, new Set());
      }
      names.get(dir)?.add(name);
      mtimes.set(path, mtimes.size);
    },
    readdir: async (path) => [...(names.get(path) ?? [])],
    stat: async (path) => ({ mtimeMs: mtimes.get(path) ?? 0 }),
    unlink: async (path) => {
      unlinked.push(path);
      names
        .get(path.slice(0, path.lastIndexOf("/")))
        ?.delete(path.slice(path.lastIndexOf("/") + 1));
    },
    spawn: (argv, o) => {
      spawns.push({ argv, opts: o });
      return f.deps.spawn(argv, o);
    },
    tmpdir: () => "/T",
    mkdtemp: (prefix) => {
      const dir = `${prefix}${temps.length}`;
      temps.push(dir);
      return dir;
    },
    onExit: (fn) => exits.push(fn),
    ...over,
  };
  return {
    deps,
    files,
    dirs,
    spawns,
    unlinked,
    temps,
    exits,
    mtimes,
    names,
    add(dir, name, mtimeMs) {
      if (!names.has(dir)) {
        names.set(dir, new Set());
      }
      names.get(dir)?.add(name);
      mtimes.set(join(dir, name), mtimeMs);
    },
  };
}

const SCENE_NAME = "scene-0123456789abcdef.html";

describe("T5 — createSceneOpener: the cache file", () => {
  test("writes under $XDG_CACHE_HOME/tentacle/scene3d, 0700/0600, never the cwd", async () => {
    const f = sceneFake({ env: { XDG_CACHE_HOME: "/CACHE" } });
    const path = await createSceneOpener(f.deps).write(SCENE_NAME, "<html></html>");
    expect(path).toBe(`/CACHE/tentacle/scene3d/${SCENE_NAME}`);
    expect(f.dirs).toEqual([{ path: "/CACHE/tentacle/scene3d", mode: 0o700 }]);
    const written = f.files.get(path);
    expect(written?.mode).toBe(0o600);
    expect(written?.flag).toBe("w");
    expect(path.startsWith(process.cwd())).toBe(false);
  });

  test("a relative XDG_CACHE_HOME is ignored: home's .cache is used", async () => {
    const f = sceneFake({ env: { XDG_CACHE_HOME: "cache" } });
    expect(await createSceneOpener(f.deps).write(SCENE_NAME, "x")).toBe(
      `/home/u/.cache/tentacle/scene3d/${SCENE_NAME}`,
    );
  });

  test("an unwritable cache falls back to the per-process temp dir, never the workspace", async () => {
    const f = sceneFake({ env: { XDG_CACHE_HOME: "/CACHE" } }, { unwritableCache: true });
    const path = await createSceneOpener(f.deps).write(SCENE_NAME, "x");
    expect(path).toBe(`/T/tentacle-scene3d-0/${SCENE_NAME}`);
    expect(path.startsWith(process.cwd())).toBe(false);
  });

  test("a name outside the scene shape is refused before any write", async () => {
    const f = sceneFake();
    const opener = createSceneOpener(f.deps);
    for (const name of ["../x.html", "scene-XYZ.html", "plan.html", "scene-0123456789abcde.html"]) {
      await expect(opener.write(name, "x")).rejects.toThrow(/not a scene file name/);
    }
    expect(f.files.size).toBe(0);
    expect(f.dirs).toHaveLength(0);
  });

  test("nothing is removed at exit: an ssh/phone path outlives the TUI", async () => {
    const f = sceneFake();
    await createSceneOpener(f.deps).write(SCENE_NAME, "x");
    expect(f.exits).toHaveLength(0);
  });

  test("pruning keeps the newest 20 pages", async () => {
    const f = sceneFake({ env: { XDG_CACHE_HOME: "/CACHE" } });
    const dir = "/CACHE/tentacle/scene3d";
    for (let n = 0; n < 21; n++) {
      f.add(dir, `scene-${n.toString(16).padStart(16, "0")}.html`, n);
    }
    await createSceneOpener(f.deps).write(SCENE_NAME, "x");
    // 22 candidates, keep 20: the two oldest are unlinked.
    expect(f.unlinked).toHaveLength(2);
    expect(f.unlinked).toContain(`${dir}/scene-0000000000000000.html`);
    expect(f.unlinked).toContain(`${dir}/scene-0000000000000001.html`);
  });
});

describe("T5 — createSceneOpener: open + browserAvailable", () => {
  test("`open <path>` is ONE argv spawn on macOS, quiet stdio", async () => {
    const f = sceneFake();
    await createSceneOpener(f.deps).open("/CACHE/tentacle/scene3d/x.html");
    expect(f.spawns).toHaveLength(1);
    expect(f.spawns[0]?.argv).toEqual(["open", "/CACHE/tentacle/scene3d/x.html"]);
    expect(f.spawns[0]?.opts).toEqual(QUIET_STDIO);
  });

  test("xdg-open elsewhere, through the same launch", async () => {
    const f = sceneFake({ platform: "linux", env: { DISPLAY: ":0" } });
    await createSceneOpener(f.deps).open("/x.html");
    expect(f.spawns[0]?.argv).toEqual(["xdg-open", "/x.html"]);
  });

  test("a missing opener rejects with ENOENT (the App's no-browser path)", async () => {
    const f = sceneFake({ env: {} });
    const opener = createSceneOpener({
      ...f.deps,
      spawn: () => {
        throw Object.assign(new Error("no open"), { code: "ENOENT" });
      },
    });
    await expect(opener.open("/x.html")).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("SSH, a bare Linux server, and a display are read from the environment", () => {
    const darwin = sceneFake();
    expect(createSceneOpener(darwin.deps).browserAvailable()).toBe(true);
    expect(
      createSceneOpener(sceneFake({ env: { SSH_CONNECTION: "1 2 3 4" } }).deps).browserAvailable(),
    ).toBe(false);
    expect(
      createSceneOpener(sceneFake({ env: { SSH_TTY: "/dev/pts/1" } }).deps).browserAvailable(),
    ).toBe(false);
    const linux = (env: Record<string, string | undefined>): boolean =>
      createSceneOpener(sceneFake({ platform: "linux", env }).deps).browserAvailable();
    expect(linux({})).toBe(false);
    expect(linux({ DISPLAY: ":0" })).toBe(true);
    expect(linux({ WAYLAND_DISPLAY: "wayland-0" })).toBe(true);
    expect(
      createSceneOpener(
        sceneFake({ platform: "linux", wsl: () => true, env: {} }).deps,
      ).browserAvailable(),
    ).toBe(true);
  });
});
