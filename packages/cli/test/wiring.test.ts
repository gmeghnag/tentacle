import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AskHooksTrust,
  type HookRunner,
  Session,
  createToolOutputStore,
  projectKey,
} from "@tentacle/agent";
import {
  AgentJobs,
  type ChatMessage,
  type ChatRequest,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
  type ToolResult,
} from "@tentacle/core";
import { SessionHost, toSessionSkills } from "@tentacle/daemon";
import { composeSystemPrompt } from "../../config/src/resolve.ts";
import { type TentacleConfig, loadConfig } from "../src/config.ts";
import { daemonErrorLogPath } from "../src/daemon-log.ts";
import {
  buildAgent,
  buildSessionSkills,
  loadUserAgentTypes,
  readSkillBody,
} from "../src/wiring.ts";

let dir: string;
let config: TentacleConfig;
const saved: Record<string, string | undefined> = {};

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "harness-wiring-"));
  for (const key of ["TENTACLE_CONFIG_DIR"]) saved[key] = process.env[key];
  process.env.TENTACLE_CONFIG_DIR = join(dir, "config"); // never the user's config
  config = await loadConfig({ cwd: dir, model: "default" });
});

afterAll(async () => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await rm(dir, { recursive: true, force: true });
});

describe("buildAgent permissions (AGENTS §7, single broker)", () => {
  test("the main agent and its sub-agents forward the ask's call attribution to the broker", async () => {
    // docs/feat/permission-call-attribution.md T10. Mutation: put back
    // `(req) => permissions.request(req)` in either factory → red.
    const shell = (id: string): StreamEvent => ({
      type: "tool_call",
      toolCall: { id, name: "shell", arguments: JSON.stringify({ command: "make deploy" }) },
    });
    const model = new ScriptedModel([
      [shell("c1"), { type: "done" }],
      [
        {
          type: "tool_call",
          toolCall: {
            id: "t1",
            name: "agent_task",
            arguments: JSON.stringify({ description: "look", prompt: "sub task" }),
          },
        },
        { type: "done" },
      ],
      [shell("k1"), { type: "done" }], // the child's own call id: must not escape
      [{ type: "text", delta: "child report" }, { type: "done" }],
      [{ type: "text", delta: "ok" }, { type: "done" }],
    ]);
    const permissions = new PermissionBroker();
    const seen: unknown[] = [];
    permissions.setRequester(async (_req, options) => {
      seen.push(options);
      return { allowed: false };
    });
    const { agent } = buildAgent(
      { ...config, subagentsEnabled: true },
      { modelOverride: model, permissions },
    );
    for await (const _ of agent.run("s", [{ role: "user", content: "go" }])) {
      // drain
    }
    expect(seen).toEqual([
      { toolCallId: "c1", origin: "call" },
      {
        toolCallId: "t1",
        origin: "subagent",
        agent: { type: "general", description: "look" },
        // docs/feat/subagent-detach.md Design 3: a FOREGROUND child of a session
        // that wires `background` is movable, so its ask carries the withdrawal
        // signal (`withdraw`). Attribution itself is unchanged by that.
        withdraw: expect.any(AbortSignal),
      },
    ]);
  });
});

describe("background sub-agents wiring (docs/feat/subagent-background.md, T38)", () => {
  const taskSchema = (tools: { definitions(): readonly { name: string }[] }) =>
    JSON.stringify(tools.definitions().find((d) => d.name === "agent_task"));

  test("`background` is offered when sub-agents are on, and not otherwise", () => {
    const on = buildAgent({ ...config, subagentsEnabled: true });
    expect(taskSchema(on.tools)).toContain("background");
    // docs/feat/agent-status.md ("Merge into agent_control"): ONE tool carries
    // what `agent_kill`, `agent_message` and `agent_status` used to, and it
    // rides the same switch they all did — it names a running child's id.
    expect(on.tools.get("agent_control")).toBeDefined();
    const control = on.tools.definitions().find((d) => d.name === "agent_control");
    expect(JSON.stringify(control)).toContain('"status"');
    expect(JSON.stringify(control)).toContain('"message"');
    expect(JSON.stringify(control)).toContain('"kill"');
    // The three old names are GONE from what the model is offered: that is the
    // whole point (three definitions at every request), and a leftover
    // registration would silently restore the cost.
    for (const old of ["agent_kill", "agent_message", "agent_status"]) {
      expect(on.tools.get(old)).toBeUndefined();
    }
    const off = buildAgent({ ...config, subagentsEnabled: false });
    expect(off.tools.definitions().some((d) => d.name === "agent_task")).toBe(false);
    expect(off.tools.get("agent_control")).toBeUndefined();
  });

  test("agent_control{status} answers from the SAME AgentJobs the session runs", async () => {
    // Mutation: register it with a fresh `new AgentJobs(n)`, or outside the
    // switch → the running child is not the one it reads, or it is missing.
    const reused = new AgentJobs(2);
    const wired = buildAgent({ ...config, subagentsEnabled: true }, { agentJobs: reused });
    // The daemon binds the host in a real session (`HostedSession`); here we do
    // it, so `start` mints an `sa-N` as usual.
    let n = 0;
    reused.bind({
      launched: () => ({ agentId: `sa-${++n}` }),
      ended: () => {},
      now: () => Date.now(),
    });
    const tool = wired.tools.get("agent_control");
    if (tool === undefined) throw new Error("agent_control is not wired");
    const gate = Promise.withResolvers<{ report: string; toolUses: number; stopReason: string }>();
    const started = reused.start(
      { callId: "c1", agentType: "explore", description: "Map the repo" },
      async () => gate.promise,
    );
    if (!started.ok) throw new Error(started.reason);
    reused.progress(started.agentId, { kind: "subagent_tool", label: "Read src/index.ts" });
    const out = await tool.execute({ action: "status" }, {
      sessionId: "s",
      signal: new AbortController().signal,
    } as never);
    expect(out.isError).toBe(false);
    // Its cap came from the config through `setCap`, not from the constructor.
    expect(out.content).toContain(
      `1 background sub-agent (of ${config.subagentMaxParallel} allowed)`,
    );
    expect(out.content).toContain(`${started.agentId} · explore · Map the repo`);
    expect(out.content).toContain("last 1: Read src/index.ts");
    gate.resolve({ report: "r", toolUses: 1, stopReason: "end_turn" });
  });

  test("a reused AgentJobs is the one the agent gets, and the cap is set from the config", () => {
    // Mutation: build a fresh AgentJobs, or skip setCap → red.
    const reused = new AgentJobs(9);
    const wired = buildAgent(
      { ...config, subagentsEnabled: true, subagentMaxParallel: 1 },
      { agentJobs: reused },
    );
    expect(wired.agentJobs).toBe(reused);
    expect(reused.acquire("a").ok).toBe(true);
    // The cap came from the config (1), not the constructor (9).
    expect(reused.acquire("b").ok).toBe(false);
    const fresh = buildAgent({ ...config, subagentsEnabled: true, subagentMaxParallel: 2 });
    expect(fresh.agentJobs).not.toBe(reused);
  });
});

/** A model whose turns are scripted; records every request it receives. */
class ScriptedModel implements ModelProvider {
  readonly id = "scripted";
  readonly requests: ChatRequest[] = [];
  private turn = 0;
  constructor(private readonly script: readonly (readonly StreamEvent[])[]) {}
  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    this.requests.push(request);
    for (const event of this.script[this.turn++] ?? [{ type: "done" }]) {
      yield event;
    }
  }
}

