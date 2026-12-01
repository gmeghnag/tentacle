//! The tray icon's pure half (docs/feat/desktop-indicator-icon.md): the frame
//! table and the rasteriser, the same properties `IconFrameTests.swift` pins.
//! Each block names the mutation that makes it red (AGENTS §9).
use tentacle_desktop::icon::{
    bgra, cells, icon_ink, mascot_scale, orbit_dot_size, rgba, snap_size, Appearance,
    Cell, IconFrame, MASCOT_CLASSES, SIZES,
};
use tentacle_desktop::status::{icon_frame, Lease};

fn lease(armed_at_ms: u64, expires_at_ms: u64) -> Lease {
    Lease { armed_at_ms, expires_at_ms }
}

fn on(grid: &[Cell]) -> usize {
    grid.iter().filter(|cell| **cell != Cell::Empty).count()
}

fn pixels(frame: &IconFrame, px: usize) -> Vec<Cell> {
    cells(frame, px)
}

fn class_of(ch: char) -> Cell {
    match ch {
        'K' => Cell::Outline,
        'S' => Cell::Shade,
        'F' => Cell::Fill,
        'B' => Cell::Blush,
        'E' => Cell::Eyes,
        _ => Cell::Empty,
    }
}

fn rgb_at(buffer: &[u8], index: usize) -> (u8, u8, u8) {
    (buffer[index * 4], buffer[index * 4 + 1], buffer[index * 4 + 2])
}

fn saturation(rgb: (u8, u8, u8)) -> u8 {
    let high = rgb.0.max(rgb.1).max(rgb.2);
    let low = rgb.0.min(rgb.1).min(rgb.2);
    high - low
}

fn ring(fraction: f64) -> IconFrame {
    IconFrame { ring_fraction: fraction, show_ring: true, orbit_index: None, struck: false }
}

#[test]
fn idle_is_the_mascot_alone() {
    assert_eq!(icon_frame(&[], 5000, None, false), IconFrame::IDLE);
}

// Mutation: ring direction flipped / wrong denominator → red.
#[test]
fn ring_fraction_is_remaining_over_span() {
    let one = [lease(0, 100_000)];
    for (now, want) in [(0, 1.0), (25_000, 0.75), (50_000, 0.5), (75_000, 0.25)] {
        let frame = icon_frame(&one, now, None, false);
        assert!((frame.ring_fraction - want).abs() < 1e-9, "now {now}");
        assert!(frame.show_ring);
    }
}

// Mutation: drop the clamp → a re-arm race (now < armed) gives > 1, a zero span
// divides by zero.
#[test]
fn ring_fraction_is_clamped() {
    assert_eq!(icon_frame(&[lease(10_000, 110_000)], 0, None, false).ring_fraction, 1.0);
    let degenerate = icon_frame(&[lease(50_000, 50_200)], 50_000, None, false).ring_fraction;
    assert!(degenerate.is_finite() && (0.0..=1.0).contains(&degenerate));
    assert_eq!(icon_frame(&[lease(90_000, 80_000)], 70_000, None, false).ring_fraction, 1.0);
}

#[test]
fn orbit_is_now_seconds_mod_eight() {
    let one = [lease(0, 1_000_000)];
    assert_eq!(icon_frame(&one, 3_400, None, false).orbit_index, Some(3));
    assert_eq!(icon_frame(&one, 8_900, None, false).orbit_index, Some(0));
    assert_eq!(icon_frame(&one, 15_000, None, false).orbit_index, Some(7));
}

// Mutation: reduce motion ignored → the orbit survives, red.
#[test]
fn reduce_motion_drops_orbit_but_not_ring() {
    let frame = icon_frame(&[lease(0, 100_000)], 50_000, None, true);
    assert_eq!(frame.orbit_index, None);
    assert!(frame.show_ring);
    assert!((frame.ring_fraction - 0.5).abs() < 1e-9);
}

