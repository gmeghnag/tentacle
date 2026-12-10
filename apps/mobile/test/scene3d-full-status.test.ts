/** The scene3d full screen's status (docs/feat/scene3d-phone-viewer.md): never blank forever. */
import { describe, expect, test } from "bun:test";
import { scene3dFullStatus } from "../src/scene3d-display.ts";

describe("scene3dFullStatus", () => {
  test("a page that never answers `show` fails at the timeout", () => {
    expect(scene3dFullStatus("loading", "timeout")).toBe("failed");
  });

  test("a drawn page is not failed by a late timeout", () => {
    expect(scene3dFullStatus("ready", "timeout")).toBe("ready");
  });

  test("ready only from the page's ready; a later failure (context lost) wins", () => {
    expect(scene3dFullStatus("loading", "ready")).toBe("ready");
    expect(scene3dFullStatus("ready", "failed")).toBe("failed");
    expect(scene3dFullStatus("loading", "failed")).toBe("failed");
  });

  test("a failure is final: a stray ready or timeout does not revive it", () => {
    expect(scene3dFullStatus("failed", "ready")).toBe("failed");
    expect(scene3dFullStatus("failed", "timeout")).toBe("failed");
  });
});
