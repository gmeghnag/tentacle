// MAIN-world console hook, injected by ops.js ONLY into tabs a session owns
// (never a manifest content script: the user's other pages are not touched).
// It forwards console calls and uncaught errors to the isolated content script
// (page.js) as a string `CustomEvent` — never `postMessage`, which every page
// listener would see. Everything it carries is untrusted page data; the daemon
// masks and frames it (docs/feat/browser-inspect.md §3/§4).
(() => {
  const FLAG = "__tentacleConsoleHook";
  if (globalThis[FLAG]) return;
  Object.defineProperty(globalThis, FLAG, { value: true, enumerable: false });
  // Cut here, ending in `…`: this side sliced first, so page.js's own clip never
  // saw an over-length entry and a cut string looked complete (Review 4).
  const cut = (s, max) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
  const emit = (level, text, stack) => {
    try {
      const detail = JSON.stringify({
        level,
        text: cut(String(text), 2000),
        ...(stack ? { stack: cut(String(stack), 4000) } : {}),
      });
      document.dispatchEvent(new CustomEvent("__tentacle_console", { detail }));
    } catch {
      // never break the page
    }
  };
  const fmt = (a) => {
    if (typeof a === "string") return a;
    if (a instanceof Error) return `${a.name}: ${a.message}`;
    try {
      return JSON.stringify(a);
    } catch {
      return String(a);
    }
  };
  for (const level of ["log", "info", "warn", "error", "debug"]) {
    const original = console[level];
    console[level] = function (...args) {
      const err = args.find((a) => a instanceof Error);
      emit(level, args.map(fmt).join(" "), err?.stack);
      return original.apply(this, args);
    };
  }
  addEventListener("error", (e) =>
    emit("exception", e.message, e.error?.stack ?? `${e.filename}:${e.lineno}:${e.colno}`),
  );
  addEventListener("unhandledrejection", (e) => emit("rejection", fmt(e.reason), e.reason?.stack));
  // E3: a modal dialog blocks the page (its reply to an act never comes), so
  // say it opened BEFORE it blocks. Page data, like the rest: the daemon frames it.
  for (const type of ["alert", "confirm", "prompt"]) {
    const original = globalThis[type];
    if (typeof original !== "function") continue;
    globalThis[type] = function (...args) {
      try {
        const detail = JSON.stringify({ type, text: cut(String(args[0] ?? ""), 200) });
        document.dispatchEvent(new CustomEvent("__tentacle_dialog", { detail }));
      } catch {
        // never break the page
      }
      return original.apply(this, args);
    };
  }
  emit("hook", "");
})();