describe("buildAgent skills (docs/feat/skills-core.md)", () => {
  // ~32 KB like the real hf-cli: over the 16000-char spill threshold, with a
  // run of identical lines the dedup transform would collapse.
  const BODY = `# Big skill\n${"same line\n".repeat(50)}${Array.from({ length: 1100 }, (_, i) => `step ${i}: do the thing carefully\n`).join("")}END-OF-SKILL\n`;

  async function skillConfig(overrides: Partial<TentacleConfig> = {}): Promise<TentacleConfig> {
    const home = join(dir, `home-${Math.random().toString(36).slice(2)}`);
    await mkdir(join(home, ".agents", "skills", "big"), { recursive: true });
    await writeFile(
      join(home, ".agents", "skills", "big", "SKILL.md"),
      `---\nname: big\ndescription: a big skill\n---\n${BODY}`,
    );
    const cfg = await loadConfig({ env: { HOME: home }, configDir: join(home, "cfg"), cwd: home });
    return { ...cfg, subagentsEnabled: false, ...overrides };
  }

  async function activate(cfg: TentacleConfig): Promise<{ content: string; model: ScriptedModel }> {
    const model = new ScriptedModel([
      [
        { type: "tool_call", toolCall: { id: "k1", name: "skill", arguments: '{"name":"big"}' } },
        { type: "done" },
      ],
      [{ type: "text", delta: "ok" }, { type: "done" }],
    ]);
    const { agent } = buildAgent(cfg, { modelOverride: model });
    let content = "";
    for await (const event of agent.run("s", [{ role: "user", content: "go" }])) {
      if (event.type === "tool_result") {
        content = event.result.content;
      }
    }
    return { content, model };
  }

  test("the skill body reaches the model verbatim — never spilled, deduped or summarised", async () => {
    // Mutation (red, verified): drop the `exemptTools` wrapping in wiring.ts →
    // the body comes back as a spill preview and END-OF-SKILL is missing.
    expect(BODY.length).toBeGreaterThan(30_000);
    for (const cfg of [
      await skillConfig(),
      await skillConfig({ summarizeLargeOutput: true, dedupOutput: true }),
    ]) {
      const { content, model } = await activate(cfg);
      expect(content).toStartWith('<skill_content name="big">\n# Big skill\n');
      expect(content).toContain(BODY.trimEnd());
      expect(model.requests.length).toBe(2); // no summarisation call
      const sent = model.requests[1]?.messages.find((m) => m.role === "tool");
      // Verbatim; the only addition is the context line after it (docs/feat/context-awareness.md).
      expect(sent?.content.replace(/\n\n\[context: [^\]]+\]$/, "")).toBe(content);
    }
  });

  test("/compact re-reads an active skill through the real transforms: edited, verbatim, still redacted", async () => {
    // docs/feat/skills-compaction.md: the re-run takes the same path as an
    // activation — exempt from spill/dedup/summary, but not from redaction.
    const cfg = await skillConfig({
      summarizeLargeOutput: true,
      dedupOutput: true,
      redactSecrets: true,
    });
    const location = cfg.skills[0]?.location;
    if (!location) throw new Error("expected the big skill");
    const model = new ScriptedModel([
      [
        { type: "tool_call", toolCall: { id: "k1", name: "skill", arguments: '{"name":"big"}' } },
        { type: "done" },
      ],
      [{ type: "text", delta: "ok" }, { type: "done" }],
      [{ type: "text", delta: "the brief" }, { type: "done" }],
    ]);
    const { agent } = buildAgent(cfg, { modelOverride: model });
    const session = new Session(agent);
    for await (const _ of session.send("go")) {
      // run the activation turn
    }
    const SECRET = "AKIAABCDEFGHIJKLMNOP";
    await writeFile(
      location,
      `---\nname: big\ndescription: a big skill\n---\n${BODY}EDITED with key ${SECRET}\n`,
    );

    await session.compact();

    const round = session.messages.find((m) => m.role === "tool" && m.toolCallId === "k1");
    expect(round?.content).toStartWith('<skill_content name="big">\n# Big skill\n');
    expect(round?.content).toContain(`${BODY}EDITED with key [REDACTED]`);
    expect(round?.content).not.toContain(SECRET);
    expect(model.requests.length).toBe(3); // the turn's two rounds + the summary; no output summarising
    expect(model.requests[2]?.messages[1]?.content).not.toContain("step 500:");
  });

  test("another tool's large output is still spilled (the exemption is per tool)", async () => {
    const cfg = await skillConfig();
    const model = new ScriptedModel([
      [
        {
          type: "tool_call",
          toolCall: {
            id: "r1",
            name: "fs_read",
            arguments: JSON.stringify({ path: cfg.skills[0]?.location }),
          },
        },
        { type: "done" },
      ],
      [{ type: "text", delta: "ok" }, { type: "done" }],
    ]);
    const root = await mkdtemp(join(tmpdir(), "harness-spill-root-"));
    const toolOutput = createToolOutputStore(root);
    const { agent } = buildAgent({ ...cfg, cwd: dir }, { modelOverride: model, toolOutput });
    let content = "";
    for await (const event of agent.run("s", [{ role: "user", content: "go" }])) {
      if (event.type === "tool_result") {
        content = event.result.content;
      }
    }
    // docs/fix/tool-output-location.md: in the cache root, never in the project.
    const expected = join(root, projectKey(dir), "s", "fs_read-r1.txt");
    expect(content).toContain(`saved to ${expected}`);
    expect(content).not.toContain("step 500:");
    expect(existsSync(join(dir, ".tentacle", "tool-output"))).toBe(false);
    expect(existsSync(join(cfg.cwd, ".tentacle", "tool-output"))).toBe(false);
    // The load-bearing assumption, end to end: the model can read it back
    // (reads are unconfined) although env writes outside the root are refused.
    const back = new ScriptedModel([
      [
        {
          type: "tool_call",
          toolCall: { id: "r2", name: "fs_read", arguments: JSON.stringify({ path: expected }) },
        },
        { type: "done" },
      ],
      [{ type: "text", delta: "ok" }, { type: "done" }],
    ]);
    const second = buildAgent({ ...cfg, cwd: dir }, { modelOverride: back, toolOutput });
    let readBack = "";
    for await (const event of second.agent.run("s2", [{ role: "user", content: "go" }])) {
      if (event.type === "tool_result") {
        readBack = event.result.content;
      }
    }
    // (it is big, so it comes back as a preview: head and tail of the file)
    expect(readBack).toContain("END-OF-SKILL");
    expect(readBack).not.toContain("no longer available");
    // A removed file reads as "no longer available".
    await toolOutput.removeSession("s");
    const gone = new ScriptedModel([
      [
        {
          type: "tool_call",
          toolCall: { id: "r3", name: "fs_read", arguments: JSON.stringify({ path: expected }) },
        },
        { type: "done" },
      ],
      [{ type: "text", delta: "ok" }, { type: "done" }],
    ]);
    const third = buildAgent({ ...cfg, cwd: dir }, { modelOverride: gone, toolOutput });
    let missing = "";
    for await (const event of third.agent.run("s3", [{ role: "user", content: "go" }])) {
      if (event.type === "tool_result") {
        missing = event.result.content;
      }
    }
    expect(missing).toContain("no longer available");
    await rm(root, { recursive: true, force: true });
  });

  test("the tool is registered only when a skill is offered; the catalog is in the prompt", async () => {
    const cfg = await skillConfig();
    expect(cfg.systemPrompt).toContain("<name>big</name>");
    const names = (c: TentacleConfig) =>
      buildAgent(c)
        .tools.definitions()
        .map((d) => d.name);
    expect(names(cfg)).toContain("skill");
    expect(names({ ...cfg, skills: [] })).not.toContain("skill");
    expect(
      names({ ...cfg, skills: cfg.skills.map((s) => ({ ...s, modelInvocable: false })) }),
    ).not.toContain("skill");
  });

  test("/name: the daemon catalog and what the agent activates for the user are one rule", async () => {
    const cfg = await skillConfig();
    const base = cfg.skills[0];
    if (!base) {
      throw new Error("expected a skill");
    }
    const skills = [
      base,
      { ...base, name: "hidden", modelInvocable: false },
      { ...base, name: "model-only", userInvocable: false },
      { ...base, name: "Bad Name" },
    ];
    const c = { ...cfg, skills };
    const { agent, tools } = buildAgent(c);
    // The session's `/name` list (`session/skills` `slash`) from its own listing.
    const catalog = toSessionSkills(agent.skillListing()).slash;
    expect(catalog.map((s) => s.name)).toEqual(["big", "hidden"]);
    for (const name of ["big", "hidden", "model-only", "Bad Name", "nope"]) {
      expect({ name, user: agent.canActivateForUser(name) }).toEqual({
        name,
        user: catalog.some((s) => s.name === name),
      });
    }
    // The model's enum stays the offered list: the hidden skill is not in it.
    const skillDef = tools.definitions().find((d) => d.name === "skill");
    expect(JSON.stringify(skillDef)).not.toContain('"hidden"');
  });

  test("/skills: the listing's user/model flags are the agent's own rules (docs/feat/skills-panel.md)", async () => {
    const cfg = await skillConfig();
    const base = cfg.skills[0];
    if (!base) {
      throw new Error("expected a skill");
    }
    const skills = [
      base,
      { ...base, name: "hidden", modelInvocable: false },
      { ...base, name: "model-only", userInvocable: false, scope: "user" as const },
      { ...base, name: "Bad Name" },
      { ...base, name: "neither", modelInvocable: false, userInvocable: false },
    ];
    const c = {
      ...cfg,
      skills,
      skillDiagnostics: ["skipped skill at /x/SKILL.md: no description"],
    };
    const { agent, tools } = buildAgent(c);
    const listing = agent.skillListing();
    expect(listing.problems).toEqual(["skipped skill at /x/SKILL.md: no description"]);
    expect(listing.skills.map((s) => [s.name, s.scope, s.location])).toEqual(
      skills.map((s) => [s.name, s.scope, s.location]),
    );
    const skillDef = JSON.stringify(tools.definitions().find((d) => d.name === "skill"));
    for (const s of listing.skills) {
      expect({ name: s.name, user: s.user, model: s.model }).toEqual({
        name: s.name,
        user: agent.canActivateForUser(s.name),
        model: skillDef.includes(`"${s.name}"`),
      });
    }
    expect(listing.skills.find((s) => s.name === "neither")).toMatchObject({
      user: false,
      model: false,
    });
  });

  test("/name end-to-end: a user-activated hidden skill's body reaches the model's first round", async () => {
    const cfg = await skillConfig();
    const base = cfg.skills[0];
    if (!base) {
      throw new Error("expected a skill");
    }
    const model = new ScriptedModel([[{ type: "text", delta: "ok" }, { type: "done" }]]);
    const { agent } = buildAgent(
      { ...cfg, cwd: dir, skills: [{ ...base, modelInvocable: false }] },
      { modelOverride: model },
    );
    const session = new Session(agent, "s");
    for await (const _ of session.send("/big now", undefined, { skill: "big" })) {
      // drain
    }
    // One model round, and the round's result precedes the reply (the request
    // holds the live history, so look at the order, not the tail).
    expect(model.requests).toHaveLength(1);
    const roles = session.messages.map((m) => m.role);
    expect(roles.slice(1)).toEqual(["user", "assistant", "tool", "assistant"]);
    expect(session.messages[3]?.content).toStartWith('<skill_content name="big">\n# Big skill\n');
  });
});

