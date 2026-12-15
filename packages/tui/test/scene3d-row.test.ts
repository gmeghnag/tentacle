/**
 * docs/feat/scene3d-tui-browser.md S3, T1–T4 — the pure half: the ONE row a
 * `scene3d` call draws (exact strings, fitting, no hue-only encoding), which
 * thing `^X^O` opens, the self-contained page a browser gets, and the cache
 * file's name. The opener's side effects are pinned in `os-open.test.ts`; the
 * App wiring in `app-scene3d.test.tsx`.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  artifactCsp,
  canonicalSceneJson,
  scene3dPageInfo,
  scene3dPageStamp,
  summarizeScene,
  validateScene,
} from "@tentacle/core";
import type { ArtifactMeta } from "@tentacle/protocol";
import { SCENE3D_PAGE } from "../src/scene3d-page.ts";
import {
  SCENE_HINT_IDLE,
  newestOpenable,
  sceneFileName,
  sceneHtml,
  sceneOpenStep,
  scenePayload,
  sceneRowLine,
  sceneRowView,
} from "../src/scene3d-row.ts";
import type { DisplayItem, ToolItem } from "../src/state.ts";

const FIXTURE = join(import.meta.dir, "../../core/test/fixtures/scene3d/valid/balcony-sonnet.json");
const RAW = readFileSync(FIXTURE, "utf8");
const SPEC = JSON.parse(RAW) as Record<string, unknown>;
const VALIDATED = validateScene(SPEC, { mode: "client" });
if (!VALIDATED.ok) {
  throw new Error("the balcony fixture must validate");
}
const SUMMARY = summarizeScene(VALIDATED.spec);
const VIEW = {
  title: VALIDATED.spec.title,
  objects: SUMMARY.objects,
  variants: SUMMARY.variants,
  size: SUMMARY.size,
  physics: false,
  motion: false,
};
const CANONICAL = canonicalSceneJson(VALIDATED.spec);
const IDLE = { kind: "idle" } as const;
// biome-ignore lint/suspicious/noControlCharactersInRegex: proving no ANSI reaches the row
const ANSI = /\x1b\[/;

const tool = (over: Partial<ToolItem> = {}): ToolItem => ({
  kind: "tool",
  id: "call-1",
  name: "scene3d",
  args: RAW,
  status: "ok",
  ...over,
});

const artifact = (over: Partial<ArtifactMeta> = {}): ArtifactMeta => ({
  artifactId: "chart",
  version: 1,
  sha256: "a".repeat(64),
  size: 100,
  mimeType: "text/html",
  kind: "html",
  title: "chart.html",
  callId: "c1",
  createdAt: 1_000,
  ...over,
});

const artifactItem = (meta: ArtifactMeta, id = meta.callId): DisplayItem => ({
  kind: "tool",
  id,
  name: "present",
  args: "{}",
  status: "ok",
  detail: { kind: "artifact", artifact: meta },
});

describe("T1 — sceneRowView draws only what this build can draw", () => {
  test("a valid call's fields are summarizeScene's, never re-counted", () => {
    const view = sceneRowView(tool());
    expect(view).toEqual(VIEW);
    expect(view?.objects).toBe(SUMMARY.objects);
    expect(view?.variants).toBe(SUMMARY.variants);
    expect(view?.size).toEqual(SUMMARY.size);
  });

  test("running, queued, bad JSON, invalid and newer are undefined (the generic row)", () => {
    expect(sceneRowView(tool({ status: "running" }))).toBeUndefined();
    expect(sceneRowView(tool({ status: "queued" }))).toBeUndefined();
    expect(sceneRowView(tool({ args: "{not json" }))).toBeUndefined();
    expect(
      sceneRowView(tool({ args: JSON.stringify({ v: 1, title: "", objects: [] }) })),
    ).toBeUndefined();
    expect(sceneRowView(tool({ args: JSON.stringify({ ...SPEC, v: 2 }) }))).toBeUndefined();
  });

  test("a non-scene call is not a scene", () => {
    expect(sceneRowView(tool({ name: "shell", args: '{"command":"ls"}' }))).toBeUndefined();
  });
});

describe("T1 — sceneRowLine: one row, exact at every width", () => {
  const expected: Record<number, string> = {
    120: "● Scene Balcone 4,20 × 1,30 m · 3D · 38 objects · 4 variants · 4.23 × 2.9 × 1.46 m · ^X^O open in browser",
    80: "● Scene Balcone 4,20 × 1,… · 3D · 38 objects · 4 variants · ^X^O open in browser",
    60: "● Scene Balcone 4,… · 3D · 38 objects · ^X^O open in browser",
    50: "● Scene … · 3D · 38 objects · ^X^O open in browser",
    30: "● Scene Balcone 4… · 3D · ^X^O",
    24: "● Scene Bal… · 3D · ^X^O",
    10: "● Scene B…",
  };
  for (const [cols, line] of Object.entries(expected)) {
    test(`at ${cols} columns`, () => {
      const out = sceneRowLine(VIEW, Number(cols), IDLE);
      expect(out).toBe(line);
      expect(out.length).toBeLessThanOrEqual(Number(cols));
      expect(out.startsWith("●")).toBe(true);
      expect(out).not.toMatch(ANSI);
    });
  }

  test("the full hint and 3D survive every width ≥ 24", () => {
    for (const cols of [24, 30, 50, 60, 80, 120]) {
      const out = sceneRowLine(VIEW, cols, IDLE);
      expect(out).toContain("3D");
      expect(out).toContain("^X^O");
    }
    expect(sceneRowLine(VIEW, 120, IDLE)).toContain(SCENE_HINT_IDLE);
  });

  test("no hue-only encoding: only a glyph and words", () => {
    const out = sceneRowLine(VIEW, 120, IDLE);
    expect(out).not.toMatch(ANSI);
    // biome-ignore lint/suspicious/noControlCharactersInRegex: no SGR colour code either
    expect(out).not.toMatch(/\x1b\[3[0-9]m/);
  });

  test("1 object is singular", () => {
    const one = {
      title: "Sedia",
      objects: 1,
      variants: 0,
      size: [0.5, 1, 0.5] as const,
      physics: false,
      motion: false,
    };
    expect(sceneRowLine(one, 120, IDLE)).toContain("1 object ·");
    expect(sceneRowLine(one, 120, IDLE)).not.toContain("objects");
  });

  test("a saved state keeps the whole path, on its own row when it must wrap", () => {
    const path = "/home/me/.cache/tentacle/scene3d/scene-0123456789abcdef.html";
    const out = sceneRowLine(VIEW, 60, { kind: "saved", path });
    const rows = out.split("\n");
    expect(rows).toHaveLength(2);
    expect(rows[1]).toBe(`saved ${path} · open it on the phone`);
    expect(out).toContain(path);
  });

  test("a hostile title is flattened and cannot break the row", () => {
    const hostile = {
      ...VIEW,
      title: "evil\u001b[31m\n<script>alert(1)</script>",
    };
    const out = sceneRowLine(hostile, 120, IDLE);
    expect(out.split("\n")).toHaveLength(1);
    expect(out).not.toMatch(ANSI);
    expect(out).toContain("<script>alert(1)</script>");
  });
});

describe("T2 — newestOpenable: transcript position across artifacts and scenes", () => {
  test("a scene after an artifact wins", () => {
    const items = [artifactItem(artifact()), tool()];
    expect(newestOpenable(items)).toEqual({ kind: "scene", callId: "call-1", args: RAW });
  });

  test("an artifact after a scene wins", () => {
    const items = [tool(), artifactItem(artifact())];
    expect(newestOpenable(items)).toEqual({ kind: "artifact", meta: artifact() });
  });

  test("two artifacts keep newestArtifact's createdAt rule", () => {
    const older = artifactItem(artifact({ artifactId: "old", createdAt: 500, callId: "c1" }), "c1");
    const newer = artifactItem(artifact({ artifactId: "new", createdAt: 900, callId: "c2" }), "c2");
    const late = artifactItem(artifact({ artifactId: "late", createdAt: 100, callId: "c3" }), "c3");
    // A later row with an older createdAt does not replace the newest artifact.
    expect(newestOpenable([older, newer, late])).toEqual({
      kind: "artifact",
      meta: artifact({ artifactId: "new", createdAt: 900, callId: "c2" }),
    });
  });

  test("an invalid scene is ignored in favour of an older artifact", () => {
    const items = [artifactItem(artifact()), tool({ args: '{"v":2}' })];
    expect(newestOpenable(items)?.kind).toBe("artifact");
  });

  test("running/queued scenes are not openable", () => {
    expect(newestOpenable([tool({ status: "running" })])).toBeUndefined();
    expect(newestOpenable([tool({ status: "queued" })])).toBeUndefined();
  });

  test("empty and artifact-free transcripts have nothing to open", () => {
    expect(newestOpenable([])).toBeUndefined();
    expect(newestOpenable([{ kind: "user", text: "hi" }])).toBeUndefined();
  });
});

describe("T3 — sceneHtml: the committed page + our CSP, nothing else", () => {
  const html = sceneHtml({
    page: SCENE3D_PAGE,
    scene: CANONICAL,
    locale: "en",
    background: "#111111",
  });

  test("the CSP prefix is the file's FIRST bytes, network off, wasm on (scene3d-physics OD2)", () => {
    expect(html.startsWith(artifactCsp({ network: false, wasm: true }))).toBe(true);
  });

  test("the page is the committed one, with exactly one data block inserted", () => {
    expect(scene3dPageInfo(SCENE3D_PAGE)).not.toBeNull();
    expect(SCENE3D_PAGE.startsWith("<!-- tentacle scene3d viewer")).toBe(true);
    expect(html.match(/application\/json/g) ?? []).toHaveLength(1);
    expect(html).toContain('id="tentacle-scene3d"');
  });

  test("the data is the canonical, re-validated scene and nothing else was added", () => {
    const at = html.indexOf('<script type="application/json"');
    const end = html.indexOf("</script>", at) + "</script>".length;
    const block = html.slice(at, end);
    const data = JSON.parse(
      block.slice(block.indexOf(">") + 1, block.lastIndexOf("</script>")),
    ) as {
      scene: string;
      locale: string;
      variant: unknown;
      words: { reset: string };
    };
    expect(data.scene).toBe(CANONICAL);
    expect(data.locale).toBe("en");
    expect(data.variant).toBeNull();
    expect(data.words.reset).toBe("Reset view");
    // Our own insertion is the block: the rest is the page, byte for byte.
    expect(html.slice(artifactCsp({ network: false, wasm: true }).length).replace(block, "")).toBe(
      SCENE3D_PAGE,
    );
  });

  test("< in the data cannot close the block (hostile title)", () => {
    const hostile = validateScene(
      { ...SPEC, title: "</script><script>alert(1)" },
      { mode: "client" },
    );
    if (!hostile.ok) {
      throw new Error("hostile fixture must validate");
    }
    const page = sceneHtml({
      page: SCENE3D_PAGE,
      scene: canonicalSceneJson(hostile.spec),
      locale: "en",
      background: "#111111",
    });
    expect(page).toContain("\\u003c/script>");
    // Exactly one JSON block: the hostile title cannot open a second script.
    expect(page.match(/application\/json/g) ?? []).toHaveLength(1);
    expect(page.match(/<\/script><script>alert/g) ?? []).toHaveLength(0);
  });

  test("an unknown extra key in the args is gone from the canonical scene", () => {
    const withExtra = validateScene({ ...SPEC, evil: "drop me" }, { mode: "client" });
    if (!withExtra.ok) {
      throw new Error("extra-key fixture must validate");
    }
    const canonical = canonicalSceneJson(withExtra.spec);
    expect(canonical).not.toContain("evil");
    expect(
      sceneHtml({ page: SCENE3D_PAGE, scene: canonical, locale: "en", background: "#111111" }),
    ).not.toContain("evil");
  });

  test("no URL or sub-resource introduced by us", () => {
    const pageOnly = html.slice(artifactCsp({ network: false, wasm: true }).length);
    expect(pageOnly).not.toContain("<link");
    expect(pageOnly).not.toContain("<img");
    expect(pageOnly).not.toContain("@import");
    expect(pageOnly).not.toContain("https://");
    // The http:// strings: three's XHTML namespace, the toolbar glyphs' SVG
    // namespace (docs/feat/scene3d-labels.md) and, inside Rapier's licence
    // comment, the Apache-2.0 URL (docs/feat/scene3d-physics.md) — never a request.
    expect(pageOnly.match(/http:\/\/[^\s"')]*/g)?.sort() ?? []).toEqual([
      "http://www.apache.org/licenses/LICENSE-2.0",
      "http://www.w3.org/1999/xhtml",
      "http://www.w3.org/2000/svg",
    ]);
    const comment = pageOnly.slice(0, pageOnly.indexOf("<html>"));
    expect(comment).toContain("http://www.apache.org/licenses/LICENSE-2.0");
  });

  test("a page without the viewer header is refused before anything is written", () => {
    expect(() =>
      sceneHtml({
        page: "<html><body></body></html>",
        scene: CANONICAL,
        locale: "en",
        background: "#111111",
      }),
    ).toThrow(/header/);
  });
});

