/**
 * docs/feat/browser-asks-simplify.md D2/D4 (+ R3-2, R4-1): the classifier after
 * the simplification. Every act asks (the site rule or auto-accept answer it);
 * the hard set is K2 (secret fields, by class) and K3 (a short payment list).
 */
import { describe, expect, test } from "bun:test";
import { type ElementFacts, classifyAction, secretClassOf, siteKey } from "../src/index.ts";

const field = (type: string | undefined, autocomplete?: string): ElementFacts => ({
  tag: "input",
  ...(type !== undefined ? { type } : {}),
  ...(autocomplete !== undefined ? { autocomplete } : {}),
});

describe("secretClassOf: `cc-*` first, then one-time code, then type=password (R4-1)", () => {
  test.each([
    ["password", "cc-csc", "card"],
    ["password", "cc-number", "card"],
    ["text", "cc-number", "card"],
    ["tel", "cc-exp", "card"],
    [undefined, "cc-csc", "card"],
    ["text", "cc-name", "card"],
    ["text", "section-pay cc-number", "card"],
    ["text", "billing cc-csc", "card"],
    ["password", "one-time-code", "login"],
    ["text", "one-time-code", "login"],
    ["number", "one-time-code", "login"],
    ["password", "new-password", "login"],
    ["password", "current-password", "login"],
    ["password", "current-password webauthn", "login"],
    ["password", "off", "login"],
    ["password", undefined, "login"],
    ["PASSWORD", undefined, "login"],
    ["text", "new-password", null],
    ["text", "current-password", null],
    ["password", "cc-csc one-time-code", "card"],
    ["text", "username", null],
    ["text", "email", null],
  ] as const)("type=%p autocomplete=%p → %p", (type, autocomplete, want) => {
    // Mutation: swap rules 1 and 3 → the `password` + `cc-*` rows read `login` → red.
    expect(secretClassOf(field(type, autocomplete))).toBe(want);
  });

  test("a contenteditable (no type, no autocomplete) is not a secret field", () => {
    expect(secretClassOf({ tag: "div", isContentEditable: true })).toBeNull();
    expect(secretClassOf(undefined)).toBeNull();
  });
});

describe("siteKey: the per-site rule's key (D2)", () => {
  test("the registrable domain, with the two-label suffixes", () => {
    expect(siteKey("https://www.shop.example/a?b")).toBe("shop.example");
    expect(siteKey("https://a.b.example.co.uk/")).toBe("example.co.uk");
  });

  test("a shared-hosting suffix keys on the full host", () => {
    expect(siteKey("https://alice.github.io/x")).toBe("alice.github.io");
    expect(siteKey("https://bob.github.io/")).toBe("bob.github.io");
    expect(siteKey("https://my-app.vercel.app/")).toBe("my-app.vercel.app");
    expect(siteKey("https://x.y.pages.dev/")).toBe("x.y.pages.dev");
    expect(siteKey("https://bucket.s3.amazonaws.com/k")).toBe("bucket.s3.amazonaws.com");
  });

  test("an IP or a one-label name keys on itself", () => {
    expect(siteKey("http://127.0.0.1:8080/")).toBe("127.0.0.1");
    expect(siteKey("http://localhost:3000/")).toBe("localhost");
  });

  test("no site: unparseable, file:, chrome:, data:", () => {
    for (const url of [
      "not a url",
      "file:///etc/passwd",
      "chrome://settings",
      "data:text/html,x",
      "",
    ]) {
      expect(siteKey(url)).toBe("");
    }
  });
});

const PAGE = "https://shop.example/cart";