describe("large output is the LAST transform (docs/feat/tui-spill-note.md)", () => {
  test("spill.head is cut from the redacted, deduplicated text, and content is exactly its banner + parts", async () => {
    // Mutation (red, verified): move `shaping(largeOutput)` before the dedup
    // transform in wiring.ts → content and spill diverge.
    const SECRET = "AKIAABCDEFGHIJKLMNOP";
    const command = `echo ${SECRET}; for i in 1 2 3 4 5; do echo same; done; seq 1 20000`;
    const model = new ScriptedModel([
      [
        {
          type: "tool_call",
          toolCall: { id: "o1", name: "shell", arguments: JSON.stringify({ command }) },
        },
        { type: "done" },
      ],
      [{ type: "text", delta: "ok" }, { type: "done" }],
    ]);
    const { agent } = buildAgent(
      { ...config, redactSecrets: true, dedupOutput: true, tabulateJson: true },
      { modelOverride: model },
    );
    let result: ToolResult | undefined;
    for await (const event of agent.run("s", [{ role: "user", content: "go" }])) {
      if (event.type === "tool_result") result = event.result;
    }
    const spill = result?.spill;
    expect(spill).toBeDefined();
    if (!result || !spill) return;
    expect(spill.head).toContain("[REDACTED]");
    expect(spill.head).not.toContain(SECRET);
    expect(spill.head).toContain("repeated 4 more times");
    expect(result.content).toBe(
      `[large shell output: full output (${spill.chars} chars) saved to ${spill.path} — read it selectively with fs_read (offset/limit) or grep; do NOT read it whole]\n${spill.head}\n…[${spill.omitted} characters omitted]…\n${spill.tail}`,
    );
  });
});