describe("T4 — sceneFileName: OUR hash, never the title", () => {
  test("matches the opener's name shape", () => {
    expect(sceneFileName(CANONICAL, SCENE3D_PAGE)).toMatch(/^scene-[0-9a-f]{16}\.html$/);
  });

  test("the same scene and build ⇒ the same file (an idempotent re-open)", () => {
    expect(sceneFileName(CANONICAL, SCENE3D_PAGE)).toBe(sceneFileName(CANONICAL, SCENE3D_PAGE));
  });

  test("a different page build ⇒ a different, still-safe name", () => {
    const other = SCENE3D_PAGE.replace(scene3dPageStamp(SCENE3D_PAGE), "0123456789abcdef");
    const name = sceneFileName(CANONICAL, other);
    expect(name).not.toBe(sceneFileName(CANONICAL, SCENE3D_PAGE));
    expect(name).toMatch(/^scene-[0-9a-f]{16}\.html$/);
  });

  test("the title (even `../x`) never reaches the name", () => {
    const one = validateScene({ ...SPEC, title: "../../x" }, { mode: "client" });
    if (!one.ok) {
      throw new Error("title fixture must validate");
    }
    const name = sceneFileName(canonicalSceneJson(one.spec), SCENE3D_PAGE);
    expect(name).toMatch(/^scene-[0-9a-f]{16}\.html$/);
    expect(name).not.toContain("..");
    expect(name).not.toContain("x");
  });
});

