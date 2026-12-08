import { beforeAll, describe, expect, test } from "bun:test";

// biome-ignore lint/suspicious/noExplicitAny: fake DOM
type Any = Record<string, any>;

const INTERACTIVE =
  'a[href],button,input,select,textarea,summary,[role="button"],[role="link"],[contenteditable=""],[contenteditable="true"]';

// A tiny fake DOM: just what page.js touches. It models the parts of the
// platform E1 leans on — the composed tree (shadow roots, slots, getRootNode),
// rendered geometry (getClientRects / checkVisibility / getComputedStyle) — so a
// test can state a page's shape and ask what the page-side logic reads from it.

const INTERACTIVE_TAGS = new Set(["BUTTON", "INPUT", "SELECT", "TEXTAREA", "SUMMARY"]);
const BLOCK_TAGS = new Set([
  "BODY",
  "DIV",
  "P",
  "H1",
  "H2",
  "SECTION",
  "ARTICLE",
  "MAIN",
  "UL",
  "LI",
  "FORM",
  "TABLE",
]);
const docRoot: Any = { nodeType: 9 };

/** The text nodes and element children (a shadow root is NOT a child). */
function kids(node: Any): Any[] {
  return (node.childNodes ?? []).filter((c: Any) => c.nodeType === 1);
}

/** All element descendants, never crossing a shadow root. */
function descendants(node: Any): Any[] {
  const out: Any[] = [];
  for (const child of kids(node)) out.push(child, ...descendants(child));
  return out;
}

function matches(e: Any, sel: string): boolean {
  if (sel !== INTERACTIVE) return false;
  const attr = (k: string) => e.getAttribute(k);
  if (e.tagName === "A") return attr("href") !== null;
  if (INTERACTIVE_TAGS.has(e.tagName)) return true;
  if (attr("role") === "button" || attr("role") === "link") return true;
  const ce = attr("contenteditable");
  return ce === "" || ce === "true";
}

function txt(textContent: string): Any {
  return { nodeType: 3, textContent };
}

/** A fake element. `style` feeds getComputedStyle; `text` is its innerText. */
function el(tag: string, attrs: Any = {}, extra: Any = {}): Any {
  const e: Any = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    hidden: false,
    isConnected: true,
    innerText: extra.text ?? "",
    style: {},
    clicked: 0,
    events: [] as string[],
    sent: [] as Event[],
    parentElement: null,
    ownerRoot: null,
    childNodes: [] as Any[],
    getAttribute: (k: string) => attrs[k] ?? null,
    click() {
      e.clicked++;
    },
    dispatchEvent: (ev: Event) => {
      e.events.push(ev.type);
      e.sent.push(ev);
      return true;
    },
    focus() {},
    closest: (sel: string) => (sel === "form" ? (e.form ?? null) : null),
    getClientRects: () => [{ width: 10, height: 10 }],
    getRootNode: () => e.ownerRoot ?? docRoot,
    checkVisibility: () => {
      for (let n: Any = e; n; n = n.parentElement) {
        const st = n.style ?? {};
        if (st.display === "none") return false;
        if (st.visibility === "hidden" || st.visibility === "collapse") return false;
      }
      return true;
    },
    matches: (sel: string) => matches(e, sel),
    querySelectorAll: (sel: string) =>
      sel === "*" ? descendants(e) : descendants(e).filter((d: Any) => matches(d, INTERACTIVE)),
    ...extra,
  };
  Object.defineProperty(e, "children", { get: () => kids(e) });
  if (attrs.href) e.href = attrs.href;
  if (extra.text) e.childNodes.push(txt(extra.text));
  return e;
}

/** Attach children (elements or text nodes); a shadow root is a parent too. */
function append(parent: Any, ...nodes: Any[]): Any {
  for (const node of nodes) {
    parent.childNodes.push(node);
    if (node.nodeType !== 1) continue;
    node.parentElement = parent.nodeType === 1 ? parent : null;
    node.ownerRoot = parent.nodeType === 11 ? parent : (parent.ownerRoot ?? null);
  }
  return parent;
}

/** An element with an open shadow root holding `shadowNodes`. */
function shadowHost(tag: string, attrs: Any = {}, shadowNodes: Any[] = [], extra: Any = {}): Any {
  const host = el(tag, attrs, extra);
  const root: Any = {
    nodeType: 11,
    host,
    childNodes: [] as Any[],
    querySelectorAll: (sel: string) =>
      sel === "*"
        ? descendants(root)
        : descendants(root).filter((d: Any) => matches(d, INTERACTIVE)),
  };
  host.shadowRoot = root;
  append(root, ...shadowNodes);
  return host;
}

/** Slot `nodes` into `slot` (as the platform's flattened tree would). */
function assign(slot: Any, ...nodes: Any[]): Any {
  slot.assignedNodes = () => nodes;
  for (const node of nodes) node.assignedSlot = slot;
  return slot;
}

