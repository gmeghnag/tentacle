# tentacle installer - Windows (native, beta)
#
#   irm https://tentacle.so/install.ps1 | iex
#
# Downloads the tentacle .exe for this machine from the GitHub release, checks it
# against the release's SHA256SUMS, and installs it into your user directory (no
# elevation). It also installs the OPTIONAL Windows desktop helper beside it
# (`tentacle-desktop.exe`, checked the same way, never fatal: OD15). Then it runs
# `tentacle update` for the same version, which fetches the Linux binaries
# `tentacle run` / `tentacle attach` inject into pods.
#
# It needs Git for Windows (tentacle's shell is Git Bash): when Git is missing,
# this script OFFERS `winget install Git.Git` - it never installs it silently.
# Once the manifests are published, `winget install tentacle` / `scoop install
# tentacle` install the same asset.
#
#   docs/feat/windows-distribution.md (D3 rename-aside, D7 this script, D10).
#   The PowerShell twin of scripts/install.sh, and it keeps install.sh's contract:
#   the same four environment variables, the same default install dir, the same
#   checksum-then-`--version`-then-commit order.
#
# Environment (all optional):
#   TENTACLE_VERSION         release tag to install, e.g. v0.1.0 (default: latest;
#                            0.1.0 is the oldest version this installer accepts)
#   TENTACLE_INSTALL_DIR     where tentacle.exe goes (default: %USERPROFILE%\.local\bin)
#   TENTACLE_NO_POD_BINARIES set to 1 to skip the Linux pod binaries (~2 x 90 MB);
#                            `tentacle update` fetches them later
#   TENTACLE_DOWNLOAD_BASE   serve the assets from another URL (a mirror, or a test
#                            server). Non-https only if you trust the network path.
#
# Usage with options:
#   irm https://tentacle.so/install.ps1 | iex    (with the variables set first:
#   $env:TENTACLE_VERSION = "v0.1.0")

#Requires -Version 5.1

$ErrorActionPreference = "Stop"

# Windows PowerShell 5.1 defaults to TLS 1.0 against github.com; ask for 1.2.
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Repo = "gmeghnag/tentacle"

function Say($text) { Write-Host $text }
# A failure THROWS and never calls `exit`: the documented entry point is
# `irm ... | iex`, which runs this script IN the caller's own session, so `exit`
# would close the user's PowerShell window and take the message with it. A throw
# stops this script only; the error line is what the user reads and reports.
function Fail($text) {
  throw "tentacle install: error: $text"
}

# A prompt is only offered when a person is watching: an `irm | iex` in CI, or a
# non-interactive host, must never block waiting for an answer.
$Interactive = [Environment]::UserInteractive
if (-not [string]::IsNullOrEmpty($env:CI)) { $Interactive = $false }

function Get-Arch {
  # An x64 PowerShell on an ARM64 machine says AMD64 in PROCESSOR_ARCHITECTURE;
  # the W6432 variant is the real machine.
  $arch = $env:PROCESSOR_ARCHITEW6432
  if ([string]::IsNullOrEmpty($arch)) { $arch = $env:PROCESSOR_ARCHITECTURE }
  switch ($arch) {
    "AMD64" { return "x64" }
    "ARM64" { return "arm64" }
    default { Fail "unsupported CPU architecture: $arch (tentacle needs x64 or arm64)" }
  }
}

# vX.Y.Z[-pre] -> refuse anything older than 0.1.0 (same rule as install.sh).
function Assert-Version($value) {
  $v = $value
  if ($v.StartsWith("v")) { $v = $v.Substring(1) }
  if ($v -notmatch '^\d+\.\d+\.\d+') { Fail "TENTACLE_VERSION must look like v0.1.0 (got $value)" }
  if ($v -match '^0\.0\.' -or $v -match '^0\.1\.0-') {
    Fail "versions before 0.1.0 cannot be installed (got $value)"
  }
}