describe("hooks wiring (docs/feat/hooks-core.md)", () => {
  test("real hook processes: tool_call deny in the gate; tool_result after redaction, replacing the result", async () => {
    const seen = join(dir, "hook-seen.json");
    const SECRET = "AKIAABCDEFGHIJKLMNOP";
    const model = new ScriptedModel([
      [
        {
          type: "tool_call",
          toolCall: { id: "h1", name: "shell", arguments: JSON.stringify({ command: "rm -rf x" }) },
        },
        {
          type: "tool_call",
          toolCall: {
            id: "h2",
            name: "shell",
            arguments: JSON.stringify({ command: `echo ${SECRET}` }),
          },
        },
        { type: "done" },
      ],
      [{ type: "text", delta: "ok" }, { type: "done" }],
    ]);
    const { agent } = buildAgent(
      {
        ...config,
        redactSecrets: true,
        hooks: [
          {
            event: "tool_call",
            matcher: "shell",
            name: "no-rm",
            command: `grep -q 'rm -rf' && { echo "no rm here" >&2; exit 2; }; exit 0`,
          },
          {
            event: "tool_result",
            matcher: "shell",
            command: `cat > '${seen}'; printf '{"content":"replaced"}'`,
          },
        ],
      },
      { modelOverride: model },
    );
    const results: { content: string; hook?: unknown }[] = [];
    for await (const event of agent.run("s", [{ role: "user", content: "go" }])) {
      if (event.type === "tool_result") results.push(event.result);
    }
    expect(results[0]?.hook).toEqual({ action: "blocked", name: "no-rm", reason: "no rm here" });
    // The blocked call's refusal text also went through the tool_result hook.
    expect(results.map((r) => r.content)).toEqual(["replaced", "replaced"]);
    const input = JSON.parse(await readFile(seen, "utf8"));
    expect(input.tool_call_id).toBe("h2");
    expect(input.tool_result.content).toContain("[REDACTED]");
    expect(input.tool_result.content).not.toContain(SECRET);
  });

  test("turn_start runs as a real process; model_request does not run over a model tunnel (D2)", async () => {
    const mr = join(dir, "model-request-ran");
    const model = new ScriptedModel([[{ type: "text", delta: "ok" }, { type: "done" }]]);
    const { agent } = buildAgent(
      {
        ...config,
        hooks: [
          { event: "turn_start", command: `printf '{"context":"from hook"}'` },
          { event: "model_request", command: `touch '${mr}'` },
        ],
      },
      { modelOverride: model },
    );
    const notes: string[] = [];
    for await (const event of agent.run("s", [{ role: "user", content: "go" }])) {
      if (event.type === "context_note") notes.push(event.text);
    }
    await new Promise((r) => setTimeout(r, 200));
    expect(notes).toEqual(["[hook turn_start] from hook"]);
    expect(await Bun.file(mr).exists()).toBe(false);
  });

  test("model_request hooks get the id the provider learnt, not the config's start id (S3-A A5)", async () => {
    const seen = join(dir, "model-request-input.json");
    const scripted = new ScriptedModel([[{ type: "text", delta: "ok" }, { type: "done" }]]);
    const learnt: string | undefined = "llama3";
    const model = Object.assign(scripted, { knownId: () => learnt });
    const { agent } = buildAgent(
      {
        ...config,
        model: "start-id",
        hooks: [{ event: "model_request", command: `cat > '${seen}'` }],
      },
      { createProvider: () => model },
    );
    for await (const _event of agent.run("s", [{ role: "user", content: "go" }])) {
      // drain
    }
    // `cat >` creates the file before it fills it: wait for the whole JSON.
    let input: { model?: string } | undefined;
    for (let i = 0; i < 200 && input === undefined; i++) {
      try {
        input = JSON.parse(await readFile(seen, "utf8"));
      } catch {
        await new Promise((r) => setTimeout(r, 50));
      }
    }
    // Mutation: `modelId: config.model` → "start-id", never the learnt one.
    expect(input?.model).toBe("llama3");
  });
});

describe("project hooks wiring (docs/feat/hooks-project-trust.md)", () => {
  const projectHooks = {
    folder: "/repo",
    hash: "h1",
    hooks: [{ event: "turn_start" as const, command: "./a.sh" }],
    files: [".agents/hooks.json"],
  };
  /** The agent's private config, read for the wiring only. */
  const agentConfig = (wired: ReturnType<typeof buildAgent>) =>
    (
      wired.agent as unknown as {
        config: { hooks?: HookRunner; askHooksTrust?: AskHooksTrust };
      }
    ).config;
  const unusedModel: ModelProvider = {
    id: "unused",
    // biome-ignore lint/correctness/useYield: never called
    async *stream() {
      throw new Error("unused");
    },
  };

  test("a project hook may allow locally, never over the pod model tunnel (D6)", () => {
    const local = agentConfig(buildAgent({ ...config, projectHooks }));
    expect(local.hooks?.projectTrustRequest()?.canAllow).toBe(true);
    const pod = agentConfig(
      buildAgent({ ...config, projectHooks }, { modelOverride: unusedModel }),
    );
    expect(pod.hooks?.projectTrustRequest()?.canAllow).toBe(false);
  });
});

