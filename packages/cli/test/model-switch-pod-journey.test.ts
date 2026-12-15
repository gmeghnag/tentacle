/**
 * `/model` in a container session, end to end (docs/fix/model-switch-in-pod.md):
 * the REAL pod daemon behind a channel pair, the real laptop models and
 * per-session switch, and a HOSTILE pod speaking raw JSON-RPC frames at the
 * laptop. Fake keys and scratch config dirs only.
 *
 * CORE USER JOURNEY (AGENTS §8): in `run`/`attach` the user sends a prompt (the
 * laptop's start model answers), types `/model fast` (applied on the laptop,
 * the pod learns only the new window), and the NEXT prompt is served by that
 * entry — while a second session of the same pod stays on the start model and
 * the pod itself can neither select a model nor use an unpublished one.
 * Cross-cutting rules crossed: model-stays-on-the-laptop (§7), the pod is not
 * trusted, and the settings-drift notice (D3).
 */
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RemoteClient } from "@tentacle/client";
import { type ChatRequest, type ModelProvider, PermissionBroker } from "@tentacle/core";
import { Connection } from "@tentacle/daemon";
import { JsonRpcErrorCode, Method } from "@tentacle/protocol";
import type { CreateModelProviderOptions } from "@tentacle/providers";
import { type DuplexChannel, createChannelPair } from "@tentacle/transport";
import { carriedSettings, settingsNotices } from "../src/carried-settings.ts";
import { type TentacleConfig, loadConfig } from "../src/config.ts";
import { laptopModels } from "../src/engine-runtime.ts";
import { podSessionHost } from "../src/serve.ts";

setDefaultTimeout(30_000);

const made: string[] = [];
function scratch(): string {
  const d = mkdtempSync(join(tmpdir(), "model-switch-pod-"));
  made.push(d);
  return d;
}
afterAll(() => {
  for (const d of made) {
    rmSync(d, { recursive: true, force: true });
  }
});

const MAIN_ID = "main-model-id";
const FAST_ID = "fast-id";
const START_WINDOW = 8192;
const FAST_WINDOW = 32768;

const LAPTOP = {
  model: {
    baseURL: "http://main.example/v1",
    model: MAIN_ID,
    apiKey: "fake-main-key",
    contextWindow: START_WINDOW,
  },
  models: {
    fast: {
      baseURL: "http://fast.example/v1",
      model: FAST_ID,
      apiKey: "fake-fast-key",
      contextWindow: FAST_WINDOW,
    },
  },
};

function load(
  file: unknown,
  extra: Partial<Parameters<typeof loadConfig>[0]> = {},
): Promise<TentacleConfig> {
  const configDir = scratch();
  writeFileSync(join(configDir, "config.jsonc"), JSON.stringify(file));
  return loadConfig({
    configDir,
    cwd: configDir,
    scaffold: false,
    // A real `run`/`attach` TUI load (main.ts): `/model` and `/profile` work there.
    otherProviderKeys: true,
    env: { HOME: scratch() },
    ...extra,
  });
}

/** One provider per model id, recording how many turns reached it. */
function spyFactory() {
  const calls = new Map<string, number>();
  const create = (options: CreateModelProviderOptions): ModelProvider => {
    const id = options.model;
    return {
      id,
      async *stream(_request: ChatRequest) {
        calls.set(id, (calls.get(id) ?? 0) + 1);
        yield { type: "text", delta: `from ${id}` };
        yield { type: "done" };
      },
    };
  };
  const count = (id: string): number => calls.get(id) ?? 0;
  return { create, count };
}

/** The pod's daemon, the laptop's client, and the frames the laptop sent. */
async function rig(file: unknown = LAPTOP) {
  const laptop = await load(file);
  const podConfig = await load({}, { podDaemon: true });
  const spies = spyFactory();
  const { modelProvider, ...rest } = laptopModels(laptop, spies.create);
  const [podSide, laptopSide] = createChannelPair();
  const outbound: string[] = [];
  const tap = (ch: DuplexChannel): DuplexChannel => ({
    ...ch,
    send: (data) => {
      outbound.push(data);
      ch.send(data);
    },
  });
  const host = podSessionHost(podConfig, undefined, { modelProxy: true });
  const connection = new Connection(tap(podSide), host, undefined, { servesModel: true });
  const client = new RemoteClient(tap(laptopSide), new PermissionBroker(), modelProvider, {
    ...rest,
    sessionSettings: carriedSettings(laptop),
  });
  await client.initialize();
  const drain = async (events: AsyncIterable<unknown>): Promise<void> => {
    for await (const _event of events) {
      // drain
    }
  };
  return { client, connection, podSide, outbound, spies, laptop, drain };
}

