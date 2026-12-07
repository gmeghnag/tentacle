import { describe, expect, test } from "bun:test";
import path from "node:path";
import {
  configPathForms,
  expandHomeTilde,
  isAbsoluteConfigPath,
  isHomeOrAbsoluteConfigPath,
  isRootPath,
  isStrictlyInside,
  isWithinDir,
  pathBaseName,
  pathFold,
  tildeForm,
} from "../src/platform/paths.ts";

const HOME = "/home/u";
const WINHOME = "C:\\Users\\u";

describe("pathFold — one canonical form per directory on win32, nothing on POSIX", () => {
  test("POSIX: the string is returned untouched", () => {
    for (const p of ["/home/U/x/", "/", "rel/x", "C:\\Users\\U"]) {
      expect(pathFold(p, "linux")).toBe(p);
      expect(pathFold(p, "darwin")).toBe(p);
    }
  });

  test("win32: separators unify, case folds, a trailing separator goes (roots keep theirs)", () => {
    expect(pathFold("C:/Users/U/x/", "win32")).toBe("c:\\users\\u\\x");
    expect(pathFold("C:\\Users\\U\\x", "win32")).toBe("c:\\users\\u\\x");
    expect(pathFold("C:/", "win32")).toBe("c:\\");
    expect(pathFold("C:\\", "win32")).toBe("c:\\");
    expect(pathFold("", "win32")).toBe("");
  });

  test("win32: a UNC share root keeps its trailing separator", () => {
    expect(pathFold("\\\\Server\\Share\\", "win32")).toBe("\\\\server\\share\\");
    expect(pathFold("\\\\Server\\Share\\Dir", "win32")).toBe("\\\\server\\share\\dir");
  });

  test("win32: a \\\\?\\ prefix is left as is (a distinct, stable form, never a crash)", () => {
    expect(pathFold("\\\\?\\C:\\Repo\\", "win32")).toBe("\\\\?\\c:\\repo");
  });
});

describe("isRootPath — a filesystem root holds no project", () => {
  test("POSIX: only /", () => {
    expect(isRootPath("/", "linux")).toBe(true);
    expect(isRootPath("/home", "linux")).toBe(false);
    expect(isRootPath("", "linux")).toBe(false);
    expect(isRootPath("C:\\", "linux")).toBe(false);
  });

  test("win32: a drive root or a UNC share root", () => {
    for (const root of ["C:\\", "c:/", "\\\\server\\share\\", "\\\\SERVER\\Share"]) {
      expect(isRootPath(root, "win32")).toBe(true);
    }
    for (const not of ["C:\\Repo", "\\\\server\\share\\dir", "", "c:"]) {
      expect(isRootPath(not, "win32")).toBe(false);
    }
  });
});

describe("isWithinDir / isStrictlyInside — on a path boundary, on both flavours", () => {
  test("POSIX", () => {
    expect(isWithinDir("/home/u/x", HOME, "linux")).toBe(true);
    expect(isWithinDir(HOME, HOME, "linux")).toBe(true);
    expect(isWithinDir("/home/u2/x", HOME, "linux")).toBe(false);
    expect(isWithinDir("/a", "/", "linux")).toBe(true);
    expect(isStrictlyInside(HOME, HOME, "linux")).toBe(false);
    expect(isStrictlyInside("/home/u/x", HOME, "linux")).toBe(true);
  });

  test("win32: case and separators fold, the sibling boundary still holds", () => {
    expect(isWithinDir("C:\\Users\\U\\x", "c:/users/u", "win32")).toBe(true);
    expect(isWithinDir("C:\\Users\\u", "C:\\Users\\u", "win32")).toBe(true);
    expect(isWithinDir("C:\\Users\\u2\\x", "C:\\Users\\u", "win32")).toBe(false);
    expect(isWithinDir("c:\\a", "c:\\", "win32")).toBe(true);
    expect(isWithinDir("d:\\a", "c:\\", "win32")).toBe(false);
    expect(isStrictlyInside("C:\\Users\\u", "c:\\USERS\\U", "win32")).toBe(false);
    expect(isStrictlyInside("C:/Users/u/x", "C:\\Users\\u\\", "win32")).toBe(true);
  });
});

describe("tildeForm — today's `~` shortening, extended to win32 separators", () => {
  test("POSIX: byte-for-byte today's tildePath", () => {
    expect(tildeForm("/home/u", HOME, "linux")).toBe("~");
    expect(tildeForm("/home/u/.config/t/daemon.log", HOME, "linux")).toBe("~/.config/t/daemon.log");
    expect(tildeForm("/home/u2/x", HOME, "linux")).toBe("/home/u2/x");
    expect(tildeForm("/tmp/x", "", "linux")).toBe("/tmp/x");
  });

  test("win32: shortened, with the path's OWN separators kept in the rest", () => {
    expect(tildeForm("C:\\Users\\u", WINHOME, "win32")).toBe("~");
    expect(tildeForm("C:\\Users\\u\\proj\\log.txt", WINHOME, "win32")).toBe("~\\proj\\log.txt");
    expect(tildeForm("c:\\users\\u\\proj", WINHOME, "win32")).toBe("~\\proj");
    expect(tildeForm("C:/Users/U/x", "c:\\users\\u", "win32")).toBe("~/x");
    expect(tildeForm("C:\\Users\\u\\", WINHOME, "win32")).toBe("~\\");
    expect(tildeForm("C:\\Users\\u2\\x", WINHOME, "win32")).toBe("C:\\Users\\u2\\x");
    expect(tildeForm("D:\\x", "", "win32")).toBe("D:\\x");
    expect(tildeForm("C:\\Users\\u\\proj", "C:\\Users\\u\\", "win32")).toBe("~\\proj");
  });
});

