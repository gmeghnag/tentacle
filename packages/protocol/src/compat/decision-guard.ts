/**
 * The 44 ↔ 45 step (protocol.d note `decision-guard`, docs/feat/protocol-n-minus-1.md
 * D4): auto-accept became three-state `off | on | guarded`.
 *
 * Fail-closed is the rule of every projection here: an older client must never
 * be able to answer, allow or loosen more than the person allowed. So `guarded`
 * reads as OFF to a 44 peer (never `on`: an old TUI requester would then answer
 * the asks the guard held), a guard-held ask reaches it as an ordinary ask (the
 * `guard` marker dropped: a person answers it), and what a 44 frame cannot say
 * is refused, never downgraded.
 *
 * Carries the FROZEN 44 shapes it reads, so a 44 frame is validated as 44 first,
 * then — once translated — as 45 by `RpcPeer`, as today.
 */
import { z } from "zod";
import { DomainErrorCode, JsonRpcErrorCode, type ProtocolSkewReason } from "../jsonrpc.ts";
import type { ReleaseRefusedReason } from "../session.ts";
import { type Frame, type Refusal, type StepOutcome, type WireStep, refusal } from "./types.ts";

const SET_AUTO_ACCEPT = "session/set_auto_accept";
const OPEN = "session/open";
const HOLD = "session/hold";
const RECORD_GUARD = "session/record_guard";
const RELEASE = "session/release";
// Their results carry updates (review F3): projected like the live stream.
const WATCH = "session/watch";
const WATCH_NEXT = "session/watch_next";

/** The frozen protocol-44 shapes this step reads (`git show v0.16.0:packages/protocol/src`). */
export const Proto44 = {
  SetAutoAcceptParams: z.object({ sessionId: z.string(), on: z.boolean() }),
  SetAutoAcceptResult: z.object({ on: z.boolean() }),
  AutoAcceptUpdate: z.object({
    type: z.literal("auto_accept"),
    on: z.boolean(),
    by: z.string().optional(),
  }),
  /** Only the field that changed; the rest of `OpenParams` is 45's own. */
  OpenAutoAccept: z.boolean().optional(),
  OpenResultAutoAccept: z.boolean().optional(),
};

type Mode = "off" | "on" | "guarded";

/** THE fail-closed projection (T3): `on` only when the mode is exactly `on`. */
export const modeTo44 = (mode: Mode): boolean => mode === "on";

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const without = (obj: Record<string, unknown>, key: string): Record<string, unknown> => {
  const { [key]: _dropped, ...rest } = obj;
  return rest;
};

export const SAME_BUILD_ONLY_MESSAGE =
  "hand-over needs the same tentacle version on both ends — update tentacle on this computer";

const sameBuildOnly = (method: string): Refusal =>
  refusal(DomainErrorCode.ProtocolSkew, `${method}: ${SAME_BUILD_ONLY_MESSAGE}`, {
    reason: "same_build_only" satisfies ProtocolSkewReason,
  });

/** `session/release` below N: `ReleaseRefused`, the one code a 0.16 TUI words truthfully. */
const releaseSkew = (): Refusal =>
  refusal(DomainErrorCode.ReleaseRefused, SAME_BUILD_ONLY_MESSAGE, {
    reason: "protocol_skew" satisfies ReleaseRefusedReason,
  });

const cannotGuard = (): Refusal =>
  refusal(
    JsonRpcErrorCode.InvalidParams,
    "this daemon cannot guard: auto-accept guarded is not available here",
  );

const isMode = (value: unknown): value is Mode =>
  value === "off" || value === "on" || value === "guarded";