function docOf(items: Any[], html = "<p>x</p>", bySelector: Any = {}): Any {
  const removed: string[] = [];
  const body = el("body", {}, { innerText: "hello world ".repeat(10) });
  append(body, ...items);
  body.cloneNode = () => ({
    outerHTML: html,
    querySelectorAll: () => [{ removeAttribute: (k: string) => removed.push(k) }],
  });
  return {
    body,
    removed,
    title: "T",
    location: { href: "https://a.test/" },
    defaultView: {
      getComputedStyle: (n: Any) => ({
        display: n.style?.display ?? (BLOCK_TAGS.has(n.tagName) ? "block" : "inline"),
        visibility: n.style?.visibility ?? "visible",
      }),
    },
    querySelector: (s: string) => bySelector[s] ?? (s === "#body" ? body : null),
    elementFromPoint: () => items[0] ?? null,
  };
}

let create: (d: Any) => { handle: (m: Any) => Any };
beforeAll(async () => {
  // Bun has no KeyboardEvent; page.js dispatches one on Enter.
  (globalThis as Any).KeyboardEvent ??= class extends Event {
    key: string;
    constructor(type: string, init: Any = {}) {
      super(type, init);
      this.key = String(init.key ?? "");
    }
  };
  await import("../src/page.js");
  create = (globalThis as Any).__tentacleCreatePage;
});

describe("page logic", () => {
  test("outline gives stable refs; hidden / aria-hidden skipped", () => {
    const a = el("button", {}, { text: "Buy now" });
    const hidden = el("button", { "aria-hidden": "true" }, { text: "no" });
    const p = create(docOf([a, hidden]));
    const r1 = p.handle({ kind: "read", mode: "outline" }).value.text;
    const r2 = p.handle({ kind: "read", mode: "outline" }).value.text;
    expect(r1).toBe('e1 button "Buy now"');
    expect(r2).toBe(r1);
  });

  test("read truncates and flags it; bad selector is an error", () => {
    const p = create(docOf([]));
    const r = p.handle({ kind: "read", mode: "text", maxChars: 20 }).value;
    expect(r.text).toHaveLength(20);
    expect(r.truncated).toBe(true);
    expect(p.handle({ kind: "read", mode: "text", selector: "#none" }).error).toContain("nothing");
  });

  // Owner report 2026-12-08: `selector` went to querySelector raw, so a
  // Playwright selector threw out of `handle` → Chrome's opaque listener error.
  // Mutation: drop the try/catch around querySelector → this test throws.
  test("a Playwright selector says so instead of throwing out of handle", () => {
    const d = docOf([]);
    d.querySelector = () => {
      throw new SyntaxError("'main >> nth=0' is not a valid selector");
    };
    const r = create(d).handle({ kind: "read", mode: "text", selector: "main >> nth=0" });
    expect(r.error).toContain("not a CSS selector");
    expect(r.error).toContain("main >> nth=0");
    expect(r.error).toContain("use CSS");
    expect(r.error).not.toContain("is not a valid selector");
  });

  test("invalid CSS keeps the browser's own words in the hint", () => {
    const d = docOf([]);
    d.querySelector = () => {
      throw new SyntaxError("'a[' is not a valid selector");
    };
    const r = create(d).handle({ kind: "read", mode: "text", selector: "a[" });
    expect(r.error).toContain("not a CSS selector");
    expect(r.error).toContain("'a[' is not a valid selector");
  });

  // Any other throw in an op must answer {error}, never escape the listener.
  test("an op that throws returns {error} instead of throwing", () => {
    const d = docOf([]);
    d.elementFromPoint = () => {
      throw new Error("boom from the page");
    };
    const r = create(d).handle({ kind: "click", x: 1, y: 1 });
    expect(r.error).toContain("boom from the page");
  });

  test("html mode strips DOM password values", () => {
    const d = docOf([]);
    create(d).handle({ kind: "read", mode: "html" });
    expect(d.removed).toEqual(["value"]);
  });

  test("probe reports facts without acting; click acts; stale ref refused", () => {
    const form = { method: "POST", action: "https://pay.test/go" };
    const b = el("button", { type: "submit" }, { text: "Pay", form });
    const p = create(docOf([b]));
    p.handle({ kind: "read", mode: "outline" });
    const probe = p.handle({ kind: "click", ref: "e1", probe: true }).value;
    expect(probe.facts).toMatchObject({ tag: "button", submits: true, formMethod: "post" });
    expect(b.clicked).toBe(0);
    expect(p.handle({ kind: "click", ref: "e1" }).value.clicked).toBe(true);
    expect(b.clicked).toBe(1);
    b.isConnected = false;
    expect(p.handle({ kind: "click", ref: "e1" }).error).toContain("stale");
    expect(p.handle({ kind: "click", ref: "e99" }).error).toContain("unknown");
  });

  // Review B5 finding 2 (probe/act TOCTOU). Mutation: ignore `expect` in
  // page.js → the reflowed / rewritten target is acted on → red.
  test("an act whose target changed since the probe is refused, nothing done", () => {
    const search = el("button", {}, { text: "Search" });
    const buy = el("button", {}, { text: "Buy now" });
    const items = [search, buy];
    const d = docOf(items);
    const p = create(d);
    const approved = p.handle({ kind: "click", x: 1, y: 1, probe: true }).value.facts;
    // A reflow while the ask was open: the point now hits «Buy now».
    d.elementFromPoint = () => buy;
    const r = p.handle({ kind: "click", x: 1, y: 1, expect: approved });
    expect(r.error).toContain("changed");
    expect(buy.clicked).toBe(0);
    // Page JS rewrites a link's href during the ask (ref path).
    const link = el("a", { href: "https://a.test/x" }, { text: "Go" });
    const p2 = create(docOf([link]));
    p2.handle({ kind: "read", mode: "outline" });
    const ok = p2.handle({ kind: "click", ref: "e1", probe: true }).value.facts;
    link.href = "https://evil.test/steal";
    expect(p2.handle({ kind: "click", ref: "e1", expect: ok }).error).toContain("changed");
    expect(link.clicked).toBe(0);
    // A form's action rewritten during a type ask: nothing is typed.
    const form = { method: "post", action: "https://a.test/login" };
    const field = el("input", { type: "text" }, { value: "", form });
    const p3 = create(docOf([field]));
    p3.handle({ kind: "read", mode: "outline" });
    const f3 = p3.handle({ kind: "type", ref: "e1", text: "hi", probe: true }).value.facts;
    form.action = "https://evil.test/post";
    expect(p3.handle({ kind: "type", ref: "e1", text: "hi", expect: f3 }).error).toContain(
      "changed",
    );
    expect(field.value).toBe("");
    // Unchanged → acts.
    link.href = "https://a.test/x";
    expect(p2.handle({ kind: "click", ref: "e1", expect: ok }).value.clicked).toBe(true);
  });

  test("type sets value + events; a password field echoes only dots; probe types nothing", () => {
    const pw = el("input", { type: "password" }, { value: "" });
    const p = create(docOf([pw]));
    p.handle({ kind: "read", mode: "outline" });
    expect(
      p.handle({ kind: "type", ref: "e1", text: "s3cret", probe: true }).value.facts.type,
    ).toBe("password");
    expect(pw.value).toBe("");
    const r = p.handle({ kind: "type", ref: "e1", text: "s3cret" }).value;
    expect(pw.value).toBe("s3cret");
    expect(pw.events).toEqual(["input", "change"]);
    expect(r.typed).toBe("••••••");
    expect(r.typed).not.toContain("s3cret");
  });
});

