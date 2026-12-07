/**
 * `/profile` through the real App (docs/feat/model-providers-s4.md D6): it opens
 * the «Model | Profile» picker on Profile, Tab goes to Model and back, a letter
 * never reaches the composer, Enter switches and the grey line + the restart
 * warning follow; a pod session says why, nothing sent.
 */
import { describe, expect, test } from "bun:test";
import { PermissionBroker } from "@tentacle/core";
import { render } from "ink-testing-library";
import { App } from "../src/App.tsx";
import type { SessionController } from "../src/app-types.ts";

const tick = (ms = 20): Promise<void> => new Promise((r) => setTimeout(r, ms));

const MODELS = {
  start: { model: "start-model", contextWindow: 111_000 },
  entries: [{ name: "haiku", model: "haiku-model", contextWindow: 22_000 }],
  active: null,
};

const PROFILES = {
  start: null,
  active: null,
  profiles: [
    { name: null, label: "default", model: "sonnet", restart: [] },
    { name: "local", label: "local", model: "qwen", restart: ["hooks", "mcpServers"] },
  ],
};

function fakeSession(overrides: Record<string, unknown> = {}) {
  const asked: unknown[] = [];
  const session = {
    sessionId: "s1",
    async *send() {},
    enqueue: async () => {},
    clear: async () => ({ before: 0, after: 0 }),
    attachImage: async () => {
      throw new Error("unused");
    },
    imageInput: () => ({ kind: "off", reason: "unused" }),
    attachDocument: async () => {
      throw new Error("unused");
    },
    documentsInput: () => ({ kind: "off", reason: "unused" }),
    models: async () => MODELS,
    setModel: async () => ({ active: null, model: "start-model", contextWindow: 111_000 }),
    profiles: async () => PROFILES,
    setProfile: async (name: unknown) => {
      asked.push(name);
      return {
        active: name,
        model: "qwen3:8b",
        contextWindow: 32_000,
        restart: ["hooks", "mcpServers"],
      };
    },
    ...overrides,
  } as unknown as SessionController;
  return { session, asked };
}

function mount(session: SessionController) {
  const ink = render(
    <App
      createSession={() => session}
      permissions={new PermissionBroker()}
      model="start-model"
      cwd="/tmp"
      contextWindow={111_000}
      columns={120}
    />,
  );
  const frame = (): string => ink.lastFrame() ?? "";
  const until = async (done: () => boolean): Promise<void> => {
    const deadline = Date.now() + 3000;
    while (!done()) {
      if (Date.now() > deadline) {
        throw new Error(`timed out:\n${frame()}`);
      }
      await tick(5);
    }
  };
  const line = async (text: string): Promise<void> => {
    await tick();
    ink.stdin.write(text);
    await tick();
    ink.stdin.write("\r");
  };
  return { ...ink, frame, until, line };
}

describe("/profile", () => {
  test("opens on Profile; Tab → Model → Profile; letters stay out; Enter switches", async () => {
    const fake = fakeSession();
    const t = mount(fake.session);
    await t.line("/profile");
    await t.until(() => t.frame().includes("Model ─ Profile · for this session"));
    // The frame renders before Ink re-subscribes the input handler: let it settle.
    await tick();
    expect(t.frame()).toMatch(/✓ default\s+model sonnet\s+current/);
    expect(t.frame()).toMatch(/local\s+model qwen\s+restart to apply: hooks, mcpServers/);
    // Tab → the Model tab, and back: the panel stays open throughout.
    t.stdin.write("\t");
    await t.until(() => t.frame().includes("Model ─ Profile · this session only"));
    await tick();
    t.stdin.write("\t");
    await t.until(() => t.frame().includes("Model ─ Profile · for this session"));
    await tick();
    // A letter on the Profile tab is consumed: the composer never gets it.
    t.stdin.write("z");
    await tick();
    expect(t.frame()).not.toMatch(/❯ z|> z/);
    t.stdin.write("\u001B[B");
    await tick();
    t.stdin.write("\r");
    await t.until(() => t.frame().includes("profile local · model qwen3:8b"));
    expect(fake.asked).toEqual(["local"]);
    expect(t.frame()).toContain("restart to apply: hooks, mcpServers");
    await t.until(() => !t.frame().includes("for this session"));
    t.unmount();
  });

  test("/profile <name> switches directly; unknown lists the names", async () => {
    const fake = fakeSession();
    const t = mount(fake.session);
    await t.line("/profile nope");
    await t.until(() => t.frame().includes("no profile nope"));
    expect(t.frame()).toContain("default, local");
    expect(fake.asked).toEqual([]);
    await t.line("/profile local");
    await t.until(() => t.frame().includes("profile local · model qwen3:8b"));
    expect(fake.asked).toEqual(["local"]);
    t.unmount();
  });

  test("a pod session: the notice, nothing sent", async () => {
    const fake = fakeSession({
      profiles: async () => {
        throw new Error("profiles can't be switched in a container session");
      },
    });
    const t = mount(fake.session);
    await t.line("/profile local");
    await t.until(() => t.frame().includes("profiles can't be switched in a container session"));
    expect(t.frame()).toContain("tentacle run --profile <name>");
    expect(fake.asked).toEqual([]);
    t.unmount();
  });
});
