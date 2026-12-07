import { describe, expect, test } from "bun:test";
import {
  type Ace,
  type AclFacts,
  isUnderProfile,
  judgePrivate,
  parseAcl,
  sidToString,
} from "../src/private-path.ts";

const PROFILE = "C:\\Users\\someone";
const FILE = "C:\\Users\\someone\\AppData\\Local\\Temp\\tentacle\\x";

/** Binary SID from "S-1-5-32-544". */
function sidBytes(sid: string): number[] {
  const parts = sid.split("-").slice(1).map(Number);
  const [rev = 1, auth = 0, ...subs] = parts;
  const out = [rev, subs.length, 0, 0, 0, 0, (auth >>> 8) & 0xff, auth & 0xff];
  for (const s of subs) {
    out.push(s & 0xff, (s >>> 8) & 0xff, (s >>> 16) & 0xff, (s >>> 24) & 0xff);
  }
  return out;
}

function aceBytes(a: Ace): number[] {
  const sid = sidBytes(a.sid);
  const size = 8 + sid.length;
  return [
    a.type,
    a.flags,
    size & 0xff,
    size >>> 8,
    a.mask & 0xff,
    (a.mask >>> 8) & 0xff,
    (a.mask >>> 16) & 0xff,
    (a.mask >>> 24) & 0xff,
    ...sid,
  ];
}

function aclBytes(aces: Ace[]): Uint8Array {
  const body = aces.flatMap(aceBytes);
  const size = 8 + body.length;
  return Uint8Array.from([
    2,
    0,
    size & 0xff,
    size >>> 8,
    aces.length & 0xff,
    aces.length >>> 8,
    0,
    0,
    ...body,
  ]);
}

const FULL = 0x1f01ff;
const allow = (sid: string, mask = FULL, flags = 0): Ace => ({ type: 0, flags, mask, sid });
const OWNER = "S-1-5-21-111-222-333-1001";
const SYSTEM = "S-1-5-18";
const ADMINS = "S-1-5-32-544";
const input = { path: FILE, profile: PROFILE, platform: "win32" as const };
const dacl = (aces: Ace[]): AclFacts => ({ kind: "dacl", aces });

describe("judgePrivate", () => {
  test("owner + SYSTEM + Administrators is private", () => {
    expect(judgePrivate(dacl([allow(OWNER), allow(SYSTEM), allow(ADMINS)]), input)).toEqual({
      private: true,
    });
  });

  test.each([
    ["Everyone", "S-1-1-0"],
    ["Authenticated Users", "S-1-5-11"],
    ["Users", "S-1-5-32-545"],
    ["Guests", "S-1-5-32-546"],
    ["Anonymous", "S-1-5-7"],
    ["Interactive", "S-1-5-4"],
  ])("a read ACE for %s is not private", (name, sid) => {
    const v = judgePrivate(dacl([allow(OWNER), allow(sid, 0x120089)]), input);
    expect(v.private).toBe(false);
    expect(!v.private && v.broad).toEqual([name]);
  });

  test("a generic-read ACE counts; a read-attributes-only ACE does not", () => {
    expect(judgePrivate(dacl([allow("S-1-1-0", 0x80000000)]), input).private).toBe(false);
    expect(judgePrivate(dacl([allow("S-1-1-0", 0x80)]), input).private).toBe(true); // FILE_READ_ATTRIBUTES
  });

  test("an INHERIT_ONLY broad ACE is ignored; a deny ACE is not a grant", () => {
    expect(judgePrivate(dacl([allow("S-1-1-0", FULL, 0x08)]), input).private).toBe(true);
    expect(
      judgePrivate(dacl([{ type: 1, flags: 0, mask: FULL, sid: "S-1-1-0" }]), input).private,
    ).toBe(true);
  });

  test("null DACL, unreadable ACL: not private", () => {
    expect(judgePrivate({ kind: "null-dacl" }, input).private).toBe(false);
    const v = judgePrivate({ kind: "error", why: "boom" }, input);
    expect(v.private).toBe(false);
    expect(!v.private && v.why).toContain("boom");
  });

  test("outside the profile and reparse points are not private", () => {
    const ok = dacl([allow(OWNER)]);
    expect(judgePrivate(ok, { ...input, path: "C:\\Windows\\Temp\\x" }).private).toBe(false);
    expect(judgePrivate(ok, { ...input, path: "C:\\Users\\someone2\\x" }).private).toBe(false);
    expect(judgePrivate(ok, { ...input, reparsePoint: true }).private).toBe(false);
  });

  test("the profile prefix is case-folded and separator-insensitive", () => {
    expect(isUnderProfile("c:/users/SOMEONE/appdata", PROFILE)).toBe(true);
    expect(isUnderProfile("C:\\Users\\someone", "C:\\Users\\someone\\")).toBe(true);
    expect(isUnderProfile("D:\\Users\\someone\\x", PROFILE)).toBe(false);
    expect(isUnderProfile("anything", "")).toBe(false);
  });

  test("non-win32: callers keep their mode checks", () => {
    expect(judgePrivate({ kind: "null-dacl" }, { ...input, platform: "darwin" })).toEqual({
      private: true,
    });
  });
});

describe("parseAcl / sidToString", () => {
  test("round trips an ACL with the well-known SIDs", () => {
    const aces = [allow(OWNER), allow(SYSTEM), allow("S-1-1-0", 0x120089, 0x10)];
    expect(parseAcl(aclBytes(aces))).toEqual({ kind: "dacl", aces });
  });

  test("sidToString reads the 48-bit authority and little-endian subauthorities", () => {
    expect(sidToString(Uint8Array.from(sidBytes("S-1-5-32-544")))?.sid).toBe("S-1-5-32-544");
    expect(sidToString(Uint8Array.from(sidBytes("S-1-1-0")))?.sid).toBe("S-1-1-0");
  });

  test("truncated or lying input is an error, never a throw", () => {
    expect(parseAcl(new Uint8Array(3)).kind).toBe("error");
    const bytes = aclBytes([allow(OWNER)]);
    expect(parseAcl(bytes.slice(0, bytes.length - 4)).kind).toBe("error");
    const lying = aclBytes([allow(OWNER)]);
    lying[4] = 9; // AceCount larger than present
    expect(parseAcl(lying).kind).toBe("error");
  });

  test("a non-allow ACE type is kept without a SID", () => {
    const bytes = aclBytes([{ type: 1, flags: 0, mask: FULL, sid: "S-1-1-0" }]);
    expect(parseAcl(bytes)).toEqual({
      kind: "dacl",
      aces: [{ type: 1, flags: 0, mask: 0, sid: "" }],
    });
  });
});
