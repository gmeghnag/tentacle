// MV3 service worker: wiring only. The logic is in ops.js (unit-tested). The
// worker opens ITS port at browser start (B0: it does not otherwise wake until
// a tab event) and again whenever the host dies (docs/feat/browser-inspect.md
// failure modes: «Host crash» → reconnect in onDisconnect).
import { createOps } from "./ops.js";
import { createStopper } from "./stop.js";

const HOST = "so.tentacle.browser";
let port = null;
let retry = 0;

const ops = createOps({
  chrome,
  send: (m) => {
    try {
      port?.postMessage(m);
    } catch {
      // port gone: the reconnect below restores the link
    }
  },
});

// «Ferma» (docs/feat/browser-asks-simplify.md R2-1, R3-5, R4-4): the turn stop of
// Esc, from the popup or the keyboard command. The act in flight sends nothing
// more; the host answers how it went, shown in the popup and on the badge.
const stopper = createStopper({
  send: (m) => {
    if (!port) return false;
    try {
      port.postMessage(m);
      return true;
    } catch {
      return false;
    }
  },
});
let badgeTimer = null;
function clearBadge() {
  if (badgeTimer !== null) clearTimeout(badgeTimer);
  badgeTimer = null;
  void chrome.action.setBadgeText({ text: "" });
  void chrome.action.setTitle({ title: "tentacle browser" });
}
async function ferma() {
  ops.stop();
  const words = await stopper.press();
  void chrome.action.setBadgeText({ text: words.badge });
  void chrome.action.setTitle({ title: words.text });
  if (badgeTimer !== null) clearTimeout(badgeTimer);
  badgeTimer = setTimeout(clearBadge, 5000);
  return words;
}

function connect() {
  if (port) return;
  try {
    port = chrome.runtime.connectNative(HOST);
  } catch {
    port = null;
    return schedule();
  }
  port.onMessage.addListener(async (msg) => {
    if (stopper.onMessage(msg)) return;
    if (typeof msg?.id !== "number") return;
    const reply = await ops.handle(msg);
    port?.postMessage({ id: msg.id, ...reply });
  });
  port.onDisconnect.addListener(() => {
    port = null;
    schedule();
  });
  retry = 0;
}

function schedule() {
  retry = Math.min(retry + 1, 6);
  setTimeout(connect, 1000 * 2 ** retry);
}

chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
chrome.tabs.onRemoved.addListener((tab) => ops.onTabRemoved(tab));
chrome.tabs.onUpdated.addListener((tab, info) => ops.onTabUpdated(tab, info));
chrome.tabs.onCreated.addListener((tab) => ops.onTabCreated(tab));
chrome.debugger.onEvent.addListener((s, m, p) => ops.onDebuggerEvent(s, m, p));
chrome.debugger.onDetach.addListener((s, r) => ops.onDebuggerDetach(s, r));
chrome.webRequest.onCompleted.addListener((d) => ops.onWebRequest(d), { urls: ["<all_urls>"] });
chrome.commands.onCommand.addListener((command) => {
  if (command === "stop-turn") void ferma();
});

// The popup asks which sessions exist and hands a tab over; a page reports a
// dialog (E3: only from its own tab id, and ops keeps only a session tab's).
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.target !== "tentacle-bg") return false;
  if (msg.kind === "dialog") {
    if (typeof sender?.tab?.id === "number") ops.onDialog(sender.tab.id, msg);
  } else if (msg.kind === "sessions") {
    // The popup opened: it shows the words itself from here.
    clearBadge();
    reply({ sessions: ops.listSessions(), linked: port !== null });
  } else if (msg.kind === "stop") {
    void ferma().then((words) => reply(words));
    return true;
  } else if (msg.kind === "handover") {
    // Async (the tab joins the session's group first): keep the channel open.
    void ops.handover(msg.sessionUid, msg.tab).then((ok) => reply({ ok }));
    return true;
  }
  return false;
});

connect();
