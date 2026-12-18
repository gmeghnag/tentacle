/**
 * A remote agent's question is an ordinary ask (docs/feat/generic-ask-questions.md
 * Design 2, OD1/OD2): raised under the fixed wire tool with core's own options,
 * and the answer read by the PRESENCE of the person's words, never by `allowed`.
 */
import { describe, expect, test } from "bun:test";
import type {
  PermissionRequest,
  PermissionRequestOptions,
  PermissionResponse,
} from "@tentacle/core";
import { askRemoteQuestion } from "../src/harness/permissions.ts";
import { SessionGrants } from "../src/session-grants.ts";

function perms(response: PermissionResponse) {
  const asked: PermissionRequest[] = [];
  const requester = async (
    req: PermissionRequest,
    _options?: PermissionRequestOptions,
  ): Promise<PermissionResponse> => {
    asked.push(req);
    return response;
  };
  return { asked, perms: { requester, grants: new SessionGrants(), sessionId: "S" } };
}

const ask = () => ({
  agent: "a2a:acme",
  origin: "https://agents.acme.dev",
  question: "Which branch?",
  signal: new AbortController().signal,
});

describe("askRemoteQuestion", () => {
  test("raises a2a_question with Skip + Answer… and the 4000 bound; the name stays in the title", async () => {
    const p = perms({ allowed: false });
    await askRemoteQuestion(p.perms, ask());
    const [req] = p.asked;
    expect(req?.tool).toBe("a2a_question");
    expect(req?.kind).toBe("question");
    expect(req?.title).toBe("acme asks");
    expect(req?.reply?.maxChars).toBe(4000);
    expect(req?.options?.map((o) => [o.id, o.role])).toEqual([
      ["skip", "deny"],
      ["answer", "reply"],
    ]);
  });

  test("the words of a reply-role refusal are the answer (OD2)", async () => {
    // Mutation: gate on `allowed` again → undefined → red.
    const p = perms({ allowed: false, message: "  release-1 " });
    expect(await askRemoteQuestion(p.perms, ask())).toBe("release-1");
  });

  test("no words, blank words, or a dismissal → undefined", async () => {
    expect(await askRemoteQuestion(perms({ allowed: false }).perms, ask())).toBeUndefined();
    expect(
      await askRemoteQuestion(perms({ allowed: false, message: "   " }).perms, ask()),
    ).toBeUndefined();
    expect(
      await askRemoteQuestion(
        perms({ allowed: false, dismissed: true, message: "x" }).perms,
        ask(),
      ),
    ).toBeUndefined();
  });
});