#[test]
fn stopped_strikes_for_ten_seconds_then_idle() {
    assert!(icon_frame(&[], 100_000, Some(100_000), false).struck);
    assert!(icon_frame(&[], 109_900, Some(100_000), false).struck);
    assert_eq!(icon_frame(&[], 110_000, Some(100_000), false), IconFrame::IDLE);
    assert!(!icon_frame(&[], 100_000, Some(100_000), false).show_ring);
}

#[test]
fn live_token_beats_the_strike_and_the_soonest_wins() {
    let frame = icon_frame(&[lease(0, 500_000)], 101_000, Some(100_000), false);
    assert!(!frame.struck && frame.show_ring);
    let soonest = icon_frame(&[lease(0, 1_000_000), lease(0, 100_000)], 50_000, None, false);
    assert!((soonest.ring_fraction - 0.5).abs() < 1e-9);
    assert_eq!(icon_frame(&[lease(0, 10_000)], 20_000, None, false), IconFrame::IDLE);
}

#[test]
fn mascot_cells_set_and_eyes_clear() {
    for px in SIZES {
        let mask = pixels(&IconFrame::IDLE, px);
        assert_eq!(mask.len(), px * px);
        let scale = mascot_scale(px, false);
        let origin = (px - 9 * scale) / 2;
        for (row, line) in MASCOT_CLASSES.iter().enumerate() {
            for (col, ch) in line.chars().enumerate() {
                let value = mask[(origin + row * scale) * px + origin + col * scale];
                assert_eq!(value, class_of(ch), "px {px} cell {col},{row}");
            }
        }
    }
}

// Mutation: idle scale back to half the icon → red.
#[test]
fn idle_mascot_fills_the_icon_and_the_ring_scale_fits_inside() {
    for px in SIZES {
        assert_eq!(mascot_scale(px, false), (px / 9).max(1), "px {px}");
        assert!(mascot_scale(px, true) <= mascot_scale(px, false));
    }
    assert_eq!(mascot_scale(40, false), 4);
    assert_eq!(mascot_scale(40, true), 3);
}

// Mutation: dot block removed → orbit and no-orbit frames are equal.
#[test]
fn orbit_dot_is_visible_and_never_overwrites_the_mascot() {
    for px in SIZES {
        let without = ring(0.4);
        let base = pixels(&without, px);
        for index in 0..8u8 {
            let with = IconFrame { orbit_index: Some(index), ..without };
            let grid = pixels(&with, px);
            assert_ne!(grid, base, "px {px} orbit {index}");
            let scale = mascot_scale(px, true);
            let origin = (px - 9 * scale) / 2;
            for (i, cell) in base.iter().enumerate() {
                let (x, y) = (i % px, i / px);
                let in_mascot = x >= origin
                    && y >= origin
                    && x < origin + 9 * scale
                    && y < origin + 9 * scale;
                if in_mascot && !matches!(*cell, Cell::Empty | Cell::Ink) {
                    assert_eq!(grid[i], *cell, "px {px} orbit {index} pixel {x},{y}");
                }
            }
            assert!(on(&grid) >= orbit_dot_size(px).pow(2));
        }
    }
}

#[test]
fn eyes_are_filled_cells_and_ink_follows_the_bar() {
    for px in SIZES {
        let grid = pixels(&IconFrame::IDLE, px);
        assert!(grid.iter().any(|cell| *cell == Cell::Eyes), "px {px}");
    }
    assert_ne!(icon_ink(Appearance::Light), icon_ink(Appearance::Dark));
    let frame = ring(1.0);
    let light = rgba(&frame, 40, Appearance::Light);
    let dark = rgba(&frame, 40, Appearance::Dark);
    let grid = pixels(&frame, 40);
    let index = grid.iter().position(|cell| *cell == Cell::Ink).unwrap_or(0);
    let want = |ink: (i32, i32, i32)| (ink.0 as u8, ink.1 as u8, ink.2 as u8);
    assert_eq!(rgb_at(&light, index), want(icon_ink(Appearance::Light)));
    assert_eq!(rgb_at(&dark, index), want(icon_ink(Appearance::Dark)));
}

