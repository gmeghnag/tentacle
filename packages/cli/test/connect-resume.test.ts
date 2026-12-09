import { describe, expect, test } from "bun:test";
import {
  DomainErrorCode,
  JsonRpcErrorCode,
  type SessionListEntry,
  type SessionListResult,
} from "@tentacle/protocol";
import { RpcError } from "@tentacle/transport";
import {
  type ConnectResumeRequest,
  listAllSessions,
  needsList,
  openError,
  planConnectResume,
  planPicked,
} from "../src/connect-resume.ts";
import { msg } from "../src/say.ts";

// `connect --resume [id] | --continue` decided from the daemon's list
// (docs/feat/connect-sessions.md). Each rule names its mutation (AGENTS §9).

const entry = (id: string, o: Partial<SessionListEntry> = {}): SessionListEntry => ({
  sessionId: id,
  title: `title ${id}`,
  cwd: "/w",
  createdAt: 1,
  updatedAt: 2,
  running: false,
  attached: 0,
  archived: false,
  ...o,
});
const list = (...sessions: SessionListEntry[]) =>
  ({ ok: true, result: { sessions } satisfies SessionListResult }) as const;
const req = (o: Partial<ConnectResumeRequest>): ConnectResumeRequest => ({
  resume: false,
  latest: false,
  tty: true,
  ...o,
});

describe("planConnectResume", () => {
  test("no flag → a new session; no list needed", () => {
    expect(needsList(req({}))).toBe(false);
    expect(planConnectResume(req({}))).toEqual({ kind: "new" });
  });

  test("--resume <full id> → open it as an explicit reopen; no list needed", () => {
    // Mutation: reopen false → an archived id is refused instead of reopened.
    const full = "0f0e0d0c-0000-4000-8000-000000000001";
    expect(needsList(req({ id: full }))).toBe(false);
    expect(planConnectResume(req({ id: full }))).toEqual({
      kind: "open",
      id: full,
      reopen: true,
    });
  });

  test("--continue → the newest entry as the daemon ordered it (never re-sorted); reopen iff archived", () => {
    // Mutation: sort by updatedAt locally → the second (newer stamp) is taken.
    const older = entry("aaaaaaaa-1", { updatedAt: 1, archived: true });
    const newer = entry("bbbbbbbb-2", { updatedAt: 9 });
    expect(needsList(req({ latest: true }))).toBe(true);
    expect(planConnectResume(req({ latest: true }), list(older, newer))).toEqual({
      kind: "open",
      id: "aaaaaaaa-1",
      reopen: true,
      line: msg.info("resume.resuming", "Resuming aaaaaa · title aaaaaaaa-1"),
    });
    expect(planConnectResume(req({ latest: true }), list(newer))).toMatchObject({ reopen: false });
  });

  test("--resume on a terminal: ≥ 2 → the picker (daemon markers, one-line titles); 1 → that one", () => {
    const plan = planConnectResume(
      req({ resume: true }),
      list(entry("a", { running: true, attached: 2, title: "x‮y" }), entry("b")),
    );
    expect(plan).toEqual({
      kind: "pick",
      choices: [
        { id: "a", title: "xy", updatedAt: 2, running: true, attached: 2, archived: false },
        { id: "b", title: "title b", updatedAt: 2, running: false, attached: 0, archived: false },
      ],
    });
    expect(planConnectResume(req({ resume: true }), list(entry("a")))).toMatchObject({
      kind: "open",
      id: "a",
    });
  });

  test("--resume without a terminal → the newest, no picker", () => {
    expect(
      planConnectResume(req({ resume: true, tty: false }), list(entry("a"), entry("b"))),
    ).toMatchObject({ kind: "open", id: "a" });
  });

  test("an empty daemon → a new session, said so", () => {
    expect(planConnectResume(req({ latest: true }), list())).toEqual({
      kind: "new",
      line: msg.info("resume.none_saved", "No session on this daemon · starting a new one"),
    });
  });

  test("the list failed → an error, never a silent new session; MethodNotFound = too old (by code)", () => {
    // Mutation: fall back to a new session on a failed list → kind "new".
    expect(
      planConnectResume(req({ latest: true }), {
        ok: false,
        error: new RpcError(JsonRpcErrorCode.MethodNotFound, "whatever"),
      }),
    ).toEqual({
      kind: "error",
      message:
        "this daemon cannot list sessions (no session/list) — update tentacle on the daemon, or pass --resume <full id>",
    });
    expect(
      planConnectResume(req({ resume: true }), { ok: false, error: new Error("link down") }),
    ).toEqual({ kind: "error", message: "could not list the daemon's sessions: link down" });
  });

  test("planPicked: the chosen row opens (reopen iff archived); an unknown id is an error", () => {
    const l = list(entry("a"), entry("b", { archived: true })).result;
    expect(planPicked(l, "b")).toMatchObject({ kind: "open", id: "b", reopen: true });
    expect(planPicked(l, "zzz")).toEqual({
      kind: "error",
      message: 'the picker returned an unknown session "zzz"',
    });
  });
});

