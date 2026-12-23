/**
 * docs/feat/browser-asks-simplify.md D2/D4 + R1-2, R2-6, R3-2, R4-1: the browser
 * tool's own asks. The tool supplies its options (a site ask: allow on the site
 * / only this time / deny; a hard or unsited ask: allow once / deny, each with
 * one quick allow), remembers a person's «allow on <site>» per session and
 * marks the next act there `scopeAllowed`; K2 asks once per (form, class), the
 * class decided from the field's own facts first.
 */
import { describe, expect, test } from "bun:test";
import type { HubOp } from "@tentacle/browser";
import {
  type AskChoice,
  type PermissionRequest,
  type PermissionResponse,
  type ToolContext,
  validateAskChoices,
} from "@tentacle/core";
import { createBrowserToolset } from "../src/browser.ts";

const SHOP = "https://shop.example/";
const DOC = "n1";

const FORM = (index: number) => ({ form: `${DOC}.${index}`, inForm: true, page: SHOP });
const FACTS: Record<string, Record<string, unknown>> = {
  result: { tag: "a", name: "Red shoes", href: "https://shop.example/p/1", page: SHOP },
  away: { tag: "a", name: "Elsewhere", href: "https://other.example/", page: SHOP },
  password: { tag: "input", type: "password", autocomplete: "current-password", ...FORM(1) },
  otp: { tag: "input", type: "text", autocomplete: "one-time-code", ...FORM(1) },
  cvc: { tag: "input", type: "password", autocomplete: "cc-csc", ...FORM(1) },
  number: { tag: "input", type: "text", autocomplete: "cc-number", ...FORM(1) },
  sectioned: { tag: "input", type: "text", autocomplete: "section-pay cc-number", ...FORM(2) },
  loose: { tag: "input", type: "password", page: SHOP },
  loose2: { tag: "input", type: "password", page: SHOP },
  settings: { tag: "button", name: "Reset", page: "chrome://settings" },
};

type Answer = (req: PermissionRequest) => PermissionResponse | Promise<PermissionResponse>;

function rig(answer: Answer = () => ({ allowed: true, scope: "once" })) {
  const asked: PermissionRequest[] = [];
  const acted: string[] = [];
  const set = createBrowserToolset({
    backend: {
      call: async (op: HubOp) => {
        if (op.op === "claim") return {};
        if (op.op === "open") {
          const url = (op as { url: string }).url;
          acted.push(`open:${url}`);
          return { tab: 5, url, title: "T", loading: false };
        }
        if (op.op === "click" || op.op === "type") {
          const ref = (op as { ref?: string }).ref ?? "";
          const facts = FACTS[ref] ?? { tag: "div" };
          if (op.probe === true) return { facts };
          acted.push(`${op.op}:${ref}`);
          return { facts, typed: "x" };
        }
        if (op.op === "scroll") {
          acted.push("scroll");
          return { y: 1, maxY: 2, moved: 1 };
        }
        if (op.op === "show") {
          acted.push("show");
          return {};
        }
        return {};
      },
    },
  });
  const tools = set.tools({
    maxEdge: 1568,
    maxImageBytes: 1_000_000,
    ask: async (req) => {
      asked.push(req);
      return answer(req);
    },
  });
  const ctx = (sessionId = "s1"): ToolContext =>
    ({
      sessionId,
      turnId: "t1",
      toolCallId: "c1",
      signal: new AbortController().signal,
      env: {},
    }) as unknown as ToolContext;
  const exec = async (name: string, input: unknown, sessionId?: string) => {
    const tool = tools.find((t) => t.name === name);
    if (tool === undefined) throw new Error(`no ${name}`);
    return tool.execute(tool.inputSchema.parse(input) as never, ctx(sessionId));
  };
  const open = () => exec("browser_open", { url: SHOP });
  return { set, asked, acted, exec, open };
}

const ids = (req: PermissionRequest | undefined): string[] =>
  (req?.options ?? []).map((o: AskChoice) => o.id);
