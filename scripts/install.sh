#!/bin/sh
# tentacle installer
#
#   curl -fsSL tentacle.so/install | sh
#
# Downloads the tentacle binary for this machine from the GitHub release,
# checks it against the release's SHA256SUMS and installs it without sudo.
# On macOS it also installs the voice-dictation helper (tentacle-voice) and the
# desktop-control helper (tentacle-desktop) next to it, when the release has
# them; a missing or bad helper never fails the install.
# Then it runs `tentacle update` for the same version, which fetches the Linux
# binaries that `tentacle run` / `tentacle attach` inject into pods.
#
# Environment (all optional):
#   TENTACLE_VERSION         release tag to install, e.g. v0.1.0 (default: latest;
#                            0.1.0 is the oldest version this installer accepts)
#   TENTACLE_INSTALL_DIR     where the binary goes (default: ~/.local/bin)
#   TENTACLE_NO_POD_BINARIES set to 1 to skip the Linux pod binaries (~2 x 90 MB);
#                            `tentacle update` fetches them later
#   TENTACLE_CONFIG_DIR      tentacle's config dir (same rule as tentacle itself:
#                            $TENTACLE_CONFIG_DIR, else $XDG_CONFIG_HOME/tentacle,
#                            else ~/.config/tentacle); pod binaries go in its bin/
#   TENTACLE_DOWNLOAD_BASE   serve the CLI assets from another URL (a mirror, or a
#                            test server). A non-https URL disables the https-only
#                            check: use one only if you trust the network path.
#                            The pod binaries always come from GitHub (via update).
#
# Usage with options:
#   curl -fsSL tentacle.so/install | TENTACLE_VERSION=v0.1.0 sh

# Everything runs inside main(), called on the last line: if the download is cut
# short, sh never sees the call and nothing half-runs.

set -eu

REPO="gmeghnag/tentacle"

say() { printf '%s\n' "$*"; }
err() { printf 'tentacle install: error: %s\n' "$*" >&2; exit 1; }
has() { command -v "$1" >/dev/null 2>&1; }

download() { # url dest
  # HTTPS only (redirects included) unless a non-https mirror was set explicitly.
  case "$1" in
    https://*) curl_tls="--proto =https --tlsv1.2" wget_tls="--https-only" ;;
    *) curl_tls="" wget_tls="" ;;
  esac
  if has curl; then
    # shellcheck disable=SC2086 # the TLS flags are meant to split
    curl -fsSL --retry 3 $curl_tls -o "$2" "$1"
  elif has wget; then
    # shellcheck disable=SC2086
    wget -q $wget_tls -O "$2" "$1"
  else
    err "need curl or wget"
  fi
}

sha256_of() { # file -> hex digest
  if has sha256sum; then
    sha256sum "$1" | cut -d' ' -f1
  elif has shasum; then
    shasum -a 256 "$1" | cut -d' ' -f1
  else
    err "need sha256sum or shasum to verify the download"
  fi
}

listed_sum() { # asset-name -> its digest in SHA256SUMS (empty when not listed)
  awk -v n="$1" '$2 == n || $2 == "*"n { print $1 }' "$tmp/SHA256SUMS"
}

verify() { # file asset-name
  want=$(listed_sum "$2")
  [ -n "$want" ] || err "$2 is not listed in the release's SHA256SUMS"
  got=$(sha256_of "$1")
  [ "$got" = "$want" ] || err "checksum mismatch for $2 (expected $want, got $got)"
}

# The macOS voice-dictation helper (docs/feat/voice-release.md): ONE universal
# binary, installed next to tentacle, where the TUI looks for it first. Optional
# by design: every failure here prints one line and returns, the CLI install
# never fails on it.
install_voice() {
  asset=tentacle-voice-darwin
  want=$(listed_sum "$asset")
  if [ -z "$want" ]; then
    say "  - voice helper not in this release (voice dictation needs a newer one)"
    return 0
  fi
  if ! download "$base/$asset" "$voice_staged" 2>/dev/null; then
    say "  ! voice helper skipped: download failed ($base/$asset)" >&2
    rm -f "$voice_staged"
    return 0
  fi
  got=$(sha256_of "$voice_staged")
  if [ "$got" != "$want" ]; then
    say "  ! voice helper skipped: checksum mismatch for $asset (expected $want, got $got)" >&2
    rm -f "$voice_staged"
    return 0
  fi
  chmod 755 "$voice_staged"
  # The helper targets macOS 26 (SpeechTranscriber); an older macOS refuses to
  # load it, so `--version` failing is the "does it run here" check.
  voice_installed=$("$voice_staged" --version 2>/dev/null) || voice_installed=""
  case "$voice_installed" in
    "tentacle-voice "*) ;;
    *)
      say "  - voice helper skipped: it does not run on this Mac (voice dictation needs macOS 26)"
      rm -f "$voice_staged"
      return 0
      ;;
  esac
  mv -f "$voice_staged" "$install_dir/tentacle-voice"
  say "  ✓ $install_dir/tentacle-voice ($voice_installed)"
}