describe("connect --resume with a session-id PREFIX (docs/feat/session-short-id.md)", () => {
  const A = "aaaa1111-0000-4000-8000-000000000001";
  const B = "aaaa1122-0000-4000-8000-000000000002";
  const all = (...sessions: SessionListEntry[]) => ({ ok: true, sessions }) as const;

  test("a prefix needs the daemon's list; a full id does not", () => {
    expect(needsList(req({ id: "aaaa111" }))).toBe(true);
    expect(needsList(req({ id: A }))).toBe(false);
  });

  test("a unique prefix opens the full id, as an explicit reopen, saying which", () => {
    // RED before the change: the prefix went to the daemon verbatim and it
    // answered "no session aaaa11 on this daemon".
    // Mutation: open the ref itself → the daemon gets a prefix (another id).
    expect(planConnectResume(req({ id: "aaaa111" }), undefined, all(entry(A), entry(B)))).toEqual({
      kind: "open",
      id: A,
      reopen: true,
      line: msg.info("resume.resuming", `Resuming aaaa11 · title ${A}`),
    });
  });

  test("an ambiguous prefix is an error naming the candidates; an unknown hex ref too", () => {
    const ambiguous = planConnectResume(req({ id: "aaaa11" }), undefined, all(entry(A), entry(B)));
    expect(ambiguous.kind).toBe("error");
    const text = ambiguous.kind === "error" ? ambiguous.message : "";
    expect(text).toContain('session "aaaa11" is ambiguous');
    expect(text).toContain(`  aaaa111 · title ${A} · /w`);
    expect(text).toContain(`  aaaa112 · title ${B} · /w`);
    expect(planConnectResume(req({ id: "cafe" }), undefined, all(entry(A)))).toEqual({
      kind: "error",
      message: 'no session matches "cafe" on this daemon (ended, deleted, or never created)',
    });
    expect(planConnectResume(req({ id: "abc" }), undefined, all(entry(A)))).toEqual({
      kind: "error",
      message: "give at least 4 characters of the id",
    });
  });

  test("a non-hex word is still the daemon's to answer (today's path)", () => {
    expect(planConnectResume(req({ id: "a-custom-id" }), undefined, all(entry(A)))).toEqual({
      kind: "open",
      id: "a-custom-id",
      reopen: true,
    });
  });

  test("a failed list is an error: no silent new session, and the advice names the full id", () => {
    expect(
      planConnectResume(req({ id: "aaaa111" }), undefined, {
        ok: false,
        error: new RpcError(JsonRpcErrorCode.MethodNotFound, "nope"),
      }),
    ).toEqual({
      kind: "error",
      message:
        "this daemon cannot list sessions (no session/list) — update tentacle on the daemon, or pass --resume <full id>",
    });
  });

  test("listAllSessions follows every cursor, and gives up past the page bound", async () => {
    // A match on page 2 is only found when every page is read.
    const pages: Record<string, SessionListResult> = {
      "": { sessions: [entry(A)], cursor: "p2" },
      p2: { sessions: [entry(B)] },
    };
    const seen: (string | undefined)[] = [];
    const sessions = await listAllSessions(async (cursor) => {
      seen.push(cursor);
      return pages[cursor ?? ""] ?? { sessions: [] };
    });
    expect(sessions.map((s) => s.sessionId)).toEqual([A, B]);
    expect(seen).toEqual([undefined, "p2"]);

    const forever: SessionListResult = { sessions: [entry(A)], cursor: "again" };
    await expect(listAllSessions(async () => forever)).rejects.toThrow(
      "lists more than 50 pages of sessions; pass --resume <full id>",
    );
  });
});

// `--resume` through `connect`'s own front: the full id is what gets opened.
describe("openError (decided by CODE)", () => {
  test("archived / deleted / unknown → one plain line; anything else names its message", () => {
    for (const code of [
      DomainErrorCode.SessionArchived,
      DomainErrorCode.SessionDeleted,
      DomainErrorCode.UnknownSession,
    ]) {
      expect(openError("0123456789", new RpcError(code, "any text"))).toBe(
        "no session 012345 on this daemon (ended, deleted, or never created)",
      );
    }
    expect(openError("0123456789", new RpcError(DomainErrorCode.TooManySessions, "full"))).toBe(
      "could not open session 012345: full",
    );
  });
});