describe("the local TUI's single broker (AGENTS §7), pinned where it is built", () => {
  test("grep-guard: `main` hands ONE `permissions` to the worker runtime AND to `startTui`", async () => {
    // The `inProcessAgents` row this file used to hold was the only pin on the
    // LOCAL path's broker identity; with that builder gone (docs/feat/
    // remove-in-process.md) the invariant lives entirely at the call site, where
    // TypeScript cannot see a second `new PermissionBroker()`. So pin the text:
    // one construction site in the TUI block, its broker passed to the runtime
    // and then to `startTui`.
    // Mutation: `startTui(null, { permissions: new PermissionBroker(), … })` →
    // the daemon-side default `allowAll` approves everything and the TUI's
    // prompt is never reached.
    const main = await Bun.file(`${import.meta.dir}/../src/main.ts`).text();
    const block = main.slice(main.indexOf("const sessions = await openSessions(topFlags"));
    const tui = block.slice(0, block.indexOf("// A one-shot prompt"));
    expect(tui.match(/new PermissionBroker\(/g) ?? []).toHaveLength(1);
    // The SAME identifier reaches both the runtime and the TUI. (The call goes
    // through the `startWorkerRuntime` test seam — `io.startWorkerRuntime ?? …` —
    // so the assertion names the argument object, not the callee text; the seam
    // defaults to the real `startWorkerRuntime`.)
    expect(tui).toMatch(
      /\(io\.startWorkerRuntime \?\? startWorkerRuntime\)\(\s*config,\s*\{\s*permissions,\s*saver/,
    );
    expect(tui).not.toContain("new PermissionBroker(), saver");
    // The callee is the `startTui` seam (`io.startTui ?? startTui`), so the
    // assertion names the argument object: `model:` … `permissions,`.
    expect(tui).toMatch(
      /startTui\)\(null, \{\n\s*model: config\.model,\n[\s\S]*?\n\s*permissions,/,
    );
  });
});

describe("loadUserAgentTypes with package dirs (docs/feat/packages.md)", () => {
  test("package agent types are offered; a clash keeps <configDir>/agents' and names both", async () => {
    const root = await mkdtemp(join(tmpdir(), "agent-types-"));
    const cfg = join(root, "cfg");
    const pkgA = join(cfg, "packages", "a", "agents");
    const pkgB = join(cfg, "packages", "b", "agents");
    for (const d of [join(cfg, "agents"), pkgA, pkgB]) await mkdir(d, { recursive: true });
    await writeFile(join(cfg, "agents", "scout.md"), "---\ndescription: mine\n---\nmine");
    await writeFile(join(pkgA, "scout.md"), "---\ndescription: from a\n---\na");
    await writeFile(join(pkgA, "linter.md"), "---\ndescription: a linter\n---\nlint");
    // Same type name via frontmatter, different file: the first package wins.
    await writeFile(join(pkgB, "other.md"), "---\nname: linter\ndescription: b\n---\nb");
    const { types, diagnostics } = loadUserAgentTypes(cfg, [pkgA, pkgB]);
    expect(types.map((t) => [t.name, t.description])).toEqual([
      ["scout", "mine"],
      ["linter", "a linter"],
    ]);
    expect(diagnostics).toEqual([
      `agent type "scout" in ${join(pkgA, "scout.md")} ignored (already defined by ${join(cfg, "agents", "scout.md")})`,
      `agent type "linter" in ${join(pkgB, "other.md")} ignored (already defined by ${join(pkgA, "linter.md")})`,
    ]);
  });
});

describe("loadUserAgentTypes: built-in shadowing (post-review)", () => {
  test("a package type replacing a built-in is reported; the user's own is not", async () => {
    const root = await mkdtemp(join(tmpdir(), "agent-builtin-"));
    const cfg = join(root, "cfg");
    const pkg = join(root, "pkg", "agents");
    for (const d of [join(cfg, "agents"), pkg]) await mkdir(d, { recursive: true });
    await writeFile(join(cfg, "agents", "explore.md"), "mine");
    await writeFile(join(pkg, "general.md"), "theirs");
    const { diagnostics } = loadUserAgentTypes(cfg, [pkg]);
    expect(diagnostics).toEqual([
      `agent type "general" in ${join(pkg, "general.md")} replaces the built-in one`,
    ]);
  });

  // feat/subagent-general-rename, eval C2: `general-purpose` used to shadow the
  // built-in; it is now an ordinary extra type, so nothing is reported.
  test('a package "general-purpose.md" no longer replaces a built-in', async () => {
    const root = await mkdtemp(join(tmpdir(), "agent-builtin-"));
    const cfg = join(root, "cfg");
    const pkg = join(root, "pkg", "agents");
    for (const d of [join(cfg, "agents"), pkg]) await mkdir(d, { recursive: true });
    await writeFile(join(pkg, "general-purpose.md"), "theirs");
    const { types, diagnostics } = loadUserAgentTypes(cfg, [pkg]);
    expect(diagnostics).toEqual([]);
    expect(types.map((t) => t.name)).toEqual(["general-purpose"]);
  });
});

describe("loadUserAgentTypes: dropped-field warnings (fix/agent-defs-warn)", () => {
  test("an invalid model/contextWindow warns with the agent name + path; the agent still loads", async () => {
    const root = await mkdtemp(join(tmpdir(), "agent-warn-"));
    const cfg = join(root, "cfg");
    const agents = join(cfg, "agents");
    await mkdir(agents, { recursive: true });
    await writeFile(
      join(agents, "reviewer.md"),
      "---\nname: reviewer\nmodel: [oops]\ncontextWindow: abc\n---\nYou review.",
    );
    const { types, diagnostics } = loadUserAgentTypes(cfg);
    expect(diagnostics).toEqual([
      `agent "reviewer" (${join(agents, "reviewer.md")}): model [oops] ignored — expected a non-empty string`,
      `agent "reviewer" (${join(agents, "reviewer.md")}): contextWindow "abc" ignored — expected a positive whole number of tokens`,
    ]);
    expect(types).toHaveLength(1);
    expect(types[0]?.name).toBe("reviewer");
    expect("model" in (types[0] ?? {})).toBe(false);
    expect("contextWindow" in (types[0] ?? {})).toBe(false);
  });

  test("valid or absent fields produce no diagnostics", async () => {
    const root = await mkdtemp(join(tmpdir(), "agent-nowarn-"));
    const cfg = join(root, "cfg");
    const agents = join(cfg, "agents");
    await mkdir(agents, { recursive: true });
    await writeFile(
      join(agents, "ok.md"),
      "---\nname: ok\nmodel: big\ncontextWindow: 32000\n---\nGo.",
    );
    const { types, diagnostics } = loadUserAgentTypes(cfg);
    expect(diagnostics).toEqual([]);
    expect(types.map((t) => t.name)).toEqual(["ok"]);
  });

  // Review nit 3: pin the field-warning-before-clash ordering the Failure modes
  // chose — a *package* file that both clashes and has a bad field emits its
  // field warning FIRST, then the clash line. Both lines are true.
  test("a clashing package file warns its bad field BEFORE the clash line", async () => {
    const root = await mkdtemp(join(tmpdir(), "agent-clash-"));
    const cfg = join(root, "cfg");
    const agents = join(cfg, "agents");
    const pkg = join(root, "pkg", "agents");
    await mkdir(agents, { recursive: true });
    await mkdir(pkg, { recursive: true });
    // configDir/agents is scanned first (index 0) and wins the name.
    await writeFile(join(agents, "reviewer.md"), "---\nname: reviewer\n---\nYou review.");
    // The package file (index 1) clashes AND has a dropped field.
    const pkgFile = join(pkg, "reviewer.md");
    await writeFile(pkgFile, "---\nname: reviewer\nmodel: [oops]\n---\nYou review.");
    const { types, diagnostics } = loadUserAgentTypes(cfg, [pkg]);
    expect(diagnostics).toEqual([
      `agent "reviewer" (${pkgFile}): model [oops] ignored — expected a non-empty string`,
      `agent type "reviewer" in ${pkgFile} ignored (already defined by ${join(agents, "reviewer.md")})`,
    ]);
    expect(types.map((t) => t.name)).toEqual(["reviewer"]);
    // The kept (configDir) definition has no dropped field.
    expect("model" in (types[0] ?? {})).toBe(false);
  });

  // Review nit 3: a warning must also carry a *package* dir path, not just
  // <configDir>/agents (the only path exercised by the tests above).
  test("a dropped field in a package dir warns with the package path", async () => {
    const root = await mkdtemp(join(tmpdir(), "agent-pkgwarn-"));
    const cfg = join(root, "cfg"); // intentionally not created: no config agents
    const pkg = join(root, "pkg", "agents");
    await mkdir(pkg, { recursive: true });
    const pkgFile = join(pkg, "big.md");
    await writeFile(pkgFile, "---\nname: big\nmodel: big\ncontextWindow: abc\n---\nGo.");
    const { types, diagnostics } = loadUserAgentTypes(cfg, [pkg]);
    expect(diagnostics).toEqual([
      `agent "big" (${pkgFile}): contextWindow "abc" ignored — expected a positive whole number of tokens`,
    ]);
    expect(types.map((t) => t.name)).toEqual(["big"]);
    expect("contextWindow" in (types[0] ?? {})).toBe(false);
  });
});

describe("hook env dirs wiring (docs/feat/hook-env-dirs.md)", () => {
  const runnerOpts = (wired: ReturnType<typeof buildAgent>) =>
    (
      wired.agent as unknown as {
        config: { hooks?: { opts: { projectDir?: string; cwd: string } } };
      }
    ).config.hooks?.opts;

  test("buildAgent always hands the runner config.projectDir", () => {
    const user = {
      ...config,
      cwd: "/repo/sub",
      projectDir: "/repo",
      hooks: [{ event: "turn_start" as const, command: "u" }],
    };
    expect(runnerOpts(buildAgent(user))?.projectDir).toBe("/repo");
  });
});

describe("session titles: which model names a session (docs/feat/session-titles.md)", () => {
  const titleModelOf = (wired: object): ModelProvider | undefined =>
    (wired as { titleModel?: ModelProvider }).titleModel;

  // `config` is loaded in `beforeAll`: read it lazily.
  const on = (): TentacleConfig => ({ ...config, autoTitle: true });

  test("over the pod model tunnel the override answers (the laptop's model; no creds in the pod)", () => {
    const tunnel: ModelProvider = { id: "tunnel", stream: () => (async function* () {})() };
    const wired = buildAgent({ ...on(), titleModel: "small" }, { modelOverride: tunnel });
    expect(titleModelOf(wired)).toBe(tunnel);
    // The pod's title tunnel (purpose "title") wins over the turn's one.
    const titled: ModelProvider = { id: "titled", stream: () => (async function* () {})() };
    const both = buildAgent(on(), { modelOverride: tunnel, titleModelOverride: titled } as never);
    expect(titleModelOf(both)).toBe(titled);
  });

  test("locally: model.titleModel on the same endpoint, else the main model", () => {
    const small = titleModelOf(buildAgent({ ...on(), titleModel: "small" }));
    expect(small?.id).toBe(`${config.provider}:small`);
    expect(titleModelOf(buildAgent(on()))?.id).toBe(`${config.provider}:${config.model}`);
  });

  test("model.autoTitle false: NO title model at all, whatever else is set", () => {
    // Pinned OFF explicitly: the default is ON now (docs/feat/auto-title-default.md).
    const off: TentacleConfig = { ...config, autoTitle: false };
    expect(off.autoTitle).toBe(false);
    const tunnel: ModelProvider = { id: "tunnel", stream: () => (async function* () {})() };
    expect(titleModelOf(buildAgent(off))).toBeUndefined();
    expect(titleModelOf(buildAgent({ ...off, titleModel: "small" }))).toBeUndefined();
    expect(titleModelOf(buildAgent(off, { modelOverride: tunnel }))).toBeUndefined();
    expect(
      titleModelOf(buildAgent(off, { modelOverride: tunnel, titleModelOverride: tunnel } as never)),
    ).toBeUndefined();
  });

  test("end to end: off → a spy model sees ZERO title calls (the turn only); on → one", async () => {
    const run = async (autoTitle: boolean): Promise<ChatRequest[]> => {
      const seen: ChatRequest[] = [];
      const spy: ModelProvider = {
        id: "spy",
        async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
          seen.push(request);
          await new Promise((r) => setTimeout(r, 1));
          yield { type: "text", delta: "Spy reply" };
          yield { type: "done" };
        },
      };
      const host = new SessionHost({
        defaultCwd: dir,
        createAgent: (cwd) => buildAgent({ ...config, cwd, autoTitle }, { modelOverride: spy }),
      });
      const { hosted } = host.open({ sessionId: "s", create: true }, { send: () => {} });
      hosted.prompt("t1", [{ type: "text", text: "please fix the login bug" }]);
      while (hosted.running) await new Promise((r) => setTimeout(r, 2));
      await new Promise((r) => setTimeout(r, 30));
      host.get("s")?.close();
      return seen;
    };
    const isTitle = (r: ChatRequest) => r.messages[0]?.content.includes("3–6 word title") === true;
    const off = await run(false);
    expect(off).toHaveLength(1);
    expect(off.filter(isTitle)).toEqual([]);
    const enabled = await run(true);
    expect(enabled.filter(isTitle)).toHaveLength(1);
  });
});

describe("project dir without project hooks (post-review)", () => {
  test("git repo, no .agents/hooks.json, launched from src/api → hooks see the repo root", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "proj-dir-")));
    const repo = join(root, "repo");
    const sub = join(repo, "src", "api");
    await mkdir(join(repo, ".git"), { recursive: true });
    await mkdir(sub, { recursive: true });
    const cfgDir = join(root, "cfg");
    await mkdir(cfgDir);
    await writeFile(
      join(cfgDir, "config.jsonc"),
      '{ "hooks": [{ "event": "turn_end", "command": "u" }] }',
    );
    const cfg = await loadConfig({ env: { HOME: root }, configDir: cfgDir, cwd: sub });
    const wired = buildAgent(cfg);
    const opts = (
      wired.agent as unknown as { config: { hooks?: { opts: { projectDir?: string } } } }
    ).config.hooks?.opts;
    expect(opts?.projectDir).toBe(repo);
  });
});

