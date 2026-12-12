/**
 * CORE USER JOURNEY (AGENTS §8) of docs/eval/visual-api.md V3: the model calls
 * an MCP tool whose server answers with an image → the real daemon
 * (`SessionHost` + `Connection`, built with NO persister: the pod daemon's
 * shape) presents it through the session's own artifact store → the TUI (a real
 * `RemoteClient`, its real `initialize`) and the phone (an attachment on the
 * same session, its updates through the client's own `updateToEvent`) both
 * show the image as the MCP ROW's card, and the model is told it was shown.
 *
 * Review round 1 finding 1 was exactly this path failing: the image was
 * presented, the model read "shown to the user", and no row carried a card.
 * Cross-cutting rules crossed: forward-compat (the card is the free
 * `tool_call_update.artifact` field), pod trust (the bytes go through the same
 * sink as `present`; no new pod → laptop request), persistence (no persister:
 * the daemon's in-memory store only).
 */
import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { Agent, type AgentEvent } from "@tentacle/agent";
import {
  type ExecutionEnvironment,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
  encodePng,
} from "@tentacle/core";
import { type Attachment, Connection, SessionHost } from "@tentacle/daemon";
import type { KnownSessionUpdateParams } from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { createChannelPair } from "@tentacle/transport";
import {
  apply as phoneApply,
  initialState as phoneInitial,
} from "../../../apps/mobile/src/transcript.ts";
import type { McpClient } from "../../mcp/src/client.ts";
import { mcpToolToTool } from "../../mcp/src/tool-adapter.ts";
import { itemLines } from "../../tui/src/render-lines.ts";
import { applyEvent, initialState as tuiInitial } from "../../tui/src/state.ts";
import type { ToolItem } from "../../tui/src/state.ts";
import { updateToEvent } from "../src/mapping.ts";
import { RemoteClient } from "../src/remote-client.ts";
import { until } from "./support/fakes.ts";

const PNG = encodePng(2, 1, new Uint8Array(6), "rgb", (b) => new Uint8Array(deflateSync(b)));

class Scripted implements ModelProvider {
  readonly id = "scripted";
  private turn = 0;
  async *stream(): AsyncIterable<StreamEvent> {
    const rounds: StreamEvent[][] = [
      [
        {
          type: "tool_call",
          toolCall: { id: "m1", name: "mcp__shots__snap", arguments: "{}" },
        },
        { type: "done" },
      ],
      [{ type: "text", delta: "Fatto." }, { type: "done" }],
    ];
    for (const event of rounds[this.turn++] ?? [{ type: "done" } as StreamEvent]) yield event;
  }
}

const env = {
  id: "e",
  exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: async () => "",
  writeFile: async () => {},
} as unknown as ExecutionEnvironment;

/** The fake MCP server: one text block and one PNG (claimed as jpeg). */
const mcp = {
  callTool: async () => ({
    content: [
      { type: "text", text: "screenshot taken" },
      { type: "image", data: Buffer.from(PNG).toString("base64"), mimeType: "image/jpeg" },
    ],
  }),
} as unknown as McpClient;

function podHost(): SessionHost {
  return new SessionHost({
    defaultCwd: "/pod/work",
    createAgent: (_cwd, ctx) => ({
      agent: new Agent({
        model: new Scripted(),
        tools: new ToolRegistry().register(mcpToolToTool("shots", mcp, { name: "snap" })),
        env,
        ...(ctx.artifacts ? { artifacts: ctx.artifacts } : {}),
      }),
      permissions: ctx.reuse?.permissions ?? new PermissionBroker(),
    }),
  });
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping ANSI SGR codes
const strip = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, "");

describe("journey: an MCP server's image reaches the TUI and the phone as the row's card", () => {
  test("the row carries the card on both clients; the model was told it was shown", async () => {
    const host = podHost();
    const [d, c] = createChannelPair();
    const connection = new Connection(d, host);
    const tui = new RemoteClient(c, new PermissionBroker());
    await tui.initialize();
    const sessionId = await tui.openSession("/pod/work", undefined, "S");

    // The phone: a second attachment on the same daemon session.
    const frames: KnownSessionUpdateParams[] = [];
    const phone: Attachment = { send: (u) => frames.push(u) };
    host.open({ sessionId: "S" }, phone);

    const events: AgentEvent[] = [];
    const session = tui.newSession(undefined, sessionId);
    // The TUI folds every event its session yields; non-agent kinds are no-ops for `applyEvent`.
    for await (const event of session.send("fammi uno screenshot")) {
      events.push(event as AgentEvent);
    }

    // TUI: its own reducer and renderer, fed by the RemoteClient's events.
    let tuiState = tuiInitial;
    for (const event of events) tuiState = applyEvent(tuiState, event, 1);
    const row = tuiState.items.find(
      (i): i is ToolItem => i.kind === "tool" && i.name === "mcp__shots__snap",
    );
    expect(row?.resultText).toBe(
      "screenshot taken\n[image shown to the user: mcp__shots__snap image]",
    );
    const card = row?.detail?.kind === "artifact" ? row.detail.artifact : undefined;
    expect(card?.kind).toBe("image");
    expect(card?.mimeType).toBe("image/png"); // sniffed, never the server's claim
    expect(card?.callId).toBe("m1");
    if (row !== undefined) {
      const text = itemLines(row, { expandAll: false, width: 100 }).map(strip).join("\n");
      expect(text).toContain("PNG");
    }

    // Phone: the daemon's updates through the client's mapping into its transcript.
    await until(() =>
      frames.some((f) => f.update.type === "tool_call_update" && f.update.toolCallId === "m1"),
    );
    const names = new Map<string, string>();
    let phoneState = phoneInitial;
    for (const frame of frames) {
      const event = updateToEvent(frame.update, names);
      if (event !== null) phoneState = phoneApply(phoneState, event as never, 1);
    }
    const phoneRow = phoneState.rows.find((r) => r.kind === "tool" && r.id === "m1");
    expect(card).toBeDefined();
    expect(phoneRow?.kind === "tool" ? phoneRow.artifact?.artifactId : "no row").toBe(
      card?.artifactId ?? "no card",
    );

    // The daemon's store holds it (the gallery's source), and only it.
    const listed = await tui.listArtifacts(sessionId);
    expect(listed.artifacts.map((a) => a.artifactId)).toEqual(
      card !== undefined ? [card.artifactId] : [],
    );

    connection.close();
    tui.close();
  });
});
