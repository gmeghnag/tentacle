/**
 * The sensor link (docs/feat/mobile-sensors.md, Implementation — S5, Design 7):
 * ONE session-less device connection to the chosen `serve`, held through the
 * background while recording. It carries only `initialize`, `sensor/state` and
 * `sensor/push`.
 *
 * Why it is not the main link: a held main link would keep this phone ATTACHED
 * to every session it follows, and the push rules skip an attached device — a
 * permission ask during the run would reach no banner (F-S5-15). Attachment is
 * per session, not per socket, so a connection that never attaches a session
 * touches none of that.
 *
 * Rules:
 * - **The same stack** (§7 one session path): `openComputer` → `RemoteClient`
 *   → `Connection`, the app's own dial deps. The narrow type has NO `client`
 *   and no session method; it is never put in `LINKS` / `LIVE_LINKS` / `CLIENTS`.
 * - **Its own diagnoser** (rev 1, finding 6): a background dial failure here
 *   never rewrites what the main screen shows for that computer.
 * - **Open order** (rev 1, finding 9): `openComputer` dials at construction,
 *   so: open ⇒ `holdWhile()` if wanted ⇒ only then `suspend()` in the
 *   background — the first socket is kept, not closed and redialled.
 * - **`revoked` from the LINK**: `stopped` + this link's diagnoser verdict.
 */
import type { LinkStatus } from "@tentacle/client";
import {
  DomainErrorCode,
  JsonRpcErrorCode,
  type SensorPushParams,
  type SensorPushResult,
  type SensorStateResult,
} from "@tentacle/protocol";
import type { StoredComputer } from "./computers.ts";
import type { ComputerLink, OpenComputerDeps } from "./connection.ts";
import { type LinkDiagnoser, createLinkDiagnoser } from "./link-diagnosis.ts";
import type { CallErrorKind } from "./sensor-uploader.ts";

/** The app's dial deps, minus the per-computer diagnoser (the sensor link has its own). */
export type SensorDialDeps = Omit<OpenComputerDeps, "diagnosis">;

export type SensorLinkStatus =
  | { readonly kind: "up" }
  | { readonly kind: "down" }
  | { readonly kind: "stopped"; readonly revoked: boolean };

export interface SensorLink {
  sensorState(): Promise<SensorStateResult>;
  sensorPush(params: SensorPushParams): Promise<SensorPushResult>;
  onStatus(listener: (status: SensorLinkStatus) => void): () => void;
  suspend(): void;
  resume(): void;
  /** Take the untimed gate hold; returns its release (idempotent). */
  holdWhile(): () => void;
  /** This link's own diagnosis (never the main screen's). */
  readonly diagnosis: LinkDiagnoser;
  close(): Promise<void>;
}

/** The one call deadline: a push that never answers is a `timeout` (budget halving). */
export const SENSOR_CALL_TIMEOUT_MS = 30_000;

/** Map a failed `sensor/*` call to the uploader's error class. */
export function callErrorKind(error: unknown): CallErrorKind {
  if (error instanceof SensorCallTimeout) return "timeout";
  const code = (error as { code?: unknown } | null)?.code;
  if (code === JsonRpcErrorCode.MethodNotFound) return "method-not-found";
  if (code === JsonRpcErrorCode.InvalidParams) return "invalid-params";
  if (code === DomainErrorCode.Unauthorized) return "unauthorized";
  if (typeof code === "number") return "other";
  // A closed channel, "not connected to the daemon", a dropped socket.
  return "link";
}

export class SensorCallTimeout extends Error {
  constructor() {
    super("sensor call timed out");
    this.name = "SensorCallTimeout";
  }
}

function withDeadline<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new SensorCallTimeout()), ms);
  });
  return Promise.race([p, deadline]).finally(() => clearTimeout(timer));
}

/** The `LinkStatus` → `SensorLinkStatus` projection (pure). */
export function sensorStatusOf(status: LinkStatus, diagnosis: LinkDiagnoser): SensorLinkStatus {
  if (status.state === "up") return { kind: "up" };
  if (status.state === "reconnecting") return { kind: "down" };
  return { kind: "stopped", revoked: diagnosis.current() === "revoked" };
}

export interface OpenSensorLinkOptions {
  /** Take `holdWhile` right after the open (recording on a bundle that records in the background). */
  readonly hold: boolean;
  /** The app is in the background now: suspend after the hold. */
  readonly background: boolean;
  /** Injected for tests; the app passes `openComputer`. */
  readonly open: (computer: StoredComputer, deps: OpenComputerDeps) => Promise<ComputerLink>;
  readonly callTimeoutMs?: number;
  /**
   * The sensor link's OWN diagnoser, kept by the caller across redials of one
   * target so a failed first dial's verdict (`revoked`) is readable after the
   * rejection. Never the app's `diagnoserFor(id)`. Omitted = a fresh one.
   */
  readonly diagnosis?: LinkDiagnoser;
}

/**
 * Dial the sensor link. Returns the link and the hold's release when one was
 * taken. Rejects like `openComputer` (the caller retries with backoff); the
 * diagnoser has recorded why.
 */
export async function openSensorLink(
  computer: StoredComputer,
  deps: SensorDialDeps,
  options: OpenSensorLinkOptions,
): Promise<{ readonly link: SensorLink; readonly release: (() => void) | null }> {
  const diagnosis = options.diagnosis ?? createLinkDiagnoser();
  const opened = await options.open(computer, { ...deps, diagnosis });
  const release = options.hold ? opened.holdWhile() : null;
  if (options.background) opened.suspend();
  const timeout = options.callTimeoutMs ?? SENSOR_CALL_TIMEOUT_MS;
  const client = opened.client;
  const link: SensorLink = {
    sensorState: () => withDeadline(client.sensorState(), timeout),
    sensorPush: (params) => withDeadline(client.sensorPush(params), timeout),
    onStatus: (listener) =>
      opened.onStatus((status) => listener(sensorStatusOf(status, diagnosis))),
    suspend: () => opened.suspend(),
    resume: () => opened.resume(),
    holdWhile: () => opened.holdWhile(),
    diagnosis,
    close: () => opened.close(),
  };
  return { link, release };
}