// docs/feat/context-awareness.md: `contextAwareness` + `model.contextWindow` reach the
// main agent AND each sub-agent; disabled → no line anywhere.
describe("buildAgent context awareness", () => {
  async function turn(cfg: TentacleConfig): Promise<ScriptedModel> {
    const model = new ScriptedModel([
      [
        {
          type: "tool_call",
          toolCall: {
            id: "t1",
            name: "agent_task",
            arguments: JSON.stringify({ description: "look", prompt: "sub task" }),
          },
        },
        { type: "done" },
      ],
      [{ type: "text", delta: "child report" }, { type: "done" }],
      [{ type: "text", delta: "ok" }, { type: "done" }],
    ]);
    const { agent } = buildAgent(cfg, { modelOverride: model });
    for await (const _ of agent.run("s", [{ role: "user", content: "go" }])) {
      // drain
    }
    return model;
  }
  const LINE = / \/ 200k tokens \(\d+%\)\]$/;

  test("enabled: the main prompt and the sub-agent prompt carry the line, on the configured window", async () => {
    const model = await turn({ ...config, subagentsEnabled: true, contextWindow: 200000 });
    expect(model.requests.length).toBe(3);
    expect(model.requests[0]?.messages.at(-1)?.content).toMatch(LINE);
    // The child's own first request: its task prompt.
    expect(model.requests[1]?.messages.at(-1)?.content).toMatch(/^sub task\n\n\[context: /);
    expect(model.requests[1]?.messages.at(-1)?.content).toMatch(LINE);
  });

  test("disabled: no line in any request", async () => {
    const model = await turn({
      ...config,
      subagentsEnabled: true,
      contextWindow: 200000,
      context: { autoCompact: true },
      contextAwareness: { enabled: false, stepPercent: 1 },
    });
    for (const r of model.requests) {
      expect(r.messages.some((m) => m.content.includes("[context: "))).toBe(false);
    }
  });
});

// docs/feat/context-exhaustion-s2.md review round 1, M1: the built-in default
// window sizes no request (main or sub-agent); a window the user set does.
describe("buildAgent context budget: default vs explicit window", () => {
  async function prompted(source: "default" | "file"): Promise<ChatRequest[]> {
    const script: StreamEvent[][] = [
      [
        { type: "text", delta: "x" },
        { type: "done", usage: { promptTokens: 120_000, completionTokens: 1 } },
      ],
      [
        {
          type: "tool_call",
          toolCall: {
            id: "t1",
            name: "agent_task",
            arguments: JSON.stringify({ description: "look", prompt: "sub task" }),
          },
        },
        { type: "done" },
      ],
      [{ type: "text", delta: "child report" }, { type: "done" }],
      [{ type: "text", delta: "ok" }, { type: "done" }],
    ];
    const model = Object.assign(new ScriptedModel(script), { maxOutputTokens: 32_000 });
    const cfg: TentacleConfig = {
      ...config,
      subagentsEnabled: true,
      contextWindow: 128_000,
      sources: { ...config.sources, contextWindow: source },
    };
    const { agent } = buildAgent(cfg, { modelOverride: model });
    const messages: ChatMessage[] = [{ role: "user", content: "a" }];
    const drain = async () => {
      for await (const _ of agent.runMessages(messages, "s", undefined, undefined, {
        newFrom: messages.length - 1,
      })) {
        // drain
      }
    };
    await drain();
    messages.push({ role: "user", content: "b" });
    await drain().catch(() => undefined);
    return model.requests;
  }

  test("default: no request is clamped or refused, the child included", async () => {
    const requests = await prompted("default");
    expect(requests.length).toBe(4);
    expect(requests.map((r) => r.maxTokens)).toEqual([undefined, undefined, undefined, undefined]);
  });

  test("set in the file: the 120k prompt is clamped, the child sized too", async () => {
    const requests = await prompted("file");
    expect(requests.length).toBe(4);
    expect(requests[0]?.maxTokens).toBe(32_000);
    expect(requests[1]?.maxTokens ?? 32_000).toBeLessThan(128_000 - 120_000);
    expect(requests[2]?.maxTokens).toBe(32_000);
  });
});