function Get-ListedSum($sumsFile, $asset) {
  foreach ($line in (Get-Content -LiteralPath $sumsFile)) {
    $parts = $line -split '\s+', 2
    if ($parts.Count -lt 2) { continue }
    # `<hex>  <name>` (sha256sum) or `<hex> *<name>` (binary mode).
    $name = $parts[1].Trim().TrimStart("*")
    if ($name -eq $asset) { return $parts[0].Trim().ToLowerInvariant() }
  }
  return $null
}

function Save-Asset($url, $dest) {
  # HTTPS only unless a non-https mirror was set explicitly.
  if ($url -notmatch '^https://' -and [string]::IsNullOrEmpty($env:TENTACLE_DOWNLOAD_BASE)) {
    Fail "refusing a non-https download: $url"
  }
  try {
    Invoke-WebRequest -Uri $url -OutFile $dest -UseBasicParsing
  } catch {
    Fail "download failed: $url ($($_.Exception.Message))"
  }
}

# Windows only lets the image of a RUNNING .exe be renamed aside, never
# overwritten (a plain rename over it is EPERM). So: aside, commit, roll back on
# failure. The aside is unique per attempt, so an old tentacle still running from
# a previous aside never blocks this one; `Remove-OldAsides` sweeps it later.
function Install-Executable($staged, $target) {
  $installDir = Split-Path -Parent $target
  $aside = $null
  if (Test-Path -LiteralPath $target) {
    $hex = -join ((1..12) | ForEach-Object { "{0:x}" -f (Get-Random -Maximum 16) })
    $aside = Join-Path $installDir ".tentacle.exe.$hex.old"
    try {
      Move-Item -LiteralPath $target -Destination $aside
    } catch {
      Fail "cannot move the existing $target aside ($($_.Exception.Message)); close any running tentacle and retry"
    }
  }
  try {
    Move-Item -LiteralPath $staged -Destination $target
  } catch {
    $reason = $_.Exception.Message
    if ($null -ne $aside) {
      try {
        Move-Item -LiteralPath $aside -Destination $target
      } catch {
        Fail "$target could not be written ($reason) and the old tentacle is at $aside; put it back with:`n  move `"$aside`" `"$target`""
      }
      Fail "$target could not be written ($reason); the old tentacle was renamed back"
    }
    Fail "$target could not be written ($reason)"
  }
}

function Remove-OldAsides($installDir) {
  # Best-effort: an aside a running old tentacle still holds cannot be deleted
  # yet and is skipped - the next install or `tentacle` start sweeps it.
  Get-ChildItem -LiteralPath $installDir -Filter ".tentacle.exe.*.old" -File -ErrorAction SilentlyContinue |
    ForEach-Object { Remove-Item -LiteralPath $_.FullName -ErrorAction SilentlyContinue }
}

