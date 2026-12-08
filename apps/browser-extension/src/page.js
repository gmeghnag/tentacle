// Page-side logic (content script). A classic script (content scripts cannot be
// ES modules), so it publishes `createPage` on globalThis; `content.js`-style
// installation is at the bottom and runs only inside Chrome. Pure over an
// injected `doc`, so the unit tests drive it with a fake DOM.
(() => {
  const MAX_DEFAULT = 20000;
  const OUTLINE_MAX = 400;
  const INTERACTIVE =
    'a[href],button,input,select,textarea,summary,[role="button"],[role="link"],[contenteditable=""],[contenteditable="true"]';

  // The page's console + JS errors: a bounded ring, read ONLY by an owned tab's
  // `console` op (docs/feat/browser-inspect.md B4). Entries come from the
  // MAIN-world hook (console-hook.js, injected into owned tabs) or, until it
  // speaks, from this script's own `error` / `unhandledrejection` listeners.
  const LOG_MAX = 300;
  const TEXT_MAX = 2000;
  const STACK_MAX = 4000;

  /** Cut to `max` characters, ending in `…`: a cut label is not a capped result. */
  function clip(value, max) {
    const s = String(value);
    return s.length > max ? `${s.slice(0, max - 1)}…` : s;
  }

  function createLog() {
    const entries = [];
    let seq = 0;
    let first = 0;
    let hooked = false;
    return {
      push(e) {
        if (e?.level === "hook") {
          hooked = true;
          return;
        }
        entries.push({
          seq: seq++,
          level: String(e?.level ?? "log").slice(0, 20),
          text: clip(e?.text ?? "", TEXT_MAX),
          ...(e?.stack ? { stack: clip(e.stack, STACK_MAX) } : {}),
        });
        while (entries.length > LOG_MAX) {
          entries.shift();
          first++;
        }
      },
      /** Own listeners only fill in while the MAIN hook is absent (no duplicates). */
      get hooked() {
        return hooked;
      },
      list(cursor = 0) {
        const out = entries.filter((e) => e.seq >= cursor);
        return {
          entries: out,
          next: seq,
          dropped: Math.max(0, first - cursor),
          hooked,
        };
      },
    };
  }

  function createPage(doc, log = createLog()) {
    const refs = new Map(); // ref -> element
    const ids = new WeakMap(); // element -> ref
    let next = 1;

    function refOf(el) {
      let r = ids.get(el);
      if (r === undefined) {
        r = `e${next++}`;
        ids.set(el, r);
        refs.set(r, el);
      }
      return r;
    }

    // ---- honest reads (E1): visibility, the composed tree, and what was cut ---
    // Every helper degrades to today's behaviour (list it, read `innerText`) when
    // the API it wants is absent: a read must never throw.

    /** `getComputedStyle`, or null without a view (never throws). */
    function styleOf(el) {
      try {
        return doc.defaultView?.getComputedStyle?.(el) ?? null;
      } catch {
        return null;
      }
    }

    function tagOf(el) {
      return String(el.tagName || "").toLowerCase();
    }

    function hiddenByVisibility(el) {
      const v = styleOf(el)?.visibility;
      return v === "hidden" || v === "collapse";
    }

    /** A rect with an area; `true` when the API is absent. */
    function boxed(node) {
      const rects = node.getClientRects?.();
      if (!rects) return true;
      for (const r of rects) if (r && r.width > 0 && r.height > 0) return true;
      return false;
    }

    /** It, or one of its first 50 descendants, is rendered with a box. */
    function hasBox(el) {
      if (boxed(el)) return true;
      const kids = el.querySelectorAll?.("*") ?? [];
      const end = Math.min(kids.length, 50);
      for (let i = 0; i < end; i++) {
        if (!hiddenByVisibility(kids[i]) && boxed(kids[i])) return true;
      }
      return false;
    }

    const REPLACED = new Set(["checkbox", "radio", "file"]);

    /**
     * Rendered with a box — not "in the viewport": `opacity:0` and off-screen
     * elements stay listed (styled controls, skip links). If unsure, list it.
     */
    function isVisible(el) {
      if (hiddenByVisibility(el)) return false;
      if (
        typeof el.checkVisibility === "function" &&
        styleOf(el)?.display !== "contents" &&
        el.checkVisibility({ checkVisibilityCSS: true, visibilityProperty: true }) === false
      ) {
        return false;
      }
      if (hasBox(el)) return true;
      // A visually replaced control: the input has no box, its label renders it.
      if (REPLACED.has((el.getAttribute?.("type") || "").toLowerCase())) {
        for (const label of el.labels ?? []) if (label && isVisible(label)) return true;
      }
      return false;
    }

    /** The composed tree's elements: a tree, then each element's open shadow root. */
    function* treeWalk(tree) {
      for (const el of tree.querySelectorAll?.("*") ?? []) {
        if (typeof el.matches !== "function" || el.matches(INTERACTIVE)) yield el;
        if (el.shadowRoot) yield* treeWalk(el.shadowRoot);
      }
    }

    /** Per-read memo: does this subtree need the flat-tree walk (a shadow root or a slot)? */
    function newWalk() {
      const memo = new WeakMap();
      function needsWalk(el) {
        const known = memo.get(el);
        if (known !== undefined) return known;
        let need = Boolean(el.shadowRoot) || String(el.tagName || "").toUpperCase() === "SLOT";
        if (!need) {
          for (const child of el.children ?? []) {
            if (needsWalk(child)) {
              need = true;
              break;
            }
          }
        }
        memo.set(el, need);
        return need;
      }
      return needsWalk;
    }

    const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "TEXTAREA"]);

    function flatChildren(node) {
      if (node.shadowRoot) return Array.from(node.shadowRoot.childNodes ?? []);
      if (String(node.tagName || "").toUpperCase() === "SLOT") {
        const assigned =
          typeof node.assignedNodes === "function" ? node.assignedNodes({ flatten: true }) : null;
        if (assigned && assigned.length > 0) return Array.from(assigned);
      }
      return Array.from(node.childNodes ?? []);
    }

    function flatText(node, owner, needsWalk, protect) {
      let out = "";
      for (const child of flatChildren(node)) out += childText(child, owner, needsWalk, protect);
      return out;
    }

    /** The browser's own text for a subtree, or "" when it has none. */
    function textIn(node) {
      return String(node.innerText ?? node.textContent ?? "");
    }

    /**
     * One composed child. Only a boundary is rebuilt by hand: any other subtree
     * keeps the browser's `innerText`, so `<br>`, `<pre>`, `text-transform` and
     * display stay right on a page that has one unrelated shadow root
     * (Review 2 — a hand-built `textContent` walk degraded the whole page).
     */
    function childText(node, owner, needsWalk, protect) {
      if (node?.nodeType === 3) {
        // A bare text node is governed by the element it sits in (its host, in a shadow tree).
        if (hiddenByVisibility(owner)) return "";
        // Whitespace is KEPT (as one space): it is the separator between inline
        // siblings — dropping it glued «Delete» + «account» into `Deleteaccount`
        // and lost a destructive ask (Review 1).
        // NUL is the protector's delimiter: page text must not forge a token.
        return String(node.textContent ?? "")
          .replaceAll("\u0000", "")
          .replace(/\s+/g, " ");
      }
      if (typeof node?.tagName !== "string") return "";
      const tag = String(node.tagName).toUpperCase();
      // `innerText`'s own line break, on a path that is walked by hand.
      if (tag === "BR") return "\n";
      if (SKIP_TAGS.has(tag)) return "";
      const display = styleOf(node)?.display ?? "";
      if (display === "none") return "";
      if (
        display !== "contents" &&
        typeof node.checkVisibility === "function" &&
        node.checkVisibility() === false
      ) {
        return "";
      }
      const inner = needsWalk(node)
        ? flatText(node, node, needsWalk, protect)
        : protect(textIn(node));
      // A host's shadow text is not in its `innerText`, so it is always a
      // boundary: padded, or the next sibling's text is glued onto it
      // (`trash` + `Delete` → `trashDelete`, Review 1).
      const blockish = display !== "" && display !== "contents" && !display.startsWith("inline");
      if (node.shadowRoot) return blockish ? `\n${inner}\n` : ` ${inner} `;
      return blockish ? `\n${inner}\n` : inner;
    }

    /** Collapse the padding a flat-tree walk leaves at block boundaries. */
    function tidy(text) {
      return text
        .split("\n")
        .map((line) => line.replace(/[ \t]+/g, " ").trim())
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    }

    /**
     * `tidy` must not touch text the browser produced: an `innerText` subtree
     * keeps `<pre>`'s indentation (Review 6). Each such subtree is swapped for
     * a token and put back after tidying.
     */
    function newProtector() {
      const kept = [];
      return {
        protect(text) {
          if (text === "") return "";
          kept.push(text);
          return `\u0000${kept.length - 1}\u0000`;
        },
        /**
         * ONE pass: one token at a time was quadratic, and a walked digit
         * between two tokens read as a third one (Review 3).
         */
        restore(text) {
          // biome-ignore lint/suspicious/noControlCharactersInRegex: the token delimiter
          return text.replace(/\u0000(\d+)\u0000/g, (_, i) => kept[i]);
        },
      };
    }

    /** Today's `innerText`, or the composed flat-tree text when a boundary is inside. */
    function textOf(el, needsWalk) {
      if (!needsWalk(el) && styleOf(el)?.display !== "contents") return textIn(el);
      const { protect, restore } = newProtector();
      return restore(tidy(flatText(el, el, needsWalk, protect)));
    }

    /**
     * The element's own label, uncut. `textOf` when the name lives across a slot
     * (a `<button><slot>` has no `innerText`, so «Delete» would not be asked).
     */
    function ownName(el, needsWalk) {
      const label =
        el.getAttribute?.("aria-label") ||
        el.getAttribute?.("title") ||
        el.getAttribute?.("placeholder") ||
        (needsWalk(el) ? textOf(el, needsWalk) : el.innerText) ||
        el.textContent ||
        el.getAttribute?.("name") ||
        "";
      return String(label).replace(/\s+/g, " ").trim();
    }

    /**
     * The facts name: its own (cut at 80, as before Review 3), plus the labels
     * of the shadow hosts it crosses under, each ≤ 80. The JOIN is not cut —
     * cutting it dropped a host's «Delete» (Review 3) — while an uncut own name
     * made a fact 136912 chars long on a light container (Review 6).
     */
    function factsName(el, needsWalk, chain) {
      let name = ownName(el, needsWalk).slice(0, 80);
      if (chain.crossed) {
        for (const node of chain.nodes) {
          if (node === el || !node.shadowRoot) continue;
          const label = String(
            node.getAttribute?.("aria-label") || node.getAttribute?.("title") || "",
          )
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 80);
          // A whole label already in the name, not a substring: host `order`
          // under an own name `Border` is NOT contained (Review 3).
          if (label === "" || name.split(" · ").includes(label)) continue;
          name = name === "" ? label : `${name} · ${label}`;
        }
      }
      return name;
    }

    /**
     * The element and its ancestors, across shadow/slot boundaries (E1 design 5):
     * facts only GAIN information, and only for an element that crosses.
     */
    function chainOf(el) {
      const nodes = [el];
      let crossed = false;
      let node = el;
      for (let i = 0; i < 200; i++) {
        let nextNode = null;
        if (node.assignedSlot) {
          nextNode = node.assignedSlot;
          crossed = true;
        } else if (node.parentElement) {
          nextNode = node.parentElement;
        } else {
          nextNode = node.getRootNode?.()?.host ?? null;
          if (nextNode) crossed = true;
        }
        if (!nextNode) break;
        nodes.push(nextNode);
        node = nextNode;
      }
      return { nodes, crossed };
    }

    function firstTag(nodes, tag) {
      return nodes.find((n) => tagOf(n) === tag) ?? null;
    }

    function isPassword(el) {
      return (el.getAttribute?.("type") || "").toLowerCase() === "password";
    }

    function facts(el) {
      const needsWalk = newWalk();
      const chain = chainOf(el);
      const form =
        el.form ?? el.closest?.("form") ?? (chain.crossed ? firstTag(chain.nodes, "form") : null);
      const tag = tagOf(el);
      const type = (el.getAttribute?.("type") || "").toLowerCase();
      const submits =
        form !== null &&
        ((tag === "button" && (type === "" || type === "submit")) ||
          (tag === "input" && (type === "submit" || type === "image")) ||
          (chain.crossed && chain.nodes.some((n) => n.getAttribute?.("type") === "submit")));
      // A shadow button under a light `<a href>` is still a link's control.
      const href = el.href
        ? String(el.href)
        : chain.crossed
          ? firstTag(chain.nodes, "a")?.href
          : undefined;
      return {
        tag,
        ...(type ? { type } : {}),
        ...(el.getAttribute?.("autocomplete")
          ? { autocomplete: el.getAttribute("autocomplete") }
          : {}),
        name: factsName(el, needsWalk, chain),
        ...(href ? { href: String(href) } : {}),
        ...(el.isContentEditable ? { isContentEditable: true } : {}),
        inForm: form !== null,
        submits,
        ...(form
          ? {
              formMethod: String(form.method || "get").toLowerCase(),
              formAction: String(form.action || ""),
            }
          : {}),
      };
    }

    function resolve(msg) {
      if (msg.ref !== undefined) {
        const el = refs.get(msg.ref);
        if (!el || el.isConnected === false) {
          return { error: `unknown or stale ref ${msg.ref}: read the outline again` };
        }
        return { el };
      }
      if (typeof msg.x === "number" && typeof msg.y === "number") {
        const el = doc.elementFromPoint?.(msg.x, msg.y);
        return el ? { el } : { error: "nothing at those coordinates" };
      }
      return { error: "click needs a ref or x,y" };
    }

    function outline(root) {
      const lines = [];
      const walk = newWalk();
      let total = 0;
      // A selector pointing at a host reads its shadow content too.
      for (const tree of root.shadowRoot ? [root.shadowRoot, root] : [root]) {
        for (const el of treeWalk(tree)) {
          if (el.hidden || el.getAttribute?.("aria-hidden") === "true") continue;
          if (el.getAttribute?.("type") === "hidden") continue;
          if (!isVisible(el)) continue;
          total++;
          // Walk on past the cap to count what is missing (E2 pages it).
          if (lines.length >= OUTLINE_MAX) continue;
          const type = el.getAttribute?.("type");
          lines.push(
            `${refOf(el)} ${tagOf(el)}${type ? `[${type}]` : ""} "${clip(ownName(el, walk), 80)}"`,
          );
        }
      }
      if (total > OUTLINE_MAX) {
        // FIRST, so `maxChars` cannot take the flag away.
        lines.unshift(
          `[outline capped: showing ${OUTLINE_MAX} of ${total} visible elements; narrow with \`selector\`]`,
        );
      }
      return { text: lines.join("\n"), capped: total > OUTLINE_MAX };
    }

    function html(root) {
      const clone = root.cloneNode(true);
      // DOM password values never leave the page (docs/feat/browser-inspect.md §3).
      for (const p of clone.querySelectorAll('input[type="password"]')) {
        p.removeAttribute("value");
      }
      return String(clone.outerHTML ?? "");
    }

    // Playwright syntax in a CSS field: name it plainly, not «nothing matches».
    const PLAYWRIGHT = /(>>|nth=|text=|\.has-text\(|xpath=)/;
    function selectorError(sel, e) {
      const hint = `not a CSS selector: "${sel}" — Playwright syntax (>>, nth=, text=) is not supported; use CSS, e.g. "main"`;
      const raw = e?.message;
      const detail = typeof raw === "string" ? raw.trim() : "";
      return PLAYWRIGHT.test(sel) || !detail ? hint : `${hint} (${detail})`;
    }

    function read(msg) {
      const max = msg.maxChars ?? MAX_DEFAULT;
      let root;
      if (msg.selector) {
        try {
          root = doc.querySelector(msg.selector);
        } catch (e) {
          return { error: selectorError(msg.selector, e) };
        }
      } else {
        root = doc.body;
      }
      if (!root) return { error: `nothing matches ${msg.selector}` };
      let text;
      let capped = false;
      if (msg.mode === "outline") {
        const o = outline(root);
        text = o.text;
        capped = o.capped;
      } else if (msg.mode === "html") text = html(root);
      else text = textOf(root, newWalk());
      // `truncated` is for result caps only (a cut label says `…` in place).
      const truncated = capped || text.length > max;
      return {
        value: { url: doc.location?.href, title: doc.title, text: text.slice(0, max), truncated },
      };
    }

    // The act carries the facts the user approved (`expect`, from the probe):
    // a reflow under x,y or page JS rewriting href / form action while the
    // ask was open must not act on something else (Review B5 finding 2).
    function sameFacts(a, b) {
      const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
      for (const k of keys) if (a[k] !== b[k]) return false;
      return true;
    }
    function changed(msg, f) {
      if (msg.probe || msg.expect === undefined || sameFacts(f, msg.expect)) return undefined;
      return {
        error:
          "the target changed since it was checked (page reflow or rewrite): nothing was done — read the tab again and retry",
      };
    }

    function click(msg) {
      const r = resolve(msg);
      if (r.error) return r;
      const f = facts(r.el);
      if (msg.probe) return { value: { facts: f } };
      const moved = changed(msg, f);
      if (moved) return moved;
      r.el.click();
      return { value: { facts: f, clicked: true } };
    }

    function type(msg) {
      const r = resolve(msg);
      if (r.error) return r;
      const el = r.el;
      const f = facts(el);
      if (msg.probe) return { value: { facts: f } };
      const moved = changed(msg, f);
      if (moved) return moved;
      if (el.isContentEditable) {
        el.textContent = msg.text;
      } else if ("value" in el) {
        el.focus?.();
        el.value = msg.text;
      } else {
        return { error: "that element does not take text" };
      }
      // Composed, as native ones are: the component's outer listeners must hear them.
      el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      if (msg.submit) {
        const form = el.form ?? el.closest?.("form");
        if (form?.requestSubmit) form.requestSubmit();
        else
          el.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", bubbles: true, composed: true }),
          );
      }
      const shown = isPassword(el)
        ? "•".repeat(Math.min(msg.text.length, 12))
        : msg.text.slice(0, 200);
      return { value: { facts: f, typed: shown } };
    }

    /** The page's vertical position and its range, from whichever API it has. */
    function scrollState() {
      const se = doc.scrollingElement;
      const view = doc.defaultView;
      const y = typeof se?.scrollTop === "number" ? se.scrollTop : Number(view?.scrollY ?? 0);
      const max = Math.max(0, Number(se?.scrollHeight ?? 0) - Number(view?.innerHeight ?? 0));
      return { y, max };
    }

    // docs/feat/browser-act.md: a scroll moves THIS page's viewport and nothing
    // else, so it never asks. `moved` is reported honestly (0 = nothing moved:
    // an inner-scroller app that scrolls its own container, not the page).
    function scroll(msg) {
      const before = scrollState();
      if (msg.ref !== undefined) {
        const r = resolve(msg);
        if (r.error) return r;
        if (typeof r.el.scrollIntoView !== "function") {
          return { error: "this page cannot scroll to an element" };
        }
        r.el.scrollIntoView({ block: "center", inline: "nearest" });
      } else {
        const se = doc.scrollingElement;
        const view = doc.defaultView;
        const pages = Math.min(10, Math.max(0.1, Number(msg.pages ?? 1)));
        const step = Math.max(1, Math.round(Number(view?.innerHeight ?? 0))) * pages;
        const to = msg.to ?? "down";
        const want =
          to === "top"
            ? 0
            : to === "bottom"
              ? before.max
              : to === "up"
                ? before.y - step
                : before.y + step;
        const top = Math.max(0, Math.min(before.max, want));
        if (typeof se?.scrollTo === "function") se.scrollTo({ top });
        else if (typeof view?.scrollTo === "function") view.scrollTo(0, top);
        else return { error: "this page has nothing to scroll" };
      }
      const after = scrollState();
      const y = Math.round(after.y);
      const maxY = Math.round(after.max);
      return {
        value: { y, maxY, moved: y - Math.round(before.y), atTop: y <= 0, atBottom: maxY - y <= 1 },
      };
    }

    return {
      handle(msg) {
        // A throw escaping here becomes Chrome's opaque listener error and is
        // misread as «the page does not answer» (owner report 2026-12-08).
        try {
          if (msg.kind === "read") return read(msg);
          if (msg.kind === "click") return click(msg);
          if (msg.kind === "type") return type(msg);
          if (msg.kind === "scroll") return scroll(msg);
          if (msg.kind === "console") return { value: log.list(msg.cursor ?? 0) };
          return { error: `unknown page op ${msg.kind}` };
        } catch (e) {
          return { error: String(e?.message ?? e) };
        }
      },
    };
  }

  globalThis.__tentacleCreatePage = createPage;
  globalThis.__tentacleCreateLog = createLog;
  if (typeof chrome !== "undefined" && chrome.runtime?.onMessage && globalThis.document) {
    if (!globalThis.__tentaclePage) {
      const log = createLog();
      globalThis.document.addEventListener("__tentacle_console", (e) => {
        try {
          log.push(JSON.parse(String(e.detail)));
        } catch {
          // not ours
        }
      });
      globalThis.addEventListener("error", (e) => {
        if (!log.hooked) {
          log.push({ level: "exception", text: e.message, stack: `${e.filename}:${e.lineno}` });
        }
      });
      globalThis.addEventListener("unhandledrejection", (e) => {
        if (!log.hooked) log.push({ level: "rejection", text: String(e.reason) });
      });
      globalThis.__tentaclePage = createPage(globalThis.document, log);
      chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
        if (msg?.target !== "tentacle-page") return false;
        reply(globalThis.__tentaclePage.handle(msg));
        return false;
      });
    }
  }
})();
