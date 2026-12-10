import { describe, expect, test } from "bun:test";
import type { TentacleConfig } from "@tentacle/config";
import {
  asLogEvent,
  asNotice,
  configNotices,
  noModelNotice,
  providerChoseNotice,
} from "../src/config-notices.ts";

const provider = (name: string, hasKey: boolean) =>
  ({ name, hasKey }) as unknown as TentacleConfig["providers"][string];

const base = {
  baseURL: "http://127.0.0.1:11434/v1",
  mainProvider: "home",
  providers: { home: provider("home", false), openai: provider("openai", false) },
};

describe("the line a provider name's answer makes (S3-A, review round 1, 6)", () => {
  const chose = { namedProvider: "home", model: "llama3", mainProviderModels: 3 };

  test("`○ home has 3 models · using llama3 — /model to change`, none for one model", () => {
    // S2: the picker exists, so the hint the doc comment promised is true now.
    expect(providerChoseNotice(chose)).toBe(
      "○ home has 3 models · using llama3 — /model to change",
    );
    expect(providerChoseNotice({ ...chose, mainProviderModels: 1 })).toBeUndefined();
    // Mutation: drop the line from `configNotices` → it is not on a start.
    expect(configNotices({ ...chose, autoTitle: false } as never)).toContain(
      "○ home has 3 models · using llama3 — /model to change",
    );
  });

  test("nothing when no provider chose the id, or nothing was listed", () => {
    expect(providerChoseNotice({ model: "llama3" })).toBeUndefined();
    expect(providerChoseNotice({ ...chose, mainProviderModels: 0 })).toBeUndefined();
    expect(providerChoseNotice({ ...chose, model: "" })).toBeUndefined();
  });
});

describe("the no-model warning (S3-C)", () => {
  test("no provider has a key", () => {
    expect(noModelNotice(base)).toEqual({
      level: "warning",
      text: "No model is reachable",
      detail:
        '"home" (127.0.0.1:11434) does not answer and no provider has a key — start a local model server, or add an API key: tentacle config docs providers',
    });
  });

  test("another provider has a key; the server listed no model", () => {
    const keyed = { ...base, providers: { ...base.providers, openai: provider("openai", true) } };
    expect(noModelNotice(keyed)?.detail).toContain(
      '"home" (127.0.0.1:11434) does not answer; openai has a key, but no model is set for it: tentacle config docs providers',
    );
    expect(noModelNotice({ ...keyed, mainProviderAnswer: "empty" })?.detail).toContain(
      "lists no model; openai has a key",
    );
  });

  test("a known model says nothing; the notice joins the others on a start", () => {
    const { mainProvider: _drop, ...known } = base;
    expect(noModelNotice(known)).toBeUndefined();
    const notices = configNotices({ ...base, autoTitle: false, model: "" } as never);
    // Typed, so the TUI draws a warning and a daemon's log says the word.
    expect(notices.map(asNotice).map((n) => n.level)).toContain("warning");
    const logged = notices.map(asLogEvent).find((n) => n.event === "warning");
    expect(logged?.text).toStartWith("No model is reachable — ");
  });
});
