/** Pure layout rules for the full-screen camera overlay (fix/scanner-preview-layout). */

/** The overlay shows only while the camera is live AND the flow is still scanning. */
export function scannerOverlayVisible(scanning: boolean, flow: string): boolean {
  return scanning && flow === "scanning";
}

/** Top offset of the Cancel button: just under the status bar / notch. */
export function overlayCancelTop(insetTop: number): number {
  return insetTop + 4;
}
