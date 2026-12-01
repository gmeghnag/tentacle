// The wire loop (docs/feat/desktop-control-d5.md, Design): a stdin reader, the
// ops on worker threads, one stdout writer thread fed by a queue, and the
// controls thread (hotkey + LL hooks + WinEvent hooks + tray, one message
// loop).
//
// The shape is deliberate: `transport`-style concurrency. A long `shot` must not
// hold up an `arm`, and a `bad_request` line must not end the wire — the link has
// a pending map to release, and a helper that exits on garbage is a helper the
// daemon loses mid-lease.
#[cfg(windows)]
mod wire;

#[cfg(windows)]
fn main() {
    wire::main();
}

#[cfg(not(windows))]
fn main() {
    eprintln!(
        "tentacle-desktop: the desktop helper is Windows-only (this build was compiled for {}); \
         see native/desktop-mac for macOS",
        std::env::consts::OS
    );
    std::process::exit(3);
}
