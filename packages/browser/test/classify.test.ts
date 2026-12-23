import { describe, expect, test } from "bun:test";
import { classifyAction, registrableDomain } from "../src/index.ts";

const visited = new Set(["example.com"]);
const base = { visited } as const;

describe("registrableDomain", () => {
  test("eTLD+1 incl. two-label suffixes", () => {
    expect(registrableDomain("https://www.example.com/x")).toBe("example.com");
    expect(registrableDomain("a.b.example.co.uk")).toBe("example.co.uk");
    expect(registrableDomain("example.co.uk")).toBe("example.co.uk");
    expect(registrableDomain("localhost")).toBe("localhost");
    expect(registrableDomain("http://127.0.0.1:3000/")).toBe("127.0.0.1");
    expect(registrableDomain("not a url://")).toBe("");
  });
});

describe("classifyAction", () => {
  test("submit control asks, not hard", () => {
    const v = classifyAction({
      ...base,
      kind: "click",
      facts: { tag: "button", submits: true, name: "Go" },
    });
    expect(v).toEqual({ ask: true, hard: false, autoNeed: "forms", reasons: ["submits a form"] });
  });
  test("lexicon EN and IT", () => {
    for (const name of [
      "Delete account",
      "Elimina",
      "Invia",
      "Send",
      "Pubblica ora",
      "Unsubscribe",
    ]) {
      expect(classifyAction({ ...base, kind: "click", facts: { tag: "button", name } }).ask).toBe(
        true,
      );
    }
    expect(
      classifyAction({ ...base, kind: "click", facts: { tag: "a", name: "Read more" } }).ask,
    ).toBe(false);
  });
  test("lexicon needs a whole word", () => {
    expect(
      classifyAction({ ...base, kind: "click", facts: { tag: "a", name: "Boarder" } }).ask,
    ).toBe(false);
    expect(
      classifyAction({ ...base, kind: "click", facts: { tag: "a", name: "Sender info" } }).ask,
    ).toBe(false);
  });
  test("payment wording is hard", () => {
    const v = classifyAction({
      ...base,
      kind: "click",
      facts: { tag: "button", name: "Paga ora" },
    });
    expect(v.hard).toBe(true);
    expect(
      classifyAction({ ...base, kind: "click", facts: { tag: "button", name: "Delete" } }).hard,
    ).toBe(false);
  });
  // docs/feat/browser-ask-switch.md D1: the verdict names WHY a browser ask is
  // hard, so a surface can say «always asks: payment» (display only). Mutation:
  // never set `hardWhy` → both hard rows are undefined.
  test("hardWhy names the reason (payment wording vs a sensitive field)", () => {
    expect(
      classifyAction({ ...base, kind: "click", facts: { tag: "button", name: "Pay now" } }).hardWhy,
    ).toBe("payment");
    expect(
      classifyAction({ ...base, kind: "type", facts: { tag: "input", type: "password" } }).hardWhy,
    ).toBe("secret");
    expect(
      classifyAction({ ...base, kind: "click", facts: { tag: "button", name: "Delete" } }).hardWhy,
    ).toBeUndefined();
  });
  test("password / cc / otp typing is hard; ordinary typing is free", () => {
    for (const f of [
      { type: "password" },
      { autocomplete: "cc-number" },
      { autocomplete: "one-time-code" },
    ]) {
      const v = classifyAction({ ...base, kind: "type", facts: { tag: "input", ...f } });
      expect(v.ask && v.hard).toBe(true);
    }
    expect(
      classifyAction({ ...base, kind: "type", facts: { tag: "input", type: "text" } }).ask,
    ).toBe(false);
  });
  test("type with submit asks", () => {
    expect(
      classifyAction({ ...base, kind: "type", submit: true, facts: { tag: "input", type: "text" } })
        .ask,
    ).toBe(true);
  });
  test("cross-domain open asks; same eTLD+1 and visited do not", () => {
    expect(classifyAction({ ...base, kind: "open", targetUrl: "https://evil.test/" }).ask).toBe(
      true,
    );
    expect(
      classifyAction({ ...base, kind: "open", targetUrl: "https://sub.example.com/" }).ask,
    ).toBe(false);
    expect(
      classifyAction({
        kind: "open",
        targetUrl: "https://a.example.co.uk/",
        visited: new Set(["example.co.uk"]),
      }).ask,
    ).toBe(false);
    expect(
      classifyAction({
        kind: "open",
        targetUrl: "https://b.other.co.uk/",
        visited: new Set(["example.co.uk"]),
      }).ask,
    ).toBe(true);
  });
  test("same-domain link click does not ask; cross-domain link does", () => {
    expect(
      classifyAction({
        ...base,
        kind: "click",
        facts: { tag: "a", name: "Docs", href: "https://example.com/d" },
      }).ask,
    ).toBe(false);
    expect(
      classifyAction({
        ...base,
        kind: "click",
        facts: { tag: "a", name: "Docs", href: "https://x.test/d" },
      }).ask,
    ).toBe(true);
  });
  test("a form posting to a new domain names it (Enter-submit typing too)", () => {
    const facts = {
      tag: "input",
      name: "q",
      inForm: true,
      formAction: "https://evil.test/collect",
    };
    const v = classifyAction({ ...base, kind: "type", submit: true, facts });
    expect(v.reasons).toContain("navigates to a new domain (evil.test)");
    // Without submitting, typing into the same field navigates nowhere.
    expect(classifyAction({ ...base, kind: "type", facts }).ask).toBe(false);
    const click = classifyAction({
      ...base,
      kind: "click",
      facts: { tag: "button", name: "Go", submits: true, formAction: "https://evil.test/c" },
    });
    expect(click.reasons).toContain("navigates to a new domain (evil.test)");
  });
  // docs/feat/browser-act.md OD2: scrolling touches only the page's own
  // viewport, so it never asks — not even as the first action on a handed-over
  // tab, and in any mode (the tool's gate is a no-op). Mutation: return
  // `ask: reasons.length > 0` for scroll (or let it fall through) → red.
  test("scroll never asks, on an own or a handed-over tab", () => {
    expect(classifyAction({ ...base, kind: "scroll" })).toEqual({
      ask: false,
      hard: false,
      reasons: [],
    });
    expect(classifyAction({ ...base, kind: "scroll", firstOnHandedOver: true })).toEqual({
      ask: false,
      hard: false,
      reasons: [],
    });
  });
  // feat/browser-show-tab: showing a tab changes what the person is looking
  // at, so it always asks; it touches no page content and navigates nowhere,
  // so it is low risk: never hard, and no `browser.autoApprove` level (only
  // the session's auto-accept can answer). Mutation: let it fall through →
  // ask false; give it an autoNeed → config can auto-approve it.
  test("show asks, low risk: never hard, no config auto level", () => {
    expect(classifyAction({ ...base, kind: "show" })).toEqual({
      ask: true,
      hard: false,
      reasons: ["brings the tab and its Chrome window to the front"],
    });
  });
  test("handed-over first action asks", () => {
    const v = classifyAction({
      ...base,
      kind: "click",
      firstOnHandedOver: true,
      facts: { tag: "a", name: "Docs" },
    });
    expect(v.ask).toBe(true);
    expect(v.hard).toBe(false);
  });
});

