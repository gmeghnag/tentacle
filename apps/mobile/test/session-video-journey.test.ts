/**
 * CORE USER JOURNEY (AGENTS §8) of docs/eval/session-video.md: the model
 * `present`s the MP4 a render produced → the real daemon (`SessionHost` +
 * `Connection`) sniffs it into a `video` artifact → the phone (a `RemoteClient`
 * with the app's `clientInfo`, its real `initialize`) lists
 * it with its duration and size, reads the bytes (sha-verified by the client),
 * and its tap leads to the right place with a real `.mp4` behind it.
 *
 * Crosses: forward-compat narrowing (an older build files `video` as `other`
 * → Share), persistence of the meta (a resumed store's seed keeps
 * `durationMs`), pod trust (the same sink and sha check as any artifact).
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { Agent } from "@tentacle/agent";
import { RemoteClient } from "@tentacle/client";
import {
  type ExecutionEnvironment,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
  artifactCard,
} from "@tentacle/core";
import { Connection, SessionHost } from "@tentacle/daemon";
import { ToolRegistry, presentTool } from "@tentacle/tools";
import { createChannelPair } from "@tentacle/transport";
import { MP4 } from "../../../packages/core/test/support/mp4-fixture.ts";
import { ArtifactBudget, ArtifactStore } from "../../../packages/daemon/src/artifact-store.ts";
import { artifactFileExt } from "../src/artifact-cache-store.ts";
import { openTarget, viewerBody, viewerText } from "../src/artifact-open.ts";
import { previewCardView, previewSource, wantsPreview } from "../src/artifact-preview.ts";
import { fileViewerProps, navigationPredicate } from "../src/artifact-viewer.ts";

const CWD = "/tmp/session-video-journey";

class Scripted implements ModelProvider {
  readonly id = "scripted";
  private turn = 0;
  async *stream(): AsyncIterable<StreamEvent> {
    const rounds: StreamEvent[][] = [
      [
        {
          type: "tool_call",
          toolCall: {
            id: "p1",
            name: "present",
            arguments: JSON.stringify({ title: "V8 animation", path: "render/v8.mp4" }),
          },
        },
        { type: "done" },
      ],
      [{ type: "text", delta: "Ecco il video." }, { type: "done" }],
    ];
    for (const event of rounds[this.turn++] ?? [{ type: "done" } as StreamEvent]) yield event;
  }
}

const env = {
  id: "e",
  exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: async () => "",
  writeFile: async () => {},
  readConfinedBytes: async () => ({ bytes: MP4 }),
} as unknown as ExecutionEnvironment;

function host(): SessionHost {
  return new SessionHost({
    defaultCwd: CWD,
    createAgent: (_cwd, ctx) => ({
      agent: new Agent({
        model: new Scripted(),
        tools: new ToolRegistry().register(presentTool),
        env,
        ...(ctx.artifacts ? { artifacts: ctx.artifacts } : {}),
      }),
      permissions: ctx.reuse?.permissions ?? new PermissionBroker(),
    }),
  });
}

describe("journey: a presented MP4 reaches the phone as a video it can play/share", () => {
  test("listed as video with duration + size, read sha-verified, tapped to a real .mp4", async () => {
    const [d, c] = createChannelPair();
    const connection = new Connection(d, host());
    // The app's handshake (`connection.ts`: `clientInfo` + a binary sha256);
    // its `APP_CLIENT_OPTIONS` module pulls native deps a gate-less checkout lacks.
    const phone = new RemoteClient(c, new PermissionBroker(), undefined, {
      sha256Bytes: (b) => createHash("sha256").update(b).digest("hex"),
      clientInfo: { name: "tentacle-app", version: "0" },
    });
    await phone.initialize();
    const sessionId = await phone.openSession(CWD, undefined, "S");
    const session = phone.newSession(undefined, sessionId);
    for await (const _event of session.send("fammi vedere il render")) {
      // drain the turn
    }

    const listed = await phone.listArtifacts(sessionId);
    const meta = listed.artifacts[0];
    expect(listed.artifacts.length).toBe(1);
    expect(meta).toMatchObject({
      kind: "video",
      mimeType: "video/mp4",
      width: 800,
      height: 600,
      durationMs: 2000,
      size: MP4.length,
      callId: "p1",
    });
    if (meta === undefined) return;

    // The bytes the phone plays are its own verified copy.
    const bytes = await phone.readArtifact(sessionId, meta);
    expect(Array.from(bytes)).toEqual(Array.from(MP4));

    // The transcript row (SV2): a still poster from the meta alone — a QuickLook
    // frame in a band shaped 800×600, never a player.
    expect(previewSource(meta)).toBe("page");
    expect(wantsPreview(meta)).toBe(true);
    expect(previewCardView(meta, { kind: "loading" }, 358).band?.height).toBe(240);

    // The tap: the card opens the isolated FILE viewer on the verified `.mp4`
    // copy (decision 2 as amended: the tap is the gesture), and Share is a `.mp4`.
    const card = artifactCard(meta);
    expect(card.line2).toBe(`Video · 0:02 · 800×600 · ${MP4.length} B`);
    const target = openTarget(card);
    expect(target).toEqual({ kind: "viewer", viewer: "media" });
    const viewer = target.kind === "viewer" ? target.viewer : "none";
    expect(viewerText(viewer, bytes)).toBeNull();
    expect(
      viewerBody({ kind: "ready", fileUri: "file:///c/x.mp4", text: null }, viewer, target),
    ).toBe("media");
    expect(artifactFileExt(meta)).toBe("mp4");
    const props = fileViewerProps("file:///c/x.mp4");
    expect(props.javaScriptEnabled).toBe(false);
    expect(navigationPredicate(props)("file:///c/other.mp4")).toBe(false);

    // Forward compat: a build whose kind list predates `video` files it as
    // `other` — the card action is `save`, the tap is Share.
    const older = artifactCard({ ...meta, kind: "hologram" });
    expect(older.kind).toBe("other");
    expect(openTarget(older)).toEqual({ kind: "share" });

    // Persistence: a resumed store seeded with the laptop's copy keeps the meta whole.
    const seeded = new ArtifactStore(new ArtifactBudget(), {
      seed: { metas: [meta], read: async () => null },
    });
    expect(seeded.list()[0]?.durationMs).toBe(2000);

    connection.close();
    phone.close();
  });
});
