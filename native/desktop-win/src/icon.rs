//! The tray icon («anello del tempo», docs/feat/desktop-indicator-icon.md): a
//! Rust port of `IconFrame.swift`, PURE — no Win32, no clock. `status::icon_frame`
//! says WHAT to show, `cells` rasterises it to palette classes, `rgba` to colour,
//! and `tray.rs` only wraps the pixels in an HICON.
//!
//! The mascot is the app's cyan pixel art (the logo palette). State never rides
//! on hue alone: the ring, the orbit dot, the strike and the saturation of the
//! idle mascot carry the meaning.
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

/// The app's 9x9 mascot, the first nine rows of `MASCOT_BITMAP`
/// (`apps/mobile/src/mascot-scenes.ts`): K outline, S shade, F fill, B blush,
/// E eyes (FILLED, never holes), `.` empty. Pinned to the TS source by
/// `scripts/test/desktop-mascot-parity.test.ts` — keep the literal's shape.
pub const MASCOT_CLASSES: [&str; 9] = [
    "..KKKKK..",
    ".KSFFFSK.",
    "KSFFFFFSK",
    "KFEFFFEFK",
    "KFEFFFEFK",
    "KBBFSFBBK",
    ".KFFFFFK.",
    "KSSKSKSSK",
    ".KK.K.KK.",
];

/// The sizes the icon is drawn at.
pub const SIZES: [usize; 5] = [16, 20, 24, 32, 40];

/// The taskbar the icon sits on (`SystemUsesLightTheme`): a light one gets dark ink.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Appearance {
    Light,
    Dark,
}

/// One raster cell: a mascot class, the ring/orbit/strike ink, or nothing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cell {
    Empty,
    Outline,
    Shade,
    Fill,
    Blush,
    Eyes,
    Ink,
}

/// Snap a system metric to the nearest drawn size (never below 16).
pub fn snap_size(metric: i32) -> usize {
    let wanted = metric.max(16) as usize;
    *SIZES.iter().min_by_key(|size| size.abs_diff(wanted)).unwrap_or(&16)
}

pub fn ring_radius(px: usize) -> f64 {
    0.48 * px as f64
}

pub fn ring_thickness(px: usize) -> f64 {
    if px >= 32 {
        2.0
    } else {
        1.0
    }
}

/// The orbit dot is clearly thicker than the ring.
pub fn orbit_dot_size(px: usize) -> usize {
    (px / 10).max(2)
}

/// Integer cell scale. Idle: the mascot fills the icon. With the ring: the
/// largest whole scale whose filled corners stay inside the ring.
pub fn mascot_scale(px: usize, ring: bool) -> usize {
    let mut scale = (px / 9).max(1);
    if !ring {
        return scale;
    }
    let limit = ring_radius(px) - ring_thickness(px) / 2.0 - 0.5;
    while scale > 1 {
        let half = (9 * scale) as f64 / 2.0;
        let s = scale as f64;
        let mut fits = true;
        for (row, line) in MASCOT_CLASSES.iter().enumerate() {
            for (col, ch) in line.chars().enumerate() {
                if ch == '.' {
                    continue;
                }
                let x0 = (col * scale) as f64 - half;
                let y0 = (row * scale) as f64 - half;
                for (x, y) in [(x0, y0), (x0 + s, y0), (x0, y0 + s), (x0 + s, y0 + s)] {
                    if (x * x + y * y).sqrt() > limit {
                        fits = false;
                    }
                }
            }
        }
        if fits {
            break;
        }
        scale -= 1;
    }
    scale
}

fn cell_for(ch: char) -> Cell {
    match ch {
        'K' => Cell::Outline,
        'S' => Cell::Shade,
        'F' => Cell::Fill,
        'B' => Cell::Blush,
        'E' => Cell::Eyes,
        _ => Cell::Empty,
    }
}

