/**
 * A main model with no id yet (`"model": "home"`, docs/feat/model-providers-s3b.md
 * S3-A, A5/A6): the provider that asks again, the switch and the hooks that
 * read its id at each use — never an empty string.
 */
import { describe, expect, test } from "bun:test";
import { HookRunner } from "@tentacle/agent";
import type { ChatRequest, ExecResult, ExecutionEnvironment, ModelProvider } from "@tentacle/core";
import type { ModelList } from "@tentacle/providers";
import {
  type ProviderFactory,
  askingModelProvider,
  createModelProviders,
  createModelSwitch,
  knownModelId,
  unknownModelLine,
} from "../src/model-provider.ts";

const CONFIG = {
  provider: "openai" as const,
  baseURL: "http://127.0.0.1:11434/v1",
  model: "",
  configDir: "/nonexistent-config-dir",
  mainProvider: "home",
};

/** A provider that says what it was built for, and answers `ok`. */
function fakes() {
  const built: string[] = [];
  const create: ProviderFactory = (options) => {
    built.push(options.model);
    const provider: ModelProvider = {
      id: `fake:${options.model}`,
      async *stream() {
        yield { type: "done" } as never;
      },
    };
    return provider as never;
  };
  return { built, create };
}

const request = { messages: [] } as unknown as ChatRequest;
const drain = async (provider: ModelProvider): Promise<void> => {
  for await (const _ of provider.stream(request)) {
    // drained
  }
};

describe("askingModelProvider", () => {
  test("one question at a time, shared by all callers; the id is never empty", async () => {
    const f = fakes();
    let asked = 0;
    let release: (list: ModelList) => void = () => {};
    const ask = () =>
      new Promise<ModelList>((resolve) => {
        asked++;
        release = resolve;
      });
    const provider = askingModelProvider(CONFIG, f.create, ask);
    expect(provider.knownId()).toBeUndefined();
    const both = Promise.all([drain(provider), drain(provider)]);
    await Bun.sleep(5);
    expect(asked).toBe(1);
    release({ kind: "ok", ids: ["llama3"], id: "llama3" });
    await both;
    expect(f.built).toEqual(["llama3"]);
    expect(provider.knownId()).toBe("llama3");
    // Once it has an id it keeps the real provider: no second question.
    await drain(provider);
    expect(asked).toBe(1);
    expect(f.built.includes("")).toBe(false);
  });

  test("a failure is not remembered: the next message asks again and works", async () => {
    const f = fakes();
    const answers: ModelList[] = [{ kind: "unreachable" }, { kind: "ok", ids: ["m1"], id: "m1" }];
    let asked = 0;
    const ask = async () => answers[asked++] ?? { kind: "unreachable" as const };
    const provider = askingModelProvider(CONFIG, f.create, ask);
    await expect(drain(provider)).rejects.toThrow("home (127.0.0.1:11434) does not answer");
    expect(f.built).toEqual([]);
    await drain(provider);
    expect(f.built).toEqual(["m1"]);
  });

  test("a server that lists no model says so, and nothing is sent", async () => {
    const f = fakes();
    const provider = askingModelProvider(CONFIG, f.create, async () => ({ kind: "ok", ids: [] }));
    await expect(drain(provider)).rejects.toThrow("home (127.0.0.1:11434) lists no model");
    expect(f.built).toEqual([]);
  });
});

describe("the id reaches every reader once known (A5)", () => {
  test("modelId() and the hook input go from none to the real id; neither is ever empty", async () => {
    const f = fakes();
    const provider = askingModelProvider(CONFIG, f.create, async () => ({
      kind: "ok",
      ids: ["llama3"],
      id: "llama3",
    }));
    const providers = createModelProviders({ ...CONFIG, models: {} }, f.create);
    const sw = createModelSwitch(
      { ...CONFIG, contextWindow: 1000, models: {} },
      provider,
      providers,
    );
    const seen: (string | null)[] = [];
    const env: ExecutionEnvironment = {
      exec: async (_command: string, opts?: { stdin?: string }): Promise<ExecResult> => {
        seen.push((JSON.parse(opts?.stdin ?? "{}") as { model: string | null }).model);
        return { stdout: "", stderr: "", exitCode: 0 };
      },
    } as unknown as ExecutionEnvironment;
    const hooks = new HookRunner({
      specs: [{ event: "model_request", command: "mr" }],
      env,
      cwd: "/w",
      modelRequestHooks: true,
      modelId: () => knownModelId(provider, CONFIG.model),
    });
    const notify = async (session: string): Promise<void> => {
      hooks.notifyModelRequest({ sessionId: session, iteration: 0, messages: [], toolNames: [] });
      await Bun.sleep(10);
    };
    expect(sw.modelId()).toBeUndefined();
    await notify("s1");
    // While unknown the screen reads the address, never "".
    expect(sw.select(null).model).toBe("127.0.0.1:11434");
    await drain(sw.provider);
    expect(sw.modelId()).toBe("llama3");
    await notify("s2");
    expect(seen).toEqual([null, "llama3"]);
    expect(seen.includes("")).toBe(false);
  });

  test("a config that always knew its id has it at once", () => {
    expect(knownModelId({ id: "x" } as ModelProvider, "known")).toBe("known");
    expect(knownModelId({ id: "x" } as ModelProvider, "")).toBeUndefined();
  });

  test("the one line", () => {
    expect(unknownModelLine({ ...CONFIG })).toBe("home (127.0.0.1:11434) does not answer");
    expect(unknownModelLine({ ...CONFIG, mainProviderAnswer: "empty" })).toBe(
      "home (127.0.0.1:11434) lists no model",
    );
  });
});
