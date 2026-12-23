// Page-side logic (content script). A classic script (content scripts cannot be
// ES modules), so it publishes `createPage` on globalThis; `content.js`-style
// installation is at the bottom and runs only inside Chrome. Pure over an
// injected `doc`, so the unit tests drive it with a fake DOM.
(() => {
  const MAX_DEFAULT = 20000;
  const OUTLINE_MAX = 400;
  // E6a (docs/feat/browser-overlays.md): the overlay block is a read state of
  // its own. Geometry or aria finds a wall — never its words; the text and the
  // buttons are copied only once it is found. A label never creates a block.
  const OVERLAY_MAX = 2;
  const OVERLAY_TEXT = 160;
  const OVERLAY_BUTTONS = 8;
  const OVERLAY_SKIP = new Set(["SCRIPT", "STYLE", "HEAD", "META", "LINK", "BODY", "HTML"]);
  const ARIA_WALL = '[aria-modal="true"],[role="dialog"],[role="alertdialog"],dialog[open]';
  const CMP_ROOTS = {
    onetrust: "#onetrust-consent-sdk",
    didomi: "#didomi-host",
    iubenda: "#iubenda-cs-banner,.iubenda-cs-container",
    quantcast: "#qc-cmp2-container",
    sourcepoint: "[id^=sp_message_container],iframe[id^=sp_message_iframe]",
    usercentrics: "#usercentrics-root",
    cookiebot: "#CybotCookiebotDialog",
    trustarc: "#truste-consent-track",
    cmpbox: "#cmpbox",
  };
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
    // One instance per document (the guard at the bottom): this names the
    // document a screenshot's view and an outline cursor belong to.
    const nonce =
      globalThis.crypto?.randomUUID?.().replaceAll("-", "").slice(0, 12) ??
      Math.random().toString(36).slice(2, 14);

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

    /** Every element of the composed tree, interactive or not (E6a's detector). */
    function* allWalk(tree) {
      for (const el of tree.querySelectorAll?.("*") ?? []) {
        yield el;
        if (el.shadowRoot) yield* allWalk(el.shadowRoot);
      }
    }

    /** The parent in the composed tree: a shadow root has no parentElement, its host does. */
    function composedParent(node) {
      return node.parentElement ?? node.getRootNode?.()?.host ?? null;
    }

    /** `maybeParent` is `el` or one of its composed ancestors (crosses a shadow root). */
    function composedContains(maybeParent, el) {
      for (let node = el, i = 0; node && i < 10000; i++) {
        if (node === maybeParent) return true;
        node = composedParent(node);
      }
      return false;
    }

    /**
     * Per-read memo: does this subtree need the flat-tree walk (a shadow root, a
     * slot, or a dropped overlay wall the body must skip by identity)?
     */
    function newWalk(dropped) {
      const memo = new WeakMap();
      function needsWalk(el) {
        const known = memo.get(el);
        if (known !== undefined) return known;
        let need = Boolean(el.shadowRoot) || String(el.tagName || "").toUpperCase() === "SLOT";
        if (!need && dropped) need = dropped.some((wall) => composedContains(el, wall));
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

    function flatText(node, owner, needsWalk, protect, dropped) {
      let out = "";
      for (const child of flatChildren(node))
        out += childText(child, owner, needsWalk, protect, dropped);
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
    function childText(node, owner, needsWalk, protect, dropped) {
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
      // A reported overlay wall is in the block, not in the body (E6a design 4).
      if (dropped?.includes(node)) return "";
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
        ? flatText(node, node, needsWalk, protect, dropped)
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

    /**
     * Today's `innerText`, or the composed flat-tree text when a boundary is
     * inside. `dropped` walls read as "" (their text is in the overlay block).
     */
    function textOf(el, needsWalk, dropped) {
      if (!needsWalk(el) && styleOf(el)?.display !== "contents") return textIn(el);
      const { protect, restore } = newProtector();
      return restore(tidy(flatText(el, el, needsWalk, protect, dropped)));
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

    // ---- E6a: overlays as a first-class read state ----------------------------
    // Found by geometry or aria (never by text), reported in the block, and
    // dropped from the body by identity. Every helper degrades to "no wall"
    // when the API it wants is absent: a read must never throw.

    /** Visible to the user: rendered, and not a fully transparent element. */
    function wallShown(el, style) {
      if (!isVisible(el)) return false;
      if (typeof el.checkVisibility === "function") {
        try {
          return el.checkVisibility({ checkOpacity: true }) !== false;
        } catch {
          // keep the geometric answer
        }
      }
      return String(style?.opacity ?? "1") !== "0";
    }

    /** The part of the viewport a rect covers, 0..1. */
    function coverOf(rect, vw, vh) {
      const ix = Math.max(0, Math.min(rect.right, vw) - Math.max(rect.left, 0));
      const iy = Math.max(0, Math.min(rect.bottom, vh) - Math.max(rect.top, 0));
      return (ix * iy) / (vw * vh);
    }

    /** The page-level labels of a wall: a scroll lock, and known CMP roots. */
    function overlayLabels(vh) {
      const labels = [];
      const htmlStyle = styleOf(doc.documentElement);
      const bodyStyle = styleOf(doc.body);
      const locked =
        htmlStyle?.overflow === "hidden" ||
        htmlStyle?.overflowY === "hidden" ||
        bodyStyle?.overflow === "hidden" ||
        bodyStyle?.overflowY === "hidden" ||
        bodyStyle?.position === "fixed";
      if (locked && Number(doc.documentElement?.scrollHeight ?? 0) > vh * 1.3) {
        labels.push("scroll locked");
      }
      for (const [name, sel] of Object.entries(CMP_ROOTS)) {
        let el = null;
        try {
          el = doc.querySelector?.(sel) ?? null;
        } catch {
          el = null;
        }
        if (!el || !isVisible(el)) continue;
        const rect = el.getBoundingClientRect?.();
        if (!rect || !(rect.width > 0) || !(rect.height > 0)) continue;
        labels.push(name);
      }
      return labels;
    }

    /** The walls of the PAGE (not of the read's root): a selector read is blocked too. */
    function detectedWalls() {
      const tree = doc.documentElement ?? doc.body;
      const vw = Number(doc.defaultView?.innerWidth ?? 0);
      const vh = Number(doc.defaultView?.innerHeight ?? 0);
      if (!tree || !(vw > 0) || !(vh > 0)) return { walls: [], labels: [] };
      const walk = newWalk();
      const cands = [];
      for (const el of allWalk(tree)) {
        // html/body are never the wall: a scroll lock sets body{position:fixed}.
        if (OVERLAY_SKIP.has(String(el.tagName || "").toUpperCase())) continue;
        const style = styleOf(el);
        const position = style?.position;
        // Fix round 1: `sticky` is a column that scrolls with the page, not a
        // modal — only `fixed` can cover (a sticky bottom bar is still a bar).
        const fixed = position === "fixed";
        const sticky = position === "sticky";
        let aria = false;
        try {
          aria = el.matches?.(ARIA_WALL) === true;
        } catch {
          aria = false;
        }
        if (!fixed && !sticky && !aria) continue;
        if (!wallShown(el, style)) continue;
        const rect = el.getBoundingClientRect?.();
        if (!rect) continue;
        const cover = coverOf(rect, vw, vh);
        let kind = "";
        if (fixed && cover >= 0.4) kind = "modal";
        else if (
          (fixed || sticky) &&
          cover >= 0.05 &&
          rect.width >= 0.9 * vw &&
          rect.bottom >= vh - 2
        )
          kind = "bar";
        else if (aria && cover >= 0.05) kind = "aria";
        if (kind === "") continue;
        const text = String(textOf(el, walk)).replace(/\s+/g, " ").trim();
        const iframe =
          String(el.tagName || "").toUpperCase() === "IFRAME" ||
          Boolean(el.querySelector?.("iframe"));
        cands.push({
          el,
          kind,
          cover: Math.round(cover * 100),
          z: Number.parseInt(style?.zIndex ?? "", 10) || 0,
          text,
          iframe,
          // A bare scrim (no text, no iframe) is a signal, not a wall — fix 2
          // of the eval (the Zalando false positive).
          scrim: cover >= 0.9 && text.length < 20 && !iframe,
        });
      }
      // Outermost only: a candidate inside another is the same wall.
      const outer = cands.filter(
        (a) => !cands.some((b) => b !== a && composedContains(b.el, a.el)),
      );
      const rank = { modal: 3, aria: 2, bar: 1 };
      const walls = outer
        .filter((w) => !w.scrim)
        .sort((a, b) => rank[b.kind] - rank[a.kind] || b.cover - a.cover || b.z - a.z);
      return { walls, labels: overlayLabels(vh) };
    }

    /** The controls listed in a wall's block line (the outline's own filters). */
    function* wallControls(wall) {
      for (const tree of wall.shadowRoot ? [wall.shadowRoot, wall] : [wall]) {
        for (const el of treeWalk(tree)) {
          if (el === wall) continue;
          if (el.hidden || el.getAttribute?.("aria-hidden") === "true") continue;
          if (el.getAttribute?.("type") === "hidden") continue;
          if (!isVisible(el)) continue;
          yield el;
        }
      }
    }

    /** A link, as opposed to a control that acts (a button, a select…). */
    function isLinkControl(el) {
      return String(el.tagName || "").toUpperCase() === "A" || el.getAttribute?.("role") === "link";
    }

    /** The header + quoted text + button refs of one wall, as lines. */
    function overlayLines(wall, labels, walk) {
      const bits = [wall.kind, `covers ${wall.cover}% of the viewport`, ...labels];
      if (wall.iframe) bits.push("in an iframe: its buttons are NOT reachable");
      const lines = [
        `⚠ blocked by an overlay (${bits.join(" · ")})`,
        `"${clip(wall.text, OVERLAY_TEXT)}"`,
      ];
      if (wall.iframe) return lines;
      // Fix round 1: the cap must not eat the ACTIONS. A privacy wall opens with
      // policy links (often more than the cap); rank every acting control before
      // every link, so «Reject all» is listed even behind eight of them.
      const acts = [];
      const links = [];
      for (const el of wallControls(wall.el)) (isLinkControl(el) ? links : acts).push(el);
      const controls = [];
      let more = 0;
      for (const el of [...acts, ...links]) {
        if (controls.length >= OVERLAY_BUTTONS) {
          more++;
          continue;
        }
        const type = el.getAttribute?.("type");
        controls.push(
          `${refOf(el)} ${tagOf(el)}${type ? `[${type}]` : ""} "${clip(ownName(el, walk), 60)}"`,
        );
      }
      if (controls.length > 0) {
        lines.push(
          `${controls.join(" ")}${more > 0 ? ` +${more} more controls in the overlay` : ""}`,
        );
      }
      return lines;
    }

    /** The block prepended to every read, FIRST and exempt from `maxChars`. */
    function overlayBlock(walls, labels, total) {
      if (walls.length === 0) return "";
      const walk = newWalk();
      const lines = [];
      for (const wall of walls) lines.push(...overlayLines(wall, labels, walk));
      if (total > walls.length) lines.push(`+${total - walls.length} more overlays not shown`);
      return `${lines.join("\n")}\n`;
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
        // docs/feat/browser-asks-simplify.md D2/K2: the act's own site, and the
        // per-form key of a secret field's yes — this document's nonce (drawn
        // here, in the isolated world: never the page's) + the form's index.
        ...(doc.location?.href ? { page: String(doc.location.href) } : {}),
        ...(formIndex(form) >= 0 ? { form: `${nonce}.${formIndex(form)}` } : {}),
      };
    }

    /** The form's index in `document.forms`, or -1 (none, or one outside this document). */
    function formIndex(form) {
      if (!form || !doc.forms) return -1;
      return Array.prototype.indexOf.call(doc.forms, form);
    }

    /** What the daemon maps a screenshot's pixels with (docs/fix/browser-click-coords.md). */
    function view() {
      const v = doc.defaultView;
      return {
        doc: nonce,
        w: Number(v?.innerWidth ?? 0),
        h: Number(v?.innerHeight ?? 0),
        sx: Number(v?.scrollX ?? 0),
        sy: Number(v?.scrollY ?? 0),
        dpr: Number(v?.devicePixelRatio ?? 1),
        vv: Number(v?.visualViewport?.scale ?? 1),
      };
    }

    /** Why the view of a screenshot is no longer this one (D3), or "" when it still is. */
    function viewChanged(shot) {
      const now = view();
      const since = `since ${shot.shot ? `screenshot ${shot.shot}` : "that screenshot"}`;
      const retry = "take a new browser_shot or pass a ref";
      if (shot.doc !== now.doc) return `the page navigated or reloaded ${since}: ${retry}`;
      if (shot.w !== now.w || shot.h !== now.h) return `the page was resized ${since}: ${retry}`;
      if (Math.abs(shot.sx - now.sx) > 1 || Math.abs(shot.sy - now.sy) > 1) {
        return `the page scrolled ${since}: ${retry}`;
      }
      return "";
    }

    function resolve(msg) {
      if (msg.ref !== undefined) {
        const el = refs.get(msg.ref);
        if (!el && refs.size === 0) {
          return {
            error: `ref ${msg.ref} is from a previous page (it navigated or reloaded): refs are per page — read the outline again`,
          };
        }
        if (!el || el.isConnected === false) {
          return {
            error: `ref ${msg.ref} is gone (the element was removed or the page changed): read the outline again`,
          };
        }
        return { el };
      }
      if (typeof msg.x === "number" && typeof msg.y === "number") {
        // x,y are only ever sent mapped from a screenshot, with its view.
        if (typeof msg.view !== "object" || msg.view === null) {
          return { error: "x,y need the view of a browser_shot (update tentacle): pass a ref" };
        }
        const why = viewChanged(msg.view);
        if (why) return { error: why };
        const el = doc.elementFromPoint?.(msg.x, msg.y);
        return el ? { el } : { error: "nothing at those coordinates" };
      }
      return { error: "click needs a ref or x,y" };
    }

    /** A short stable hash of the selector a cursor was made for ("" = the body). */
    function selHash(selector) {
      let h = 5381;
      for (const c of String(selector ?? "")) h = ((h * 33) ^ c.charCodeAt(0)) >>> 0;
      return h.toString(36);
    }

    /** `<nonce>.<selhash>.<offset>` → the offset, or the refusal (D5). */
    function cursorOffset(cursor, selector) {
      const parts = String(cursor).split(".");
      const offset = Number(parts[2]);
      if (parts.length !== 3 || !Number.isInteger(offset) || offset < 0) {
        return { error: "not an outline cursor: read the outline without cursor" };
      }
      if (parts[0] !== nonce) {
        return {
          error:
            "that cursor is from a previous page (it navigated): read the outline without cursor",
        };
      }
      if (parts[1] !== selHash(selector)) {
        return {
          error: "that cursor belongs to another selector: pass the same selector, or no cursor",
        };
      }
      return { offset };
    }

    /** Room kept for the page header, so it never pushes the page past `maxChars`. */
    const OUTLINE_HEADER_ROOM = 200;

    /**
     * One page of the outline: skip `offset` listed elements, then list until
     * OUTLINE_MAX lines or `budget` chars (at least one line, so a cursor always
     * advances), counting on to the total. The header comes FIRST.
     */
    function outline(root, dropped, { offset = 0, budget = Number.POSITIVE_INFINITY, paged }) {
      const lines = [];
      const walk = newWalk();
      const room = budget - OUTLINE_HEADER_ROOM;
      let used = 0;
      let total = 0;
      let full = false;
      // A selector pointing at a host reads its shadow content too.
      for (const tree of root.shadowRoot ? [root.shadowRoot, root] : [root]) {
        for (const el of treeWalk(tree)) {
          if (el.hidden || el.getAttribute?.("aria-hidden") === "true") continue;
          if (el.getAttribute?.("type") === "hidden") continue;
          // A dropped wall's controls are in the block: not listed, not counted.
          if (dropped?.some((wall) => wall !== el && composedContains(wall, el))) continue;
          if (!isVisible(el)) continue;
          total++;
          // Walk on past the page to count what is left.
          if (total <= offset || full) continue;
          const type = el.getAttribute?.("type");
          const line = `${refOf(el)} ${tagOf(el)}${type ? `[${type}]` : ""} "${clip(ownName(el, walk), 80)}"`;
          if (lines.length > 0 && used + line.length + 1 > room) {
            full = true;
            continue;
          }
          lines.push(line);
          used += line.length + 1;
          if (lines.length >= OUTLINE_MAX) full = true;
        }
      }
      const end = offset + lines.length;
      const more = total - end;
      const page = {
        from: lines.length > 0 ? offset + 1 : offset,
        to: end,
        total,
        ...(more > 0 ? { next: `${nonce}.${paged.sel}.${end}` } : {}),
      };
      let header = "";
      if (lines.length === 0 && paged.cursor) {
        header = `[outline: no more elements (${total})]`;
      } else if (more > 0) {
        header = `[outline: elements ${page.from}–${end} of ${total}; ${more} more — pass cursor "${page.next}"]`;
      } else if (paged.cursor) {
        header = `[outline: elements ${page.from}–${end} of ${total}]`;
      }
      // Between pages a same-document change can shift elements (refs stay valid).
      if (header && paged.cursor) header += " (if the page changed, elements may shift)";
      if (header) lines.unshift(header);
      return { text: lines.join("\n"), more: more > 0, page };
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
        // `body` may be null while parsing (an explicit error then, not an empty
        // read) or in a loaded document with none (XML, SVG).
        root =
          doc.body ??
          doc.querySelector("body") ??
          (doc.readyState === "loading" ? null : doc.documentElement);
      }
      if (!root) {
        const why = msg.selector
          ? `nothing matches ${msg.selector}`
          : "the page has no body yet — read it again in a moment";
        return { error: why };
      }
      // The wall is found first: its block comes FIRST (exempt from `maxChars`),
      // and the walls it reports are dropped from the body by identity. A wall
      // that is the read's own root (or holds it) is reported, never dropped.
      const det = detectedWalls();
      const reported = det.walls.slice(0, OVERLAY_MAX);
      const dropped = reported
        .filter((wall) => composedContains(root, wall.el) && !composedContains(wall.el, root))
        .map((wall) => wall.el);
      const block = overlayBlock(reported, det.labels, det.walls.length);
      const budget = Math.max(0, max - block.length);
      if (msg.mode === "outline") {
        // D5: the walk honours the budget itself, so nothing is cut and lost.
        let offset = 0;
        if (msg.cursor !== undefined) {
          const c = cursorOffset(msg.cursor, msg.selector);
          if (c.error) return c;
          offset = c.offset;
        }
        const paged = { sel: selHash(msg.selector), cursor: msg.cursor !== undefined };
        const o = outline(root, dropped, { offset, budget, paged });
        if (o.page.total < offset) {
          return {
            error: "the page shrank since that cursor: read the outline again without cursor",
          };
        }
        return {
          value: {
            url: doc.location?.href,
            title: doc.title,
            text: block + o.text,
            truncated: o.more,
            outline: o.page,
          },
        };
      }
      const text = msg.mode === "html" ? html(root) : textOf(root, newWalk(dropped), dropped);
      // `truncated` is for result caps only (a cut label says `…` in place).
      return {
        value: {
          url: doc.location?.href,
          title: doc.title,
          text: block + text.slice(0, budget),
          truncated: text.length > budget,
        },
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

    /** Why this target must not be typed into (Finding 1), or "" when it can. */
    function typeRefusal(el) {
      if (el.disabled) return "that field is disabled: nothing typed";
      if (el.readOnly && !el.isContentEditable) return "that field is read-only: nothing typed";
      const rects = el.getClientRects?.();
      const rect = el.getBoundingClientRect?.();
      const noRects = Array.isArray(rects) && rects.length === 0;
      const collapsed = rect ? rect.width === 0 && rect.height === 0 : false;
      if (!noRects && !collapsed) return "";
      return "that field is not visible (0×0, likely a hidden template): nothing typed — read the tab again and pick the visible one";
    }

    /** The document's active element, through open shadow roots (a component's field). */
    function deepActive() {
      let a = doc.activeElement ?? null;
      for (let i = 0; a?.shadowRoot?.activeElement && i < 50; i++) {
        a = a.shadowRoot.activeElement;
      }
      return a;
    }

    /** Focus `el` and select its whole content, so trusted keys REPLACE it. */
    function focusForTyping(el) {
      try {
        el.focus?.();
      } catch {
        // not focusable: `focused` below says so
      }
      try {
        if (el.isContentEditable) {
          const sel = doc.defaultView?.getSelection?.();
          const range = doc.createRange?.();
          if (sel && range) {
            range.selectNodeContents(el);
            sel.removeAllRanges();
            sel.addRange(range);
          }
        } else {
          el.select?.();
        }
      } catch {
        // a number/email input throws from select(): the caret is enough
      }
      return deepActive() === el;
    }

    /** What the field holds now, compared with what was typed (`landed`). */
    function fieldText(el) {
      if (el.isContentEditable) return String(el.textContent ?? "");
      return "value" in el ? String(el.value ?? "") : "";
    }

    function type(msg) {
      const r = resolve(msg);
      if (r.error) return r;
      const el = r.el;
      const f = facts(el);
      // Finding 1 (docs/fix/browser-type-real-input.md): a readonly, disabled or
      // 0x0 target (a hidden template input) was written into and reported as a
      // success. Refuse BEFORE the probe, so the daemon raises no ask.
      const refused = typeRefusal(el);
      if (refused !== "") return { error: refused };
      if (msg.probe) return { value: { facts: f } };
      const moved = changed(msg, f);
      if (moved) return moved;
      const shown = (text) =>
        isPassword(el)
          ? "•".repeat(Math.min(String(text ?? "").length, 12))
          : String(text ?? "").slice(0, 200);
      // Step 0: a key-listening widget needs a focused field whose content is
      // SELECTED (so the trusted keys replace it), and says whether it landed.
      if (msg.phase === "focus") {
        // A newline is only a key where the field can hold one: on a plain
        // input Enter would submit the form (Review round 1).
        const tag = String(el.tagName || "").toUpperCase();
        return {
          value: {
            facts: f,
            focused: focusForTyping(el),
            multiline: el.isContentEditable === true || tag === "TEXTAREA",
          },
        };
      }
      if (msg.phase === "check") {
        return {
          value: {
            facts: f,
            typed: shown(msg.text),
            landed: fieldText(el) === String(msg.text ?? ""),
          },
        };
      }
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
      return { value: { facts: f, typed: shown(msg.text) } };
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
        // `instant` overrides CSS `scroll-behavior: smooth` (even !important):
        // the position read right after is the real one (D4).
        r.el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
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
        if (typeof se?.scrollTo === "function") se.scrollTo({ top, behavior: "instant" });
        else if (typeof view?.scrollTo === "function") view.scrollTo({ top, behavior: "instant" });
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
          if (msg.kind === "view") return { value: view() };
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
      // E3: the hook saw a dialog open; tell the worker before it blocks us.
      globalThis.document.addEventListener("__tentacle_dialog", (e) => {
        try {
          const d = JSON.parse(String(e.detail));
          const sent = chrome.runtime.sendMessage({
            target: "tentacle-bg",
            kind: "dialog",
            type: String(d.type),
            text: String(d.text ?? ""),
          });
          sent?.catch?.(() => {});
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