/// A square `px`x`px` grid of palette classes (row-major, top row first): crisp
/// pixel art, no anti-aliasing.
pub fn cells(frame: &IconFrame, px: usize) -> Vec<Cell> {
    let mut out = vec![Cell::Empty; px * px];
    let set = |x: i64, y: i64, value: Cell, out: &mut Vec<Cell>| {
        if x >= 0 && y >= 0 && (x as usize) < px && (y as usize) < px {
            out[y as usize * px + x as usize] = value;
        }
    };
    let scale = mascot_scale(px, frame.show_ring);
    let side = 9 * scale;
    let origin = ((px - side) / 2) as i64;
    for (row, line) in MASCOT_CLASSES.iter().enumerate() {
        for (col, ch) in line.chars().enumerate() {
            if ch == '.' {
                continue;
            }
            for dy in 0..scale {
                for dx in 0..scale {
                    set(
                        origin + (col * scale + dx) as i64,
                        origin + (row * scale + dy) as i64,
                        cell_for(ch),
                        &mut out,
                    );
                }
            }
        }
    }
    let center = px as f64 / 2.0;
    let radius = ring_radius(px);
    let thickness = ring_thickness(px);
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
                    set(x as i64, y as i64, Cell::Ink, &mut out);
                }
            }
        }
    }
    if let Some(index) = frame.orbit_index {
        // A thick dot on the ring path with a 1 px clear gap around it, so it
        // reads even where it sits on the arc. It never overwrites the mascot.
        let angle = f64::from(index % 8) * std::f64::consts::PI / 4.0;
        let size = orbit_dot_size(px) as i64;
        let last = px as i64 - size - 1;
        let x0 = ((center + radius * angle.sin() - size as f64 / 2.0).round() as i64).clamp(1, last);
        let y0 = ((center - radius * angle.cos() - size as f64 / 2.0).round() as i64).clamp(1, last);
        for dy in -1..=size {
            for dx in -1..=size {
                let (x, y) = (x0 + dx, y0 + dy);
                if x < 0 || y < 0 || x as usize >= px || y as usize >= px {
                    continue;
                }
                let at = y as usize * px + x as usize;
                if out[at] != Cell::Ink && out[at] != Cell::Empty {
                    continue;
                }
                let inside = dx >= 0 && dy >= 0 && dx < size && dy < size;
                out[at] = if inside { Cell::Ink } else { Cell::Empty };
            }
        }
    }
    if frame.struck {
        // Bottom-left to top-right, 2 px thick, bordered by a 1 px gap so it
        // reads over the mascot.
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
            out[*index] = Cell::Empty;
        }
        for index in &line {
            out[*index] = Cell::Ink;
        }
    }
    out
}

fn palette(cell: Cell) -> Option<(i32, i32, i32)> {
    match cell {
        Cell::Outline => Some((0x0E, 0x8A, 0xA8)),
        Cell::Eyes => Some((0x08, 0x3A, 0x47)),
        Cell::Fill => Some((0x5F, 0xE0, 0xF2)),
        Cell::Shade => Some((0x3F, 0xCF, 0xE6)),
        Cell::Blush => Some((0xB7, 0xF3, 0xFB)),
        Cell::Empty | Cell::Ink => None,
    }
}

/// The ring / dot / strike ink: the outline cyan on a light bar, the fill cyan
/// on a dark one.
pub fn icon_ink(appearance: Appearance) -> (i32, i32, i32) {
    match appearance {
        Appearance::Light => (0x0E, 0x8A, 0xA8),
        Appearance::Dark => (0x5F, 0xE0, 0xF2),
    }
}

/// The bar colour the idle mascot fades toward.
pub fn icon_bar(appearance: Appearance) -> (i32, i32, i32) {
    match appearance {
        Appearance::Light => (236, 236, 236),
        Appearance::Dark => (44, 44, 44),
    }
}

/// Idle: the same mascot desaturated to ~25 % and mixed ~45 % toward the bar.
pub const IDLE_SATURATION: f64 = 0.25;
pub const IDLE_FADE: f64 = 0.45;

/// The RGBA raster (straight alpha, 0 or 255, row-major, top row first).
pub fn rgba(frame: &IconFrame, px: usize, appearance: Appearance) -> Vec<u8> {
    let grid = cells(frame, px);
    let idle = !frame.show_ring && !frame.struck;
    let bar = icon_bar(appearance);
    let mut out = vec![0u8; px * px * 4];
    for (i, cell) in grid.iter().enumerate() {
        if *cell == Cell::Empty {
            continue;
        }
        let mut rgb = icon_ink(appearance);
        if let Some(color) = palette(*cell) {
            rgb = color;
            if idle {
                let gray = 0.299 * f64::from(rgb.0) + 0.587 * f64::from(rgb.1) + 0.114 * f64::from(rgb.2);
                let fade = |c: i32, bar_c: i32| -> i32 {
                    let desaturated = gray + (f64::from(c) - gray) * IDLE_SATURATION;
                    (desaturated * (1.0 - IDLE_FADE) + f64::from(bar_c) * IDLE_FADE).round() as i32
                };
                rgb = (fade(rgb.0, bar.0), fade(rgb.1, bar.1), fade(rgb.2, bar.2));
            }
        }
        out[i * 4] = rgb.0.clamp(0, 255) as u8;
        out[i * 4 + 1] = rgb.1.clamp(0, 255) as u8;
        out[i * 4 + 2] = rgb.2.clamp(0, 255) as u8;
        out[i * 4 + 3] = 255;
    }
    out
}

/// Premultiplied BGRA for a 32-bit DIB, from the straight RGBA of `rgba`.
pub fn bgra(rgba: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(rgba.len());
    for pixel in rgba.chunks_exact(4) {
        let alpha = u16::from(pixel[3]);
        let premultiply = |channel: u8| ((u16::from(channel) * alpha) / 255) as u8;
        out.extend_from_slice(&[premultiply(pixel[2]), premultiply(pixel[1]), premultiply(pixel[0]), pixel[3]]);
    }
    out
}