describe("page console ring (B4)", () => {
  test("bounded at 300 with an honest dropped count; cursor paging; long text capped", () => {
    const log = (globalThis as Any).__tentacleCreateLog();
    const p = create({ ...docOf([]) }, log);
    for (let i = 0; i < 305; i++) log.push({ level: "log", text: `m${i}` });
    const all = p.handle({ kind: "console" }).value;
    expect(all.entries).toHaveLength(300);
    expect(all.entries[0].text).toBe("m5");
    expect(all.dropped).toBe(5);
    expect(all.next).toBe(305);
    const tail = p.handle({ kind: "console", cursor: 303 }).value;
    expect(tail.entries.map((e: Any) => e.text)).toEqual(["m303", "m304"]);
    expect(tail.dropped).toBe(0);
    log.push({ level: "error", text: "x".repeat(5000), stack: "s".repeat(9000) });
    const last = p.handle({ kind: "console", cursor: 305 }).value.entries[0];
    expect(last.text).toHaveLength(2000);
    expect(last.stack).toHaveLength(4000);
  });

  test("the hook's hello marks it hooked and is not an entry", () => {
    const log = (globalThis as Any).__tentacleCreateLog();
    expect(log.hooked).toBe(false);
    log.push({ level: "hook", text: "" });
    expect(log.hooked).toBe(true);
    expect(log.list().entries).toEqual([]);
  });
});
// --- E1 (docs/feat/browser-efficiency-e1.md): honest reads ------------------

const outlineOf = (p: { handle: (m: Any) => Any }): string =>
  p.handle({ kind: "read", mode: "outline" }).value.text;

/** The `` … "label" `` of each outline line, in order. */
const labels = (text: string): string[] =>
  text.split("\n").map((line) => String(line.split('"')[1] ?? ""));

const refOfLine = (text: string, label: string): string => {
  const line = text.split("\n").find((l) => l.includes(`"${label}"`));
  expect(line).toBeDefined();
  return String(line).split(" ")[0];
};

