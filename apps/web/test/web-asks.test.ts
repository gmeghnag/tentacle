/**
 * docs/feat/web-app-chat.md §3: the browser never answers an ask. Its
 * requester records a «waiting on the phone» row and settles ONLY on its
 * signal's abort, with `DISMISSED`. Mutation: resolve `{allowed: true}` → red.
 */
import { describe, expect, test } from "bun:test";
import { DISMISSED, type PermissionRequest, type PermissionRequestOptions } from "@tentacle/core";
import { until } from "../../../packages/client/test/support/fakes.ts";
import { createWebAsks } from "../src/web-asks.ts";

const req = (over: Partial<PermissionRequest> = {}): PermissionRequest => ({
  tool: "shell",
  level: "ask",
  title: "Shell",
  input: { command: "ls -la" },
  ...over,
});
const opts = (
  over: Partial<PermissionRequestOptions> = {},
  signal: AbortSignal = new AbortController().signal,
): PermissionRequestOptions => ({ requestId: "r1", signal, ...over });

describe("web asks", () => {
  test("a request adds a waiting row; abort resolves DISMISSED and removes it", async () => {
    const asks = createWebAsks({ hasSubagents: () => false });
    let changes = 0;
    asks.subscribe(() => {
      changes++;
    });
    const control = new AbortController();
    const answer = asks.requester(req(), opts({}, control.signal));
    expect(asks.rows()).toHaveLength(1);
    const row = asks.rows()[0];
    expect(row?.id).toBe("r1");
    expect(row?.kind).toBe("permission");
    expect(row?.words).toContain("Shell");
    expect(row?.asker).toBeNull();
    control.abort();
    expect(await answer).toEqual(DISMISSED);
    expect(asks.rows()).toEqual([]);
    expect(changes).toBe(2);
  });

  test("the promise never settles without an abort (bounded check, no sleep)", async () => {
    const asks = createWebAsks({ hasSubagents: () => false });
    let settled = false;
    void asks.requester(req(), opts()).then(() => {
      settled = true;
    });
    let polls = 0;
    await expect(
      until(() => {
        polls++;
        return settled;
      }, 50),
    ).rejects.toThrow();
    expect(polls).toBeGreaterThan(1);
    expect(settled).toBe(false);
    expect(asks.rows()).toHaveLength(1);
  });

  test("an already-aborted signal settles at once and leaves no row", async () => {
    const asks = createWebAsks({ hasSubagents: () => false });
    const control = new AbortController();
    control.abort();
    expect(await asks.requester(req(), opts({}, control.signal))).toEqual(DISMISSED);
    expect(asks.rows()).toEqual([]);
  });

  test("the asker line appears only when the session has sub-agents", () => {
    let subagents = false;
    const asks = createWebAsks({ hasSubagents: () => subagents });
    void asks.requester(req(), opts({ requestId: "a" }));
    expect(asks.rows()[0]?.asker).toBeNull();
    subagents = true;
    void asks.requester(req(), opts({ requestId: "b" }));
    expect(asks.rows()[1]?.asker).toBe("Asked by: main agent");
    void asks.requester(
      req(),
      opts({ requestId: "c", agent: { type: "explore", description: "map the repo" } }),
    );
    expect(asks.rows()[2]?.asker).toBe("Asked by: sub-agent explore");
  });

  test("origin: main for a plain ask, other for a sub-agent's or a workflow's", () => {
    const asks = createWebAsks({ hasSubagents: () => true });
    void asks.requester(req(), opts({ requestId: "m" }));
    void asks.requester(
      req(),
      opts({ requestId: "s", agent: { type: "explore", description: "map the repo" } }),
    );
    void asks.requester(req(), opts({ requestId: "w", workflow: { name: "release" } }));
    expect(asks.rows().map((r) => [r.id, r.origin])).toEqual([
      ["m", "main"],
      ["s", "other"],
      ["w", "other"],
    ]);
  });

  test("an ask view becomes the row's read-only view; the row stays pending until abort", async () => {
    const asks = createWebAsks({ hasSubagents: () => false });
    const control = new AbortController();
    let settled = false;
    const answer = asks.requester(
      req(),
      opts(
        {
          ask: {
            options: [
              { optionId: "d", name: "Deny", role: "deny" },
              { optionId: "a", name: "Allow once", role: "allow" },
              { optionId: "x", name: "Share", role: "allow", danger: { risk: "It is public" } },
            ],
            undrawn: 0,
          },
        },
        control.signal,
      ),
    );
    void answer.then(() => {
      settled = true;
    });
    const view = asks.rows()[0]?.view;
    expect(view?.danger).toEqual([{ label: "Share", risk: "It is public" }]);
    expect(view?.choices).not.toContain("Share");
    await Promise.resolve();
    expect(settled).toBe(false);
    control.abort();
    expect(await answer).toEqual(DISMISSED);
    expect(asks.rows()).toEqual([]);
  });

  test("a request without an ask view keeps view: null", () => {
    const asks = createWebAsks({ hasSubagents: () => false });
    void asks.requester(req(), opts());
    expect(asks.rows()[0]?.view).toBeNull();
  });

  test("a question is its own row kind", () => {
    const asks = createWebAsks({ hasSubagents: () => false });
    void asks.requester(req({ kind: "question" }), opts({ requestId: "q" }));
    expect(asks.rows()[0]?.kind).toBe("question");
  });
});
