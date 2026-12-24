/**
 * The N-1 wire translation (docs/feat/protocol-n-minus-1.md D2/D5): one
 * `WireStep` per breaking protocol bump, composed per connection into a
 * `WireCodec` for the version that connection negotiated at `initialize`.
 *
 * Pure and React-free. A step only reshapes frames; the one decision it may take
 * from live state comes through `StepCtx` (a synchronous read, no lock, AGENTS
 * §7). Direction words are the frame's, not the role's: UP is old → new (what an
 * older peer sends), DOWN is new → old (what an older peer receives). So the same
 * codec serves a new daemon talking to an old client and a new client talking to
 * an old daemon.
 */
import type { SessionUpdate } from "../updates.ts";

/** One method call or notification, by name and params (a rename moves `method`). */
export interface Frame {
  readonly method: string;
  readonly params: unknown;
}

/** What the old shape cannot express: answered as this RPC error, never downgraded. */
export interface Refusal {
  readonly kind: "refusal";
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

/**
 * Answer an inbound request WITHOUT its handler (D4a): where an old client
 * applies a command optimistically and would not undo it on an error, the
 * daemon answers success with no effect and, first, re-announces the session's
 * true state so the client's local value is corrected. Both are in the CURRENT
 * shape: `result` passes once through the codec's `outResult`, and each update is
 * published on its session (every client sees it; it carries the value the
 * session already has) and reaches the old client through `outNotification`.
 */
export interface LocalAnswer {
  readonly kind: "local";
  readonly result: unknown;
  readonly updates: readonly { readonly sessionId: string; readonly update: SessionUpdate }[];
}

/** Every codec entry's outcome (D5): the translated value, a refusal, or (inbound requests only) a local answer. */
export type StepOutcome<T> = T | Refusal | LocalAnswer;

/** Live state a step may read on the daemon side; absent on the client side. */
export interface StepCtx {
  /**
   * The auto-accept mode of a session open on THIS connection, read the way the
   * request's own handler resolves it (`Connection.lookup`): `undefined` for a
   * session this connection has not opened, so the request falls through to the
   * handler and gets its `UnknownSession` — never an answer that reveals another
   * session's state.
   */
  readonly autoAcceptMode?: (sessionId: string) => "off" | "on" | "guarded" | undefined;
}

/**
 * One breaking bump's translation, both ways. Every function is called only for
 * a name in `methods` / `updates` (the codec's O(1) pass-through for the rest);
 * an absent function is identity. A renamed method lists BOTH names.
 */
export interface WireStep {
  /** The `protocol.d/` note (task slug) this step belongs to. */
  readonly slug: string;
  /** Request methods whose params or results this step reshapes or refuses. */
  readonly methods: ReadonlySet<string>;
  /** `session/update` kinds whose payload this step reshapes. */
  readonly updates: ReadonlySet<string>;
  /** An older peer's request params, up (inbound to the newer end). */
  upParams?(method: string, params: unknown, ctx: StepCtx): StepOutcome<Frame>;
  /** A request to an older peer, down (outbound from the newer end). */
  downParams?(method: string, params: unknown): Frame | Refusal;
  /** An older peer's result, up. */
  upResult?(method: string, result: unknown): unknown;
  /** A result to an older peer, down. */
  downResult?(method: string, result: unknown): unknown;
  /** An older peer's `session/update` params, up. */
  upUpdate?(params: unknown): unknown;
  /** A `session/update` params to an older peer, down; a refusal is never silent (Failure modes). */
  downUpdate?(params: unknown): unknown | Refusal;
}

export const isRefusal = (value: unknown): value is Refusal =>
  typeof value === "object" && value !== null && (value as { kind?: unknown }).kind === "refusal";

export const isLocalAnswer = (value: unknown): value is LocalAnswer =>
  typeof value === "object" && value !== null && (value as { kind?: unknown }).kind === "local";

export const refusal = (code: number, message: string, data?: unknown): Refusal => ({
  kind: "refusal",
  code,
  message,
  ...(data !== undefined ? { data } : {}),
});