describe("E1 design 2: only rendered controls are listed", () => {
  test("hides visibility:hidden / display:none / boxless; keeps opacity:0, a boxed child, contents", () => {
    const ok = el("button", {}, { text: "ok" });
    const cssHidden = el("button", {}, { text: "css-hidden", style: { visibility: "hidden" } });
    const none = el("button", {}, { text: "css-none", style: { display: "none" } });
    const zero = el("button", {}, { text: "zero-box", getClientRects: () => [] });
    const ghost = el("button", {}, { text: "opacity-zero", style: { opacity: "0" } });
    // A zero-size link whose child renders the box (an icon link).
    const link = el("a", { href: "#buy" }, { text: "icon-link", getClientRects: () => [] });
    append(link, el("span", {}, { text: "boxed child" }));
    // `.link { display: contents }`: no box of its own, a visible child.
    const contents = el(
      "button",
      { "aria-label": "contents-link" },
      {
        text: "",
        style: { display: "contents" },
        getClientRects: () => [],
      },
    );
    append(contents, el("span", {}, { text: "contents child" }));
    // A visually replaced checkbox: the input has no box, its label renders it.
    const label = el("label", {}, { text: "Remember me" });
    const box = el(
      "input",
      { type: "checkbox", "aria-label": "remember" },
      {
        getClientRects: () => [],
        labels: [label],
      },
    );
    const offscreen = el("button", {}, { text: "offscreen" });
    const text = outlineOf(
      create(docOf([cssHidden, none, zero, ok, ghost, link, contents, box, offscreen])),
    );
    expect(labels(text)).toEqual([
      "ok",
      "opacity-zero",
      "icon-link",
      "contents-link",
      "remember",
      "offscreen",
    ]);
  });

  test("a replaced input whose label is hidden too stays out", () => {
    const label = el("label", {}, { text: "Gone", style: { display: "none" } });
    const box = el("input", { type: "checkbox" }, { getClientRects: () => [], labels: [label] });
    expect(outlineOf(create(docOf([box])))).toBe("");
  });

  // Review 5: the `display:contents` guard was untested (removing it left every
  // test green — the fixture's `checkVisibility` returned true).
  test("a display:contents control stays listed even when checkVisibility says no", () => {
    const contents = el(
      "button",
      { "aria-label": "contents-no-box" },
      {
        style: { display: "contents" },
        getClientRects: () => [],
        checkVisibility: () => false,
      },
    );
    append(contents, el("span", {}, { text: "child" }));
    expect(labels(outlineOf(create(docOf([contents]))))).toEqual(["contents-no-box"]);
  });

  test("absent APIs degrade to today's behaviour; nothing throws", () => {
    const d = docOf([el("button", {}, { text: "plain" })]);
    d.defaultView = undefined;
    const p = create(d);
    expect(outlineOf(p)).toBe('e1 button "plain"');
    expect(p.handle({ kind: "read", mode: "text" }).value.text).toBe("hello world ".repeat(10));
    const bare = el(
      "button",
      {},
      {
        text: "bare",
        getRootNode: undefined,
        checkVisibility: undefined,
        getClientRects: undefined,
      },
    );
    const p2 = create(docOf([bare]));
    expect(outlineOf(p2)).toBe('e1 button "bare"');
    expect(p2.handle({ kind: "click", ref: "e1", probe: true }).value.facts.tag).toBe("button");
  });
});

describe("E1 design 3: the cap is honest", () => {
  const many = (n: number): Any[] =>
    Array.from({ length: n }, (_, i) => el("button", {}, { text: `b${i}` }));

  test("450 visible → 400 lines with the cap line FIRST, truncated", () => {
    const p = create(docOf(many(450)));
    const r = p.handle({ kind: "read", mode: "outline" }).value;
    const lines = r.text.split("\n");
    expect(lines).toHaveLength(401);
    expect(lines[0]).toBe(
      "[outline capped: showing 400 of 450 visible elements; narrow with `selector`]",
    );
    expect(r.truncated).toBe(true);
    // A small `maxChars` cannot take the flag away: it is the first line.
    const small = p.handle({ kind: "read", mode: "outline", maxChars: 120 }).value;
    expect(small.truncated).toBe(true);
    expect(small.text.split("\n")[0]).toContain("outline capped");
  });

  test("exactly 400 → no cap line, not truncated; 450 of which 100 hidden → no cap", () => {
    const exact = create(docOf(many(400))).handle({ kind: "read", mode: "outline" }).value;
    expect(exact.text.split("\n")).toHaveLength(400);
    expect(exact.text).not.toContain("capped");
    expect(exact.truncated).toBe(false);
    const mixed = many(450).map((e, i) =>
      i < 100 ? el("button", {}, { text: `hidden${i}`, style: { visibility: "hidden" } }) : e,
    );
    const r = create(docOf(mixed)).handle({ kind: "read", mode: "outline" }).value;
    expect(r.text.split("\n")).toHaveLength(350);
    expect(r.text).not.toContain("capped");
    expect(r.truncated).toBe(false);
  });
});

describe("E1 load-bearing: an open shadow root's control is a first-class ref", () => {
  test("listed (nested), clicked by ref, stale once disconnected", () => {
    const deep = el("button", {}, { text: "Deeper" });
    const mid = shadowHost("x-inner", {}, [deep]);
    const inner = el("button", {}, { text: "Copy" });
    const host = shadowHost("x-code", {}, [el("div", {}, { text: "code" }), inner, mid]);
    const p = create(docOf([host]));
    const text = outlineOf(p);
    expect(text).toContain('"Copy"');
    expect(text).toContain('"Deeper"');
    const ref = refOfLine(text, "Copy");
    expect(p.handle({ kind: "click", ref }).value.clicked).toBe(true);
    expect(inner.clicked).toBe(1);
    inner.isConnected = false;
    expect(p.handle({ kind: "click", ref }).error).toContain("stale");
  });

  // Review 5: nothing pinned a host's shadow content as an outline root either.
  test("a `selector` pointing at a host lists its shadow controls", () => {
    const host = shadowHost("x-panel", {}, [el("button", {}, { text: "Inside" })]);
    const r = create(docOf([host], "<p>x</p>", { "#panel": host })).handle({
      kind: "read",
      mode: "outline",
      selector: "#panel",
    }).value;
    expect(labels(r.text)).toEqual(["Inside"]);
  });
});

