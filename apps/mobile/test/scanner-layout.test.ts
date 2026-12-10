import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { overlayCancelTop, scannerOverlayVisible } from "../src/scanner-layout.ts";

const read = (rel: string): string => {
  const p = join(import.meta.dir, "..", rel);
  return existsSync(p) ? readFileSync(p, "utf8") : "";
};

describe("scanner-layout (pure)", () => {
  test("overlay visible only while scanning live", () => {
    expect(scannerOverlayVisible(true, "scanning")).toBe(true);
    expect(scannerOverlayVisible(false, "scanning")).toBe(false);
    expect(scannerOverlayVisible(true, "confirm")).toBe(false);
    expect(scannerOverlayVisible(true, "granted")).toBe(false);
    expect(scannerOverlayVisible(true, "failed")).toBe(false);
  });
  test("cancel top follows the inset", () => {
    expect(overlayCancelTop(0)).toBe(4);
    expect(overlayCancelTop(59)).toBe(63);
  });
});

describe("scanner overlay wiring (source-pinned)", () => {
  const screen = read("src/screens/ConnectBrowserScreen.tsx");
  const overlay = read("src/ui/ScannerOverlay.tsx");

  test("QrScanner is outside the ScrollView and inside ScannerOverlay", () => {
    const qr = screen.indexOf("<QrScanner");
    const open = screen.indexOf("<ScrollView");
    const close = screen.lastIndexOf("</ScrollView>");
    expect(qr).toBeGreaterThan(-1);
    expect(open).toBeGreaterThan(-1);
    expect(qr > open && qr < close).toBe(false);
    const ov = screen.indexOf("<ScannerOverlay");
    const ovEnd = screen.indexOf("</ScannerOverlay>");
    expect(ov).toBeGreaterThan(-1);
    expect(qr > ov && qr < ovEnd).toBe(true);
  });
  test("ScannerOverlay is absolute full-screen camera chrome with a stop-wired Cancel", () => {
    expect(overlay).toContain('position: "absolute"');
    for (const e of ["top", "left", "right", "bottom"]) expect(overlay).toContain(`${e}: 0`);
    expect(overlay).toContain("palette.camera");
    expect(overlay).toContain("onPress={stop}");
    expect(screen).toContain("stop={camera.stop}");
    expect(screen).toContain("scannerOverlayVisible(");
  });
});
