import { describe, expect, test } from "bun:test";
import type { TentacleConfig } from "../src/load.ts";
import {
  PROFILE_KEY_SCOPE,
  TOOL_KEY_SCOPE,
  profileLabel,
  profileRows,
  restartKeys,
  sessionOverlay,
} from "../src/profile-session.ts";
import { FileConfigSchema } from "../src/schema.ts";

// A live profile switch (docs/feat/model-providers-s4.md D2/S4-OD3..OD5). Each
// rule names the mutation that must turn it red (AGENTS §9).

const file = FileConfigSchema.parse({
  model: "fast",
  providers: {
    home: {
      provider: "openai",
      baseURL: "http://localhost:11434/v1",
      models: { fast: { id: "fast-id" }, big: { id: "big-id" } },
    },
  },
  maxIterations: 10,
  tools: { writableDirs: ["/base"], enabled: { shell: false } },
  hooks: [{ event: "turn_start", command: "echo base" }],
  mcpServers: { filesystem: { command: "mcp-fs" } },
  profiles: {
    local: {
      model: "big",
      maxIterations: 50,
      tools: { enabled: { shell: true } },
      hooks: [{ event: "turn_start", command: "echo local" }],
      mcpServers: { extra: { command: "mcp-extra" } },
    },
    wide: { tools: { writableDirs: ["/wide"] } },
    same: { maxIterations: 10 },
  },
});

const start = {
  model: "fast",
  maxIterations: 10,
  hooks: [{ event: "turn_start", command: "echo base" }],
  mcpServers: { filesystem: { command: "mcp-fs" } },
  packages: [{ name: "pkg" }],
  relay: { enabled: true },
  writableDirs: ["/base"],
  disabledTools: ["shell"],
  toolsEnabled: { shell: false },
  systemPrompt: "prompt",
  promptIdentity: "identity",
} as unknown as TentacleConfig;

describe("sessionOverlay", () => {
  test("takes the session fields from the profile and keeps process fields by REFERENCE", () => {
    // Mutation: overlay `hooks` (or any process key) → red.
    const loaded = {
      ...start,
      model: "big",
      maxIterations: 50,
      disabledTools: [],
      toolsEnabled: { shell: true },
      hooks: [{ event: "turn_start", command: "echo local" }],
      mcpServers: { extra: { command: "mcp-extra" } },
      packages: [],
      writableDirs: ["/wide"],
    } as unknown as TentacleConfig;
    const next = sessionOverlay(start, loaded);
    expect(next.model).toBe("big");
    expect(next.maxIterations).toBe(50);
    expect(next.disabledTools).toEqual([]);
    expect(next.toolsEnabled).toEqual({ shell: true });
    expect(next.hooks).toBe(start.hooks);
    expect(next.mcpServers).toBe(start.mcpServers);
    expect(next.packages).toBe(start.packages);
    expect(next.writableDirs).toBe(start.writableDirs);
    expect<TentacleConfig["relay"]>(next.relay).toBe(start.relay);
  });

  test("an optional session field the profile does not set is DROPPED, not inherited", () => {
    // Mutation: `{ ...start, ...loaded }` → the start's titleModel leaks through.
    const withTitle = { ...start, titleModel: "fast" } as unknown as TentacleConfig;
    const loaded = { ...withTitle, titleModel: undefined } as unknown as TentacleConfig;
    expect(sessionOverlay(withTitle, loaded).titleModel).toBeUndefined();
  });

  test("every profile key is classified (session or process)", () => {
    for (const scope of Object.values(PROFILE_KEY_SCOPE)) {
      expect(["session", "process"]).toContain(scope);
    }
    expect(PROFILE_KEY_SCOPE.tools).toBe("session");
    expect(TOOL_KEY_SCOPE.enabled).toBe("session");
    expect(TOOL_KEY_SCOPE.writableDirs).toBe("process");
  });
});

describe("restartKeys", () => {
  test("the start row shows none, and a process key set to the same value shows none", () => {
    expect(restartKeys(file, undefined, undefined)).toEqual([]);
    // Mutation: compare by presence, not by value → `maxIterations` (same value)
    // or nothing is reported here.
    expect(restartKeys(file, undefined, "same")).toEqual([]);
  });

  test("a changed process key is named, dotted for `tools`; a session key never is", () => {
    // Mutation: classify `hooks` as session, or skip the `tools` sub-key walk.
    expect(restartKeys(file, undefined, "local")).toEqual(["hooks", "mcpServers"]);
    expect(restartKeys(file, undefined, "wide")).toEqual(["tools.writableDirs"]);
  });
});

describe("labels and rows", () => {
  test("`default` for the base, `no profile` when a profile is named default", () => {
    expect(profileLabel(null, file)).toBe("default");
    const withDefault = FileConfigSchema.parse({ ...file, profiles: { default: {} } });
    // Mutation: always return `default` → red.
    expect(profileLabel(null, withDefault)).toBe("no profile");
    expect(profileLabel("local", file)).toBe("local");
  });

  test("the base row comes first, then the file's profiles in order", () => {
    const rows = profileRows(file, undefined);
    expect(rows.map((row) => row.name)).toEqual([null, "local", "wide", "same"]);
    expect(rows[0]?.label).toBe("default");
    expect(rows[0]?.model).toBe("fast");
    expect(rows[1]?.model).toBe("big");
    expect(rows[1]?.restart).toEqual(["hooks", "mcpServers"]);
    expect(rows[2]?.restart).toEqual(["tools.writableDirs"]);
  });

  test("a model that names a PROVIDER is not shown as its own name (P6)", () => {
    // Mutation: set `row.model = model` before the provider check → red.
    const providerModel = FileConfigSchema.parse({ ...file, profiles: { p: { model: "home" } } });
    const row = profileRows(providerModel, undefined).find((r) => r.name === "p");
    expect(row?.model).toBeUndefined();
    expect(row?.provider).toBe("home");
  });
});
