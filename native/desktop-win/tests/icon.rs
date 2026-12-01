//! The tray icon's pure half (docs/feat/desktop-indicator-icon.md): the frame
//! table and the rasteriser, the same properties `IconFrameTests.swift` pins.
//! Each block names the mutation that makes it red (AGENTS §9).
use tentacle_desktop::icon::{
    bgra, mascot_scale, pixels, snap_size, IconFrame, MASCOT_ROWS, SIZES,
};
use tentacle_desktop::status::{icon_frame, Lease};

fn lease(armed_at_ms: u64, expires_at_ms: u64) -> Lease {
    Lease { armed_at_ms, expires_at_ms }
}

fn on(mask: &[u8]) -> usize {
    mask.iter().filter(|value| **value != 0).count()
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
        let scale = mascot_scale(px);
        let origin = (px - 9 * scale) / 2;
        for (row, line) in MASCOT_ROWS.iter().enumerate() {
            for (col, ch) in line.chars().enumerate() {
                let value = mask[(origin + row * scale) * px + origin + col * scale];
                assert_eq!(value != 0, ch == 'X', "px {px} cell {col},{row}");
            }
        }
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
            assert!(pixels(frame, px).iter().all(|value| *value == 0 || *value == 255));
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
        assert_eq!(none, on(&pixels(&IconFrame::IDLE, px)));
        assert!(on(&pixels(&ring(1.0), px)) > none);
        let quarter = pixels(&ring(0.25), px);
        let base = pixels(&IconFrame::IDLE, px);
        for y in 0..px {
            for x in 0..px {
                if quarter[y * px + x] != 0 && base[y * px + x] == 0 {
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
        let scale = mascot_scale(px);
        let origin = (px - 9 * scale) / 2;
        assert_ne!(struck[(origin + 9 * scale - 1 - 4 * scale) * px + origin + 4 * scale], 0);
    }
}

#[test]
fn idle_40_golden_and_snap() {
    let mask = pixels(&IconFrame::IDLE, 40);
    let filled = MASCOT_ROWS.iter().flat_map(|row| row.chars()).filter(|ch| *ch == 'X').count();
    assert_eq!(on(&mask), filled * 4);
    assert_eq!(snap_size(15), 16);
    assert_eq!(snap_size(17), 16);
    assert_eq!(snap_size(22), 20);
    assert_eq!(snap_size(28), 24);
    assert_eq!(snap_size(48), 40);
}

// Mutation: ink not applied by luminance → black ink on a dark bar is invisible.
#[test]
fn bgra_is_premultiplied_luminance() {
    let out = bgra(&[255, 0], 255);
    assert_eq!(out, vec![255, 255, 255, 255, 0, 0, 0, 0]);
    assert_eq!(bgra(&[255], 0), vec![0, 0, 0, 255]);
}