export const step: WireStep = {
  slug: "decision-guard",
  methods: new Set([SET_AUTO_ACCEPT, OPEN, HOLD, RECORD_GUARD, RELEASE, WATCH, WATCH_NEXT]),
  updates: new Set(["auto_accept", "permission_request"]),

  // --- daemon side: a 44 client's requests, up ---------------------------
  upParams(method, params, ctx): StepOutcome<Frame> {
    if (method === HOLD || method === RECORD_GUARD) return sameBuildOnly(method);
    if (method === RELEASE) return releaseSkew();
    const obj = record(params);
    if (obj === undefined || method === WATCH || method === WATCH_NEXT) return { method, params };
    if (method === SET_AUTO_ACCEPT) {
      const old = Proto44.SetAutoAcceptParams.safeParse(params);
      // Validated as 44 first: a 45 shape from a 44 connection is not taken.
      if (!old.success) {
        return refusal(JsonRpcErrorCode.InvalidParams, `invalid params for ${method}`);
      }
      const { sessionId, on } = old.data;
      // D4a: ON while the session is `guarded` is NEUTRALIZED, not refused — the
      // 0.16 client applies ON locally first and keeps it on an error. The call
      // becomes «set guarded» (the mode it already has: no effect), which still
      // runs the handler and all its caller checks; on its success the session
      // re-announces its true value first, which a 44 client reads as
      // `on: false`: its switch goes off, and the result clears its pending set.
      if (on && ctx.autoAcceptMode?.(sessionId) === "guarded") {
        return {
          kind: "neutralized",
          frame: { method, params: { ...without(obj, "on"), mode: "guarded" } },
          updates: [{ sessionId, update: { type: "auto_accept", mode: "guarded" } }],
        };
      }
      return { method, params: { ...without(obj, "on"), mode: on ? "on" : "off" } };
    }
    // session/open
    if (obj.adopt === true) return sameBuildOnly(`${method}{adopt}`);
    if (obj.autoAccept === undefined) return { method, params };
    const old = Proto44.OpenAutoAccept.safeParse(obj.autoAccept);
    if (!old.success) {
      return refusal(JsonRpcErrorCode.InvalidParams, `invalid params for ${method}`);
    }
    return { method, params: { ...obj, autoAccept: old.data ? "on" : "off" } };
  },

  // --- daemon side: results and updates to a 44 client, down -------------
  downResult(method, result) {
    const obj = record(result);
    if (obj === undefined) return result;
    if (method === SET_AUTO_ACCEPT) {
      return isMode(obj.mode) ? { ...without(obj, "mode"), on: modeTo44(obj.mode) } : result;
    }
    if (method === OPEN) {
      const rest = without(obj, "guard");
      return isMode(obj.autoAccept) ? { ...rest, autoAccept: modeTo44(obj.autoAccept) } : rest;
    }
    if (method === WATCH_NEXT) return mapBatch(obj, downUpdate44);
    if (method === WATCH) {
      const state = record(obj.state);
      if (state === undefined || !Array.isArray(state.pending)) return result;
      return { ...obj, state: { ...state, pending: state.pending.map(downAsk44) } };
    }
    return result;
  },

  downUpdate: (params) => downUpdate44(params),

  // --- client side: a 45 client's requests to a 44 daemon, down ----------
  downParams(method, params) {
    if (method === HOLD) return sameBuildOnly(method);
    if (method === RECORD_GUARD) {
      // What a 44 daemon itself answers: the audit is lost, never the decision.
      return refusal(JsonRpcErrorCode.MethodNotFound, `unknown method: ${method}`);
    }
    if (method === RELEASE) return releaseSkew();
    const obj = record(params);
    if (obj === undefined || method === WATCH || method === WATCH_NEXT) return { method, params };
    if (method === SET_AUTO_ACCEPT) {
      if (obj.mode === "guarded") return cannotGuard();
      if (!isMode(obj.mode)) return { method, params };
      return { method, params: { ...without(obj, "mode"), on: obj.mode === "on" } };
    }
    if (obj.adopt === true) return sameBuildOnly(`${method}{adopt}`);
    if (obj.autoAccept === "guarded") return cannotGuard();
    if (!isMode(obj.autoAccept)) return { method, params };
    return { method, params: { ...obj, autoAccept: obj.autoAccept === "on" } };
  },

  // --- client side: a 44 daemon's results and updates, up ----------------
  upResult(method, result) {
    const obj = record(result);
    if (obj === undefined) return result;
    if (method === SET_AUTO_ACCEPT) {
      const old = Proto44.SetAutoAcceptResult.safeParse(result);
      return old.success ? { ...without(obj, "on"), mode: old.data.on ? "on" : "off" } : result;
    }
    if (method === OPEN && typeof obj.autoAccept === "boolean") {
      return { ...obj, autoAccept: obj.autoAccept ? "on" : "off" };
    }
    if (method === WATCH_NEXT) return mapBatch(obj, upUpdate44);
    return result;
  },

  upUpdate: (params) => upUpdate44(params),
};

/** A held ask reaches the 44 client as an ORDINARY ask: a person answers it. */
function downAsk44(update: unknown): unknown {
  const ask = record(update);
  return ask?.type === "permission_request" && ask.guard !== undefined
    ? without(ask, "guard")
    : update;
}

function downUpdate44(params: unknown): unknown {
  const frame = record(params);
  const update = record(frame?.update);
  if (frame === undefined || update === undefined) return params;
  if (update.type === "auto_accept" && isMode(update.mode)) {
    return { ...frame, update: { ...without(update, "mode"), on: modeTo44(update.mode) } };
  }
  // `autoAnswer: "guard"` passes as is (a 44 router suppresses any).
  if (update.type === "permission_request") return { ...frame, update: downAsk44(update) };
  return params;
}

function upUpdate44(params: unknown): unknown {
  const frame = record(params);
  const update = record(frame?.update);
  if (frame === undefined || update === undefined || update.type !== "auto_accept") {
    return params;
  }
  const old = Proto44.AutoAcceptUpdate.safeParse(update);
  if (!old.success) return params;
  return { ...frame, update: { ...without(update, "on"), mode: old.data.on ? "on" : "off" } };
}

/** A `watch_next` batch: each update as the live stream would carry it. */
function mapBatch(batch: Record<string, unknown>, each: (params: unknown) => unknown): unknown {
  return Array.isArray(batch.updates) ? { ...batch, updates: batch.updates.map(each) } : batch;
}
