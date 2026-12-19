import { registrableDomain } from "@tentacle/browser";
/**
 * THE one way to the desktop helper (feat/never-capture-origins, round 9). It owns the
 * backend, so every look and every act on a window passes here, and the rule is in one
 * place:
 *
 * - a LOOK (`shot`, `tree`, a live picture's start): the page is asked just before and
 *   just after. What was taken is given back only when both answers allow it and name
 *   the same page; else it is dropped here, and nobody sees it.
 * - an ACT (`input`, `focus`, `close`): the page is asked right before it is sent.
 * - a LIST: a browser window's title is taken off. It comes back only from
 *   {@link PageGate.settle}, read together with the page it belongs to.
 *
 * A browser may change its address before it draws the new page. So before a look the
 * window must have shown the same site for {@link DESKTOP_PAGE_STEADY_MS}, and not be
 * `loading`: the helper says so while the page before may still be what is drawn. One that
 * never finishes loading is not `loading` once it has been drawn, but for a page of a listed
 * site's own domain: that one is waited for until it has loaded.
 *
 * Only a browser window has a page: any other costs nothing. A new helper op does not
 * compile until {@link OP_CLASS} says what it is. PURE but for the injected seams.
 */
import { type OriginPattern, type PageVerdict, pagesVerdict } from "@tentacle/core";
import { isBrowserWindow, isUnidentified } from "./desktop-window-view.ts";
import {
  type DesktopHelperOp,
  DesktopPageResult,
  type DesktopWindowInfo,
  DesktopWindowsResult,
  desktopAppKey,
  dialogChoiceOf,
} from "./desktop-wire.ts";

/**
 * How long a page's address must have been there before a look. Measured on both systems
 * (the task's doc, round 9): the picture follows the address by less than this.
 */
export const DESKTOP_PAGE_STEADY_MS = 300;
/** A longer pause between two answers proves nothing about what was shown in between. */
export const DESKTOP_PAGE_GAP_MS = 350;
/** How many more answers a window that keeps changing site, or is still loading, is given. */
export const DESKTOP_PAGE_TRIES = 6;

/**
 * The facts a page check needs (feat/never-capture-origins OD6). A `windows`
 * row, a leased window and the toolset's own `DesktopWindow` all reduce to it.
 */
export interface PageTarget {
  readonly id: string;
  readonly app: string;
  /** A macOS panel's app (the helper's `host.app`, `DesktopWindow.host`). */
  readonly hostApp?: string | undefined;
  /** `isBrowserWindow` of the window: a browser by any name it carries or by what it declares. */
  readonly browser: boolean;
}

/** What one answer says of a window. */
export interface PageCheck {
  /** `undefined` → it may be looked at. */
  readonly verdict: PageVerdict | undefined;
  /** The browser's own panel: the verdict is the one of the window it belongs to. */
  readonly panel: boolean;
  /**
   * Set by {@link PageGate.check} only: the page is between two pages, so what is drawn may
   * still be the one before. A look waits for it ({@link PageGate.settle}); a picture that
   * is already running is asked about it ({@link PageWatch}).
   */
  readonly loading?: boolean;
}

/** {@link PageCheck} over more than one answer. */
export interface SettledPage extends PageCheck {
  /** Allowed, but the site kept changing, or the page is not drawn yet: no look. */
  readonly moving: boolean;
  /** The title that goes with this page; absent when it is not sure. */
  readonly title?: string;
}

/** A look: what was taken, or why nothing is given back. */
export type Looked<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly page: SettledPage };

/** An act that was not sent (or whose refusal is not to be read): see its `page`. */
export class DesktopPageRefused extends Error {
  constructor(readonly page: PageCheck) {
    super("the page that window shows is not for tentacle");
  }
}

