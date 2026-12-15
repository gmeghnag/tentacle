/**
 * docs/feat/web-attachments.md Test 8 — the page's attachments over a REAL
 * `Connection` with a `web` principal on a store-policy (`serve`-shaped) host:
 * a PNG and a PDF upload at pick, the send carries one image ref and one
 * document block, the own bubble names both; a removed chip is not sent; a
 * Read-only grant never opens a blob; a `not_uploaded` refusal turns the chips
 * into refused ones and gives the words back. Zero forbidden frames throughout.
 */
import { describe, expect, test } from "bun:test";
import { DomainErrorCode } from "@tentacle/protocol";
import { until } from "../../../packages/client/test/support/fakes.ts";
import { type ImageEffects, bubbleLines } from "../src/attach-flow.ts";
import { S } from "../src/strings.ts";
import { type WebSession, startWebSession } from "../src/web-session.ts";
import { call, done, newSpy, phoneOn, serveHost, text, webDialer } from "./support/daemon.ts";

const FORBIDDEN = ["session/resolve_permission", "session/answer_question", "session/reclaim"];

/** Never decodes: a PNG goes as it came (no resize without a measured size). */
const fx: ImageEffects = {
  measure: async () => null,
  convertToJpeg: async () => {
    throw new Error("unused");
  },
  resize: async () => {
    throw new Error("unused");
  },
  downscale: async () => {
    throw new Error("unused");
  },
};

function png(seed: number, size = 64): Uint8Array {
  const out = new Uint8Array(size);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  for (let i = 8; i < size; i++) out[i] = (i * 31 + seed) & 0xff;
  return out;
}
const PDF = new TextEncoder().encode("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n");
const file = (bytes: Uint8Array, name: string) =>
  new File([bytes as Uint8Array<ArrayBuffer>], name);

/** `pageScope: null` = the page was never told its scope (the daemon grant stays Chat). */
async function start(scope: "chat" | "read" = "chat", pageScope: "chat" | "read" | null = scope) {
  const { host, extracted } = serveHost([[text("seen"), done]], { store: true });
  phoneOn(host);
  const spy = newSpy();
  const web = await startWebSession({
    channelFactory: webDialer(() => host, spy, scope),
    sessionId: "S",
    version: "0",
    ...(pageScope === null ? {} : { scope: pageScope }),
    imageEffects: fx,
    onEnded: () => {},
  });
  if (web === null) throw new Error("the page did not attach");
  return { host, spy, web, extracted };
}

const allReady = (web: WebSession): boolean =>
  web.view().chips.length > 0 && web.view().chips.every((c) => c.state === "ready");

interface PromptFrame {
  readonly content: readonly { readonly type: string }[];
}