describe("scenePayload + sceneOpenStep", () => {
  test("the payload carries the canonical scene, not the raw args", () => {
    const payload = scenePayload(RAW);
    expect(payload?.canonical).toBe(CANONICAL);
    expect(payload?.canonical).not.toContain("\n");
  });

  test("local opens (or writes only with no browser); the pod always asks first", () => {
    expect(sceneOpenStep("local", true, "Balcony")).toEqual({ kind: "open" });
    expect(sceneOpenStep("local", false, "Balcony")).toEqual({ kind: "save-only" });
    const pod = sceneOpenStep("pod", true, "Balcony");
    expect(pod.kind).toBe("confirm");
    if (pod.kind === "confirm") {
      expect(pod.text).toContain('Open "Balcony"');
      expect(pod.text).toContain("from the pod");
      expect(pod.text).toContain("no network");
      expect(pod.text).toContain("not remembered (y/N)");
      // The pod asks even where no browser exists: the decision is the ask.
      expect(sceneOpenStep("pod", false, "Balcony")).toEqual(pod);
    }
  });
});

/**
 * docs/fix/scene3d-repaired-scene-rows.md: the tool repairs `v:"1"` and a
 * stringified `objects` before it accepts a call; the row derives the SAME
 * scene from the stored raw args, so an accepted scene is never a plain row.
 */