describe("classifyAction: every act asks, reads never do", () => {
  test("scroll and show are not acts", () => {
    expect(classifyAction({ kind: "scroll", page: PAGE })).toEqual({
      act: false,
      sites: [],
      unsited: false,
      reasons: [],
    });
    expect(classifyAction({ kind: "show", page: PAGE }).act).toBe(false);
  });

  test("a plain click is an act on the tab's site", () => {
    const v = classifyAction({ kind: "click", page: PAGE, facts: { tag: "a", name: "Red shoes" } });
    expect(v.act).toBe(true);
    expect(v.hard).toBeUndefined();
    expect(v.sites).toEqual(["shop.example"]);
  });

  test("a link, a submit's form action and an open name their sites too", () => {
    expect(
      classifyAction({
        kind: "click",
        page: PAGE,
        facts: { tag: "a", name: "x", href: "https://other.example/p" },
      }).sites,
    ).toEqual(["shop.example", "other.example"]);
    expect(
      classifyAction({
        kind: "type",
        submit: true,
        page: PAGE,
        facts: { tag: "input", formAction: "https://collect.example/post" },
      }).sites,
    ).toEqual(["shop.example", "collect.example"]);
    // A non-submitting field's form action is not a target.
    expect(
      classifyAction({
        kind: "type",
        page: PAGE,
        facts: { tag: "input", formAction: "https://collect.example/post" },
      }).sites,
    ).toEqual(["shop.example"]);
    expect(classifyAction({ kind: "open", targetUrl: "https://news.example/a" }).sites).toEqual([
      "news.example",
    ]);
  });

  test("a site that is no site (file:, chrome:) makes the act unsited: it asks every time", () => {
    const v = classifyAction({
      kind: "click",
      page: "chrome://settings",
      facts: { tag: "button" },
    });
    expect(v.act).toBe(true);
    expect(v.unsited).toBe(true);
  });

  test("delete / send / publish / consent wording no longer asks harder (K4–K6 dropped)", () => {
    for (const name of ["Delete", "Send", "Publish", "Accept all", "Subscribe", "Confirm"]) {
      const v = classifyAction({ kind: "click", page: PAGE, facts: { tag: "button", name } });
      expect(v.hard).toBeUndefined();
    }
  });
});

describe("K3: payment clicks, a shorter whole-word list", () => {
  test.each([
    "Pay",
    "Pay now",
    "Buy",
    "Buy now",
    "Purchase",
    "Checkout",
    "Check out",
    "Place order",
    "Complete order",
    "Confirm order",
    "Submit order",
    "Transfer",
    "Send money",
    "Paga",
    "Paga ora",
    "Acquista",
    "Compra",
    "Conferma ordine",
    "Procedi all'acquisto",
    "Trasferisci",
    "Payer",
    "Acheter",
    "Commander et payer",
    "Bezahlen",
    "Kaufen",
    "Jetzt kaufen",
    "Zahlungspflichtig bestellen",
    "Pagar",
    "Comprar",
    "Finalizar compra",
  ])("«%s» is hard: payment", (name) => {
    const v = classifyAction({ kind: "click", page: PAGE, facts: { tag: "button", name } });
    expect(v.hard).toBe("payment");
  });

  test.each([
    "Order history",
    "Ordina per prezzo",
    "Subscribe",
    "Abbonati",
    "Abonnieren",
    "Confirm",
    "Conferma",
    "Delete",
    "Send",
    "Payments settings page",
    "Display",
  ])("«%s» is not a payment", (name) => {
    const v = classifyAction({ kind: "click", page: PAGE, facts: { tag: "button", name } });
    expect(v.hard).toBeUndefined();
  });
});

describe("K2: secret fields carry their class", () => {
  test("typing into a password field is hard, class login", () => {
    const v = classifyAction({ kind: "type", page: PAGE, facts: field("password") });
    expect(v).toMatchObject({ act: true, hard: "secret", secret: "login" });
  });

  test("a CVC that is type=password is class card", () => {
    const v = classifyAction({ kind: "type", page: PAGE, facts: field("password", "cc-csc") });
    expect(v).toMatchObject({ hard: "secret", secret: "card" });
  });

  test("clicking a password field is not typing into it", () => {
    const v = classifyAction({ kind: "click", page: PAGE, facts: field("password") });
    expect(v.hard).toBeUndefined();
  });
});