describe("E1 design 4: text is composed in place", () => {
  test("a tree without a shadow boundary reads innerText exactly", () => {
    const r = create(docOf([el("p", {}, { text: "some text" })])).handle({
      kind: "read",
      mode: "text",
    }).value;
    expect(r.text).toBe("hello world ".repeat(10));
  });

  test("shadow content appears where it sits between light siblings", () => {
    const host = shadowHost("x-code", {}, [
      txt("const inShadow = 1;"),
      el("button", {}, { text: "Copy" }),
    ]);
    const p = create(
      docOf(
        [el("p", {}, { text: "light before" }), host, el("p", {}, { text: "light after" })],
        "<p>x</p>",
        {
          "#host": host,
        },
      ),
    );
    const r = p.handle({ kind: "read", mode: "text" }).value;
    expect(r.text).toContain("const inShadow = 1;");
    expect(r.text).toContain("Copy");
    const at = (s: string) => r.text.indexOf(s);
    expect(at("light before")).toBeGreaterThanOrEqual(0);
    expect(at("light before")).toBeLessThan(at("inShadow"));
    expect(at("inShadow")).toBeLessThan(at("light after"));
    // and a `selector` pointing at the host reads the same tree
    const sel = p.handle({ kind: "read", mode: "text", selector: "#host" }).value;
    expect(sel.text).toContain("inShadow");
  });

  test("slotted text appears once; unslotted light children, none/style/textarea are dropped", () => {
    const slot = el("slot");
    const shadowDiv = el("div");
    append(shadowDiv, slot);
    const host = shadowHost("x-btn", {}, [shadowDiv]);
    const slotted = el("b", {}, { text: "Delete" });
    append(host, slotted, el("i", {}, { text: "unslotted" }));
    assign(slot, slotted);
    const r = create(
      docOf(
        [
          host,
          el("p", {}, { text: "invisible-para", style: { display: "none" } }),
          el("style", {}, { text: "p{color:red}" }),
          el("textarea", {}, { text: "typed-but-not-sent" }),
        ],
        "<p>x</p>",
        { "#host": host },
      ),
    ).handle({ kind: "read", mode: "text" }).value;
    expect(r.text).toBe("Delete");
  });

  // Review 2: one unrelated shadow root rebuilt the WHOLE page's text by hand,
  // losing `innerText`'s own semantics (a <br> became a space).
  test("one unrelated shadow root does not degrade the rest of the page's text", () => {
    const para = el("p", {}, { text: "Hello\nworld" });
    const widget = shadowHost("x-widget", {}, [txt("shadow")]);
    const r = create(docOf([para, widget])).handle({ kind: "read", mode: "text" }).value;
    expect(r.text).toContain("Hello\nworld");
    expect(r.text).toContain("shadow");
  });

  // Review 6: `tidy` ran over the `innerText` subtrees too, so one unrelated
  // widget cost a `<pre>` its indentation (Chrome `  const b = 2;`, walked
  // `const b = 2;`). Text the browser produced is not tidied.
  test("an innerText subtree keeps its whitespace when something else is walked", () => {
    const pre = el("pre", {}, { text: "  const b = 2;\n  return b;" });
    const widget = shadowHost("x-widget", {}, [txt("shadow")]);
    const r = create(docOf([pre, widget])).handle({ kind: "read", mode: "text" }).value;
    expect(r.text).toContain("  const b = 2;");
    expect(r.text).toContain("  return b;");
    expect(r.text).toContain("shadow");
  });

  // Review 6 (nit): a shadow host returned before the block rule, so a
  // `display:block` host's text was glued to the next inline sibling.
  test("a display:block shadow host keeps its block boundary", () => {
    const host = shadowHost("x-card", {}, [txt("card-body")], { style: { display: "block" } });
    const r = create(docOf([host, el("span", {}, { text: "after-card" })])).handle({
      kind: "read",
      mode: "text",
    }).value;
    expect(r.text.split("\n").filter(Boolean)).toEqual(["card-body", "after-card"]);
  });

  // Review 5: removing the block newline left every test green.
  test("blocks on a walked path keep their line breaks", () => {
    const host = shadowHost("x-list", {}, [
      el("p", {}, { text: "one" }),
      el("p", {}, { text: "two" }),
    ]);
    const r = create(docOf([host])).handle({ kind: "read", mode: "text" }).value;
    // Chrome's `innerText` keeps a block boundary (as a blank line).
    expect(r.text.split("\n").filter(Boolean)).toEqual(["one", "two"]);
  });

  // Review 5: removing the `BR` line break left every test green.
  test("a <br> on a walked path is a line break", () => {
    const host = shadowHost("x-br", {}, [txt("a"), el("br"), txt("b")]);
    const r = create(docOf([host])).handle({ kind: "read", mode: "text" }).value;
    expect(r.text).toBe("a\nb");
  });

  // Review 5: removing the display:none skip left every test green.
  test("a display:none child is dropped even when it says it renders", () => {
    const host = shadowHost("x-b", {}, [
      txt("copy"),
      el("div", {}, { text: "gone", style: { display: "none" }, checkVisibility: () => true }),
    ]);
    expect(create(docOf([host])).handle({ kind: "read", mode: "text" }).value.text).toBe("copy");
  });

  // Review 5: removing the bare-text visibility check left every test green.
  test("text under a visibility:hidden host is not read", () => {
    const host = shadowHost("x-hid", {}, [txt("secret")], {
      style: { visibility: "hidden" },
      checkVisibility: () => true,
    });
    const r = create(docOf([el("p", {}, { text: "visible" }), host])).handle({
      kind: "read",
      mode: "text",
    }).value;
    expect(r.text).toBe("visible");
  });

  // Review 3: tokens were restored one index at a time, so the end of one token,
  // a walked digit and the start of the next read as another token.
  test("a walked digit between two innerText subtrees reads as itself", () => {
    const span = (text: string) => el("span", {}, { text });
    const widget = shadowHost("my-widget", {}, [span("widget")]);
    const items = [widget, span("alpha"), span("bravo"), span("Showing"), txt("1"), span("result")];
    const r = create(docOf(items)).handle({ kind: "read", mode: "text" }).value;
    expect(r.text).toBe("widget alphabravoShowing1result");
  });

  test("the same digit does not eat «Delete» from a button's name", () => {
    const b = (text: string) => el("b", {}, { text });
    const button = el("button");
    append(button, shadowHost("x-ic", {}, [el("svg")]), b("Open"), txt(" "), b("or"));
    append(button, txt(" "), b("Delete "), txt("1"), b(" account"));
    const p = create(docOf([button]));
    outlineOf(p);
    expect(p.handle({ kind: "click", ref: "e1", probe: true }).value.facts.name).toBe(
      "Open or Delete 1 account",
    );
  });

  // Review 3: one pass over the walked text; what was put back is not read again
  // (the per-index loop was quadratic and expanded tokens inside restored text).
  test("restored innerText is never scanned for tokens again", () => {
    const host = shadowHost("x-w", {}, [
      el("span", {}, { text: "x\u00001\u0000y" }),
      el("span", {}, { text: "beta" }),
    ]);
    const r = create(docOf([host])).handle({ kind: "read", mode: "text" }).value;
    expect(r.text).toBe("x\u00001\u0000ybeta");
  });

  test("a walked text node cannot forge a token", () => {
    const host = shadowHost("x-f", {}, [
      el("span", {}, { text: "alpha" }),
      txt(" a\u00000\u0000b c\u000099\u0000d"),
    ]);
    const r = create(docOf([host])).handle({ kind: "read", mode: "text" }).value;
    expect(r.text).toBe("alpha a0b c99d");
  });
});