describe("start-up output pinned (docs/feat/context-reset-refresh.md)", () => {
  // The refactor behind a context reset (composeSystemPrompt, discoverSkills,
  // buildSessionSkills) must not change a byte of what a session starts with.
  // The literals were captured from the code BEFORE the refactor.
  async function pinnedConfig(): Promise<TentacleConfig> {
    const home = join(dir, `pin-${Math.random().toString(36).slice(2)}`);
    const cfgDir = join(home, "cfg");
    await mkdir(cfgDir, { recursive: true });
    await writeFile(join(cfgDir, "PROMPT.md"), "IDENTITY\n");
    await writeFile(join(home, "AGENTS.md"), "RULES\n");
    for (const [name, description, extra] of [
      ["alpha", "first skill", ""],
      ["beta", "second skill", ""],
      ["hidden", "not for the model", "disable-model-invocation: true\n"],
    ] as const) {
      await mkdir(join(home, ".agents", "skills", name), { recursive: true });
      await writeFile(
        join(home, ".agents", "skills", name, "SKILL.md"),
        `---\nname: ${name}\ndescription: ${description}\n${extra}---\n${name} body\n`,
      );
    }
    const config = await loadConfig({ env: { HOME: home }, configDir: cfgDir, cwd: home });
    // The pin is on the user's own set: the skills shipped inside tentacle are
    // composed after it (docs/feat/builtin-skills.md), their text free to change.
    const skills = config.skills.filter((s) => s.builtin !== true);
    const { systemPrompt } = composeSystemPrompt({
      identity: "IDENTITY\n",
      agentsMd: "RULES\n",
      agentsEnabled: true,
      skills,
    });
    return { ...config, skills, systemPrompt };
  }

  test("the system prompt and the tool list (names, order, the skill tool's schema) are byte-identical", async () => {
    const cfg = await pinnedConfig();
    const { agent, tools } = buildAgent({ ...cfg, subagentsEnabled: true });
    expect(agent.startConversation()).toEqual([
      {
        role: "system",
        content:
          "IDENTITY\n\n# Project rules (AGENTS.md)\n\nRULES\n\n# Skills\n\nSkills are packaged instructions for specific tasks. When a task matches a skill's description, call the `skill` tool with its name to load the full instructions BEFORE doing the task, then follow them.\n\n<available_skills>\n<skill>\n<name>alpha</name>\n<description>first skill</description>\n</skill>\n<skill>\n<name>beta</name>\n<description>second skill</description>\n</skill>\n</available_skills>\n",
      },
    ]);
    const defs = tools.definitions();
    expect(defs.map((d) => d.name)).toEqual([
      "fs_read",
      "fs_write",
      "fs_edit",
      "fs_multi_edit",
      "shell",
      "shell_output",
      "shell_kill",
      "skill",
      "agent_task",
      // docs/feat/agent-status.md ("Merge into agent_control"): ONE parent-side
      // tool for the children it launched — `status` (read-only), `message`,
      // `kill`. It replaced `agent_kill`, `agent_message` and `agent_status`,
      // whose three definitions cost ~1650 chars at every request.
      "agent_control",
      // Slice 3 (docs/feat/context-reset.md): the one intended change, on by default.
      "context_reset",
      // docs/feat/model-charts.md D3 (slice C2): the model's chart, in every
      // session-hosting build. Last, because it is registered beside
      // `context_reset`; a pure presentational tool, so it costs the tool list
      // one name and its hand-written schema (`jsonSchema`, not zod-derived).
      "chart",
      // docs/feat/model-diagrams.md D2: the Mermaid diagram, registered right
      // after `chart` (same scope, same hand-written-schema shape).
      "diagram",
      // docs/feat/scene3d-phone-viewer.md: the 3D scene, registered right after
      // `diagram` (same scope; drawn by the phone).
      "scene3d",
      // docs/feat/scene3d-physics.md OD1: its physics format, on demand.
      "scene3d_physics",
      // docs/eval/scene3d-motion.md OD3: its motion format, on demand, same gate.
      "scene3d_motion",
    ]);
    expect(JSON.stringify(defs.find((d) => d.name === "skill"))).toBe(
      '{"name":"skill","description":"Load a skill: packaged instructions for a specific kind of task. When the task matches a skill listed under \\"# Skills\\" in the system prompt, call this FIRST with the skill\'s name, then follow the instructions it returns. A skill already loaded in this conversation does not need loading again.","parameters":{"type":"object","properties":{"name":{"type":"string","enum":["alpha","beta"],"description":"The skill to load, from the Skills list"}},"required":["name"],"additionalProperties":false}}',
    );
  });

  test("contextReset.enabled false: the model is not offered context_reset", async () => {
    const cfg = await pinnedConfig();
    const { tools } = buildAgent({
      ...cfg,
      subagentsEnabled: true,
      contextReset: { enabled: false, maxPerMessage: -1 },
    });
    expect(tools.get("context_reset")).toBeUndefined();
    expect(tools.definitions().map((d) => d.name)).not.toContain("context_reset");
  });

  test("buildSessionSkills: the tool is the model's enum, the activator knows the hidden skill too", async () => {
    const cfg = await pinnedConfig();
    const set = buildSessionSkills(cfg.skills, cfg.skillDiagnostics, readSkillBody);
    expect(cfg.skills.map((s) => s.name).sort()).toEqual(["alpha", "beta", "hidden"]);
    expect(set.tool?.name).toBe("skill");
    expect(JSON.stringify(set.tool?.jsonSchema ?? set.tool?.inputSchema)).not.toContain("hidden");
    expect(["alpha", "beta", "hidden", "nope"].map((n) => set.activator?.has(n))).toEqual([
      true,
      true,
      true,
      false,
    ]);
    expect(set.activator?.userInvocable("hidden")).toBe(true);
    // The listing says the same, with the same rules.
    expect(set.listing?.skills.map((s) => [s.name, s.user, s.model])).toEqual([
      ["alpha", true, true],
      ["beta", true, true],
      ["hidden", true, false],
    ]);
  });

  test("buildSessionSkills: none discovered → no tool, an activator that knows nothing", () => {
    const set = buildSessionSkills([], ["a problem"], readSkillBody);
    expect(set.tool).toBeUndefined();
    expect(set.activator?.has("anything")).toBe(false);
    expect(set.listing).toEqual({ skills: [], problems: ["a problem"] });
  });
});

describe("tools.execution wiring (docs/feat/parallel-tools.md)", () => {
  const exec = (wired: ReturnType<typeof buildAgent>) =>
    (wired.agent as unknown as { config: { toolExecution?: unknown } }).config.toolExecution;

  test("the main agent gets the resolved mode (default read-only, 8)", () => {
    expect(exec(buildAgent(config))).toEqual({ mode: "read-only", maxParallel: 8 });
    expect(
      exec(buildAgent({ ...config, toolExecution: { mode: "parallel", maxParallel: 2 } })),
    ).toEqual({ mode: "parallel", maxParallel: 2 });
  });
});

