/**
 * Queue priority across the pod tunnel (model-providers S3-B). The LAPTOP picks
 * a request's priority: a pod's `priority` is dropped (by the schema AND by
 * `laptopRequest`), `low` is set only for the title path, and a dead pod link
 * aborts both tunnel paths so its request leaves the local line.
 */
import { describe, expect, test } from "bun:test";
import type { ChatRequest, ModelProvider, StreamEvent } from "@tentacle/core";
import { PermissionBroker } from "@tentacle/core";
import { Connection, SessionHost } from "@tentacle/daemon";
import type { WireChatRequest } from "@tentacle/protocol";
import { createChannelPair } from "@tentacle/transport";
import { RemoteClient } from "../src/remote-client.ts";
import { until } from "./support/fakes.ts";

class Recording implements ModelProvider {
  readonly id = "recording";
  readonly requests: ChatRequest[] = [];
  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    this.requests.push(request);
    yield { type: "text", delta: "ok" };
    yield { type: "done" };
  }
}

/** Never answers; remembers its signal. */
class Hang implements ModelProvider {
  readonly id = "hang";
  signal: AbortSignal | undefined;
  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    this.signal = request.signal;
    await new Promise<void>((_, reject) => {
      request.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    });
    yield { type: "done" };
  }
}

function podHost(): SessionHost {
  return new SessionHost({
    defaultCwd: "/pod/work",
    images: { source: "client" },
    createAgent: () => {
      throw new Error("not used");
    },
  });
}

function link(main: ModelProvider, title?: ModelProvider) {
  const [d, c] = createChannelPair();
  const laptop = new RemoteClient(c, new PermissionBroker(), main, {
    ...(title ? { titleModelProvider: title } : {}),
  });
  return { laptop, connection: new Connection(d, podHost()), podEnd: d };
}

// A pod that tries to choose its own priority (the field is not in the schema).
const PRIORITISED = {
  messages: [{ role: "user", content: "hi" }],
  priority: "low",
} as unknown as WireChatRequest;
const PLAIN = { messages: [{ role: "user", content: "hi" }] } as unknown as WireChatRequest;

describe("a pod cannot choose its queue priority", () => {
  for (const chunked of [false, true]) {
    const path = chunked ? "chunked" : "batch";

    test(`${path}: a pod's priority on a normal call is dropped`, async () => {
      const main = new Recording();
      const { laptop, connection } = link(main);
      await laptop.initialize();
      if (chunked) {
        await connection.requestModelStreamChunked(PRIORITISED, { onProgress: () => {} });
      } else {
        await connection.requestModelStream(PRIORITISED);
      }
      expect(main.requests).toHaveLength(1);
      expect(main.requests[0]?.priority).toBeUndefined();
      connection.close();
      laptop.close();
    });

    test(`${path}: a title call is low on the laptop's own say, with or without the field`, async () => {
      const main = new Recording();
      const title = new Recording();
      const { laptop, connection } = link(main, title);
      await laptop.initialize();
      for (const request of [PLAIN, PRIORITISED]) {
        if (chunked) {
          await connection.requestModelStreamChunked(request, { onProgress: () => {} }, "title");
        } else {
          await connection.requestModelStream(request, "title");
        }
      }
      expect(title.requests.map((r) => r.priority)).toEqual(["low", "low"]);
      expect(main.requests).toHaveLength(0);
      connection.close();
      laptop.close();
    });
  }

  test("laptopRequest directly: drops a priority, sets low only for the title purpose", () => {
    const { laptop } = link(new Recording());
    const call = (
      laptop as unknown as {
        laptopRequest(r: ChatRequest, purpose?: "title"): ChatRequest;
      }
    ).laptopRequest.bind(laptop);
    const asked = { messages: [], priority: "low" } as ChatRequest;
    expect(call(asked).priority).toBeUndefined();
    expect(call({ messages: [] }, "title").priority).toBe("low");
    expect(call(asked, "title").priority).toBe("low");
    laptop.close();
  });
});

describe("a dead pod link leaves the local line", () => {
  test("batch: the request's signal aborts when the link closes", async () => {
    const hang = new Hang();
    const { laptop, connection, podEnd } = link(hang);
    await laptop.initialize();
    const pending = connection.requestModelStream(PLAIN).catch(() => undefined);
    await until(() => hang.signal !== undefined);
    expect(hang.signal?.aborted).toBe(false);
    podEnd.close();
    await until(() => hang.signal?.aborted === true);
    await pending;
    laptop.close();
  });

  test("chunked: the same", async () => {
    const hang = new Hang();
    const { laptop, connection, podEnd } = link(hang);
    await laptop.initialize();
    const pending = connection
      .requestModelStreamChunked(PLAIN, { onProgress: () => {} })
      .catch(() => undefined);
    await until(() => hang.signal !== undefined);
    podEnd.close();
    await until(() => hang.signal?.aborted === true);
    await pending;
    laptop.close();
  });
});