# The macOS desktop-control helper (docs/feat/desktop-control-d2.md C): ONE
# universal binary, installed next to tentacle. Optional like the voice helper:
# every failure here prints one line and returns, the CLI install never fails on it.
#
# **An installed helper is KEPT when it already reports this CLI's version and
# protocol** (decision 2). An ad-hoc signature is keyed to the binary's own hash,
# so a rebuilt helper LOSES the person's two TCC grants; S0 measured two builds of
# the same source as NOT byte-identical (ld's random LC_UUID), so the version — not
# a checksum — is the comparison. Across a CLI release the helper is replaced and
# `tentacle desktop status` asks for the two toggles again.
install_desktop() {
  asset=tentacle-desktop-darwin
  want=$(listed_sum "$asset")
  if [ -z "$want" ]; then
    say "  - desktop helper not in this release (desktop control needs a newer one)"
    return 0
  fi
  target_helper="$install_dir/tentacle-desktop"
  if [ -x "$target_helper" ]; then
    current=$("$target_helper" --version 2>/dev/null) || current=""
    case "$current" in
      "tentacle-desktop $installed_version protocol 2")
        say "  = $target_helper kept ($current): its macOS grants stay"
        return 0
        ;;
    esac
  fi
  if ! download "$base/$asset" "$desktop_staged" 2>/dev/null; then
    say "  ! desktop helper skipped: download failed ($base/$asset)" >&2
    rm -f "$desktop_staged"
    return 0
  fi
  got=$(sha256_of "$desktop_staged")
  if [ "$got" != "$want" ]; then
    say "  ! desktop helper skipped: checksum mismatch for $asset (expected $want, got $got)" >&2
    rm -f "$desktop_staged"
    return 0
  fi
  chmod 755 "$desktop_staged"
  # The helper targets macOS 14; an older macOS refuses to load it, so `--version`
  # failing is the "does it run here" check — and a helper of ANOTHER tentacle
  # version would be refused by the CLI as a version mismatch, so it is skipped too.
  desktop_installed=$("$desktop_staged" --version 2>/dev/null) || desktop_installed=""
  case "$desktop_installed" in
    "tentacle-desktop $installed_version protocol "*)
      mv -f "$desktop_staged" "$target_helper"
      say "  ✓ $target_helper ($desktop_installed)"
      ;;
    "tentacle-desktop "*)
      say "  - desktop helper skipped: it reports '$desktop_installed', this tentacle is $installed_version"
      rm -f "$desktop_staged"
      ;;
    *)
      say "  - desktop helper skipped: it does not run on this Mac (desktop control needs macOS 14)"
      rm -f "$desktop_staged"
      ;;
  esac
}

detect_target() {
  os=$(uname -s)
  arch=$(uname -m)
  case "$arch" in
    x86_64 | amd64) arch=x64 ;;
    aarch64 | arm64) arch=arm64 ;;
    *) err "unsupported CPU architecture: $arch" ;;
  esac
  case "$os" in
    Darwin)
      # An x64 shell under Rosetta on Apple Silicon: install the native build.
      if [ "$arch" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then
        arch=arm64
      fi
      os=darwin
      ;;
    Linux)
      # The binaries are glibc-linked; musl systems (Alpine, ...) cannot run them.
      if ls /lib/ld-musl-* >/dev/null 2>&1 || (ldd --version 2>&1 | grep -qi musl); then
        err "this system uses musl libc (e.g. Alpine); tentacle needs glibc"
      fi
      os=linux
      ;;
    *) err "unsupported OS: $os (tentacle runs on macOS and Linux)" ;;
  esac
  target="bun-$os-$arch"
}