/** A profile the container cannot fully take: its model travels, `titleModel` is kept from the start. */
const PROFILED = {
  providers: {
    home: {
      baseURL: "http://main.example/v1",
      apiKey: "fake-main-key",
      models: {
        main: { id: MAIN_ID, contextWindow: START_WINDOW },
        fast: { id: FAST_ID, contextWindow: FAST_WINDOW },
      },
    },
  },
  model: "main",
  profiles: { cheap: { model: "fast", titleModel: "fast" } },
};

describe("a container session's /model is applied on the laptop", () => {
  test("the switch serves the next turn from the chosen entry; another session stays on main", async () => {
    const { client, connection, podSide, outbound, spies, laptop, drain } = await rig();
    const first = client.newSession(undefined, "P");
    await drain(first.send("go"));
    expect(spies.count(MAIN_ID)).toBe(1);
    const id = first.sessionId;
    if (id === null) {
      throw new Error("the session did not open");
    }

    // The user runs /model fast: the laptop validates and commits, the pod learns only the window.
    const switched = await first.setModel("fast");
    expect(switched).toEqual({ active: "fast", model: FAST_ID, contextWindow: FAST_WINDOW });
    await drain(first.send("go"));
    expect([spies.count(MAIN_ID), spies.count(FAST_ID)]).toEqual([1, 1]);

    // D3: the pod's report carries the NEW window, and the laptop's own sync is no drift.
    const report = client.settingsOf(id);
    if (report === undefined) {
      throw new Error("the pod reported no settings");
    }
    expect(report.carried.contextWindow).toBe(FAST_WINDOW);
    const sent = client.settingsSentTo(id);
    if (sent === undefined) {
      throw new Error("the laptop recorded no settings it sent");
    }
    expect(settingsNotices(sent, report)).toEqual([]);
    // …while the run's start value would still be read as drift (the notice's premise).
    expect(
      settingsNotices({ ...carriedSettings(laptop), contextWindow: START_WINDOW }, report),
    ).not.toEqual([]);

    // A second session of the SAME pod: its unnamed calls stay on the start model.
    const second = client.newSession(undefined, "Q");
    await drain(second.send("go"));
    expect([spies.count(MAIN_ID), spies.count(FAST_ID)]).toEqual([2, 1]);

    // A pod that names an entry the laptop did not publish gets today's refusal.
    let refusal = "";
    try {
      await connection.requestModelStream(
        { messages: [{ role: "user", content: "hi" }] },
        undefined,
        "evil",
      );
    } catch (error) {
      refusal = error instanceof Error ? error.message : String(error);
    }
    expect(refusal).toContain("not published");

    // A pod that asks the LAPTOP to switch is refused: the laptop handles no such method.
    podSide.send(
      JSON.stringify({
        jsonrpc: "2.0",
        id: "forged-1",
        method: Method.SetModel,
        params: { sessionId: id, name: "fast" },
      }),
    );
    await drain(first.send("go"));
    expect([spies.count(MAIN_ID), spies.count(FAST_ID)]).toEqual([2, 2]);
    expect(
      outbound.some(
        (frame) =>
          frame.includes(String(JsonRpcErrorCode.MethodNotFound)) && frame.includes("forged-1"),
      ),
    ).toBe(true);

    connection.close();
    client.close();
  });

  test("a /profile switch reports the fields a container cannot take, and its model serves the next turn", async () => {
    // Mutation: build the committed result without `kept` → the TUI's notice never names them.
    const { client, connection, spies, drain } = await rig(PROFILED);
    const first = client.newSession(undefined, "P");
    await drain(first.send("go"));
    expect(spies.count(MAIN_ID)).toBe(1);

    const switched = await first.setProfile("cheap");
    expect(switched.model).toBe(FAST_ID);
    expect(switched.kept).toContain("titleAlias");
    await drain(first.send("go"));
    // The title request may land on the start title provider (D7): count the profile's model only.
    expect(spies.count(FAST_ID)).toBe(1);

    connection.close();
    client.close();
  });
});