describe("E1 design 5: facts cross a shadow/slot boundary", () => {
  test("a slotted button is named by its slotted text, not by nothing", () => {
    const slot = el("slot");
    const button = el("button");
    append(button, slot);
    const host = shadowHost("x-del", {}, [button]);
    const slotted = el("span", {}, { text: "Delete" });
    append(host, slotted);
    assign(slot, slotted);
    const p = create(docOf([host]));
    const ref = refOfLine(outlineOf(p), "Delete");
    expect(p.handle({ kind: "click", ref, probe: true }).value.facts.name).toBe("Delete");
  });

  test("the host's aria-label joins the name; a light <a>/<form> gives href / form + submits", () => {
    const inner = el("button", {}, { text: "×" });
    const close = shadowHost("x-close", { "aria-label": "Delete" }, [inner]);
    const p = create(docOf([close]));
    const closeFacts = p.handle({
      kind: "click",
      ref: refOfLine(outlineOf(p), "×"),
      probe: true,
    }).value.facts;
    expect(closeFacts.name).toBe("× · Delete");

    const buyButton = el("button", {}, { text: "Buy" });
    const buy = shadowHost("x-buy", {}, [buyButton]);
    const link = el("a", { href: "https://shop.test/item/1" }, { text: "item" });
    append(link, buy);
    const p2 = create(docOf([link]));
    const buyFacts = p2.handle({ kind: "click", ref: refOfLine(outlineOf(p2), "Buy"), probe: true })
      .value.facts;
    expect(buyFacts.href).toBe("https://shop.test/item/1");

    const form = el("form", {}, { method: "POST", action: "https://shop.test/pay" });
    const payHost = shadowHost("x-pay", { type: "submit" }, [el("button", {}, { text: "Pay" })]);
    append(form, payHost);
    const p3 = create(docOf([form]));
    const payRef = refOfLine(outlineOf(p3), "Pay");
    const payFacts = p3.handle({ kind: "click", ref: payRef, probe: true }).value.facts;
    expect(payFacts).toMatchObject({
      submits: true,
      inForm: true,
      formMethod: "post",
      formAction: "https://shop.test/pay",
    });
    // Probe → act with the approved facts succeeds.
    expect(p3.handle({ kind: "click", ref: payRef, expect: payFacts }).value.clicked).toBe(true);
  });

  // Review 1: a shadow icon glued its text onto the label (`Deleteaccount`,
  // `trashDelete`), which lost the destructive ask.
  test("a name keeps word separation across a host and its shadow text", () => {
    const button = el("button");
    append(
      button,
      shadowHost("x-ic", {}, [el("svg")]),
      txt(" "),
      el("span", {}, { text: "Delete" }),
      txt(" "),
      el("span", {}, { text: "account" }),
    );
    const p = create(docOf([button]));
    outlineOf(p);
    const facts = p.handle({ kind: "click", ref: "e1", probe: true }).value.facts;
    expect(facts.name).toBe("Delete account");
    const button2 = el("button");
    append(button2, shadowHost("x-lig", {}, [txt("trash")]), txt("Delete"));
    const p2 = create(docOf([button2]));
    outlineOf(p2);
    expect(p2.handle({ kind: "click", ref: "e1", probe: true }).value.facts.name).toBe(
      "trash Delete",
    );
  });

  // Review 5: the fixture's «Pay» submits by tag, so the chain rule was untested.
  test("a host's type=submit makes a non-button control submit", () => {
    const form = el("form", {}, { method: "POST", action: "https://shop.test/go" });
    const host = shadowHost("x-pay", { type: "submit" }, [
      el("span", { role: "button", tabindex: "0" }, { text: "Go" }),
    ]);
    append(form, host);
    const p = create(docOf([form]));
    const facts = p.handle({ kind: "click", ref: refOfLine(outlineOf(p), "Go"), probe: true }).value
      .facts;
    expect(facts.tag).toBe("span");
    expect(facts.submits).toBe(true);
    expect(facts.formAction).toBe("https://shop.test/go");
  });

  // Review 3: the joined name was cut at 80, so a host's «Delete» fell off it;
  // and `includes` was a substring test, so host `order` was dropped from `Border`.
  // Review 6: the own name is cut at 80 (as `main` did) — the JOIN still is not.
  test("a host's label survives a cut own name; a label match is a word, not a substring", () => {
    const long = "z".repeat(120);
    const host = shadowHost("x-danger", { "aria-label": "Delete" }, [
      el("button", {}, { text: long }),
    ]);
    const p = create(docOf([host]));
    const facts = p.handle({ kind: "click", ref: outlineOf(p).split(" ")[0], probe: true }).value
      .facts;
    expect(facts.name).toBe(`${"z".repeat(80)} · Delete`);
    const host2 = shadowHost("x-order", { "aria-label": "order" }, [
      el("button", {}, { text: "Border" }),
    ]);
    const p2 = create(docOf([host2]));
    const facts2 = p2.handle({ kind: "click", ref: outlineOf(p2).split(" ")[0], probe: true }).value
      .facts;
    expect(facts2.name).toBe("Border · order");
  });

  test("a light-DOM button inside <a> keeps today's facts (no href)", () => {
    const light = el("button", {}, { text: "Buy" });
    const link = el("a", { href: "https://shop.test/item/1" }, { text: "item" });
    append(link, light);
    const p = create(docOf([link]));
    const facts = p.handle({ kind: "click", ref: refOfLine(outlineOf(p), "Buy"), probe: true })
      .value.facts;
    expect(facts.href).toBeUndefined();
    expect(facts.name).toBe("Buy");
    expect(facts.submits).toBe(false);
  });
});