// Mutation: idle drawn in the full palette → idle is not less saturated.
#[test]
fn idle_is_desaturated_but_keeps_filled_eyes() {
    for appearance in [Appearance::Light, Appearance::Dark] {
        let idle = rgba(&IconFrame::IDLE, 40, appearance);
        let active = rgba(&ring(1.0), 40, appearance);
        let grid = pixels(&IconFrame::IDLE, 40);
        let eye = grid.iter().position(|cell| *cell == Cell::Eyes).unwrap_or(0);
        assert_eq!(idle[eye * 4 + 3], 255);
        let fill = grid.iter().position(|cell| *cell == Cell::Fill).unwrap_or(0);
        assert!(saturation(rgb_at(&idle, fill)) < saturation((0x5F, 0xE0, 0xF2)));
        // The ring frame uses another scale, so compare the palette, not the index.
        let full = active.chunks_exact(4).any(|p| (p[0], p[1], p[2]) == (0x5F, 0xE0, 0xF2));
        assert!(full, "active shows the full fill colour");
    }
}

#[test]
fn pixels_are_crisp() {
    let frames = [
        IconFrame::IDLE,
        IconFrame { ring_fraction: 0.6, show_ring: true, orbit_index: Some(3), struck: false },
        IconFrame { struck: true, ..IconFrame::IDLE },
    ];
    for px in SIZES {
        for frame in &frames {
            let buffer = rgba(frame, px, Appearance::Dark);
            assert!(buffer.chunks_exact(4).all(|p| p[3] == 0 || p[3] == 255));
        }
    }
}

// Mutation: ring direction flipped → a quarter lands outside the top-right
// quadrant, or the count is not monotonic.
#[test]
fn ring_shrinks_monotonically_and_starts_at_twelve() {
    for px in SIZES {
        let mut last = usize::MAX;
        for step in (0..=10).rev() {
            let count = on(&pixels(&ring(f64::from(step) / 10.0), px));
            assert!(count <= last, "px {px} step {step}");
            last = count;
        }
        let none = on(&pixels(&ring(0.0), px));
        assert!(on(&pixels(&ring(1.0), px)) > none);
        let quarter = pixels(&ring(0.25), px);
        let base = pixels(&ring(0.0), px);
        for y in 0..px {
            for x in 0..px {
                if quarter[y * px + x] != Cell::Empty && base[y * px + x] == Cell::Empty {
                    assert!(x >= px / 2 && y < px / 2, "px {px} ring pixel {x},{y}");
                }
            }
        }
    }
}

#[test]
fn orbit_and_strike_only_when_asked() {
    for px in SIZES {
        let orbit = IconFrame { orbit_index: Some(2), ..ring(0.0) };
        assert!(on(&pixels(&orbit, px)) > on(&pixels(&ring(0.0), px)));
        let struck = pixels(&IconFrame { struck: true, ..IconFrame::IDLE }, px);
        assert_ne!(struck, pixels(&IconFrame::IDLE, px));
        let scale = mascot_scale(px, false);
        let origin = (px - 9 * scale) / 2;
        assert_eq!(struck[(origin + 9 * scale - 1 - 4 * scale) * px + origin + 4 * scale], Cell::Ink);
    }
}

#[test]
fn idle_40_golden_and_snap() {
    let grid = pixels(&IconFrame::IDLE, 40);
    let filled = MASCOT_CLASSES.iter().flat_map(|row| row.chars()).filter(|ch| *ch != '.').count();
    assert_eq!(on(&grid), filled * 16);
    assert_eq!(snap_size(15), 16);
    assert_eq!(snap_size(17), 16);
    assert_eq!(snap_size(22), 20);
    assert_eq!(snap_size(28), 24);
    assert_eq!(snap_size(48), 40);
}

// Mutation: R and B not swapped → red.
#[test]
fn bgra_swaps_channels_and_premultiplies() {
    assert_eq!(bgra(&[10, 20, 30, 255, 0, 0, 0, 0]), vec![30, 20, 10, 255, 0, 0, 0, 0]);
    assert_eq!(bgra(&[255, 255, 255, 0]), vec![0, 0, 0, 0]);
}