describe("a scene the tool repaired still draws", () => {
  const STRINGIFIED = join(import.meta.dir, "../../core/test/fixtures/scene3d/stringified");
  const repairedArgs = (file: string): string => readFileSync(join(STRINGIFIED, file), "utf8");

  test("both repaired fixtures draw, as the canonical `v`:1 scene", () => {
    const versionArgs = repairedArgs("string-version.json");
    const version = scenePayload(versionArgs);
    expect(version?.view.title).toBe("Block");
    expect(version?.view.objects).toBe(1);
    expect((JSON.parse(version?.canonical ?? "{}") as { v?: unknown }).v).toBe(1);
    expect(sceneRowView(tool({ args: versionArgs }))?.title).toBe("Block");

    const swallowing = scenePayload(repairedArgs("swallowing.json"));
    expect(swallowing?.view.title).toBe("Desk");
    expect(swallowing?.view.objects).toBe(2);
    expect(swallowing?.view.variants).toBe(1);
  });

  test("a scene that stays invalid after the repair is still the generic row", () => {
    const broken = {
      v: "1",
      title: "B",
      units: "m",
      objects: [{ id: "b", type: "box" }],
      materials: { m: { color: "#888888" } },
    };
    expect(scenePayload(JSON.stringify(broken))).toBeUndefined();
    expect(sceneRowView(tool({ args: JSON.stringify(broken) }))).toBeUndefined();
  });
});

