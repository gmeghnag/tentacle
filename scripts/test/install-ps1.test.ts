import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { laptopAsset } from "../../packages/cli/src/update-plan.ts";

/**
 * `scripts/install.ps1` is Windows-only, so its SHAPE is pinned statically here
 * (runs on every host, no skip): the asset names it builds against the one truth
 * (`laptopAsset`), its env contract, and the two behaviours that are decisions
 * rather than details — the rename-aside commit (never a rename OVER a running
 * .exe) and the Git offer being ASKED, never silent (docs/feat/windows-distribution.md
 * D3/D7/D10). The native dry run on the PC is the behavioural proof.
 */
const SCRIPT = readFileSync(join(import.meta.dir, "..", "install.ps1"), "utf8");

describe("scripts/install.ps1 (D7)", () => {
  test("it builds the asset names from laptopAsset (one truth for the release)", () => {
    const match = /^\s*\$asset = "(.*)"$/m.exec(SCRIPT);
    expect(match).not.toBeNull();
    const template = match?.[1] ?? "";
    // The one placeholder is the arch `Get-Arch` returns; both expansions must be
    // exactly the names `tentacle update` expects.
    expect(template).toContain("$arch");
    for (const arch of ["x64", "arm64"]) {
      expect(template.replace("$arch", arch)).toBe(laptopAsset("win32", arch));
    }
  });

  test("it honours install.sh's four environment variables and default dir", () => {
    for (const name of [
      "TENTACLE_VERSION",
      "TENTACLE_INSTALL_DIR",
      "TENTACLE_DOWNLOAD_BASE",
      "TENTACLE_NO_POD_BINARIES",
    ]) {
      expect(SCRIPT).toContain(`env:${name}`);
    }
    expect(SCRIPT).toContain(".local\\bin");
    expect(SCRIPT).toContain("SHA256SUMS");
  });

  test("the commit is a rename-aside, never a move OVER the target (D3)", () => {
    expect(SCRIPT).toContain('".tentacle.exe.$hex.old"');
    // A plain overwrite of a RUNNING .exe is EPERM on Windows: the target is
    // moved aside first, and the staged file is moved in without -Force.
    expect(SCRIPT).not.toContain("Move-Item -Force");
    expect(SCRIPT).toContain("Move-Item -LiteralPath $target -Destination $aside");
    expect(SCRIPT).toContain("Move-Item -LiteralPath $staged -Destination $target");
    // Rollback names both paths, so a half-commit is never silent.
    expect(SCRIPT).toContain("the old tentacle is at $aside");
  });

  test("no failure path calls `exit`: under `irm … | iex` it closes the user's window", () => {
    // `iex` runs this script in the CALLER's session, so `exit` closes the
    // user's PowerShell window and takes the error message with it; `throw`
    // aborts this script only and leaves the session alone.
    const code = SCRIPT.split("\n")
      .filter((line) => !line.trimStart().startsWith("#"))
      .join("\n");
    expect(code).not.toMatch(/(?:^|[\s;{])exit(?:\s|$)/m);
    const fail = SCRIPT.slice(SCRIPT.indexOf("function Fail"), SCRIPT.indexOf("function Get-Arch"));
    expect(fail).toContain("throw");
  });

  test("the staged exe is judged by what it PRINTS, not by $LASTEXITCODE", () => {
    const start = SCRIPT.indexOf("$installed = $null");
    const end = SCRIPT.indexOf("if (-not $installed.StartsWith");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const probe = SCRIPT.slice(start, end);
    // In a fresh session $LASTEXITCODE is $null (so `-ne 0` is true), and a
    // pipeline cut short by `Select-Object -First 1` may never set it: a good
    // binary would be refused. The captured output is the honest signal.
    expect(probe).not.toContain("$LASTEXITCODE");
    expect(probe).toContain("[string]::IsNullOrEmpty($installed)");
    expect(probe).toContain("$installed = ([string]$lines[0]).Trim()");
  });

  test("the Git offer is behind a prompt and names winget install Git.Git", () => {
    const git = SCRIPT.slice(SCRIPT.indexOf("function Assert-Git"));
    const prompt = git.indexOf("Read-Host");
    expect(prompt).toBeGreaterThan(-1);
    expect(git).toContain("winget install Git.Git");
    // The winget call is AFTER the answer, never before it.
    expect(git.indexOf("& winget install Git.Git")).toBeGreaterThan(prompt);
    // Non-interactive: printed, never acted on.
    expect(git).toContain("if (-not $Interactive)");
  });

  test("the PATH change is asked for too, and only the USER PATH is written", () => {
    const path = SCRIPT.slice(SCRIPT.indexOf("function Assert-Path"));
    expect(path).toContain("Read-Host");
    expect(path).toContain('[Environment]::SetEnvironmentVariable("Path", $joined, "User")');
  });

  test("PowerShell 5.1: TLS 1.2 is set and no 7-only syntax is used", () => {
    expect(SCRIPT).toContain("#Requires -Version 5.1");
    expect(SCRIPT).toContain("[Net.SecurityProtocolType]::Tls12");
    // `??`, `?:` and `-Parallel` are PowerShell 7 additions.
    expect(SCRIPT).not.toContain("??");
    expect(SCRIPT).not.toContain("-Parallel");
  });

  test("the file is pure ASCII (PS 5.1 reads it as ANSI when nothing says UTF-8)", () => {
    // The Windows dry run caught this: PowerShell 5.1 decodes an undecorated
    // file with the ANSI code page, and a UTF-8 `✓`/`—` then becomes other
    // characters — a `'` among them, which broke the whole parse ("terminating
    // character missing") before a single line ran.
    const bad = [...SCRIPT].filter((ch) => ch.charCodeAt(0) > 127);
    expect(bad).toEqual([]);
    expect(SCRIPT).not.toContain("??");
    expect(SCRIPT).not.toContain("-Parallel");
  });
});