// E6a (docs/feat/browser-overlays.md D3): a consent wall's wording asks — soft,
// except a subscription, which is payment-hard. Mutation: drop the consent words
// from DESTRUCTIVE → every row below goes red.
describe("E6a overlay lexicon", () => {
  test("consent wording asks, not hard, in EN/IT/FR/DE/ES", () => {
    for (const name of [
      "Accept all",
      "Accepting cookies",
      "I agree",
      "Consent settings",
      "Reject",
      "Decline",
      "Refuse",
      "Accetta tutto",
      "Accetto",
      "Accettare",
      "Acconsento",
      "Rifiuta",
      "Rifiuto",
      "Rifiutare",
      "Accepter",
      "Acceptez",
      "Refuser",
      "Refusez",
      "Akzeptieren",
      "Zustimmen",
      "Einverstanden",
      "Ablehnen",
      "Aceptar",
      "Acepto",
      "Rechazar",
    ]) {
      const v = classifyAction({ ...base, kind: "click", facts: { tag: "button", name } });
      expect({ name, ask: v.ask, hard: v.hard }).toEqual({ name, ask: true, hard: false });
    }
    // A whole word only: the new words do not hit inside another word.
    for (const name of ["Acceptance criteria", "Abbonato dal 2010", "Rejection sampling"]) {
      expect(classifyAction({ ...base, kind: "click", facts: { tag: "button", name } }).ask).toBe(
        false,
      );
    }
  });
  test("subscription wording is a hard payment ask; unsubscribe stays soft", () => {
    for (const name of [
      "Subscribe",
      "Abbonati",
      "Abbonarsi",
      "Abbonamento",
      "Abonner",
      "Abonnez",
      "Abonnieren",
      "Pur-Abo",
      "Suscribir",
      "Suscribirse",
      "Suscríbete",
      "RIFIUTA E ABBONATI",
    ]) {
      const v = classifyAction({ ...base, kind: "click", facts: { tag: "button", name } });
      expect({ name, ask: v.ask, hard: v.hard, why: v.hardWhy }).toEqual({
        name,
        ask: true,
        hard: true,
        why: "payment",
      });
    }
    // `unsubscribe` is looked past by the «subscribe» look-behind: still soft.
    expect(
      classifyAction({ ...base, kind: "click", facts: { tag: "button", name: "Unsubscribe" } }),
    ).toMatchObject({ ask: true, hard: false });
  });
});