/** What each helper op is to the gate. */
export const OP_CLASS = {
  page: "page",
  windows: "list",
  shot: "look",
  tree: "look",
  stream_start: "look",
  input: "act",
  focus: "act",
  close: "act",
  // These see no window and act on none.
  probe: "plain",
  presence: "plain",
  resolve: "plain",
  arm: "plain",
  disarm: "plain",
  launch: "plain",
  clipboard_read: "plain",
  clipboard_write: "plain",
  stream_stop: "plain",
  pause_show: "plain",
  pause_clear: "plain",
  watch: "plain",
  unwatch: "plain",
  asking: "plain",
} as const satisfies Record<DesktopHelperOp, "page" | "list" | "look" | "act" | "plain">;

type OpsOf<C extends string> = {
  [K in DesktopHelperOp]: (typeof OP_CLASS)[K] extends C ? K : never;
}[DesktopHelperOp];
export type DesktopLookOp = OpsOf<"look">;
export type DesktopActOp = OpsOf<"act">;
export type DesktopPlainOp = OpsOf<"plain">;

export const isDesktopActOp = (op: DesktopHelperOp): op is DesktopActOp => OP_CLASS[op] === "act";

export interface PageGateOptions {
  readonly call: (
    op: DesktopHelperOp,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<unknown>;
  readonly patterns: readonly OriginPattern[];
  readonly sleep: (ms: number) => Promise<void>;
  /** A clock that only goes forward. */
  readonly now: () => number;
}

/** One answer of the helper, judged. */
interface Answer extends PageCheck {
  /** Every site in the window ({@link siteOf}): all of them, in order. */
  readonly key: string;
  readonly title: string;
  readonly loading: boolean;
  readonly from: number;
  readonly to: number;
}

/**
 * What of an address the rules are about, and no more: pages of one web site are allowed
 * or refused together, so a page that rewrites its own address for ever (a map, a video)
 * stands still. Any other address counts whole.
 */
function siteOf(address: string): string {
  try {
    const url = new URL(address);
    return /^https?:$/.test(url.protocol) ? url.origin : address;
  } catch {
    return address;
  }
}

/** Hosts where every name is somebody else's. One left out here only refuses more. */
const SHARED_HOSTS: ReadonlySet<string> = new Set([
  "azurewebsites.net",
  "blogspot.com",
  "cloudfront.net",
  "firebaseapp.com",
  "fly.dev",
  "github.io",
  "gitlab.io",
  "herokuapp.com",
  "myshopify.com",
  "netlify.app",
  "onrender.com",
  "pages.dev",
  "vercel.app",
  "web.app",
  "wordpress.com",
  "workers.dev",
]);

/** Whose site a host is: all the names of one owner (`online.bank.com`, `www.bank.com`). */
function ownerOf(host: string): string {
  const domain = registrableDomain(host);
  return SHARED_HOSTS.has(domain) ? host.split(".").slice(-3).join(".") : domain;
}

/** The answers in a row that named one site. */
interface Run {
  readonly key: string;
  /** When the first of them was in. */
  readonly since: number;
  readonly last: number;
  /** Their last title, and since when it was that. */
  readonly title: string;
  readonly titleSince: number;
}

/** Windows whose last page is remembered, the oldest dropped. */
const RUNS_MAX = 64;

export class PageGate {
  private readonly runs = new Map<string, Run>();
  /** Time the pauses took and the clock did not show. */
  private ahead = 0;

  /** Whose the listed sites are. */
  private readonly owners: ReadonlySet<string>;

  constructor(private readonly options: PageGateOptions) {
    this.owners = new Set(options.patterns.map((pattern) => ownerOf(pattern.host)));
  }

  /** The windows on screen. A browser window's title is not here: {@link settle} has it. */
  async windows(signal?: AbortSignal): Promise<DesktopWindowInfo[]> {
    const parsed = DesktopWindowsResult.safeParse(await this.options.call("windows", {}, signal));
    if (!parsed.success) throw new Error("the desktop helper sent a malformed reply");
    return parsed.data.windows.map((info) =>
      isBrowserWindow(info) || isUnidentified(info) ? { ...info, title: "" } : info,
    );
  }