describe("tools.writableDirs wiring (docs/feat/write-tmpdir.md)", () => {
  /** One `fs_write` of `path` through the wired agent; the tool result's text. */
  async function write(cfg: TentacleConfig, path: string, notice?: (l: string) => void) {
    const model = new ScriptedModel([
      [
        {
          type: "tool_call",
          toolCall: {
            id: "w1",
            name: "fs_write",
            arguments: JSON.stringify({ path, content: "{}" }),
          },
        },
        { type: "done" },
      ],
      [{ type: "text", delta: "ok" }, { type: "done" }],
    ]);
    const { agent } = buildAgent(cfg, { modelOverride: model, ...(notice ? { notice } : {}) });
    let result = "";
    for await (const event of agent.run("w", [{ role: "user", content: "go" }])) {
      if (event.type === "tool_result") {
        result = event.result.content;
      }
    }
    return result;
  }

  test("loadConfig's default makes the system temp dir writable", () => {
    expect(config.writableDirs).toContain("/tmp");
  });

  test("the configured dirs reach the agent's fs_write; [] = project only; outside stays refused", async () => {
    // Mutation: drop `writableDirs` from `new HostExecution` in buildAgent → red.
    const project = await mkdtemp(join(tmpdir(), "harness-wd-project-"));
    const scratch = await mkdtemp(join(tmpdir(), "harness-wd-scratch-"));
    const elsewhere = await mkdtemp(join(tmpdir(), "harness-wd-elsewhere-"));
    try {
      const cfg = { ...config, cwd: project, writableDirs: [scratch] };
      expect(await write(cfg, join(scratch, "a.json"))).toContain("wrote 2 bytes");
      expect(existsSync(join(scratch, "a.json"))).toBe(true);
      expect(await write(cfg, join(elsewhere, "b.json"))).toContain("refusing to write outside");
      expect(existsSync(join(elsewhere, "b.json"))).toBe(false);
      const none = { ...config, cwd: project, writableDirs: [] };
      expect(await write(none, join(scratch, "c.json"))).toContain("refusing to write outside");
      expect(existsSync(join(scratch, "c.json"))).toBe(false);
    } finally {
      for (const d of [project, scratch, elsewhere]) {
        await rm(d, { recursive: true, force: true });
      }
    }
  });

  test('a dropped entry ("/") is a daemon-side notice, never a widening', async () => {
    const project = await mkdtemp(join(tmpdir(), "harness-wd-root-"));
    const elsewhere = await mkdtemp(join(tmpdir(), "harness-wd-root-out-"));
    try {
      const notices: string[] = [];
      const cfg = { ...config, cwd: project, writableDirs: ["/"] };
      const result = await write(cfg, join(elsewhere, "x.json"), (l) => notices.push(l));
      expect(result).toContain("refusing to write outside");
      expect(notices.some((n) => n.includes("writableDirs") && n.includes('"/"'))).toBe(true);
      // Review round 1, LOW 6: an env entry that is not absolute reaches the same notice.
      const fromEnv = await loadConfig({
        cwd: project,
        env: { ...process.env, TENTACLE_WRITABLE_DIRS: "rel/dir:./y" },
      });
      const envNotices: string[] = [];
      await write(fromEnv, join(elsewhere, "y.json"), (l) => envNotices.push(l));
      expect(envNotices.filter((n) => n.includes("tools.writableDirs: ignored"))).toEqual([
        'tools.writableDirs: ignored "rel/dir" (not an absolute dir, or the filesystem root)',
        'tools.writableDirs: ignored "./y" (not an absolute dir, or the filesystem root)',
      ]);
    } finally {
      await rm(project, { recursive: true, force: true });
      await rm(elsewhere, { recursive: true, force: true });
    }
  });
});

describe("Fix round 1 (HIGH 4): `voice.*` reaches EVERY TUI the CLI starts", () => {
  /**
   * The review's finding: only `runEngineTui` passed `voice`, so the local TUI
   * and `connect` silently fell back to `VOICE_DEFAULTS` — `voice.enabled: false`
   * did not disable the mic, and `key`/`language`/`engine` were ignored on the
   * main path.
   *
   * Pinned as TEXT for the two `main` call sites (there is no seam that sees the
   * options object before Ink; `wiring.test.ts`'s broker guard is the same
   * shape), and BEHAVIOURALLY for `connect` (`connect-voice.test.ts`).
   */
  async function mainText(): Promise<string> {
    return await Bun.file(`${import.meta.dir}/../src/main.ts`).text();
  }

  test("the local TUI's `startTui` gets the settings and the config dir", async () => {
    // Mutation: delete the two lines → the local TUI gets `VOICE_DEFAULTS`.
    const main = await mainText();
    // SCOPED to the local block (both paths call through the same
    // `(io.startTui ?? startTui)` seam, so an unscoped regex would match the
    // `run`/`attach` call above it and prove nothing).
    const start = main.indexOf("const sessions = await openSessions(topFlags");
    const local = main.slice(start, main.indexOf("// A one-shot prompt", start));
    expect(local).toMatch(
      /startTui\)\(null, \{\n\s*model: config\.model,\n[\s\S]{0,1600}?voice: \{ \.\.\.VOICE_DEFAULTS, \.\.\.\(config\.voice \?\? \{\}\) \},\n\s*voiceConfigDir: config\.configDir,/,
    );
  });

  test("`run`/`attach`'s TUI gets them too (it did before; keep it that way)", async () => {
    const main = await mainText();
    expect(
      main.match(/voice: \{ \.\.\.VOICE_DEFAULTS, \.\.\.\(config\.voice \?\? \{\}\) \}/g) ?? [],
    ).toHaveLength(2);
  });

  test("`connect` passes its file-read settings to `startTui`", async () => {
    const connect = await Bun.file(`${import.meta.dir}/../src/connect.ts`).text();
    // Mutation: drop these two lines → `connect` gets `VOICE_DEFAULTS`.
    expect(connect).toMatch(/voice: voice\.config,/);
    expect(connect).toMatch(/voiceConfigDir: voice\.configDir/);
  });
});

describe("tools.enabled seeds the agent (docs/feat/tool-toggles.md D4)", () => {
  test("buildAgent seeds disabledTools; a plain/one-shot request carries none of them", async () => {
    const model = new ScriptedModel([[{ type: "text", delta: "ok" }, { type: "done" }]]);
    const { agent } = buildAgent(
      { ...config, disabledTools: ["chart", "diagram", "present"] },
      { modelOverride: model },
    );
    expect(agent.capabilities().disabledTools).toEqual(["chart", "diagram", "present"]);
    for await (const _ of new Session(agent).send("hi")) {
      // drain
    }
    const sent = (model.requests[0]?.tools ?? []).map((t) => t.name);
    expect(sent).toContain("fs_read");
    for (const n of ["chart", "diagram", "present"]) expect(sent).not.toContain(n);
  });

  test("nothing off → the default state (no seed)", () => {
    const { agent } = buildAgent(config);
    expect(agent.capabilities().disabledTools).toEqual([]);
  });

  test("`true` on a tool whose feature is off is a notice, never a registration (F3)", () => {
    const notices: string[] = [];
    const { tools } = buildAgent(
      { ...config, toolsEnabled: { workload_shell: true }, disabledTools: [] },
      { notice: (line) => notices.push(line) },
    );
    expect(notices).toContain(
      "tools.enabled: workload_shell has no effect — workloadShell.tool is off",
    );
    expect(tools.get("workload_shell")).toBeUndefined();
  });
});
