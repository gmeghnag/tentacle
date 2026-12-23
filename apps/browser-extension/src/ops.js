// Extension-side op handling over an injected `chrome` + `send` (native port),
// so every branch is unit-tested with a fake chrome. The hub arbitrates
// ownership; this layer still refuses what Chrome would let through but we must
// not touch (extension pages, chrome://, non-http(s)), and it reports facts —
// the decision to ask is the daemon's (docs/feat/browser-inspect.md §5).
import { groupLabel } from "./labels.js";
import { typeBudgetMs, typePlan } from "./typing.js";
export const DEBUGGER_IDLE_MS = 10 * 60 * 1000;

// E3 (docs/feat/browser-action-outcomes.md D2): every wait is bounded, the act
// path in total ≤ 12 s, well under the hub's 30 s per-op timeout.
/** `open`: wait for the tab's `status: "complete"` (≈ window load, D1). */
export const OPEN_LOAD_MS = 8000;
/** An act: the page's reply (a modal dialog blocks it). */
export const ACT_REPLY_MS = 3000;
/** A shot's view measure: a page blocked by a dialog never answers (the picture still goes). */
export const VIEW_REPLY_MS = 2000;
/** After an act: time for a navigation / new tab / dialog to start (measured 193–446 ms). */
export const SETTLE_MS = 700;
/** After a navigation started: wait for `complete`. */
export const ACT_LOAD_MS = 8000;

export function isTouchable(url) {
  return typeof url === "string" && /^https?:\/\//i.test(url);
}

/** A response body the daemon may see: text ≤ 1 MiB; binary only as size + sha256. */
export const BODY_MAX_CHARS = 1024 * 1024;

/** Chrome's wording for a tab with no content script; anything else is the page's own error. */
const NO_RECEIVER = /Receiving end does not exist|Could not establish connection/i;

/** Chrome's wording for a tab that shows its own error/warning page (no content script can run). */
const ERROR_PAGE = /showing error page/i;

/** Chrome's wording when the page unloads before it replies: the act may have run. */
const PORT_CLOSED = /message port closed/i;
const ERROR_PAGE_MESSAGE =
  "this tab shows a Chrome error or warning page (e.g. an untrusted certificate or a network error), not the site — tentacle cannot read or act on it; ask the user to open the site in that tab (or trust the certificate) and try again";

const toBytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
function toBase64(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

/** Downscale a JPEG to `maxEdge` in the worker (OffscreenCanvas); unchanged when it fits or cannot. */
export async function scaleJpeg(b64, maxEdge) {
  if (
    !maxEdge ||
    typeof OffscreenCanvas === "undefined" ||
    typeof createImageBitmap !== "function"
  ) {
    return b64;
  }
  const bmp = await createImageBitmap(new Blob([toBytes(b64)], { type: "image/jpeg" }));
  const k = maxEdge / Math.max(bmp.width, bmp.height);
  if (k >= 1) return b64;
  const canvas = new OffscreenCanvas(
    Math.max(1, Math.round(bmp.width * k)),
    Math.max(1, Math.round(bmp.height * k)),
  );
  canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
  const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.8 });
  return toBase64(new Uint8Array(await blob.arrayBuffer()));
}

