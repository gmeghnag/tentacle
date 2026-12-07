/**
 * `/profile` on the worker host (docs/feat/model-providers-s4.md D5): the
 * start-time copy is the source (a file edited after start is ignored), a
 * switch moves the session's NEXT request to the profile's model, and a
 * process-level setting the profile names is NOT applied — it is reported in
 * `restart`. Scratch config dir, fake providers only.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatRequest, ModelProvider, StreamEvent } from "@tentacle/core";
import { Connection } from "@tentacle/daemon";
import { PROTOCOL_VERSION } from "@tentacle/protocol";
import type { CreateModelProviderOptions } from "@tentacle/providers";
import { RpcPeer, createChannelPair } from "@tentacle/transport";
import { type TentacleConfig, loadConfig } from "../src/config.ts";
import { createProfileSwitch } from "../src/profile-switch.ts";
import { workerSessionHost } from "../src/worker.ts";

let dir: string;
let start: TentacleConfig;
const saved = process.env.TENTACLE_CONFIG_DIR;

const FILE = {
  model: "fast",
  providers: {
    home: {
      provider: "openai",
      baseURL: "http://main/v1",
      apiKey: "sk-main", // #notsecret
      models: { fast: { id: "fast-id", contextWindow: 111_000 } },
    },
    cheap: {
      provider: "openai",
      baseURL: "http://cheap/v1",
      apiKey: "sk-cheap", // #notsecret
      models: { small: { id: "cheap-id", contextWindow: 22_000 } },
    },
  },
  hooks: [{ event: "turn_start", command: "true" }],
  profiles: {
    local: {
      model: "small",
      maxIterations: 3,
      hooks: [{ event: "turn_start", command: "false" }],
    },
  },
};

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "profile-switch-"));
  process.env.TENTACLE_CONFIG_DIR = join(dir, "config");
  const { mkdir } = await import("node:fs/promises");
  await mkdir(process.env.TENTACLE_CONFIG_DIR, { recursive: true });
  await writeFile(join(process.env.TENTACLE_CONFIG_DIR, "config.jsonc"), JSON.stringify(FILE));
  start = await loadConfig({ cwd: dir, otherProviderKeys: true });
});

afterAll(async () => {
  if (saved === undefined) {
    Reflect.deleteProperty(process.env, "TENTACLE_CONFIG_DIR");
  } else {
    process.env.TENTACLE_CONFIG_DIR = saved;
  }
  await rm(dir, { recursive: true, force: true });
});

class Fake implements ModelProvider {
  readonly requests: ChatRequest[] = [];
  constructor(readonly id: string) {}
  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    this.requests.push(request);
    yield { type: "text", delta: `from ${this.id}` };
    yield { type: "done" };
  }
}

function factory() {
  const fakes = new Map<string, Fake>();
  const of = (model: string): Fake => {
    const found = fakes.get(model);
    if (found) {
      return found;
    }
    const fake = new Fake(model);
    fakes.set(model, fake);
    return fake;
  };
  return {
    of,
    create: (options: CreateModelProviderOptions): ModelProvider => of(options.model),
  };
}

/** Poll the condition the next assertion reads; a timeout THROWS (AGENTS §9). */
async function until(check: () => boolean, ms = 2000): Promise<void> {
  const ended = Date.now() + ms;
  while (!check()) {
    if (Date.now() > ended) {
      throw new Error("timed out waiting for the turn");
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("createProfileSwitch", () => {
  test("the copy is the start file: an edit on disk after start is ignored", async () => {
    // Mutation: read the file in prepare → the edited alias wins and this fails.
    const profileSwitch = createProfileSwitch(start);
    await writeFile(
      join(process.env.TENTACLE_CONFIG_DIR ?? dir, "config.jsonc"),
      JSON.stringify({ ...FILE, profiles: { local: { model: "fast" } } }),
    );
    await profileSwitch.prepare("local");
    expect(profileSwitch.configFor({ name: "local" }).model).toBe("cheap-id");
  });

  test("an overlay takes the session settings and keeps every process setting", async () => {
    const profileSwitch = createProfileSwitch(start);
    await profileSwitch.prepare("local");
    const config = profileSwitch.configFor({ name: "local" });
    expect(config.maxIterations).toBe(3);
    expect(config.model).toBe("cheap-id");
    // `hooks` is process-level: the START list, by reference.
    expect(config.hooks).toBe(start.hooks);
    // The start profile itself is the start config, by reference.
    expect(profileSwitch.configFor({ name: null })).toBe(start);
  });

  test("restart names the process keys the profile sets; the start row has none", async () => {
    const listing = await createProfileSwitch(start).list(false);
    expect(listing.start).toBeNull();
    expect(listing.profiles[0]?.label).toBe("default");
    expect(listing.profiles[0]?.restart).toEqual([]);
    const local = listing.profiles.find((row) => row.name === "local");
    expect(local?.model).toBe("small");
    expect(local?.restart).toContain("hooks");
    expect(local?.restart).not.toContain("maxIterations");
  });
});

describe("the worker host", () => {
  test("set_profile moves the next turn and reports restart", async () => {
    const f = factory();
    const host = workerSessionHost(start, { version: "test", createProvider: f.create });
    const [d, c] = createChannelPair();
    new Connection(d, host);
    const client = new RpcPeer(c, { onRequest: async () => ({ trusted: false }) });
    // A turn: sent, then waited to the provider's own call.
    const turn = async (turnId: string, model: string): Promise<void> => {
      const before = f.of(model).requests.length;
      await client.request("session/prompt", {
        sessionId: "S",
        turnId,
        content: [{ type: "text", text: "go" }],
      });
      await until(() => f.of(model).requests.length > before);
    };
    await client.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: { streaming: true },
    });
    await client.request("session/open", { sessionId: "S", create: true });
    const listed = (await client.request("session/profiles", { sessionId: "S" })) as {
      active: string | null;
      start: string | null;
      profiles: { name: string | null; label: string; restart: string[] }[];
    };
    expect(listed).toMatchObject({ active: null, start: null });
    expect(listed.profiles.map((row) => row.label)).toEqual(["default", "local"]);

    const switched = (await client.request("session/set_profile", {
      sessionId: "S",
      name: "local",
    })) as { active: string | null; model: string; restart: string[] };
    expect(switched).toMatchObject({ active: "local", model: "cheap-id" });
    expect(switched.restart).toContain("hooks");

    await turn("t1", "cheap-id");
    // (≥ 1: the title request may race the turn's own to the same model.)
    expect(f.of("cheap-id").requests.length).toBeGreaterThanOrEqual(1);
    expect(f.of("fast-id").requests).toHaveLength(0);

    // A settings sync afterwards does not revert the profile (mutation: drop
    // `profile` from its ctx → the next turn goes back to fast-id).
    await client.request("session/update_settings", {
      sessionId: "S",
      id: "u1",
      settings: { maxIterations: 5 },
    });
    await turn("t2", "cheap-id");
    // (A title request may also go to the profile's model: count only that
    // the start model was never asked.)
    expect(f.of("cheap-id").requests.length).toBeGreaterThanOrEqual(2);
    expect(f.of("fast-id").requests).toHaveLength(0);
  });

  test("with workload_shell on, the switch keeps the session's shells (no foreign build)", async () => {
    // Mutation: build a NEW `WorkloadShells` on a rebuild (wiring ignores
    // `workloadShell.reuse`) → the host refuses the swap as foreign.
    const configDir = join(dir, "config-shell");
    const { mkdir } = await import("node:fs/promises");
    await mkdir(configDir, { recursive: true });
    await writeFile(
      join(configDir, "config.jsonc"),
      JSON.stringify({ ...FILE, workloadShell: { tool: true } }),
    );
    const shellStart = await loadConfig({
      cwd: dir,
      otherProviderKeys: true,
      env: { ...process.env, TENTACLE_CONFIG_DIR: configDir },
    });
    expect(shellStart.workloadShell.tool).toBe(true);
    const f = factory();
    const host = workerSessionHost(shellStart, { version: "test", createProvider: f.create });
    const [d, c] = createChannelPair();
    new Connection(d, host);
    const client = new RpcPeer(c, { onRequest: async () => ({ trusted: false }) });
    await client.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: { streaming: true },
    });
    await client.request("session/open", { sessionId: "S", create: true });
    const switched = (await client.request("session/set_profile", {
      sessionId: "S",
      name: "local",
    })) as { active: string | null; model: string };
    expect(switched).toMatchObject({ active: "local", model: "cheap-id" });
  });

  test("an unknown profile is refused with nothing changed", async () => {
    const f = factory();
    const host = workerSessionHost(start, { version: "test", createProvider: f.create });
    const [d, c] = createChannelPair();
    new Connection(d, host);
    const client = new RpcPeer(c, { onRequest: async () => ({ trusted: false }) });
    await client.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: { streaming: true },
    });
    await client.request("session/open", { sessionId: "S", create: true });
    await expect(
      client.request("session/set_profile", { sessionId: "S", name: "nope" }),
    ).rejects.toThrow(/unknown profile/);
    const listed = (await client.request("session/profiles", { sessionId: "S" })) as {
      active: string | null;
    };
    expect(listed.active).toBeNull();
  });
});
