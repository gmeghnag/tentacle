/**
 * How a status tone is DRAWN (docs/fix/mobile-offline-scope.md Design 4): the
 * shape differs, never only the hue. `offline` is a ring; `wait` ("not asked
 * yet") is a faint filled dot, so it reads differently from the offline ring.
 */
export type DotShape = "filled" | "ring" | "faint";

export function dotShape(tone: "online" | "offline" | "attention" | "running" | "wait"): DotShape {
  switch (tone) {
    case "offline":
      return "ring";
    case "wait":
      return "faint";
    default:
      return "filled";
  }
}

/** The opacity of a faint dot. */
export const FAINT_OPACITY = 0.4;