export function createOps({
  chrome,
  send,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  scale = scaleJpeg,
}) {
  const sessions = new Map(); // sessionUid -> { title, groupId?, tabs:Set }
  const tabSession = new Map(); // tabId -> sessionUid
  const attached = new Map(); // tabId -> idle timer
  const tracing = new Set(); // tabIds the session asked to trace
  const declined = new Set(); // tabIds whose user cancelled the debugging bar (U1)
  const handed = new Set(); // tabIds the user handed over (closing releases, never closes)
  // «Ferma» (docs/feat/browser-asks-simplify.md R2-1): each press moves it on, so
  // a type that began before stops sending keys. It remembers nothing else.
  let stops = 0;

  const fail = (error) => ({ ok: false, error });
  const ok = (result) => ({ ok: true, result });

  async function touchable(tab) {
    let t;
    try {
      t = await chrome.tabs.get(tab);
    } catch {
      return { error: "the user closed this tab" };
    }
    // `||`: a new tab that has not committed has `url: ""`, its target in `pendingUrl`.
    const url = t.url || t.pendingUrl;
    if (!isTouchable(url)) {
      if (t.status === "loading" && (!url || url === "about:blank")) {
        return { error: "this tab is still loading — read it again in a moment" };
      }
      return { error: "this page cannot be read (browser or extension page)" };
    }
    return { tab: t };
  }

  async function pageOp(tab, msg) {
    const g = await touchable(tab);
    if (g.error) return fail(g.error);
    let reply;
    try {
      reply = await chrome.tabs.sendMessage(tab, { target: "tentacle-page", ...msg });
    } catch (e) {
      const message = String(e?.message ?? e);
      // An error page is not the site: say so, and never try to get past a warning.
      if (ERROR_PAGE.test(message)) return fail(ERROR_PAGE_MESSAGE);
      // Only a missing receiver means the tab predates the extension. Any other
      // error is the page's real answer: return it, never re-inject over it.
      if (!NO_RECEIVER.test(message)) return fail(message);
      // Tab opened before the extension: inject the content script once.
      try {
        await chrome.scripting.executeScript({ target: { tabId: tab }, files: ["src/page.js"] });
        reply = await chrome.tabs.sendMessage(tab, { target: "tentacle-page", ...msg });
      } catch (e) {
        const retry = String(e?.message ?? e);
        if (ERROR_PAGE.test(retry)) return fail(ERROR_PAGE_MESSAGE);
        return fail(`the page does not answer: ${retry}`);
      }
    }
    if (!reply || reply.error) return fail(reply?.error ?? "the page did not answer");
    touch(tab);
    return ok(reply.value);
  }

  async function group(session, tabId) {
    const s = sessions.get(session);
    if (!s) return;
    const groupId = await chrome.tabs.group(
      s.groupId === undefined ? { tabIds: [tabId] } : { tabIds: [tabId], groupId: s.groupId },
    );
    if (s.groupId === undefined) {
      s.groupId = groupId;
      await chrome.tabGroups.update(groupId, {
        title: groupLabel(s.title, session),
        color: "grey",
      });
    }
    s.tabs.add(tabId);
    tabSession.set(tabId, session);
  }

  // ---- E3: one tab watcher (docs/feat/browser-action-outcomes.md) -------------
  // Armed only inside an op the daemon sends AFTER its ask was answered yes, so
  // a wait here never sits in front of an ask. Every exit clears its timer and
  // leaves `watchers` (T6).

  const watchers = new Map(); // tabId -> Set<watcher>

  function watch(tab) {
    const w = {
      navigated: false,
      complete: false,
      closed: false,
      left: false,
      newTabs: [],
      dialog: undefined,
      wake: () => {},
    };
    if (!watchers.has(tab)) watchers.set(tab, new Set());
    watchers.get(tab).add(w);
    w.stop = () => {
      const set = watchers.get(tab);
      set?.delete(w);
      if (set?.size === 0) watchers.delete(tab);
    };
    return w;
  }

  function notify(tab, change) {
    for (const w of watchers.get(tab) ?? []) {
      change(w);
      w.wake();
    }
  }

  /** Resolve `true` once `cond(w)` holds (re-checked on every event), `false` at `ms`. */
  function until(w, cond, ms) {
    if (cond(w)) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = setTimer(() => {
        w.wake = () => {};
        resolve(false);
      }, ms);
      w.wake = () => {
        if (!cond(w)) return;
        clearTimer(timer);
        w.wake = () => {};
        resolve(true);
      };
    });
  }

  const gone = (w) => w.closed || w.left;

  async function finalTab(tab) {
    try {
      return await chrome.tabs.get(tab);
    } catch {
      return undefined;
    }
  }

  /** The tab's final url/title; a tab gone meanwhile has none. */
  async function finalOf(tab) {
    const t = await finalTab(tab);
    return t && { url: t.url ?? t.pendingUrl ?? "", title: t.title ?? "" };
  }

  async function open(op) {
    if (!isTouchable(op.url)) return fail("only http(s) pages can be opened");
    const s = sessions.get(op.sessionUid);
    if (!s) return fail("this session has not claimed the browser");
    let tab;
    let w;
    try {
      if (op.tab !== undefined) {
        // Armed first: the navigation's events may come before `update` resolves.
        w = watch(op.tab);
        tab = await chrome.tabs.update(op.tab, { url: op.url });
      } else {
        tab = await chrome.tabs.create({ url: op.url, active: false });
        w = watch(tab.id);
        // A fresh tab: its `complete` may have fired before the watcher existed.
        w.navigated = true;
        w.complete = (await finalTab(tab.id))?.status === "complete";
        await group(op.sessionUid, tab.id);
        // Its first `loading` may have fired before the tab was ours.
        void hookConsole(tab.id);
      }
      const loaded = await until(w, (x) => (x.navigated && x.complete) || gone(x), OPEN_LOAD_MS);
      const end = await finalOf(tab.id);
      return ok({
        tab: tab.id,
        url: end?.url || tab.pendingUrl || tab.url || op.url,
        title: end?.title ?? tab.title ?? "",
        loading: !loaded || !w.complete,
      });
    } finally {
      w?.stop();
    }
  }

  /** What the act led to, in the order it matters to the model. */
  async function outcomesOf(tab, w) {
    if (w.left) return [{ kind: "left" }]; // the user's tab again: nothing of it
    if (w.closed) return [{ kind: "closed" }];
    const out = [];
    if (w.navigated) {
      const end = await finalOf(tab);
      if (end === undefined) out.push({ kind: "closed" });
      else out.push({ kind: "navigated", url: end.url, title: end.title, loading: !w.complete });
    }
    for (const t of w.newTabs) out.push({ kind: "new-tab", ...t });
    if (w.dialog) out.push({ kind: "dialog", ...w.dialog });
    return out.length > 0 ? out : [{ kind: "none" }];
  }

  /**
   * `click` / `type` act (never the probe): the watcher is armed BEFORE the
   * message, the reply raced with `ACT_REPLY_MS`, then a navigation, new tab or
   * dialog gets `SETTLE_MS` to start and a navigation `ACT_LOAD_MS` to load. A
   * refused act (an error reply, nothing seen) waits for nothing.
   */
  async function act(op, perform) {
    const msg = { kind: op.op, ...op };
    if (op.probe) return pageOp(op.tab, msg);
    const w = watch(op.tab);
    try {
      let replied;
      const landed = (r) => {
        replied = r;
        w.wake();
      };
      const answer = (perform ? perform(op) : pageOp(op.tab, msg)).then(landed, (e) =>
        landed(fail(e?.message ?? String(e))),
      );
      void answer;
      // A type is focus → keys → check: the whole perform gets its own budget.
      const replyMs = op.op === "type" ? typeBudgetMs(op.text, ACT_REPLY_MS) : ACT_REPLY_MS;
      await until(w, (x) => replied !== undefined || x.dialog !== undefined || gone(x), replyMs);
      if (replied === undefined) {
        // No reply: a modal dialog blocks the page (seen by the hook, or not).
        if (!w.dialog && !gone(w)) return ok({ outcomes: [{ kind: "no-answer" }] });
        return ok({ outcomes: await outcomesOf(op.tab, w) });
      }
      // An error reply is the page's refusal (nothing acted), whatever the tab
      // did meanwhile — except Chrome's «port closed» while the tab navigated
      // or went away: the page unloaded before it could answer.
      if (!replied.ok && !(PORT_CLOSED.test(replied.error) && (w.navigated || gone(w)))) {
        return replied;
      }
      await until(
        w,
        (x) => x.navigated || x.newTabs.length > 0 || x.dialog !== undefined || gone(x),
        SETTLE_MS,
      );
      if (w.navigated && !w.complete && !gone(w)) {
        await until(w, (x) => x.complete || gone(x), ACT_LOAD_MS);
      }
      const value = replied.ok ? replied.result : {};
      return ok({ ...value, outcomes: await outcomesOf(op.tab, w) });
    } finally {
      w.stop();
    }
  }

  /**
   * `browser_type`, the trusted path (docs/fix/browser-type-real-input.md):
   * focus → per-char CDP keys → check, inside `act()`'s watcher window. The
   * decisions are `typing.js`'s; this only executes the plan, and falls back to
   * today's value path (said, with the reason) when keys cannot go there.
   */
  async function typeTrusted(op) {
    const pageOf = (phase) => {
      // The check is a READ-BACK: a widget rewriting its own field after the keys
      // is not the "target changed" refusal (that guard is for the action).
      if (phase === "check")
        return pageOp(op.tab, { ...op, kind: "type", phase, expect: undefined });
      return pageOp(op.tab, { kind: "type", ...op, phase });
    };
    const focus = await pageOf("focus");
    if (!focus.ok) return focus;
    const focused = focus.result?.focused === true;
    const wasAttached = attached.has(op.tab);
    let attachable = !declined.has(op.tab);
    if (attachable && focused && !wasAttached) {
      try {
        // No Network.enable: this attach exists only for the keystrokes below.
        await attach(op.tab, { network: false });
      } catch {
        attachable = false;
      }
    }
    const plan = typePlan({
      text: op.text,
      submit: op.submit === true,
      attachable,
      declined: declined.has(op.tab),
      focused,
      multiline: focus.result?.multiline === true,
    });
    const breaks = plan.droppedBreaks === undefined ? {} : { droppedBreaks: plan.droppedBreaks };
    if (plan.via === "value") {
      const r = await pageOf("value");
      if (!r.ok) return r;
      return ok({ ...r.result, via: "value", why: plan.why });
    }
    let interrupted;
    const began = stops;
    try {
      for (const c of plan.commands) {
        if (stops !== began) {
          // What was already typed stays in the field, as with Esc.
          interrupted = "stopped by the person (Ferma): part of the text may already be there";
          break;
        }
        await chrome.debugger.sendCommand({ tabId: op.tab }, c.method, c.params);
      }
    } catch {
      // Cancel mid-type: part of the text may be there — never retype it.
      interrupted = "interrupted (debugger cancelled): part of the text may already be there";
    } finally {
      // The infobar shows only for the type (Q4): detach, unless the tab was
      // ours already or a trace started meanwhile.
      if (!wasAttached && !tracing.has(op.tab)) await detach(op.tab);
    }
    const check = await pageOf("check");
    if (!check.ok) {
      // A submit's Enter may have NAVIGATED: the read-back cannot run on the new
      // page (Review round 1, MEDIUM). The keys were sent, so an error would make
      // the model resubmit a form that already went through — say how it typed
      // (landed unknown) and let the watcher's outcomes say where it ended up.
      return ok({
        facts: focus.result?.facts,
        via: "keys",
        ...(plan.bulk === true ? { bulk: true } : {}),
        ...(interrupted !== undefined ? { interrupted } : {}),
        ...breaks,
      });
    }
    return ok({
      ...check.result,
      landed: interrupted === undefined && check.result?.landed === true,
      via: "keys",
      ...(plan.bulk === true ? { bulk: true } : {}),
      ...(interrupted !== undefined ? { interrupted } : {}),
      ...breaks,
    });
  }

  function onTabCreated(t) {
    const opener = t?.openerTabId;
    if (opener === undefined || !watchers.has(opener)) return;
    const entry = { tab: t.id, url: t.pendingUrl ?? t.url ?? "" };
    notify(opener, (w) => w.newTabs.push(entry));
  }

  /** The MAIN hook's dialog report, honoured only from a tab a session owns. */
  function onDialog(tab, d) {
    if (!tabSession.has(tab)) return;
    const dialog = {
      type: ["alert", "confirm", "prompt"].includes(d?.type) ? d.type : "alert",
      text: String(d?.text ?? "").slice(0, 200),
    };
    notify(tab, (w) => {
      w.dialog = dialog;
    });
  }

  // ---- console: a MAIN-world hook, injected ONLY into owned tabs -----------------

  /** Idempotent (the hook guards itself); a page that refuses scripting just has no console capture. */
  async function hookConsole(tab) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab },
        world: "MAIN",
        injectImmediately: true,
        files: ["src/console-hook.js"],
      });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * A navigation in an owned tab starts a new document: hook it as early as we
   * can. A `groupId` change that takes an owned tab OUT of its session's group
   * is the user taking it back (§6): the session loses it like a closed tab.
   */
  function onTabUpdated(tab, info) {
    if (info?.groupId !== undefined && tabSession.has(tab)) {
      const s = sessions.get(tabSession.get(tab));
      if (s?.groupId !== info.groupId) {
        takeBack(tab);
        return;
      }
    }
    if (info?.status === "loading" && tabSession.has(tab)) void hookConsole(tab);
    if (info?.url !== undefined || info?.status === "loading") {
      notify(tab, (w) => {
        w.navigated = true;
        w.complete = false;
      });
    }
    if (info?.status === "complete") {
      notify(tab, (w) => {
        if (w.navigated) w.complete = true;
      });
    }
  }

  async function consoleOp(op) {
    const g = await touchable(op.tab);
    if (g.error) return fail(g.error);
    const hooked = await hookConsole(op.tab);
    const r = await pageOp(op.tab, { kind: "console", cursor: op.cursor ?? 0 });
    if (r.ok && !hooked) r.result = { ...r.result, hookFailed: true };
    return r;
  }

  // ---- screenshot: the visible tab without the debugger; a background one with it --

  /**
   * The page's view (docs/fix/browser-click-coords.md), or an error string;
   * never throws, and never waits past `VIEW_REPLY_MS` (a dialog blocks the page).
   */
  async function measure(tab) {
    let timer;
    const late = new Promise((resolve) => {
      timer = setTimer(
        () => resolve(`the page did not answer in ${VIEW_REPLY_MS} ms`),
        VIEW_REPLY_MS,
      );
    });
    const answer = (async () => {
      try {
        const r = await pageOp(tab, { kind: "view" });
        return r.ok && r.result && typeof r.result === "object" ? r.result : String(r.error);
      } catch (e) {
        return String(e?.message ?? e);
      }
    })();
    try {
      return await Promise.race([answer, late]);
    } finally {
      clearTimer(timer);
    }
  }

  /**
   * The view a shot's pixels map to: measured before AND after the capture,
   * kept only when both agree (a page that moved meanwhile is no mapping).
   */
  function viewOf(before, after) {
    if (typeof before === "string" || typeof after === "string") {
      const why = typeof before === "string" ? before : after;
      return { view: null, viewNote: `the page could not be measured (${why.slice(0, 80)})` };
    }
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      return { view: null, viewNote: "the page moved during the capture" };
    }
    return { view: before };
  }

  async function shot(op) {
    const g = await touchable(op.tab);
    if (g.error) return fail(g.error);
    const before = await measure(op.tab);
    let data;
    let via;
    if (g.tab.active) {
      const url = await chrome.tabs.captureVisibleTab(g.tab.windowId, {
        format: "jpeg",
        quality: 80,
      });
      data = String(url).replace(/^data:image\/jpeg;base64,/, "");
      via = "visible";
      // feat/never-capture-origins D9: `captureVisibleTab` photographs whatever
      // tab is in front, up to 2 s after `active` was read. If tab 5 is no
      // longer the active one, those pixels are another tab's (a vault the
      // person just switched to) — nothing comes back under tab 5's id.
      const now = await chrome.tabs.get(op.tab).catch(() => undefined);
      if (now === undefined || now.active !== true) {
        return fail("the user switched tabs during the capture — nothing was returned");
      }
    } else {
      try {
        await attach(op.tab);
      } catch (e) {
        return fail(`cannot capture this background tab: ${e?.message ?? e}`);
      }
      const r = await chrome.debugger.sendCommand({ tabId: op.tab }, "Page.captureScreenshot", {
        format: "jpeg",
        quality: 80,
      });
      data = r?.data;
      via = "debugger";
      touch(op.tab);
    }
    if (typeof data !== "string" || data === "") return fail("Chrome returned no picture");
    // A failed first measure is no mapping already: never wait a second time.
    const after = typeof before === "string" ? before : await measure(op.tab);
    return ok({
      mimeType: "image/jpeg",
      data: await scale(data, op.maxEdge),
      via,
      ...viewOf(before, after),
    });
  }

  // ---- one response body (full tier only) ---------------------------------------

  async function body(op) {
    if (!attached.has(op.tab)) {
      return fail("a response body needs full tracing: browser_net start on this tab first");
    }
    let r;
    try {
      r = await chrome.debugger.sendCommand({ tabId: op.tab }, "Network.getResponseBody", {
        requestId: op.requestId,
      });
    } catch (e) {
      return fail(`no body for ${op.requestId}: ${e?.message ?? e}`);
    }
    touch(op.tab);
    const text = String(r?.body ?? "");
    if (r?.base64Encoded) {
      const bytes = toBytes(text);
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      const sha256 = [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
      return ok({ binary: true, size: bytes.length, sha256 });
    }
    return ok({
      binary: false,
      size: text.length,
      text: text.slice(0, BODY_MAX_CHARS),
      truncated: text.length > BODY_MAX_CHARS,
    });
  }

  async function tabs(op) {
    const s = sessions.get(op.sessionUid);
    const list = [];
    for (const id of op.tabs ?? s?.tabs ?? []) {
      try {
        const t = await chrome.tabs.get(id);
        list.push({
          id,
          title: t.title ?? "",
          url: t.url ?? "",
          traced: attached.has(id),
          handedOver: handed.has(id) || !s?.tabs.has(id),
        });
      } catch {
        // closed: onRemoved already told the hub
      }
    }
    return ok({ tabs: list });
  }

  // ---- debugger: on demand, only for bodies / WS / raw cookies (Q4) -------------

  function touch(tab) {
    const t = attached.get(tab);
    if (t === undefined) return;
    clearTimer(t);
    attached.set(
      tab,
      setTimer(() => void detach(tab), DEBUGGER_IDLE_MS),
    );
  }

  async function attach(tab, { network = true } = {}) {
    if (attached.has(tab)) return;
    await chrome.debugger.attach({ tabId: tab }, "1.3");
    attached.set(
      tab,
      setTimer(() => void detach(tab), DEBUGGER_IDLE_MS),
    );
    // A type attaches only for its keystrokes: no Network traffic wanted.
    if (!network) return;
    await chrome.debugger.sendCommand({ tabId: tab }, "Network.enable", {
      maxResourceBufferSize: 10 * 1024 * 1024,
      maxTotalBufferSize: 100 * 1024 * 1024,
    });
  }

  async function detach(tab) {
    const t = attached.get(tab);
    if (t !== undefined) clearTimer(t);
    attached.delete(tab);
    try {
      await chrome.debugger.detach({ tabId: tab });
    } catch {
      // already gone
    }
  }

  async function net(op) {
    if (op.action === "stop") {
      tracing.delete(op.tab);
      await detach(op.tab);
      return ok({ tracing: false });
    }
    const g = await touchable(op.tab);
    if (g.error) return fail(g.error);
    tracing.add(op.tab);
    try {
      await attach(op.tab);
    } catch (e) {
      tracing.delete(op.tab);
      return fail(`cannot trace this tab: ${e?.message ?? e}`);
    }
    return ok({ tracing: true, tier: "full" });
  }

  function onDebuggerEvent(source, method, params) {
    if (source.tabId === undefined || !tracing.has(source.tabId)) return;
    touch(source.tabId);
    send({ event: "net", tab: source.tabId, tier: "full", entry: { method, params } });
  }

  /** `reason` is Chrome's: only `canceled_by_user` is a revocation (U1). */
  function onDebuggerDetach(source, reason) {
    const tab = source.tabId;
    if (tab === undefined || !attached.has(tab)) return;
    const t = attached.get(tab);
    if (t !== undefined) clearTimer(t);
    attached.delete(tab);
    if (reason === "canceled_by_user") {
      tracing.delete(tab);
      // U1: the user refused the debugging bar on THIS tab — typing there must
      // never re-attach silently (docs/fix/browser-type-real-input.md).
      declined.add(tab);
      send({ event: "detached", tab, reason: "canceled_by_user" });
      return;
    }
    // Cross-site navigation swaps the process: re-attach while the tab is still ours.
    if (reason === "target_closed" && tracing.has(tab)) {
      void attach(tab).catch(() => {
        tracing.delete(tab);
        send({ event: "detached", tab, reason: "target_closed" });
      });
      return;
    }
    tracing.delete(tab);
    send({ event: "detached", tab, reason: "other" });
  }

  /** Headers-only tier: no infobar. Fed for tabs of a claimed session. */
  function onWebRequest(d) {
    if (!tabSession.has(d.tabId)) return;
    send({
      event: "net",
      tab: d.tabId,
      tier: "headers",
      entry: { url: d.url, method: d.method, status: d.statusCode, type: d.type },
    });
  }

  /** The tab is no longer the session's (closed, or dragged out of its group). */
  function takeBack(tab) {
    const session = tabSession.get(tab);
    tabSession.delete(tab);
    handed.delete(tab);
    tracing.delete(tab);
    declined.delete(tab);
    sessions.get(session)?.tabs.delete(tab);
    void detach(tab);
    send({ event: "tab_closed", tab });
    notify(tab, (w) => {
      if (!w.closed) w.left = true;
    });
  }

  function onTabRemoved(tab) {
    notify(tab, (w) => {
      w.closed = true;
    });
    takeBack(tab);
  }

  /**
   * The user gives a tab to a session (popup): it joins the session's group
   * (D1: the user sees what the session holds, and drags it out to take it
   * back), then the hub marks it handed-over. A tab Chrome refuses to group is
   * not handed over.
   */
  async function handover(sessionUid, tab) {
    if (!sessions.has(sessionUid)) return false;
    try {
      await group(sessionUid, tab);
    } catch {
      return false;
    }
    handed.add(tab);
    send({ event: "handover", sessionUid, tab });
    return true;
  }

  /**
   * `browser_show` (feat/browser-show-tab): bring a tab THIS session opened or
   * was handed (never an arbitrary tab of the person) and its Chrome window to
   * the front. The hub checks ownership before forwarding; this is the second
   * gate, over the session's own tab set.
   */
  async function show(op) {
    const s = sessions.get(op.sessionUid);
    if (!s) return fail("this session has not claimed the browser");
    if (!s.tabs.has(op.tab) || tabSession.get(op.tab) !== op.sessionUid) {
      return fail("this tab is not one of this session's tabs");
    }
    let tab;
    try {
      tab = await chrome.tabs.update(op.tab, { active: true });
    } catch {
      return fail("the user closed this tab");
    }
    const windowId = tab?.windowId;
    if (typeof windowId !== "number") {
      return fail("the tab was activated, but its Chrome window is unknown");
    }
    try {
      await chrome.windows.update(windowId, { focused: true });
    } catch (e) {
      return fail(
        `the tab was activated, but its Chrome window could not be focused: ${e?.message ?? e}`,
      );
    }
    return ok({ tab: op.tab, windowId, focused: true });
  }

  /**
   * `browser_close` (B5): the session's OWN tab is closed (onRemoved then tells
   * the hub); a handed-over tab is the user's — it leaves the group and goes
   * back to them, open. The hub checked ownership before forwarding.
   */
  async function close(op) {
    if (handed.has(op.tab)) {
      takeBack(op.tab);
      try {
        await chrome.tabs.ungroup(op.tab);
      } catch {
        // already out of the group, or gone
      }
      return ok({ closed: false, released: true });
    }
    await chrome.tabs.remove(op.tab);
    return ok({ closed: true, released: false });
  }

  /** The session's title changed (B5b): its group follows; its tabs stay. */
  async function retitle(op) {
    const s = sessions.get(op.sessionUid);
    if (!s) return fail("this session has not claimed the browser");
    s.title = op.title;
    if (s.groupId !== undefined) {
      await chrome.tabGroups.update(s.groupId, { title: groupLabel(s.title, op.sessionUid) });
    }
    return ok({});
  }

  async function release(op) {
    const s = sessions.get(op.sessionUid);
    if (!s) return ok({});
    for (const tab of s.tabs) {
      tracing.delete(tab);
      tabSession.delete(tab);
      declined.delete(tab);
      await detach(tab);
    }
    sessions.delete(op.sessionUid);
    return ok({});
  }

  async function handle(msg) {
    try {
      switch (msg.op) {
        case "claim":
          sessions.set(msg.sessionUid, { title: msg.title, tabs: new Set() });
          return ok({});
        case "release":
          return await release(msg);
        case "retitle":
          return await retitle(msg);
        case "tabs":
          return await tabs(msg);
        case "open":
          return await open(msg);
        case "read":
          return await pageOp(msg.tab, { kind: "read", ...msg });
        case "click":
        case "type":
          return await act(msg, msg.op === "type" ? typeTrusted : undefined);
        case "scroll":
          return await pageOp(msg.tab, { kind: "scroll", ...msg });
        case "show":
          return await show(msg);
        case "close":
          return await close(msg);
        case "net":
          return await net(msg);
        case "shot":
          return await shot(msg);
        case "console":
          return await consoleOp(msg);
        case "body":
          return await body(msg);
        default:
          return fail(`unknown op ${String(msg.op)}`);
      }
    } catch (e) {
      return fail(e?.message ?? String(e));
    }
  }

  const listSessions = () => [...sessions].map(([uid, s]) => ({ uid, title: s.title }));

  return {
    handle,
    onDebuggerEvent,
    onDebuggerDetach,
    onWebRequest,
    onTabRemoved,
    onTabUpdated,
    onTabCreated,
    onDialog,
    handover,
    listSessions,
    /** «Ferma»: an act in flight sends nothing more to the page. */
    stop: () => {
      stops += 1;
    },
    /** Live watchers (tests: every exit path must leave none). */
    watching: () => watchers.size,
  };
}
