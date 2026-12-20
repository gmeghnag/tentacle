/**
 * The Mac helper at its real boundary, HONEST about tokens, holds and streams
 * (docs/fix/live-video-encoder.md, review round 1: the old fakes answered
 * `disarm: () => {}`, so a daemon that killed the picture looked green). It does
 * what `Control.swift` / `LiveStreams.swift` do, and each rule names its source:
 *
 * - `latch`: the ACTING tokens; `holds`: the view latch. Only `latch` may act
 *   (`actingToken`);
 * - `disarm` drops the token from BOTH and stops its stream (`DesktopControl.disarm`);
 * - the person's input clears `latch` and re-holds a streaming lease's picture for
 *   30 minutes from the input (`stopAll`, `keepPicture`);
 * - the hotkey, the menu and lost controls clear both; a locked screen ends a kept
 *   hold that no live lease covers (`tick`);
 * - the hotkey and the lock also say `stopped{*}`, whatever is armed (`endConsents`).
 *
 * WHAT it can do is not its own idea: `offer` is today's Mac helper unless a test asks
 * for one that pauses (`mac-helper.ts`). Without the pause a pointer move is no input
 * (the tap listens to keys, buttons, the wheel and gestures: `personEventMask`), a
 * `stopped` event names no `input`, and the pause and watch ops do not exist.
 *
 * Events are delivered on a microtask, as a pipe would: never inside a call.
 */
import {
  DESKTOP_EVERYTHING,
  DesktopHelperError,
  type DesktopHelperEvent,
  type DesktopHelperOp,
} from "../../src/desktop-wire.ts";
import { MAC_HELPER_OPS, type MacOffer, macHelper } from "./mac-helper.ts";

interface Token {
  readonly token: string;
  readonly window?: string;
  readonly session: string;
  readonly kind: string;
  readonly kept: boolean;
  expiresAt: number;
}

/** One stream of the helper: the SAME object while the picture never stopped. */
export interface FakeStream {
  readonly token: string;
  readonly no: number;
}

const MINUTE = 60_000;

/** The ops whose body calls `actingToken` / `tokenOnly` / `actingWindow` in `main.swift`. */
export const ACTING_OPS: readonly DesktopHelperOp[] = [
  "input",
  "focus",
  "close",
  "launch",
  "clipboard_read",
  "clipboard_write",
];

export class FakeDesktopHelper {
  readonly calls: { op: DesktopHelperOp; args: Record<string, unknown> }[] = [];
  readonly latch = new Map<string, Token>();
  readonly holds = new Map<string, Token>();
  readonly streams = new Map<string, FakeStream>();
  /** Every stream that ended, and why. */
  readonly ended: { readonly stream: FakeStream; readonly reason: string }[] = [];
  windows: unknown[] = [];
  /** What each window's `page` says now (a browser window); absent → the helper says nothing. */
  pageOf: ((window: string) => { pages: string[]; loading?: boolean } | undefined) | null = null;
  locked = false;
  /** Since the person's last key or click; `undefined`: the tap has seen nobody yet. */
  idleMs: number | undefined = undefined;
  /** Replace the next `stream_start`'s answer (a slow or failing sidecar). */
  startReply: (() => Promise<unknown>) | null = null;
  /** Runs once before the next acting op is judged (the person is faster than it). */
  beforeAct: (() => void) | null = null;
  /** The next `stream_stop` ends its stream, and answers, only after this. */
  slowStop: Promise<void> | null = null;
  /** Events land after the reply of the op they broke, not before. */
  lateEvents = false;
  /** The pause its menu shows (`pause_show`), until it is cleared or answered. */
  shownPause: string | null = null;
  private made = 0;

  constructor(
    private readonly now: () => number,
    private readonly deliver: (event: DesktopHelperEvent) => void,
    readonly offer: MacOffer = macHelper,
  ) {}

  /** Nothing is left on the Mac: no hold, no token, no stream, so no icon. */
  get idle(): boolean {
    return this.latch.size === 0 && this.holds.size === 0 && this.streams.size === 0;
  }

  ops(op: DesktopHelperOp): Record<string, unknown>[] {
    return this.calls.filter((c) => c.op === op).map((c) => c.args);
  }