  /**
   * May this window be looked at, given the PAGE it shows NOW? Asked ONLY for a browser
   * window. Any verdict refuses: `"never"` and `"internal"` through core's rule 1,
   * `"no-address"` by core's provisional rule (`UNNAMED_PAGE`), `"unknown"` because the
   * helper could not answer (fail closed). One answer: enough for an act, not for a look.
   */
  async check(target: PageTarget, signal?: AbortSignal): Promise<PageCheck> {
    const { verdict, panel, loading } = await this.ask(target, signal);
    return { verdict, panel, loading };
  }

  /** {@link check} until the page has been the same, and loaded, long enough to be looked at. */
  async settle(target: PageTarget, signal?: AbortSignal): Promise<SettledPage> {
    const { verdict, panel, moving, title } = await this.steady(target, signal, true);
    return { verdict, panel, moving, ...(title === undefined ? {} : { title }) };
  }

  /** One look at a window. `args` names it; the window itself is added here. */
  async look(
    op: DesktopLookOp,
    target: PageTarget,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Looked<unknown>> {
    const take = (): Promise<unknown> => this.send(op, target, args, signal);
    if (!target.browser) return { ok: true, value: await take() };
    for (let again = false; ; again = true) {
      const before = await this.steady(target, signal, false);
      if (before.verdict !== undefined || before.moving) {
        const { verdict, panel, moving } = before;
        return { ok: false, page: { verdict, panel, moving } };
      }
      const value = await take();
      const after = await this.ask(target, signal);
      // A picture that keeps running may go from one site to another that is fine too.
      const same = after.key === before.key || op === "stream_start";
      if (after.verdict === undefined && same) return { ok: true, value };
      // Another site, fine too: once more, from the start.
      if (after.verdict !== undefined || again) {
        return {
          ok: false,
          page: {
            verdict: after.verdict,
            panel: after.panel,
            moving: after.verdict === undefined,
          },
        };
      }
    }
  }

  /**
   * One act on a window, asked about right before it is sent. `blind`: it may go to a
   * page nobody can name (bringing it to the front, which looks at nothing). `ready`
   * runs after the page was asked, right before the act is sent; it throws to stop it.
   */
  async act(
    op: DesktopActOp,
    target: PageTarget,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    blind = false,
    ready?: () => Promise<void>,
  ): Promise<unknown> {
    const refuse = async (): Promise<void> => {
      const page = await this.check(target, signal);
      if (page.verdict !== undefined && !(blind && page.verdict === "no-address")) {
        throw new DesktopPageRefused(page);
      }
    };
    if (target.browser) await refuse();
    await ready?.();
    try {
      return await this.send(op, target, args, signal);
    } catch (error) {
      // The words of a dialog the act found there are a look at that window.
      if (target.browser && dialogChoiceOf(error) !== undefined) await refuse();
      throw error;
    }
  }

  /** An op that sees no window and acts on none. */
  async plain(
    op: DesktopPlainOp,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (OP_CLASS[op] !== "plain") throw new Error(`${op} does not pass the page gate this way`);
    return this.options.call(op, args, signal);
  }

  /** The helper is gone, and every window id with it. */
  clear(): void {
    this.runs.clear();
  }

  /** A live picture's window is its token's on the helper: the request names none. */
  private send(
    op: DesktopLookOp | DesktopActOp,
    target: PageTarget,
    args: Record<string, unknown>,
    signal: AbortSignal | undefined,
  ): Promise<unknown> {
    const named = op === "stream_start" ? args : { ...args, window: target.id };
    return this.options.call(op, named, signal);
  }

  private clock(): number {
    return this.options.now() + this.ahead;
  }

  private async pause(ms: number): Promise<void> {
    if (ms <= 0) return;
    const end = this.clock() + ms;
    await this.options.sleep(ms);
    this.ahead += Math.max(0, end - this.clock());
  }

  private async steady(
    target: PageTarget,
    signal: AbortSignal | undefined,
    /** The caller shows the title: it must be as old as the page. It may come before. */
    titled: boolean,
  ): Promise<
    Omit<Answer, "title"> & { readonly moving: boolean; readonly title: string | undefined }
  > {
    /** From when an answer counts: the page, and the title, are old enough by then. */
    const ripe = (run: Run): number =>
      (titled ? Math.max(run.since, run.titleSince) : run.since) + DESKTOP_PAGE_STEADY_MS;
    for (let tries = 0; ; tries += 1) {
      // A page just seen (the caller's own check) is waited for before it is asked again.
      const seen = this.runs.get(target.id);
      if (seen !== undefined && this.clock() - seen.last <= DESKTOP_PAGE_GAP_MS) {
        await this.pause(ripe(seen) - this.clock());
      } else if (tries > 0) {
        await this.pause(DESKTOP_PAGE_STEADY_MS);
      }
      const page = await this.ask(target, signal);
      if (!target.browser || page.verdict !== undefined) {
        return { ...page, moving: false, title: undefined };
      }
      const run = this.runs.get(target.id);
      if (run !== undefined && page.from >= ripe(run)) {
        return { ...page, moving: false, title: run.title };
      }
      if (tries >= DESKTOP_PAGE_TRIES || signal?.aborted === true) {
        const young = run === undefined || page.from < run.since + DESKTOP_PAGE_STEADY_MS;
        return { ...page, moving: young, title: undefined };
      }
    }
  }

  private async ask(target: PageTarget, signal: AbortSignal | undefined): Promise<Answer> {
    const from = this.clock();
    const panel = target.hostApp !== undefined && target.hostApp !== target.app;
    const said = (
      verdict: PageVerdict | undefined,
      page?: DesktopPageResult,
      isPanel = panel,
    ): Answer => {
      const answer: Answer = {
        verdict,
        panel: isPanel,
        key: JSON.stringify((page?.pages ?? []).map(siteOf)),
        title: page?.title ?? "",
        loading: page?.loading === true || (page?.unloaded === true && this.besideListed(page)),
        from,
        to: this.clock(),
      };
      if (target.browser) this.note(target.id, answer);
      return answer;
    };
    if (!target.browser) return said(undefined);
    let parsed: ReturnType<typeof DesktopPageResult.safeParse>;
    try {
      parsed = DesktopPageResult.safeParse(
        await this.options.call("page", { window: target.id }, signal),
      );
    } catch {
      return said("unknown");
    }
    if (!parsed.success) return said("unknown");
    const page = parsed.data;
    // A reply about another window (or app) is no answer at all: the id may
    // have been reused while the helper looked.
    if (page.window !== target.id || desktopAppKey(page.app) !== desktopAppKey(target.app)) {
      return said("unknown");
    }
    const isPanel = panel || page.panel;
    const verdict = pagesVerdict(page.pages, this.options.patterns);
    // The browser's own page (no web page in the window, only its own controls):
    // told by structure, by the helper. It never outranks a page that is there
    // (`pages` not empty) nor a panel, whose page is the one it belongs to.
    const own = verdict === "no-address" && page.own && page.pages.length === 0 && !isPanel;
    return said(own ? undefined : verdict, page, isPanel);
  }

  /**
   * Is a page here of the same owner as a listed site? The pages of one owner look alike, so
   * «its text is in the picture» does not tell them apart (review round 12).
   */
  private besideListed(page: DesktopPageResult): boolean {
    return page.pages.some((address) => {
      const host = URL.canParse(address) ? new URL(address).hostname.replace(/\.$/, "") : "";
      return host !== "" && this.owners.has(ownerOf(host));
    });
  }

  private note(id: string, answer: Answer): void {
    const run = this.runs.get(id);
    this.runs.delete(id);
    // Refused, or between two pages: the time starts again with the next fine answer.
    if (answer.verdict !== undefined || answer.loading) return;
    const { key, title, from, to } = answer;
    const goes = run?.key === key && from - run.last <= DESKTOP_PAGE_GAP_MS;
    this.runs.set(id, {
      key,
      since: goes ? run.since : to,
      last: to,
      title,
      titleSince: goes && run.title === title ? run.titleSince : to,
    });
    for (const old of this.runs.keys()) {
      if (this.runs.size <= RUNS_MAX) break;
      this.runs.delete(old);
    }
  }
}
