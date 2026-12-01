# Install

On macOS or Linux (x64 and arm64), or on Windows (native beta, below; WSL2 also
works):

```sh
curl -fsSL tentacle.so/install | sh
```

It installs the CLI in `~/.local/bin` (no sudo), checks it against the
release's `SHA256SUMS`, then runs `tentacle update` to fetch the pod binaries.
On macOS it also installs the voice-dictation helper `tentacle-voice` next to it.
Options, as environment variables: `TENTACLE_VERSION=v0.1.0` (pin a release;
0.1.0 is the oldest), `TENTACLE_INSTALL_DIR`, and `TENTACLE_NO_POD_BINARIES=1`
(skip the pod binaries). The script is
[`scripts/install.sh`](scripts/install.sh); read it before piping it to `sh`.

## Windows (native, beta)

Native Windows is supported as a **beta**: the binaries are unsigned, and
Git Bash is its shell (below).

```powershell
irm https://tentacle.so/install.ps1 | iex
```

It installs `tentacle.exe` in `%USERPROFILE%\.local\bin` (no elevation),
checks it against the release's `SHA256SUMS`, then runs `tentacle update` to
fetch the pod binaries. Same four variables as the POSIX installer:
`TENTACLE_VERSION=v0.1.0` (pin a release; 0.1.0 is the oldest),
`TENTACLE_INSTALL_DIR`, `TENTACLE_NO_POD_BINARIES=1`, and
`TENTACLE_DOWNLOAD_BASE`. The script is
[`scripts/install.ps1`](scripts/install.ps1); read it before piping it to
`iex`. It asks before it changes anything: with no Git for Windows it offers
`winget install Git.Git`, and with the install dir not on your user `PATH` it
offers to add it — a non-interactive run only prints both commands.

- **Unsigned.** SmartScreen warns on the first run ("Windows protected your
  PC" → *More info* → *Run anyway*). Code signing comes before a public
  Windows release.
- **`tentacle update`** renames the running `tentacle.exe` aside
  (`.tentacle.exe.<hex>.old`) and commits the new binary into its name, because
  Windows cannot overwrite a running image; the aside is deleted at the next
  start, once no process runs from it. An update interrupted between the two
  renames leaves no `tentacle.exe` — re-run the installer, or rename the aside
  back (`move .tentacle.exe.<hex>.old tentacle.exe`).
- **scoop / winget:** the manifests are generated for every release
  (`bun run windows:manifests`) but not published yet. Once they are:
  `scoop install tentacle` / `winget install tentacle`. An install owned by one
  of them is never replaced by `tentacle update` — it prints that manager's own
  upgrade command and still fetches the pod binaries.

## Windows (WSL2)

tentacle runs on Windows **through WSL2** — as a Linux program inside the
WSL2 distro (x64 or arm64, a glibc one such as Ubuntu), not on native Windows.

1. If WSL2 is not installed yet: `wsl --install` in PowerShell, then reboot.
2. Inside the distro (`wsl`), run the `curl` line above; `tentacle update` works
   there too.
3. Keep projects in the Linux filesystem (`~/…`). A repo under `/mnt/c` works,
   but is much slower and reports odd file permissions.
4. Containers: turn on Docker Desktop's *WSL integration* for this distro, or
   install podman inside it.
5. Links, artifacts and the clipboard go to Windows (`explorer.exe`,
   `clip.exe`, PowerShell), so they need interop: the default, and with the
   Windows `PATH` appended (`appendWindowsPath`, on by default in
   `/etc/wsl.conf`). With interop off — the Windows tools are then missing from
   `PATH`, or, with `explorer.exe` still on it, unrunnable — tentacle falls back
   to the Linux tools (`xdg-open`, `wl-copy`/`xclip`/`xsel`) and, when there are
   none, the notice names what it tried.

Not supported: the browser tools against a Windows Chrome; keep-awake (it is
macOS-only, so Windows may still sleep and nothing warns you). If a link or an
artifact does not open, check interop first.

## Getting started

The first run creates `~/.config/tentacle/` with a commented `config.jsonc` and
a `PROMPT.md`. Point it at your model:

```jsonc
// ~/.config/tentacle/config.jsonc
{
  "model": {
    "baseURL": "http://localhost:8080/v1",
    "model": "my-model",
    "apiKey": "your-api-key"
  }
}
```

Next: [the ways to run it](docs/guide/running.md) and [configuration](docs/guide/configuration.md).
