//! The tray icon («anello del tempo», docs/feat/desktop-indicator-icon.md): a
//! Rust port of `IconFrame.swift`, PURE — no Win32, no clock. `status::icon_frame`
//! says WHAT to show, `pixels` rasterises it to an alpha mask, and `tray.rs` only
//! wraps the pixels in an HICON. State never rides on hue: ring, orbit and strike
//! are shapes.
use std::collections::BTreeSet;

/// What the icon shows (the same fields as the Swift `IconFrame`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct IconFrame {
    /// 0..=1 of the lease still left (the ring EMPTIES as it runs out).
    pub ring_fraction: f64,
    pub show_ring: bool,
    /// 0..=7 while armed (one position a second), `None` when idle / reduce motion.
    pub orbit_index: Option<u8>,
    /// Stopped in the last 10 s: the mascot struck through.
    pub struck: bool,
}

impl IconFrame {
    pub const IDLE: IconFrame =
        IconFrame { ring_fraction: 0.0, show_ring: false, orbit_index: None, struck: false };
}

/// The 9x9 mascot (`apps/mobile/src/mascot-glyph.ts` `mascotMask`); `X` filled,
/// `.` empty or an eye hole. Pinned to the TS source by
/// `scripts/test/desktop-mascot-parity.test.ts` — keep the literal's shape.
pub const MASCOT_ROWS: [&str; 9] = [
    "..XXXXX..",
    ".XXXXXXX.",
    "XXXXXXXXX",
    "XX.XXX.XX",
    "XX.XXX.XX",
    "XXXXXXXXX",
    ".XXXXXXX.",
    "XXXXXXXXX",
    ".XX.X.XX.",
];

/// The sizes the icon is drawn at.
pub const SIZES: [usize; 5] = [16, 20, 24, 32, 40];

/// Snap a system metric to the nearest drawn size (never below 16).
pub fn snap_size(metric: i32) -> usize {
    let wanted = metric.max(16) as usize;
    *SIZES.iter().min_by_key(|size| size.abs_diff(wanted)).unwrap_or(&16)
}

/// Integer cell scale: the mascot takes about half the icon, whole pixels only.
pub fn mascot_scale(px: usize) -> usize {
    ((px as f64 * 0.5 / 9.0).floor() as usize).max(1)
}

/// A square `px`x`px` alpha mask (row-major, top row first): 0 or 255 only.
pub fn pixels(frame: &IconFrame, px: usize) -> Vec<u8> {
    let mut out = vec![0u8; px * px];
    let set = |x: i64, y: i64, value: u8, out: &mut Vec<u8>| {
        if x >= 0 && y >= 0 && (x as usize) < px && (y as usize) < px {
            out[y as usize * px + x as usize] = value;
        }
    };
    let scale = mascot_scale(px);
    let side = 9 * scale;
    let origin = ((px - side) / 2) as i64;
    for (row, line) in MASCOT_ROWS.iter().enumerate() {
        for (col, ch) in line.chars().enumerate() {
            if ch != 'X' {
                continue;
            }
            for dy in 0..scale {
                for dx in 0..scale {
                    set(
                        origin + (col * scale + dx) as i64,
                        origin + (row * scale + dy) as i64,
                        255,
                        &mut out,
                    );
                }
            }
        }
    }
    let center = px as f64 / 2.0;
    let radius = 0.46 * px as f64;
    let thickness = if px >= 32 { 2.0 } else { 1.0 };
    if frame.show_ring {
        for y in 0..px {
            for x in 0..px {
                let dx = x as f64 + 0.5 - center;
                let dy = y as f64 + 0.5 - center;
                let distance = (dx * dx + dy * dy).sqrt();
                if distance < radius - thickness / 2.0 || distance >= radius + thickness / 2.0 {
                    continue;
                }
                // Clockwise turn from 12 o'clock, 0..1.
                let mut turn = dx.atan2(-dy) / (2.0 * std::f64::consts::PI);
                if turn < 0.0 {
                    turn += 1.0;
                }
                if turn < frame.ring_fraction {
                    set(x as i64, y as i64, 255, &mut out);
                }
            }
        }
    }
    if let Some(index) = frame.orbit_index {
        let angle = f64::from(index % 8) * std::f64::consts::PI / 4.0;
        let cx = (center + radius * angle.sin()).round() as i64;
        let cy = (center - radius * angle.cos()).round() as i64;
        for dy in -1..=0 {
            for dx in -1..=0 {
                set(cx + dx, cy + dy, 255, &mut out);
            }
        }
    }
    if frame.struck {
        // Bottom-left to top-right, 2 px thick, bordered by a 1 px gap so it
        // reads over the filled mascot (alpha only, no second colour).
        let mut line = BTreeSet::new();
        for i in 0..side as i64 {
            let (x, y) = (origin + i, origin + side as i64 - 1 - i);
            for (cx, cy) in [(x, y), (x + 1, y)] {
                if cx >= 0 && cy >= 0 && (cx as usize) < px && (cy as usize) < px {
                    line.insert(cy as usize * px + cx as usize);
                }
            }
        }
        let mut halo = BTreeSet::new();
        for index in &line {
            let (x, y) = ((index % px) as i64, (index / px) as i64);
            for dy in -1..=1 {
                for dx in -1..=1 {
                    let (hx, hy) = (x + dx, y + dy);
                    if hx >= 0 && hy >= 0 && (hx as usize) < px && (hy as usize) < px {
                        halo.insert(hy as usize * px + hx as usize);
                    }
                }
            }
        }
        for index in halo.difference(&line) {
            out[*index] = 0;
        }
        for index in &line {
            out[*index] = 255;
        }
    }
    out
}

/// Premultiplied BGRA for a 32-bit DIB: `ink` (0 = black, 255 = white) where the
/// mask is set, transparent elsewhere. Luminance only, never a hue.
pub fn bgra(mask: &[u8], ink: u8) -> Vec<u8> {
    let mut out = Vec::with_capacity(mask.len() * 4);
    for alpha in mask {
        let channel = ((u16::from(ink) * u16::from(*alpha)) / 255) as u8;
        out.extend_from_slice(&[channel, channel, channel, *alpha]);
    }
    out
}