describe("E1 design 7: a result cap is flagged, a cut label says …", () => {
  test("html mode's truncated is honest (it used to compare the sliced length)", () => {
    const p = create(docOf([], "<p>0123456789</p>"));
    const below = p.handle({ kind: "read", mode: "html", maxChars: 5 }).value;
    expect(below.text).toBe("<p>01");
    expect(below.truncated).toBe(true);
    const at = p.handle({ kind: "read", mode: "html", maxChars: 17 }).value;
    expect(at.text).toHaveLength(17);
    expect(at.truncated).toBe(false);
  });

  test("an outline label over 80 ends in …; a light facts name is cut at 80", () => {
    const long = "x".repeat(120);
    const p = create(docOf([el("button", {}, { text: long })]));
    const label = labels(outlineOf(p))[0];
    expect(label).toHaveLength(80);
    expect(label.endsWith("…")).toBe(true);
    // Review 6: an unbounded own name gave a 136912-char fact name on a docs
    // container (and the whole name went into the ask `detail`). `main` cut the
    // own name at 80; only the host-label join is uncut.
    expect(p.handle({ kind: "click", ref: "e1", probe: true }).value.facts.name).toBe(
      long.slice(0, 80),
    );
  });

  // Review 4: the hook sliced first, so the ring's `…` never appeared on a
  // console entry; the old test pushed into the ring directly.
  test("an over-length console entry from the MAIN-world hook ends in …", async () => {
    const src = await Bun.file(new URL("../src/console-hook.js", import.meta.url)).text();
    const seen: Any[] = [];
    const fakeConsole: Any = { log() {}, info() {}, warn() {}, error() {}, debug() {} };
    class FakeEvent {
      type: string;
      detail: Any;
      constructor(type: string, init: Any = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    }
    // The page's classic script, run against a fake world (a `globalThis` param
    // shadows the real one, so nothing global is touched).
    new Function("console", "document", "addEventListener", "CustomEvent", "globalThis", src)(
      fakeConsole,
      {
        dispatchEvent: (ev: Any) => {
          seen.push(JSON.parse(String(ev.detail)));
          return true;
        },
      },
      () => {},
      FakeEvent,
      {},
    );
    fakeConsole.error("x".repeat(5000));
    const entry = seen.find((e) => e.level === "error");
    expect(entry.text).toHaveLength(2000);
    expect(entry.text.endsWith("…")).toBe(true);
    const log = (globalThis as Any).__tentacleCreateLog();
    log.push(entry);
    const last = create(docOf([]), log).handle({ kind: "console" }).value.entries[0];
    expect(last.text).toHaveLength(2000);
    expect(last.text.endsWith("…")).toBe(true);
  });

  test("console text/stack keep 2000/4000 and end in …", () => {
    const log = (globalThis as Any).__tentacleCreateLog();
    log.push({ level: "error", text: "x".repeat(5000), stack: "s".repeat(9000) });
    const last = create(docOf([]), log).handle({ kind: "console" }).value.entries[0];
    expect(last.text).toHaveLength(2000);
    expect(last.text.endsWith("…")).toBe(true);
    expect(last.stack).toHaveLength(4000);
    expect(last.stack.endsWith("…")).toBe(true);
  });
});

// docs/feat/browser-act.md design 2: `scroll` moves THIS page's viewport and
// reports where it landed, honestly (`moved: 0` when nothing moved). Mutation:
// ignore `pages` (always one screen) → red; drop the clamp → red.
describe("browser-act: page scroll", () => {
  /** A document whose page scroller is a plain object with `scrollTo`. */
  function scrolled(opts: { top?: number; height?: number; inner?: number; items?: Any[] } = {}) {
    const d = docOf(opts.items ?? [el("button", {}, { text: "ok" })]);
    const max = (opts.height ?? 5000) - (opts.inner ?? 600);
    const se: Any = {
      scrollTop: opts.top ?? 0,
      scrollHeight: opts.height ?? 5000,
      scrollTo: (o: Any) => {
        se.scrollTop = Math.max(0, Math.min(max, Number(o.top ?? 0)));
      },
    };
    d.scrollingElement = se;
    d.defaultView.innerHeight = opts.inner ?? 600;
    return { d, se, max };
  }

  test("down (default) moves one viewport; pages scales it; both ends are clamped", () => {
    const { d, se, max } = scrolled();
    const p = create(d);
    expect(p.handle({ kind: "scroll" }).value).toEqual({
      y: 600,
      maxY: max,
      moved: 600,
      atTop: false,
      atBottom: false,
    });
    expect(p.handle({ kind: "scroll", pages: 2 }).value).toMatchObject({ y: 1800, moved: 1200 });
    // Half a screen is allowed (min 0.1) and rounded to whole px.
    expect(p.handle({ kind: "scroll", pages: 0.5 }).value).toMatchObject({ y: 2100, moved: 300 });
    expect(p.handle({ kind: "scroll", to: "bottom" }).value).toMatchObject({
      y: max,
      moved: max - 2100,
      atBottom: true,
    });
    // Already at the bottom: it moves nowhere and says so (never a fake move).
    expect(p.handle({ kind: "scroll" }).value).toMatchObject({ y: max, moved: 0, atBottom: true });
    expect(p.handle({ kind: "scroll", to: "top" }).value).toMatchObject({
      y: 0,
      moved: -max,
      atTop: true,
    });
    expect(p.handle({ kind: "scroll", to: "up" }).value).toMatchObject({
      y: 0,
      moved: 0,
      atTop: true,
    });
    expect(se.scrollTop).toBe(0);
  });

  test("a ref scrolls THAT element into view; the page position is still reported", () => {
    const target = el("button", {}, { text: "far down" });
    let into: Any;
    target.scrollIntoView = (o: Any) => {
      into = o;
    };
    const { d, max } = scrolled({ items: [target] });
    const p = create(d);
    const ref = refOfLine(outlineOf(p), "far down");
    const r = p.handle({ kind: "scroll", ref }).value;
    expect(into).toEqual({ block: "center", inline: "nearest" });
    expect(r).toMatchObject({ y: 0, maxY: max, moved: 0, atTop: true });
    expect(p.handle({ kind: "scroll", ref: "e999" }).error).toContain("unknown");
  });
});

describe("E1 design 6: events from a shadow field are composed", () => {
  test("input is composed (so the component's outer listeners hear it); change is not", () => {
    const field = el("input", { type: "text" }, { value: "" });
    const host = shadowHost("x-field", {}, [field]);
    const p = create(docOf([host]));
    const ref = refOfLine(outlineOf(p), "");
    expect(p.handle({ kind: "type", ref, text: "hi", submit: true }).value.typed).toBe("hi");
    expect(field.value).toBe("hi");
    const input = field.sent.find((e: Event) => e.type === "input");
    expect(input?.composed).toBe(true);
    const enter = field.sent.find((e: Event) => e.type === "keydown");
    expect(enter?.composed).toBe(true);
    expect(field.sent.some((e: Event) => e.type === "change" && e.composed)).toBe(false);
  });
});