const SITE_YES: PermissionResponse = {
  allowed: true,
  scope: "once",
  choice: "site",
  optionId: "allow_site",
};

describe("the tool's own options (R1-2, R2-6)", () => {
  test("a site ask: allow on the site, only this time, deny — valid, one quick allow", async () => {
    const r = rig();
    await r.open();
    const req = r.asked[0];
    expect(ids(req)).toEqual(["allow_site", "allow_once", "reject_once"]);
    const options = req?.options ?? [];
    expect(validateAskChoices(options)).toBeNull();
    expect(options.filter((o) => o.quick === true && o.role === "allow").map((o) => o.id)).toEqual([
      "allow_once",
    ]);
    expect(options.find((o) => o.id === "allow_site")?.label).toBe(
      "Allow on shop.example for this session",
    );
    expect(options.find((o) => o.id === "allow_once")?.label).toBe("Only this time");
    expect(req?.human).toBeUndefined();
    expect(req?.scopeAllowed).toBeUndefined();
  });

  test("a hard ask: allow once / deny, `human`, named why", async () => {
    const r = rig();
    await r.open();
    await r.exec("browser_type", { tab: 5, ref: "password", text: "hunter2" });
    const req = r.asked.at(-1);
    expect(ids(req)).toEqual(["allow_once", "reject_once"]);
    expect(validateAskChoices(req?.options ?? [])).toBeNull();
    expect(req?.human).toBe(true);
    expect(req?.browserHard).toBe("secret");
  });

  test("an unsited act (chrome://): allow once / deny, never the scope's", async () => {
    const r = rig(() => SITE_YES);
    await r.open();
    await r.exec("browser_click", { tab: 5, ref: "settings" });
    const req = r.asked.at(-1);
    expect(ids(req)).toEqual(["allow_once", "reject_once"]);
    expect(req?.scopeAllowed).toBeUndefined();
  });

  test("scroll and show never ask", async () => {
    const r = rig();
    await r.open();
    r.asked.length = 0;
    await r.exec("browser_scroll", { tab: 5 });
    await r.exec("browser_show", { tab: 5 });
    expect(r.asked).toEqual([]);
    expect(r.acted).toContain("scroll");
  });
});

describe("«allow on <site> for this session» (D2, R1-2)", () => {
  test("a person's site yes marks the next act there `scopeAllowed`; another site is not", async () => {
    // Mutation: not recording `choice: "site"` → the click is unmarked → red.
    const r = rig(() => SITE_YES);
    await r.open();
    await r.exec("browser_click", { tab: 5, ref: "result" });
    expect(r.asked[1]?.scopeAllowed).toBe(true);
    // A link to another site names both: not covered.
    await r.exec("browser_click", { tab: 5, ref: "away" });
    expect(r.asked[2]?.scopeAllowed).toBeUndefined();
    expect(r.asked[2]?.options?.find((o) => o.id === "allow_site")?.label).toBe(
      "Allow on shop.example, other.example for this session",
    );
  });

  test("an allow once records nothing; another session is not covered", async () => {
    const r = rig();
    await r.open();
    await r.exec("browser_click", { tab: 5, ref: "result" });
    expect(r.asked[1]?.scopeAllowed).toBeUndefined();
    const s = rig(() => SITE_YES);
    await s.open();
    await s.exec("browser_open", { url: SHOP }, "s2");
    expect(s.asked[1]?.scopeAllowed).toBeUndefined();
  });

  test("the session cleared (/clear) forgets its sites", async () => {
    const r = rig(() => SITE_YES);
    await r.open();
    r.set.sessionCleared("s1");
    await r.exec("browser_click", { tab: 5, ref: "result" });
    expect(r.asked[1]?.scopeAllowed).toBeUndefined();
  });

  test("two acts on a new site at once share ONE question; the second follows its yes", async () => {
    let release: (r: PermissionResponse) => void = () => {};
    const held = new Promise<PermissionResponse>((resolve) => {
      release = resolve;
    });
    let first = true;
    const r = rig((req) => {
      if (first) {
        first = false;
        return held;
      }
      return req.scopeAllowed === true ? { allowed: true, scope: "once" } : { allowed: false };
    });
    const a = r.open();
    const b = r.exec("browser_open", { url: `${SHOP}b` });
    await new Promise((res) => setTimeout(res, 5));
    expect(r.asked).toHaveLength(1);
    release(SITE_YES);
    await Promise.all([a, b]);
    expect(r.asked).toHaveLength(2);
    expect(r.asked[1]?.scopeAllowed).toBe(true);
    expect(r.acted.filter((x) => x.startsWith("open:"))).toHaveLength(2);
  });
});