describe("attachments from the page", () => {
  test("a PNG and a PDF: uploaded at pick, sent as one ref + one document, named in the bubble", async () => {
    const { spy, web, extracted } = await start();
    expect(web.view().attach).toEqual({ kind: "on" });
    await web.attach([file(png(1), "shot.png"), file(PDF, "report.pdf")]);
    await until(() => allReady(web));
    expect(spy.sent.filter((m) => m === "blob/open").length).toBe(2);

    web.send("look");
    expect(web.view().chips).toEqual([]); // taken and cleared in the same call
    await until(() => web.view().transcript.turn === null && spy.prompts.length === 1);
    const kinds = (spy.prompts[0] as PromptFrame).content.map((b) => b.type);
    expect(kinds.filter((k) => k === "attachment").length).toBe(1);
    expect(kinds.filter((k) => k === "document").length).toBe(1);
    expect(extracted.length).toBe(1);

    const own = web.view().transcript.rows.find((r) => r.kind === "user");
    expect(own?.kind === "user" ? bubbleLines(own) : []).toEqual([
      "[image: shot.png]",
      "[pdf: report.pdf]",
    ]);
    expect(spy.sent.filter((m) => FORBIDDEN.includes(m))).toEqual([]);
    expect(spy.errors.filter((c) => c === DomainErrorCode.Unauthorized)).toEqual([]);
    web.close();
  });

  test("a photo-only message is sent and is not an empty bubble", async () => {
    const { spy, web } = await start();
    await web.attach([file(png(2), "only.png")]);
    await until(() => allReady(web));
    web.send("");
    await until(() => spy.prompts.length === 1 && web.view().transcript.turn === null);
    const own = web.view().transcript.rows.find((r) => r.kind === "user");
    expect(own?.kind === "user" ? bubbleLines(own) : []).toEqual(["[image: only.png]"]);
    web.close();
  });

  test("T7 (attachments-mid-turn): queue() with a ready chip sends the ref in the enqueue", async () => {
    const { host } = serveHost(
      [
        [call("c1"), done],
        [text("end"), done],
      ],
      { store: true },
    );
    const phone = phoneOn(host);
    const spy = newSpy();
    const web = await startWebSession({
      channelFactory: webDialer(() => host, spy),
      sessionId: "S",
      version: "0",
      scope: "chat",
      imageEffects: fx,
      onEnded: () => {},
    });
    if (web === null) throw new Error("the page did not attach");
    web.send("go");
    await until(() => phone.asks().length === 1); // the turn runs, parked on an ask
    await web.attach([file(png(7), "mid.png")]);
    await until(() => allReady(web));
    web.queue("what is this?");
    expect(web.view().chips).toEqual([]); // taken in the same call
    await until(() => spy.enqueues.length === 1);
    const frame = spy.enqueues[0] as {
      text: string;
      attachments?: { type: string; ref: { name?: string } }[];
    };
    expect(frame.text).toBe("what is this?");
    expect(frame.attachments?.map((b) => [b.type, b.ref.name])).toEqual([
      ["attachment", "mid.png"],
    ]);
    phone.hosted.resolvePermission(phone.asks()[0]?.requestId ?? "", "allow_once");
    await until(() => web.view().transcript.turn === null);
    web.close();
  });

  test("a chip removed before the send is not sent", async () => {
    const { spy, web } = await start();
    await web.attach([file(png(3), "keep.png"), file(png(4), "drop.png")]);
    await until(() => allReady(web) && web.view().chips.length === 2);
    const drop = web.view().chips.find((c) => c.state !== "refused" && c.name === "drop.png");
    web.removeChip(drop?.key ?? "");
    web.send("one");
    await until(() => spy.prompts.length === 1);
    const blocks = (spy.prompts[0] as PromptFrame).content.filter((b) => b.type === "attachment");
    expect(blocks.length).toBe(1);
    expect(JSON.stringify(blocks)).toContain("keep.png");
    web.close();
  });

  test("a chip removed mid-upload aborts it and is gone for good (no refused chip comes back)", async () => {
    const { host } = serveHost([[text("seen"), done]], { store: true });
    phoneOn(host);
    const spy = newSpy();
    const dial = webDialer(() => host, spy);
    // The page's byte frames are HELD: the upload is in flight until released.
    const held: (() => void)[] = [];
    const web = await startWebSession({
      channelFactory: async () => {
        const channel = await dial();
        const sendBytes = channel.sendBytes.bind(channel);
        channel.sendBytes = (bytes) => {
          const copy = bytes.slice();
          held.push(() => sendBytes(copy));
        };
        return channel;
      },
      sessionId: "S",
      version: "0",
      scope: "chat",
      imageEffects: fx,
      onEnded: () => {},
    });
    if (web === null) throw new Error("the page did not attach");
    await web.attach([file(png(5, 1024), "big.png")]);
    await until(() => held.length > 0);
    const chip = web.view().chips[0];
    expect(chip?.state).toBe("uploading");
    web.removeChip(chip?.key ?? "");
    expect(web.view().chips).toEqual([]);
    for (const release of held.splice(0)) release();
    await until(() => spy.sent.includes("blob/close"));
    expect(web.view().chips).toEqual([]);
    web.close();
  });

  test("Read-only grant: the paperclip is off with the reason, and no blob/open leaves the page", async () => {
    const { spy, web } = await start("read");
    expect(web.view().attach).toEqual({ kind: "off", reason: S.attachReadOnly });
    await web.attach([file(png(6), "a.png")]);
    expect(web.view().chips).toEqual([]);
    expect(spy.sent).not.toContain("blob/open");
    web.close();
  });

  test("no scope handed to the page fails closed: off as Read-only, no blob/open", async () => {
    const { spy, web } = await start("chat", null);
    expect(web.view().attach).toEqual({ kind: "off", reason: S.attachReadOnly });
    await web.attach([file(png(8), "b.png")]);
    expect(web.view().chips).toEqual([]);
    expect(spy.sent).not.toContain("blob/open");
    web.close();
  });

  test("not_uploaded at send: the words come back and the chips turn refused", async () => {
    const { host, spy, web } = await start();
    await web.attach([file(png(7), "gone.png")]);
    await until(() => allReady(web));
    const chip = web.view().chips[0];
    const id = chip?.state === "ready" && chip.kind === "image" ? chip.ref.id : "";
    // The daemon lost the blob (an eviction): its prompt refuses the ref.
    const store = host.get("S")?.uploads as unknown as { drop(id: string): void };
    store.drop(id);
    web.send("words");
    await until(() => web.view().giveBack.text === "words");
    await until(() => web.view().chips.length === 1);
    expect(web.view().chips[0]?.state).toBe("refused");
    expect(spy.errors).toContain(DomainErrorCode.AttachmentRefused);
    web.close();
  });
});
