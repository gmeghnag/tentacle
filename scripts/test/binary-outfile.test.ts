import { describe, expect, test } from "bun:test";
import { binaryOutfile } from "../binary-outfile.ts";

// Bun's `compile.outfile` gets the `.exe` suffix appended for a Windows TARGET,
// whatever the host: the file it writes is NOT the name asked for (a
// `bun-windows-x64` build of `dist/tentacle` lands in `dist/tentacle.exe`).
// scripts/build.ts reads the binary back to check its markers, so it must name
// the real file (docs/feat/windows-ci.md).

describe("binaryOutfile: the file Bun actually writes", () => {
  test("a windows x64 target gets .exe on this (non-Windows) host", () => {
    expect(binaryOutfile("dist/tentacle", "bun-windows-x64", "darwin")).toBe("dist/tentacle.exe");
  });

  test("a windows arm64 target gets .exe too", () => {
    expect(binaryOutfile("dist/tentacle", "bun-windows-arm64", "darwin")).toBe("dist/tentacle.exe");
  });

  test("no target on Windows gets .exe (a native build is a .exe)", () => {
    expect(binaryOutfile("dist/tentacle", undefined, "win32")).toBe("dist/tentacle.exe");
    expect(binaryOutfile("dist/tentacle", "", "win32")).toBe("dist/tentacle.exe");
  });

  test("no target off Windows keeps the base name", () => {
    expect(binaryOutfile("dist/tentacle", undefined, "darwin")).toBe("dist/tentacle");
    expect(binaryOutfile("dist/tentacle", undefined, "linux")).toBe("dist/tentacle");
    expect(binaryOutfile("dist/tentacle", "", "linux")).toBe("dist/tentacle");
  });

  test("a name that already ends in .exe is not given a second one (Bun's own rule)", () => {
    expect(binaryOutfile("dist/tentacle.exe", undefined, "win32")).toBe("dist/tentacle.exe");
    expect(binaryOutfile("dist/tentacle.EXE", "bun-windows-x64", "darwin")).toBe(
      "dist/tentacle.EXE",
    );
    // Only a SUFFIX counts: `.exe` in the middle is a bare name.
    expect(binaryOutfile("dist/a.exe.d/tentacle", "bun-windows-x64", "darwin")).toBe(
      "dist/a.exe.d/tentacle.exe",
    );
  });

  test("a linux target on a Windows host keeps the base name: the TARGET decides", () => {
    expect(binaryOutfile("dist/tentacle", "bun-linux-x64", "win32")).toBe("dist/tentacle");
    expect(binaryOutfile("dist/tentacle", "bun-darwin-arm64", "win32")).toBe("dist/tentacle");
  });
});
