import { describe, expect, test } from "bun:test";
import type { TentacleConfig } from "@tentacle/config";
import { configNotices, noModelNotice } from "../src/config-notices.ts";

const provider = (name: string, hasKey: boolean) =>
  ({ name, hasKey }) as unknown as TentacleConfig["providers"][string];

const base = {
  baseURL: "http://127.0.0.1:11434/v1",
  mainProvider: "home",
  providers: { home: provider("home", false), openai: provider("openai", false) },
};

describe("the no-model warning (S3-C)", () => {
  test("no provider has a key", () => {
    expect(noModelNotice(base)).toBe(
      '○ Warning · No model is reachable\n  ⎿ "home" (127.0.0.1:11434) does not answer and no provider has a key — start a local model server, or add an API key: tentacle config docs providers',
    );
  });

  test("another provider has a key; the server listed no model", () => {
    const keyed = { ...base, providers: { ...base.providers, openai: provider("openai", true) } };
    expect(noModelNotice(keyed)).toContain(
      '"home" (127.0.0.1:11434) does not answer; openai has a key, but no model is set for it: tentacle config docs providers',
    );
    expect(noModelNotice({ ...keyed, mainProviderAnswer: "empty" })).toContain(
      "lists no model; openai has a key",
    );
  });

  test("a known model says nothing; the notice joins the others on a start", () => {
    const { mainProvider: _drop, ...known } = base;
    expect(noModelNotice(known)).toBeUndefined();
    const notices = configNotices({ ...base, autoTitle: false, model: "" } as never);
    expect(notices.some((text) => text.includes("No model is reachable"))).toBe(true);
  });
});