  /** The stream running now (the test asserts it is the SAME one). */
  get stream(): FakeStream | undefined {
    return [...this.streams.values()][0];
  }

  async call(op: DesktopHelperOp, args: Record<string, unknown>): Promise<unknown> {
    this.calls.push({ op, args });
    if (!MAC_HELPER_OPS.includes(op) && this.offer.pause !== true) {
      throw new DesktopHelperError("bad_request", `unknown op ${op}`);
    }
    this.expire();
    const token = String(args.token ?? "");
    if (ACTING_OPS.includes(op)) {
      this.beforeAct?.();
      this.beforeAct = null;
      if (!this.latch.has(token)) throw new DesktopHelperError("not_armed", "no token armed");
      return {};
    }
    switch (op) {
      case "windows":
        return { windows: this.windows };
      case "presence":
        return {
          onConsole: true,
          screenLocked: this.locked,
          ...(this.idleMs === undefined ? {} : { hidIdleMs: this.idleMs }),
        };
      case "page": {
        const window = String(args.window ?? "");
        const said = this.pageOf?.(window);
        const row = (this.windows as { id: string; app: string }[]).find((w) => w.id === window);
        if (said === undefined || row === undefined) return {};
        return { window, app: row.app, title: "T", ...said };
      }
      case "arm":
        return this.arm(token, args);
      case "disarm":
        // Control.swift `disarm`: BOTH latches and the stream.
        this.latch.delete(token);
        this.holds.delete(token);
        this.stopStream(token, "lease-ended");
        return {};
      case "stream_start": {
        const holder = this.latch.get(token) ?? this.holds.get(token);
        if (holder === undefined || holder.kind === "once") {
          throw new DesktopHelperError("not_armed", "no lease armed for that token");
        }
        // The latest start wins: the earlier stream of the token ends silently.
        const old = this.streams.get(token);
        if (old !== undefined) this.ended.push({ stream: old, reason: "superseded" });
        this.made += 1;
        this.streams.set(token, { token, no: this.made });
        const reply = this.startReply;
        this.startReply = null;
        return reply === null ? { answer: "v=0 answer" } : reply();
      }
      case "stream_stop": {
        // The stream only: the hold stays (OD-C5).
        const old = this.streams.get(token);
        const slow = this.slowStop;
        this.slowStop = null;
        if (slow !== null) await slow;
        // Never a stream started after this stop.
        if (old === undefined || this.streams.get(token) === old) this.stopStream(token, "stopped");
        else this.emit({ event: "stream", token, state: "stopped", reason: "stopped" });
        return {};
      }
      case "pause_show":
        this.shownPause = String(args.pause);
        return {};
      case "pause_clear":
        if (this.shownPause === args.pause) this.shownPause = null;
        return {};
      default:
        return {};
    }
  }

  // --- the person at the Mac --------------------------------------------------

  /** A key, a click, … (`tapFired` → `stopAll(userInput, views: false)`). */
  input(input = "key"): void {
    // Pointer moves count only on the pointer-watching helper nobody built (`watch`).
    if (input === "pointer" && this.offer.watch !== true) return;
    this.expire();
    for (const held of this.latch.values()) this.keep(held);
    for (const held of [...this.latch.values()]) {
      this.latch.delete(held.token);
      if (!this.holds.has(held.token)) this.stopStream(held.token, "lease-ended");
      this.emit({
        event: "stopped",
        token: held.token,
        reason: "user-input",
        ...(this.offer.pause === true ? { input } : {}),
      });
    }
  }

  /** ⌃⌥⎋, the menu's Stop, the event tap taken away: everything ends. */
  stopAll(reason: "hotkey" | "menu" | "controls-lost"): void {
    this.expire();
    for (const held of [...this.latch.values(), ...this.holds.values()]) {
      this.drop(held.token, reason);
    }
    const paused = this.shownPause;
    // `hotKeyPressed`: also with nothing armed, every whole-computer consent ends. A lost
    // tap says the same while a pause is shown: a paused session holds no token.
    if (reason === "hotkey" || (reason === "controls-lost" && paused !== null)) {
      this.emit({ event: "stopped", token: DESKTOP_EVERYTHING, reason });
    }
    // `menuActed(.stop)`: any Stop of the menu answers the pause shown there.
    if (reason === "menu" && paused !== null) {
      this.shownPause = null;
      this.emit({ event: "pause_answer", token: paused, reason: "stop" });
    }
  }