check_version() { # vX.Y.Z[-pre] -> refuse anything older than 0.1.0
  v=${1#v}
  case "$v" in
    [0-9]*.[0-9]*.[0-9]*) ;;
    *) err "TENTACLE_VERSION must look like v0.1.0 (got $1)" ;;
  esac
  case "$v" in
    0.0.* | 0.1.0-*) err "versions before 0.1.0 cannot be installed (got $1)" ;;
  esac
}

main() {
  [ -n "${HOME:-}" ] || err "HOME is not set"
  detect_target

  version="${TENTACLE_VERSION:-latest}"
  if [ "$version" = latest ]; then
    base="https://github.com/$REPO/releases/latest/download"
  else
    case "$version" in v*) ;; *) version="v$version" ;; esac
    check_version "$version"
    base="https://github.com/$REPO/releases/download/$version"
  fi
  base="${TENTACLE_DOWNLOAD_BASE:-$base}"

  install_dir="${TENTACLE_INSTALL_DIR:-$HOME/.local/bin}"
  mkdir -p "$install_dir"

  tmp=$(mktemp -d 2>/dev/null || mktemp -d -t tentacle)
  # The new binary is staged NEXT TO its destination, so the final mv is an
  # atomic rename on one filesystem: an interrupted install never leaves a
  # truncated tentacle, and a running tentacle keeps its old inode.
  staged="$install_dir/.tentacle.install.$$"
  voice_staged="$install_dir/.tentacle-voice.install.$$"
  desktop_staged="$install_dir/.tentacle-desktop.install.$$"
  trap 'rm -rf "$tmp" "$staged" "$voice_staged" "$desktop_staged"' EXIT
  trap 'exit 130' INT TERM

  say "Installing tentacle ($version, $target)"
  download "$base/SHA256SUMS" "$tmp/SHA256SUMS" ||
    err "no release found at $base (check TENTACLE_VERSION; until a release is published, set one explicitly)"

  # 1) The CLI for this machine.
  download "$base/tentacle-$target" "$staged" || err "download failed: $base/tentacle-$target"
  verify "$staged" "tentacle-$target"
  chmod 755 "$staged"
  installed=$("$staged" --version 2>/dev/null) || err "the downloaded tentacle does not run on this machine"
  case "$installed" in
    "tentacle "*) ;;
    *) err "the downloaded binary is not tentacle (it printed: $installed)" ;;
  esac
  installed_version=${installed#tentacle }
  if [ "$version" != latest ] && [ "v$installed_version" != "$version" ]; then
    err "asked for $version but the release contains tentacle $installed_version"
  fi
  check_version "v$installed_version"
  mv -f "$staged" "$install_dir/tentacle"
  say "  ✓ $install_dir/tentacle ($installed)"

  # 2) macOS: the voice helper — before the pod binaries, so a failure there
  # (which ends the script) never costs the helper.
  if [ "$os" = darwin ]; then
    install_voice
    # The desktop helper is optional too, and equally never fatal.
    install_desktop
  fi

  # 3) The Linux binaries tentacle injects into pods (run / attach): the same
  # code path as a later `tentacle update` (checksums, version marker, atomic).
  if [ "${TENTACLE_NO_POD_BINARIES:-0}" != 1 ]; then
    "$install_dir/tentacle" update --version "v$installed_version" ||
      err "tentacle is installed, but fetching the pod binaries failed; retry with: tentacle update"
  else
    say "  - pod binaries skipped (run 'tentacle update' to fetch them)"
  fi

  case ":${PATH:-}:" in
    *":$install_dir:"*) ;;
    *)
      say ""
      say "$install_dir is not on your PATH. Add it with:"
      case "$(basename "${SHELL:-sh}")" in
        fish) say "  fish_add_path $install_dir" ;;
        zsh) say "  echo 'export PATH=\"$install_dir:\$PATH\"' >> ~/.zshrc" ;;
        *) say "  echo 'export PATH=\"$install_dir:\$PATH\"' >> ~/.bashrc" ;;
      esac
      ;;
  esac

  say ""
  say "Run 'tentacle' to start. The first run creates its config.jsonc;"
  say "point it at your model there."
}

main "$@"
