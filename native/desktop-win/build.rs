// Uses the generated version file + the per-monitor-v2 manifest
// (docs/feat/desktop-control-d5.md, OD3/OD15).
//
// The version line is what `--version` prints and what `scripts/install.ps1`
// compares (`tentacle-desktop <cli version> protocol <n>` — P3): the CLI's own
// version, handed in by `scripts/desktop-build.ts` as `TENTACLE_VERSION`, so the
// helper can never drift from the `tentacle` it ships with. `cargo test` on a
// bare checkout has no env var and falls back to the crate version: the PURE
// modules do not read it.
use std::env;
use std::fs;
use std::path::Path;

fn main() {
    println!("cargo:rerun-if-env-changed=TENTACLE_VERSION");
    println!("cargo:rerun-if-changed=app.manifest");
    let version = env::var("TENTACLE_VERSION").unwrap_or_else(|_| env!("CARGO_PKG_VERSION").to_string());
    let out = Path::new(&env::var("OUT_DIR").expect("OUT_DIR")).join("version.rs");
    fs::write(&out, format!("pub const CLI_VERSION: &str = {version:?};\n"))
        .expect("write version.rs");

    // OD3: per-monitor-v2 DPI from the very first pixel. The manifest is the
    // authoritative half; `SetProcessDpiAwarenessContext` at start is the belt.
    // MSVC only — GNU targets get the API call alone (the manifest flag is
    // `-MANIFESTINPUT`, an MSVC link.exe option).
    let target_env = env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();
    if target_env == "msvc" {
        let manifest = Path::new(&env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"))
            .join("app.manifest");
        // `MANIFESTINPUT` is only accepted together with `MANIFEST:EMBED`.
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
    }
}