  /** The screen locks: the OS's own news (`endConsents`); a kept hold goes at the next `tick`. */
  lock(): void {
    this.locked = true;
    this.emit({ event: "stopped", token: DESKTOP_EVERYTHING, reason: "locked" });
  }

  /** The periodic backstop: expiry, and the lock on a kept picture. */
  tick(): void {
    this.expire();
    if (!this.locked) return;
    for (const held of [...this.holds.values()]) {
      if (held.kept && !this.covered(held)) this.drop(held.token, "screen-locked");
    }
  }

  /** The stream's own news (`visible`, `hidden`, …). */
  say(state: "visible" | "hidden", reason?: string): void {
    const stream = this.stream;
    if (stream === undefined) throw new Error("no stream");
    this.emit({
      event: "stream",
      token: stream.token,
      state,
      ...(reason === undefined ? {} : { reason }),
    });
  }

  /** The sidecar's end (the phone's peer went away). */
  peerGone(): void {
    const stream = this.stream;
    if (stream !== undefined) this.stopStream(stream.token, "failed");
  }

  // --- private ------------------------------------------------------------------

  private arm(token: string, args: Record<string, unknown>): unknown {
    const entry: Token = {
      token,
      ...(args.window === undefined ? {} : { window: String(args.window) }),
      session: String(args.session ?? ""),
      kind: String(args.kind ?? "lease"),
      kept: false,
      expiresAt: this.now() + Number(args.expiresInMs),
    };
    if (entry.kind === "view") {
      for (const old of [...this.holds.values()]) {
        if (!old.kept && old.token !== token) this.drop(old.token, "superseded");
      }
      this.holds.set(token, entry);
      return {};
    }
    const owner = [...this.latch.values()][0];
    if (owner !== undefined && owner.session !== entry.session) {
      throw new DesktopHelperError("busy", "armed for another session");
    }
    this.latch.set(token, entry);
    // `followKeptPicture`: the same window and session take the lease's deadline.
    for (const held of this.holds.values()) {
      if (held.kept && held.window === entry.window && held.session === entry.session) {
        held.expiresAt = Math.max(held.expiresAt, entry.expiresAt);
      }
    }
    return {};
  }

  /** `keepPicture`: 30 minutes from THIS input, also for a picture kept before. */
  private keep(held: Token): void {
    if (held.kind !== "lease") return;
    const expiresAt = this.now() + 30 * MINUTE;
    const earlier = [...this.holds.values()].find(
      (h) =>
        h.kept &&
        h.window === held.window &&
        h.session === held.session &&
        this.streams.has(h.token),
    );
    if (earlier !== undefined) {
      earlier.expiresAt = expiresAt;
      return;
    }
    if (!this.streams.has(held.token)) return;
    for (const old of [...this.holds.values()]) {
      if (old.kept && old.session === held.session) this.drop(old.token, "superseded");
    }
    this.holds.set(held.token, { ...held, kind: "view", kept: true, expiresAt });
  }

  private covered(hold: Token): boolean {
    return [...this.latch.values()].some(
      (t) => t.kind === "lease" && t.window === hold.window && t.session === hold.session,
    );
  }

  private expire(): void {
    for (const held of [...this.latch.values(), ...this.holds.values()]) {
      if (held.expiresAt <= this.now()) this.drop(held.token, "expired");
    }
  }

  private drop(token: string, reason: string): void {
    this.latch.delete(token);
    this.holds.delete(token);
    this.stopStream(token, "lease-ended");
    this.emit({ event: "stopped", token, reason });
  }

  private stopStream(token: string, reason: string): void {
    const stream = this.streams.get(token);
    if (stream === undefined) return;
    this.streams.delete(token);
    this.ended.push({ stream, reason });
    this.emit({ event: "stream", token, state: "stopped", reason });
  }

  private emit(event: DesktopHelperEvent): void {
    if (this.lateEvents) setTimeout(() => this.deliver(event), 1);
    else queueMicrotask(() => this.deliver(event));
  }
}
