/**
 * A `WireCodec`: the composition of the steps `(version, PROTOCOL_VERSION]` for
 * one connection (docs/feat/protocol-n-minus-1.md D2/D3). `codecFor` returns
 * `undefined` for a native connection — identity, and zero cost on the hot path.
 * For an older one, only the names a step `touches` are mapped (a set lookup per
 * frame).
 *
 * UP (an older peer's frame → the current shape) applies the steps oldest
 * first; DOWN applies them newest first. A refusal or a neutralized call stops the
 * chain. `RpcPeer` calls the six entries at the points where it already
 * validates, so the current schema still runs on every translated frame.
 */
import { MIN_PROTOCOL_VERSION, PROTOCOL_VERSION } from "../version.ts";
import { STEPS } from "./steps.ts";
import {
  type Frame,
  type Refusal,
  type StepCtx,
  type StepOutcome,
  type WireStep,
  isNeutralized,
  isRefusal,
} from "./types.ts";

const SESSION_UPDATE = "session/update";

export interface WireCodec {
  /** The protocol this connection speaks. */
  readonly version: number;
  /** An inbound request (the peer's shape → ours): before the name check and the params parse. */
  inRequest(method: string, params: unknown): StepOutcome<Frame>;
  /** Our result to an inbound request (keyed on OUR method name). */
  outResult(method: string, result: unknown): unknown;
  /** An outbound request, after our own params check; the frame on the wire. */
  outRequest(method: string, params: unknown): Frame | Refusal;
  /** The peer's result to our request (keyed on OUR method name), before its parse. */
  inResult(method: string, result: unknown): unknown;
  /** An inbound notification, before the name check and the parse. */
  inNotification(method: string, params: unknown): Frame | Refusal;
  /** An outbound notification (never validated: the hot `session/update` stream). */
  outNotification(method: string, params: unknown): Frame | Refusal;
}

const updateType = (params: unknown): string | undefined => {
  const update = (params as { update?: { type?: unknown } } | null)?.update;
  return typeof update?.type === "string" ? update.type : undefined;
};

/** The steps a connection at `version` crosses, oldest first; throws on a hole. */
export function stepsFor(
  version: number,
  steps: Readonly<Record<number, WireStep>> = STEPS,
  current: number = PROTOCOL_VERSION,
): WireStep[] {
  const out: WireStep[] = [];
  for (let n = version + 1; n <= current; n += 1) {
    const step = steps[n];
    if (step === undefined) {
      throw new Error(`no compat step into protocol ${n}: cannot serve protocol ${version}`);
    }
    out.push(step);
  }
  return out;
}

/** May a peer that speaks `version` be served? (`initialize`'s window, D3.) */
export function servesVersion(
  version: number,
  min: number = MIN_PROTOCOL_VERSION,
  current: number = PROTOCOL_VERSION,
): boolean {
  return Number.isInteger(version) && version >= min && version <= current;
}

/**
 * The codec for a peer that speaks `version`, or `undefined` when it speaks
 * ours. Throws for a version outside the window (the caller checks first).
 */
export function codecFor(
  version: number,
  ctx: StepCtx = {},
  options: {
    readonly steps?: Readonly<Record<number, WireStep>>;
    readonly min?: number;
    readonly current?: number;
  } = {},
): WireCodec | undefined {
  const current = options.current ?? PROTOCOL_VERSION;
  if (version === current) return undefined;
  if (!servesVersion(version, options.min ?? MIN_PROTOCOL_VERSION, current)) {
    throw new Error(`protocol ${version} is outside the served window`);
  }
  const up = stepsFor(version, options.steps ?? STEPS, current);
  const down = [...up].reverse();
  const touchesMethod = (s: WireStep, method: string) => s.methods.has(method);
  const touchesUpdate = (s: WireStep, params: unknown) => {
    const type = updateType(params);
    return type !== undefined && s.updates.has(type);
  };

  return {
    version,
    inRequest(method, params) {
      let frame: Frame = { method, params };
      for (const step of up) {
        if (step.upParams === undefined || !touchesMethod(step, frame.method)) continue;
        const out = step.upParams(frame.method, frame.params, ctx);
        if (isRefusal(out) || isNeutralized(out)) return out;
        frame = out;
      }
      return frame;
    },
    outResult(method, result) {
      let out = result;
      for (const step of down) {
        if (step.downResult !== undefined && touchesMethod(step, method)) {
          out = step.downResult(method, out);
        }
      }
      return out;
    },
    outRequest(method, params) {
      let frame: Frame = { method, params };
      for (const step of down) {
        if (step.downParams === undefined || !touchesMethod(step, frame.method)) continue;
        const out = step.downParams(frame.method, frame.params);
        if (isRefusal(out)) return out;
        frame = out;
      }
      return frame;
    },
    inResult(method, result) {
      let out = result;
      for (const step of up) {
        if (step.upResult !== undefined && touchesMethod(step, method)) {
          out = step.upResult(method, out);
        }
      }
      return out;
    },
    inNotification(method, params) {
      if (method !== SESSION_UPDATE) return { method, params };
      let out = params;
      for (const step of up) {
        if (step.upUpdate !== undefined && touchesUpdate(step, out)) out = step.upUpdate(out);
      }
      return { method, params: out };
    },
    outNotification(method, params) {
      if (method !== SESSION_UPDATE) return { method, params };
      let out = params;
      for (const step of down) {
        if (step.downUpdate === undefined || !touchesUpdate(step, out)) continue;
        const next = step.downUpdate(out);
        if (isRefusal(next)) return next;
        out = next;
      }
      return { method, params: out };
    },
  };
}