describe("motion (docs/eval/scene3d-motion.md): the `· motion` token", () => {
  const firstId = (SPEC.objects as { id?: string }[]).find((o) => o.id !== undefined)?.id ?? "x";
  const withMotion = (motion: unknown) => JSON.stringify({ ...SPEC, motion });
  const spin = { id: firstId, spin: { pivot: [0, 0, 0], axis: [0, 1, 0], rpm: 30 } };
  test("only a scene with a kept motion block carries it", () => {
    // Mutation: drop `view.motion ?` from sceneRowLine → no token.
    const view = scenePayload(withMotion({ v: 1, parts: [spin] }))?.view;
    expect(view?.motion).toBe(true);
    if (view === undefined) return;
    expect(sceneRowLine(view, 200, IDLE)).toContain(" · 3D · motion · ");
    expect(sceneRowLine(VIEW, 200, IDLE)).not.toContain("motion");
    expect(scenePayload(RAW)?.view.motion).toBe(false);
    // A dropped block (newer / invalid) is drawn still: no token.
    expect(scenePayload(withMotion({ v: 2, parts: [spin] }))?.view.motion).toBe(false);
    expect(scenePayload(withMotion({ v: 1, parts: [{ id: "nope" }] }))?.view.motion).toBe(false);
  });
});

describe("physics (docs/feat/scene3d-physics.md, TUI A)", () => {
  const withPhysics = (physics: unknown) => JSON.stringify({ ...SPEC, physics });
  const firstId = (SPEC.objects as { id?: string }[]).find((o) => o.id !== undefined)?.id ?? "x";
  test("the row carries `· physics` only for a scene that will animate", () => {
    const view = scenePayload(withPhysics({ v: 1, bodies: [{ id: firstId }] }))?.view;
    expect(view?.physics).toBe(true);
    if (view === undefined) return;
    expect(sceneRowLine(view, 200, IDLE)).toContain(" · 3D · physics · ");
    expect(sceneRowLine(VIEW, 200, IDLE)).not.toContain("physics");
    expect(scenePayload(RAW)?.view.physics).toBe(false);
    // A dropped block (newer / invalid) is drawn still: no token.
    expect(scenePayload(withPhysics({ v: 2, bodies: [] }))?.view.physics).toBe(false);
    expect(scenePayload(withPhysics({ v: 1, bodies: [{ id: "nope" }] }))?.view.physics).toBe(false);
  });
  test("the page: the offline CSP + 'wasm-unsafe-eval' first, and the toolbar's words", () => {
    const html = sceneHtml({
      page: SCENE3D_PAGE,
      scene: CANONICAL,
      locale: "en",
      background: "#ffffff",
    });
    const csp = artifactCsp({ network: false, wasm: true });
    expect(html.startsWith(csp)).toBe(true);
    expect(csp).toContain("script-src 'unsafe-inline' 'wasm-unsafe-eval';");
    expect(csp).toContain("connect-src 'none'");
    expect(html).toContain(
      '"words":{"reset":"Reset view","start":"Start","pause":"Pause","restart":"Restart","unavailable":"Can\'t animate this scene","newer":"Scene shown still: update the app","labelsOn":"Labels on","labelsOff":"Labels off","measures":"Measures","keysHint":"L labels · M measures"}',
    );
  });
});
