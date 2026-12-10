/**
 * docs/feat/scene3d-tui-browser.md T6 — the App wiring of `Ctrl+X Ctrl+O` on a
 * 3D scene: a local scene writes + opens through the injected opener port, no
 * browser converges to the saved row + one notice, a pod's scene asks every
 * time, and an artifact that is the newer row still opens exactly as before.
 *
 * Frames come from `ink-testing-library` (SGR stripped), the pattern
 * `app.test.tsx` / `app-artifacts.test.tsx` use (AGENTS §6). The pure row and
 * chord rules are pinned in `scene3d-row.test.ts`; what is pinned HERE is the
 * App's decision and the port it reaches.
 */
import { describe, expect, test } from "bun:test";
import { PermissionBroker } from "@tentacle/core";
import type { ArtifactMeta } from "@tentacle/protocol";
import { render } from "ink-testing-library";
import { App, type AppProps, type SessionController } from "../src/App.tsx";
import type { ArtifactOpener, SceneOpener } from "../src/os-open.ts";
import type { DisplayItem } from "../src/state.ts";
import { inertSession } from "./session-stub.ts";

const ESC = "\u001B";
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping ANSI SGR codes
const strip = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, "");
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

const SCENE_ARGS = JSON.stringify({
  v: 1,
  title: "Balcony",
  objects: [{ id: "floor", type: "box", size: [4, 0.1, 1.3] }],
  variants: [
    { name: "day", show: ["floor"] },
    { name: "night", hide: ["floor"] },
  ],
});

const sceneItem = (id = "s1"): DisplayItem => ({
  kind: "tool",
  id,
  name: "scene3d",
  args: SCENE_ARGS,
  status: "ok",
  resultText: 'Scene "Balcony": 1 object, 2 variants',
});

const ARTIFACT: ArtifactMeta = {
  artifactId: "report",
  version: 1,
  sha256: "a".repeat(64),
  size: 100,
  mimeType: "text/html",
  kind: "html",
  title: "Report",
  callId: "a1",
  createdAt: 9_000,
};

const artifactItem = (): DisplayItem => ({
  kind: "tool",
  id: "a1",
  name: "present",
  args: '{"content":"<h1>x</h1>"}',
  status: "ok",
  detail: { kind: "artifact", artifact: ARTIFACT },
});

function sceneSession(): SessionController {
  return {
    ...inertSession(),
    readArtifact: () => Promise.resolve(new TextEncoder().encode("<h1>x</h1>")),
  } as unknown as SessionController;
}

function fakeSceneOpener(available: boolean) {
  const writes: { name: string; html: string }[] = [];
  const opens: string[] = [];
  const opener: SceneOpener = {
    write: async (name, html) => {
      writes.push({ name, html });
      return `/cache/tentacle/scene3d/${name}`;
    },
    open: async (path) => {
      opens.push(path);
    },
    browserAvailable: () => available,
  };
  return { opener, writes, opens };
}

function fakeArtifactOpener() {
  const opened: string[] = [];
  const opener: ArtifactOpener = {
    open: async (plan) => {
      opened.push(plan.file ?? "");
    },
    save: async (request) => `/Downloads/${request.name}`,
  };
  return { opener, opened };
}

async function mount(items: DisplayItem[], props: Partial<AppProps> = {}) {
  const app = render(
    <App
      createSession={() => sceneSession()}
      permissions={new PermissionBroker()}
      model="m"
      cwd="/tmp/work"
      initialItems={items}
      {...props}
    />,
  );
  await delay(80);
  return {
    app,
    chord: async () => {
      app.stdin.write("\x18");
      await delay(20);
      app.stdin.write("\x0f");
      await delay(80);
    },
    frame: () => strip(app.lastFrame() ?? ""),
  };
}

describe("T6 — ^X^O on a scene", () => {
  test("a local scene: ONE write of our page + ONE open, the row stays idle", async () => {
    const fake = fakeSceneOpener(true);
    const t = await mount([sceneItem()], { sceneOpener: fake.opener });
    expect(t.frame()).toContain("● Scene Balcony · 3D · 1 object · 2 variants");
    await t.chord();
    expect(fake.writes).toHaveLength(1);
    expect(fake.writes[0]?.name).toMatch(/^scene-[0-9a-f]{16}\.html$/);
    expect(fake.writes[0]?.html.startsWith("<!doctype html><meta http-equiv=")).toBe(true);
    expect(fake.opens).toEqual([`/cache/tentacle/scene3d/${fake.writes[0]?.name ?? ""}`]);
    expect(t.frame()).not.toContain("saved /cache");
    t.app.unmount();
  });

  test("no browser: write only, the row shows the path, ONE notice says so", async () => {
    const fake = fakeSceneOpener(false);
    const t = await mount([sceneItem()], { sceneOpener: fake.opener });
    await t.chord();
    expect(fake.writes).toHaveLength(1);
    expect(fake.opens).toEqual([]);
    const frame = t.frame();
    expect(frame).toContain(`saved /cache/tentacle/scene3d/${fake.writes[0]?.name ?? ""}`);
    expect(frame).toContain("open it on the phone");
    expect(frame).toContain("Scene saved to /cache/tentacle/scene3d/");
    t.app.unmount();
  });

  test("a pod's scene asks every time; n/esc writes nothing, y writes + opens", async () => {
    const fake = fakeSceneOpener(true);
    const t = await mount([sceneItem()], {
      sceneOpener: fake.opener,
      daemonInPod: true,
      columns: 132,
    });
    await t.chord();
    expect(t.frame()).toContain('Open "Balcony" (3D scene from the pod) in your browser?');
    expect(fake.writes).toHaveLength(0);

    // Esc declines: nothing is written or spawned.
    t.app.stdin.write(ESC);
    await delay(60);
    expect(fake.writes).toHaveLength(0);
    expect(fake.opens).toEqual([]);

    // The confirm is NOT remembered: the same chord asks again.
    await t.chord();
    expect(t.frame()).toContain("3D scene from the pod");
    t.app.stdin.write("y");
    await delay(80);
    expect(fake.writes).toHaveLength(1);
    expect(fake.opens).toHaveLength(1);
    await t.chord();
    expect(t.frame()).toContain("3D scene from the pod");
    t.app.unmount();
  });

  test("a newer artifact still wins the chord: the scene is not even written", async () => {
    const artifacts = fakeArtifactOpener();
    const scenes = fakeSceneOpener(true);
    const t = await mount([sceneItem(), artifactItem()], {
      sceneOpener: scenes.opener,
      artifactOpener: artifacts.opener,
    });
    await t.chord();
    expect(artifacts.opened).toHaveLength(1);
    expect(scenes.writes).toHaveLength(0);
    t.app.unmount();
  });
});