describe("pathBaseName — the last segment, as the platform's own `basename` gives it", () => {
  const ROWS = [
    "C:\\",
    "C:x.png",
    "\\\\srv\\share\\",
    "a\\b",
    "C:/a/b.png",
    "C:/a\\b.png",
    "a/b/",
    "/",
    "",
    ".",
    "a/..",
    "//",
    "\\\\?\\C:\\a\\b.txt",
    "big.png",
    "a\\b.png",
  ];

  test("win32: agrees with path.win32.basename on every row", () => {
    const rows = [
      ...ROWS,
      path.win32.join("C:\\ws", "big.png"),
      path.win32.join("C:", "a", "b.png"),
      path.win32.join("\\\\srv\\share", "proj"),
      path.win32.join("a", "b/"),
    ];
    for (const p of rows) {
      expect(pathBaseName(p, "win32")).toBe(path.win32.basename(p));
    }
  });

  test("POSIX: agrees with path.posix.basename — a `\\` is a legal name character", () => {
    const rows = [...ROWS, path.posix.join("/ws", "big.png"), path.posix.join("a", "b/")];
    for (const p of rows) {
      expect(pathBaseName(p, "linux")).toBe(path.posix.basename(p));
      expect(pathBaseName(p, "darwin")).toBe(path.posix.basename(p));
    }
  });

  test("a root or an empty path has no name", () => {
    expect(pathBaseName("/", "linux")).toBe("");
    expect(pathBaseName("C:\\", "win32")).toBe("");
    expect(pathBaseName("", "win32")).toBe("");
  });
});

describe("expandHomeTilde — a config value's `~`, joined in the platform's flavour", () => {
  test("POSIX: today's forms, untouched anything else", () => {
    expect(expandHomeTilde("~", HOME, "linux")).toBe(HOME);
    expect(expandHomeTilde("~/cfg", HOME, "linux")).toBe(`${HOME}/cfg`);
    expect(expandHomeTilde("/abs/x", HOME, "linux")).toBe("/abs/x");
    expect(expandHomeTilde("rel/x", HOME, "linux")).toBe("rel/x");
  });

  test("win32: `~` and `~\\x` (and a `/`-rooted rest) join with a backslash", () => {
    expect(expandHomeTilde("~", WINHOME, "win32")).toBe(WINHOME);
    expect(expandHomeTilde("~\\cfg", WINHOME, "win32")).toBe(`${WINHOME}\\cfg`);
    expect(expandHomeTilde("~/cfg", WINHOME, "win32")).toBe(`${WINHOME}\\cfg`);
    expect(expandHomeTilde("rel\\x", WINHOME, "win32")).toBe("rel\\x");
    expect(expandHomeTilde("C:\\abs", WINHOME, "win32")).toBe("C:\\abs");
  });
});

// Row 44 (docs/fix/windows-native-fails.md): a Windows user could not name ANY
// absolute `mount.hide` / `mount.hideExtra` / `tools.writableDirs` path.
describe("isAbsoluteConfigPath / isHomeOrAbsoluteConfigPath / configPathForms", () => {
  const WIN_OK = ["C:\\x", "c:/x", "D:\\", "C:/", "\\\\server\\share", "\\\\srv\\sh\\dir", "/x"];
  const WIN_NO = [
    "C:x", // drive-relative
    "C:",
    "x\\y",
    "relative",
    "\\x", // rooted on the current drive but not a drive path: kept refused
    "\\\\?\\C:\\x", // device paths
    "\\\\.\\pipe\\p",
    "\\\\server", // no share
    "\\\\\\share",
    "",
  ];
  test("win32 accepts drive, UNC and `/…` roots; refuses drive-relative, device and bare names", () => {
    for (const p of WIN_OK) {
      expect(isAbsoluteConfigPath(p, "win32")).toBe(true);
    }
    for (const p of WIN_NO) {
      expect(isAbsoluteConfigPath(p, "win32")).toBe(false);
    }
  });

  test("POSIX is unchanged: only `/…`; a `C:\\` string stays refused (config is per host)", () => {
    for (const platform of ["darwin", "linux"]) {
      expect(isAbsoluteConfigPath("/x", platform)).toBe(true);
      for (const p of ["C:\\x", "c:/x", "\\\\server\\share", "x", "~/x", ""]) {
        expect(isAbsoluteConfigPath(p, platform)).toBe(false);
      }
    }
  });

  test("the `~` forms: `~/` everywhere, `~\\` on win32 only", () => {
    expect(isHomeOrAbsoluteConfigPath("~/x", "linux")).toBe(true);
    expect(isHomeOrAbsoluteConfigPath("~\\x", "linux")).toBe(false);
    expect(isHomeOrAbsoluteConfigPath("~/x", "win32")).toBe(true);
    expect(isHomeOrAbsoluteConfigPath("~\\x", "win32")).toBe(true);
    expect(isHomeOrAbsoluteConfigPath("~x", "win32")).toBe(false);
    expect(isHomeOrAbsoluteConfigPath("C:\\x", "win32")).toBe(true);
  });

  test("the message names the forms of the host's platform", () => {
    expect(configPathForms("linux")).toBe('"~/" or "/"');
    expect(configPathForms("win32")).toContain("X:\\");
    expect(configPathForms("win32")).toContain("\\\\server\\share");
  });
});
