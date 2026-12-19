// The PURE half of the Windows desktop helper (docs/feat/desktop-control-d5.md,
// OD2): `protocol` (the wire), `latch` (Control.swift's token latch), `status`
// (StatusModel.swift's indicator text), `keys` (canonical chord → virtual key)
// and `probe_verdict` (facts → a probe state). No Win32 here: this crate half
// compiles and `cargo test`s on ANY host, which is the loop the plan wants.
//
// The Win32 shells are gated on `cfg(windows)` — they are the half that only
// the owner's PC (or CI's `windows-latest`) can build:
// `probe windows shot tree input actions controls tray` (OD2) plus `state`
// (the one latch, the one stdout writer, the clock) and `fail` (the wire's
// `{code, message}` refusal). `windows.rs` is declared as module `win`, because
// a module named `windows` would shadow the `windows` crate that UIA and WIC
// come from.
pub mod dialog;
pub mod group;
pub mod icon;
pub mod keys;
pub mod latch;
pub mod page;
pub mod probe_verdict;
pub mod protocol;
pub mod status;

#[cfg(windows)]
pub mod actions;
#[cfg(windows)]
pub mod controls;
#[cfg(windows)]
pub mod fail;
#[cfg(windows)]
pub mod group_os;
#[cfg(windows)]
pub mod input;
#[cfg(windows)]
pub mod probe;
#[cfg(windows)]
pub mod shot;
#[cfg(windows)]
pub mod state;
#[cfg(windows)]
pub mod store;
#[cfg(windows)]
pub mod sys;
#[cfg(windows)]
pub mod tray;
#[cfg(windows)]
pub mod tree;
#[cfg(windows)]
#[path = "windows.rs"]
pub mod win;

/// The helper's protocol number, the same one `packages/tools/src/desktop-wire.ts`
/// speaks (`DESKTOP_HELPER_PROTOCOL`). Pinned by `tests/pure.rs` and by the TS
/// contract test: a bump on one side only would be refused by the offer.
pub const PROTOCOL: i64 = 6;

/// `--version` and the installer's compare (P3): the value `build.rs` generates.
pub mod version {
    include!(concat!(env!("OUT_DIR"), "/version.rs"));
}

/// The line cap the daemon's link uses (`DESKTOP_MAX_LINE_BYTES`, 32 MiB): a
/// shot of a high-density display is a few MB of base64. Reset by the reader.
pub const MAX_LINE_BYTES: usize = 32 * 1024 * 1024;