describe("K2: one ask per form and class (R3-2, R4-1)", () => {
  const hard = (r: ReturnType<typeof rig>) => r.asked.filter((q) => q.human === true);

  test("a login: password + one-time code = one ask", async () => {
    const r = rig();
    await r.open();
    await r.exec("browser_type", { tab: 5, ref: "password", text: "hunter2" });
    await r.exec("browser_type", { tab: 5, ref: "otp", text: "123456" });
    expect(hard(r).map((q) => q.title)).toEqual([
      expect.stringContaining("Type into the password fields of this form on https://shop.example"),
    ]);
    // The code is still an act: it asks the broker, not as a hard ask.
    expect(r.asked.at(-1)?.human).toBeUndefined();
    expect(r.acted).toContain("type:otp");
  });

  test("a CVC that is type=password asks apart from the login; the card's other fields ride the card yes", async () => {
    // Mutation: swap `secretClassOf`'s rules 1 and 3 → the CVC rides the login yes → red.
    const r = rig();
    await r.open();
    await r.exec("browser_type", { tab: 5, ref: "password", text: "hunter2" });
    await r.exec("browser_type", { tab: 5, ref: "cvc", text: "123" });
    await r.exec("browser_type", { tab: 5, ref: "number", text: "4111111111111111" });
    expect(hard(r).map((q) => q.title)).toEqual([
      expect.stringContaining("password fields of this form"),
      expect.stringContaining("card fields of this form"),
    ]);
  });

  test("the reverse order asks twice too: a card yes never covers the password", async () => {
    const r = rig();
    await r.open();
    await r.exec("browser_type", { tab: 5, ref: "cvc", text: "123" });
    await r.exec("browser_type", { tab: 5, ref: "password", text: "hunter2" });
    expect(hard(r)).toHaveLength(2);
  });

  test("a refused K2 ask covers nothing", async () => {
    const r = rig((req) =>
      req.human === true ? { allowed: false } : { allowed: true, scope: "once" },
    );
    await r.open();
    await r.exec("browser_type", { tab: 5, ref: "password", text: "hunter2" });
    await r.exec("browser_type", { tab: 5, ref: "otp", text: "123456" });
    expect(hard(r)).toHaveLength(2);
  });

  test("no form fact (an older extension, or outside a form): one ask per field", async () => {
    const r = rig();
    await r.open();
    await r.exec("browser_type", { tab: 5, ref: "loose", text: "a" });
    await r.exec("browser_type", { tab: 5, ref: "loose2", text: "b" });
    expect(hard(r)).toHaveLength(2);
  });

  test("the session cleared forgets the form's yes", async () => {
    const r = rig();
    await r.open();
    await r.exec("browser_type", { tab: 5, ref: "password", text: "hunter2" });
    r.set.sessionCleared("s1");
    await r.exec("browser_type", { tab: 5, ref: "otp", text: "123456" });
    expect(hard(r)).toHaveLength(2);
  });

  test("a section-pay card number never shows its text in the ask (round-5 nit)", async () => {
    // Today's `startsWith("cc-")` missed the tokenised hint: the digits were shown.
    const r = rig();
    await r.open();
    await r.exec("browser_type", { tab: 5, ref: "sectioned", text: "4111111111111111" });
    const req = r.asked.at(-1);
    expect(req?.title).toContain("16 characters, not shown");
    expect(req?.title).not.toContain("4111");
  });
});
