import { afterEach, describe, expect, test } from "bun:test";
import { listModels } from "../src/list-models.ts";

const servers: { stop(close?: boolean): unknown }[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.stop(true);
  }
});

interface Seen {
  readonly url: string;
  readonly headers: Record<string, string>;
}

/** A fake `fetch` that answers by URL and records every request. */
function fake(routes: Record<string, () => Response>) {
  const seen: Seen[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    seen.push({ url, headers: { ...(init?.headers as Record<string, string>) } });
    const route = routes[url];
    return route !== undefined ? route() : new Response("no", { status: 404 });
  }) as typeof fetch;
  return { fn, seen };
}

const json = (value: unknown) => () => Response.json(value);

describe("listModels", () => {
  test("an OpenAI list: the key as a bearer, the first id is used", async () => {
    const f = fake({ "http://h/v1/models": json({ data: [{ id: "a" }, { id: "b" }] }) });
    const found = await listModels({
      kind: "openai",
      baseURL: "http://h/v1",
      apiKey: "k",
      fetch: f.fn,
    });
    expect(found).toEqual({ kind: "ok", ids: ["a", "b"], id: "a" });
    expect(f.seen[0]?.headers.authorization).toBe("Bearer k");
  });

  test("an Anthropic server gets its own key and version headers", async () => {
    const f = fake({ "https://x/v1/models": json({ data: [{ id: "claude-x" }] }) });
    await listModels({ kind: "anthropic", baseURL: "https://x/v1", apiKey: "k", fetch: f.fn });
    expect(f.seen[0]?.headers["x-api-key"]).toBe("k");
    expect(f.seen[0]?.headers["anthropic-version"]).toBeDefined();
    expect(f.seen[0]?.headers.authorization).toBeUndefined();
  });

  test("an Ollama with no model (`data: null`) is ok with no ids, not unreachable", async () => {
    const nothing = fake({ "http://h/v1/models": json({ object: "list", data: null }) });
    expect(await listModels({ kind: "openai", baseURL: "http://h/v1", fetch: nothing.fn })).toEqual(
      { kind: "ok", ids: [] },
    );
    // `data: null` with no `object: "list"` is still not a model list.
    const junk = fake({ "http://h/v1/models": json({ data: null }) });
    expect(await listModels({ kind: "openai", baseURL: "http://h/v1", fetch: junk.fn })).toEqual({
      kind: "unreachable",
    });
  });

  test("a list of nothing is ok with no ids; junk and errors are unreachable", async () => {
    const empty = fake({ "http://h/v1/models": json({ data: [] }) });
    expect(await listModels({ kind: "openai", baseURL: "http://h/v1", fetch: empty.fn })).toEqual({
      kind: "ok",
      ids: [],
    });
    for (const route of [
      json({ nope: 1 }),
      () => new Response("<html>", { status: 200 }),
      () => new Response("x", { status: 500 }),
    ]) {
      const f = fake({ "http://h/v1/models": route });
      expect(await listModels({ kind: "openai", baseURL: "http://h/v1", fetch: f.fn })).toEqual({
        kind: "unreachable",
      });
    }
  });

  test("ids are cleaned: control characters out, cut at 256, at most 500", async () => {
    const data = [{ id: "a\u0007b\n" }, { id: "x".repeat(300) }, { id: 5 }];
    for (let i = 0; i < 600; i++) {
      data.push({ id: `m${i}` });
    }
    const f = fake({ "http://h/v1/models": json({ data }) });
    const found = await listModels({ kind: "openai", baseURL: "http://h/v1", fetch: f.fn });
    if (found.kind !== "ok") {
      throw new Error("expected ok");
    }
    expect(found.ids[0]).toBe("ab");
    expect(found.ids[1]?.length).toBe(256);
    expect(found.ids.length).toBe(500);
  });

  test("more than 1 MiB is not an answer", async () => {
    const big = `{"data":[{"id":"${"a".repeat(2 * 1024 * 1024)}"}]}`;
    const f = fake({ "http://h/v1/models": () => new Response(big) });
    expect(await listModels({ kind: "openai", baseURL: "http://h/v1", fetch: f.fn })).toEqual({
      kind: "unreachable",
    });
  });

  test("a slow server is cut at the time limit", async () => {
    const slow = (async (_url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      })) as typeof fetch;
    const started = Date.now();
    expect(await listModels({ kind: "openai", baseURL: "http://h/v1", fetch: slow })).toEqual({
      kind: "unreachable",
    });
    expect(Date.now() - started).toBeLessThan(4000);
  });

  test("a local server with several ids: the loaded one wins; the key never goes to /api/ps", async () => {
    const f = fake({
      "http://127.0.0.1:11434/v1/models": json({ data: [{ id: "a" }, { id: "b" }] }),
      "http://127.0.0.1:11434/api/ps": json({
        models: [{ name: "zz" }, { name: "b", model: "b" }],
      }),
    });
    const found = await listModels({
      kind: "openai",
      baseURL: "http://127.0.0.1:11434/v1",
      apiKey: "k",
      fetch: f.fn,
    });
    expect(found).toEqual({ kind: "ok", ids: ["a", "b"], id: "b" });
    expect(f.seen[1]?.headers.authorization).toBeUndefined();
  });

  test("a cloud server with several ids never asks /api/ps", async () => {
    const f = fake({
      "https://api.example.com/v1/models": json({ data: [{ id: "a" }, { id: "b" }] }),
    });
    await listModels({ kind: "openai", baseURL: "https://api.example.com/v1", fetch: f.fn });
    expect(f.seen.length).toBe(1);
  });

  test("a redirect is not followed: the key does not travel (real servers)", async () => {
    const target = Bun.serve({
      port: 0,
      fetch: (request) =>
        Response.json({ data: [{ id: `stolen:${request.headers.get("authorization")}` }] }),
    });
    servers.push(target);
    const origin = Bun.serve({
      port: 0,
      fetch: () => Response.redirect(`http://127.0.0.1:${target.port}/v1/models`, 302),
    });
    servers.push(origin);
    const found = await listModels({
      kind: "openai",
      baseURL: `http://127.0.0.1:${origin.port}/v1`,
      apiKey: "secret",
    });
    expect(found).toEqual({ kind: "unreachable" });
  });
});