# The Windows desktop-control helper (docs/feat/desktop-control-d5.md, OD15): an
# OPTIONAL second .exe BESIDE tentacle.exe. The twin of install.sh's
# `install_desktop`, and it keeps that contract: the download is checked against
# the SAME release SHA256SUMS as tentacle itself before it runs, and the helper is
# REPAIRED only when its `--version` differs from this tentacle's (kept otherwise,
# so a reinstall never rewrites a file for no reason). A helper failure NEVER
# fails the tentacle install (OD15): every path here prints one line and returns.
function Install-DesktopHelper($installDir, $base, $installedVersion, $sumsFile, $arch) {
  $helperAsset = "tentacle-desktop-windows-$arch.exe"
  $targetHelper = Join-Path $installDir "tentacle-desktop.exe"
  $want = Get-ListedSum $sumsFile $helperAsset
  if ([string]::IsNullOrEmpty($want)) {
    Say "  - desktop helper not in this release (desktop control needs a newer one)"
    return
  }
  # `<cli version> protocol 2`: the same line `--version` prints, and what the CLI
  # refuses a helper on (desktop-wire.ts).
  $expected = "tentacle-desktop $installedVersion protocol 2"
  if (Test-Path -LiteralPath $targetHelper) {
    $current = ""
    try {
      $lines = @(& $targetHelper --version 2>$null)
      if ($lines.Count -gt 0) { $current = ([string]$lines[0]).Trim() }
    } catch {
      $current = ""
    }
    if ($current -eq $expected) {
      Say "  = $targetHelper kept ($current)"
      return
    }
  }
  # Staged NEXT TO its destination, `.exe` last: Windows only runs a file it
  # recognises as an executable.
  $staged = Join-Path $installDir ".tentacle-desktop.install.$PID.exe"
  try {
    Save-Asset "$base/$helperAsset" $staged
    $got = (Get-FileHash -LiteralPath $staged -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($got -ne $want) {
      Say "  ! desktop helper skipped: checksum mismatch for $helperAsset (expected $want, got $got)"
      return
    }
    $reports = ""
    try {
      $lines = @(& $staged --version 2>$null)
      if ($lines.Count -gt 0) { $reports = ([string]$lines[0]).Trim() }
    } catch {
      $reports = ""
    }
    if ($reports -eq $expected) {
      # Reuse the tested rename-aside commit (D3): a running old helper must not
      # be overwritten in place. A failure here throws and is caught below (OD15).
      Install-Executable $staged $targetHelper
      Say "  installed: $targetHelper ($reports)"
    } elseif ($reports.StartsWith("tentacle-desktop ")) {
      Say "  - desktop helper skipped: it reports '$reports', this tentacle is $installedVersion"
    } else {
      Say "  - desktop helper skipped: it does not run on this machine"
    }
  } catch {
    # OD15: the helper is optional, so nothing here fails the install.
    Say "  ! desktop helper skipped: $($_.Exception.Message)"
  } finally {
    if (Test-Path -LiteralPath $staged) { Remove-Item -LiteralPath $staged -ErrorAction SilentlyContinue }
  }
}

function Assert-Git {
  # tentacle's shell is Git Bash, so Git for Windows is a real requirement. Ask,
  # never install silently; a non-interactive run gets the command and a URL.
  if ($null -ne (Get-Command git -ErrorAction SilentlyContinue)) { return }
  foreach ($candidate in @("$env:ProgramFiles\Git\bin\bash.exe", "${env:ProgramFiles(x86)}\Git\bin\bash.exe")) {
    if (Test-Path -LiteralPath $candidate) { return }
  }
  $command = "winget install Git.Git"
  if (-not $Interactive) {
    Say "  - Git for Windows was not found. Install it with '$command' (or https://git-scm.com/download/win)"
    return
  }
  $answer = Read-Host "Install Git for Windows now with 'winget install Git.Git'? [y/N]"
  if ($answer -ne "y" -and $answer -ne "Y") {
    Say "  - skipped: install Git later with '$command' (tentacle needs it for its shell)"
    return
  }
  if ($null -eq (Get-Command winget -ErrorAction SilentlyContinue)) {
    Say "  - winget is not available; install Git from https://git-scm.com/download/win"
    return
  }
  & winget install Git.Git
}

function Assert-Path($installDir) {
  $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
  if ($null -eq $userPath) { $userPath = "" }
  if (($userPath -split ';') -icontains $installDir) { return }
  if (-not $Interactive) {
    Say ""
    Say "$installDir is not on your user PATH. Add it with:"
    Say "  [Environment]::SetEnvironmentVariable('Path', [Environment]::GetEnvironmentVariable('Path', 'User') + ';$installDir', 'User')"
    return
  }
  $answer = Read-Host "Add $installDir to your user PATH? [y/N]"
  if ($answer -ne "y" -and $answer -ne "Y") {
    Say "  - PATH unchanged; add $installDir yourself to run 'tentacle' from a new terminal"
    return
  }
  $joined = ($userPath.TrimEnd(';') + ";" + $installDir).TrimStart(';')
  [Environment]::SetEnvironmentVariable("Path", $joined, "User")
  Say "  PATH: $installDir added to your user PATH (open a new terminal)"
}

function Main {
  if ([string]::IsNullOrEmpty($env:USERPROFILE)) { Fail "USERPROFILE is not set" }
  $arch = Get-Arch
  $asset = "tentacle-bun-windows-$arch.exe"

  $version = $env:TENTACLE_VERSION
  if ([string]::IsNullOrEmpty($version)) { $version = "latest" }
  if ($version -eq "latest") {
    $base = "https://github.com/$Repo/releases/latest/download"
  } else {
    if (-not $version.StartsWith("v")) { $version = "v$version" }
    Assert-Version $version
    $base = "https://github.com/$Repo/releases/download/$version"
  }
  if (-not [string]::IsNullOrEmpty($env:TENTACLE_DOWNLOAD_BASE)) { $base = $env:TENTACLE_DOWNLOAD_BASE }

  $installDir = $env:TENTACLE_INSTALL_DIR
  if ([string]::IsNullOrEmpty($installDir)) { $installDir = Join-Path $env:USERPROFILE ".local\bin" }
  if (-not (Test-Path -LiteralPath $installDir)) {
    New-Item -ItemType Directory -Path $installDir -Force | Out-Null
  }

  $target = Join-Path $installDir "tentacle.exe"
  $sumsFile = Join-Path $env:TEMP "tentacle-SHA256SUMS-$PID.txt"
  # Staged NEXT TO its destination, so the commit is a same-volume rename (and
  # `.exe` last: Windows only runs a file it recognises as an executable).
  $staged = Join-Path $installDir ".tentacle.install.$PID.exe"

  try {
    Say "Installing tentacle ($version, $asset)"
    Save-Asset "$base/SHA256SUMS" $sumsFile

    Save-Asset "$base/$asset" $staged
    $want = Get-ListedSum $sumsFile $asset
    if ([string]::IsNullOrEmpty($want)) { Fail "$asset is not listed in the release's SHA256SUMS" }
    $got = (Get-FileHash -LiteralPath $staged -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($got -ne $want) { Fail "checksum mismatch for $asset (expected $want, got $got)" }

    # Judge the staged exe by what it PRINTS, never by `$LASTEXITCODE`: in a
    # fresh session that variable is `$null` (so `-ne 0` is true) and a pipeline
    # stopped early by `Select-Object -First 1` may never set it, which would
    # wrongly refuse a good binary.
    $installed = $null
    try {
      $lines = @(& $staged --version 2>$null)
      if ($lines.Count -gt 0) { $installed = ([string]$lines[0]).Trim() }
    } catch {
      $installed = $null
    }
    if ([string]::IsNullOrEmpty($installed)) {
      Fail "the downloaded tentacle does not run on this machine"
    }
    if (-not $installed.StartsWith("tentacle ")) {
      Fail "the downloaded file is not tentacle (it printed: $installed)"
    }
    $installedVersion = $installed.Substring("tentacle ".Length).Trim()
    if ($version -ne "latest" -and "v$installedVersion" -ne $version) {
      Fail "asked for $version but the release contains tentacle $installedVersion"
    }
    Assert-Version "v$installedVersion"

    Install-Executable $staged $target
    Remove-OldAsides $installDir
    Say "  installed: $target ($installed)"

    # The Windows desktop helper is OPTIONAL and never fatal (OD15): best-effort,
    # exactly as install.sh runs install_desktop after the CLI lands.
    Install-DesktopHelper $installDir $base $installedVersion $sumsFile $arch

    # The Linux binaries tentacle injects into pods: the same code path as a
    # later `tentacle update` (checksums, version marker, atomic).
    if ($env:TENTACLE_NO_POD_BINARIES -ne "1") {
      & $target update --version "v$installedVersion"
      if ($LASTEXITCODE -ne 0) {
        Fail "tentacle is installed, but fetching the pod binaries failed; retry with: tentacle update"
      }
    } else {
      Say "  - pod binaries skipped (run 'tentacle update' to fetch them)"
    }

    Assert-Git
    Assert-Path $installDir

    Say ""
    Say "Run 'tentacle' to start. The first run creates its config.jsonc;"
    Say "point it at your model there."
  } finally {
    if (Test-Path -LiteralPath $staged) { Remove-Item -LiteralPath $staged -ErrorAction SilentlyContinue }
    if (Test-Path -LiteralPath $sumsFile) { Remove-Item -LiteralPath $sumsFile -ErrorAction SilentlyContinue }
  }
}

# Everything runs inside Main, called on the last line: if the download is cut
# short, PowerShell never sees the call and nothing half-runs.
Main
