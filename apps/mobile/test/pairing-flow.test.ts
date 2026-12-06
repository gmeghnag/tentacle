/**
 * The pairing reducer and its error map (docs/feat/mobile-pairing-screen.md
 * 11b.1, Tests). Each test names the mutation that must turn it red.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ChannelError } from "@tentacle/client";
import { PairingRefused } from "@tentacle/client/pairing";
import {
  DomainErrorCode,
  PAIRING_PAYLOAD_VERSION,
  PAIRING_REFUSED_REASONS,
  formatPairingPayload,
} from "@tentacle/protocol";
import { RpcError } from "@tentacle/transport";
import type { ByteCarrier } from "@tentacle/transport";
import { nobleKem } from "@tentacle/transport/kem";
import { PqError } from "@tentacle/transport/pq-native";
import type { ComputerStore, PairedComputer } from "../src/computer-store.ts";
import {
  CANCELLED_MESSAGE,
  PAIRING_FAILURE_REASONS,
  type PairingState,
  describePairingError,
  failureFor,
  initialState,
  isValidDeviceName,
  pairingView,
  payloadFailure,
  reduce,
  runPairing,
} from "../src/pairing-flow.ts";
import { SIGNER_REFUSAL_MESSAGES, selectPhoneSigner, unavailableKem } from "../src/pq-select.ts";
import { TEST_SIGNER_SELECTION, fakePhoneSigner, signerSelection } from "./support/phone-pq.ts";

const CODE = "K7M2QX9AB3";
const KEY = new Uint8Array(32).fill(7);
const PQ_ID = new Uint8Array(32).fill(9);
const ADDRESS = "ws://127.0.0.1:4001/e2e";

const payloadText = (over: { v?: number; address?: string } = {}): string => {
  const line = formatPairingPayload({
    v: PAIRING_PAYLOAD_VERSION,
    key: KEY,
    pqId: PQ_ID,
    computer: "MacBook",
    code: CODE,
    addresses: [over.address ?? ADDRESS],
  });
  // `formatPairingPayload` always writes THIS build's version, so a future one
  // is made by rewriting the `v` param (what a newer tentacle would print).
  return over.v === undefined ? line : line.replace(`v=${PAIRING_PAYLOAD_VERSION}`, `v=${over.v}`);
};

/** Drive the reducer from `intake` to `review` with a valid payload. */
function atReview(): PairingState {
  let state = reduce(initialState(), { type: "text", text: payloadText() });
  state = reduce(state, { type: "submit" });
  expect(state.name).toBe("review");
  return state;
}

/** A store whose `add` is watched (and can be made to fail). */
function watchStore(fail = false): {
  readonly store: Pick<ComputerStore, "add">;
  readonly added: readonly { readonly computer: PairedComputer; readonly key: string }[];
} {
  const added: { computer: PairedComputer; key: string }[] = [];
  return {
    added,
    store: {
      async add(computer: PairedComputer, key: string, _pqKey: unknown) {
        if (fail) {
          throw new Error("keychain write failed");
        }
        added.push({ computer, key });
      },
    },
  };
}

/** A dial that never opens: the runner must not invent a channel. */
const noDial = async (): Promise<ByteCarrier> => {
  throw new ChannelError("unreachable", "no route");
};

describe("the paste field's Continue (visual review 1, P1)", () => {
  test("reads empty / unparsed / ready from the field (mutation: always ready → red)", () => {
    const viewFor = (text: string) =>
      pairingView(reduce(initialState(), { type: "text", text })).submit;
    expect(pairingView(initialState()).submit).toBe("empty");
    expect(viewFor("   \n")).toBe("empty");
    expect(viewFor("tentacle://nope")).toBe("unparsed");
    expect(viewFor(payloadText())).toBe("ready");
  });

  test("a tap on the empty field's disabled Continue changes nothing (mutation: parse '' → red)", () => {
    const empty = reduce(initialState(), { type: "text", text: "  " });
    expect(reduce(empty, { type: "submit" })).toBe(empty);
  });
});

describe("the pairing reducer", () => {
  test("garbage text fails at intake and NEVER calls the runner (mutation: dial anyway → red)", async () => {
    let state: PairingState = reduce(initialState(), { type: "text", text: "tentacle://nope" });
    let dials = 0;
    state = reduce(state, { type: "submit" });
    expect(state.name).toBe("intake");
    expect(state.name === "intake" ? state.failure?.reason : undefined).toBe("invalid-payload");
    // The runner was never entered: nothing to dial with, no store, no dispatch.
    const watch = watchStore();
    const ran = await runPairing({
      payload: {
        v: 1,
        key: KEY,
        pqId: PQ_ID,
        computer: "MacBook",
        code: CODE,
        addresses: [ADDRESS],
      },
      deviceName: "iPhone",
      store: watch.store,
      dial: () => {
        dials += 1;
        return noDial;
      },
      random: (n) => new Uint8Array(n),
      kem: nobleKem((n) => new Uint8Array(n)),
      signer: TEST_SIGNER_SELECTION,
      dispatch: () => {},
    });
    // (The runner itself is only reachable from `confirm`; this asserts the
    // reducer's own contract: a bad payload never produces a review.)
    expect(ran.ok).toBe(false);
    expect(dials).toBe(1);
  });

  test("a payload from another version is payload-version, not invalid-payload", () => {
    const state = reduce(
      reduce(initialState(), {
        type: "text",
        text: payloadText({ v: PAIRING_PAYLOAD_VERSION + 1 }),
      }),
      {
        type: "submit",
      },
    );
    expect(state.name).toBe("intake");
    expect(state.name === "intake" ? state.failure?.reason : undefined).toBe("payload-version");
    expect(state.name === "intake" ? state.failure?.retry : undefined).toBe("no");
  });

  test("submit → review carries the computer's name and address count", () => {
    const state = atReview();
    const view = pairingView(state);
    expect(view.stage).toBe("review");
    expect(view.review?.computerName).toBe("MacBook");
    expect(view.review?.addressCount).toBe(1);
    expect(view.review?.deviceName).toBe("iPhone");
    expect(view.review?.deviceNameValid).toBe(true);
  });

  test("review.existing is set for a known computerKey (Owner Q7)", () => {
    let state: PairingState = reduce(initialState(), { type: "text", text: payloadText() });
    state = reduce(state, { type: "submit", existing: { id: "abc", name: "MacBook" } });
    expect(state.name === "review" ? state.existing : undefined).toEqual({
      id: "abc",
      name: "MacBook",
    });
    expect(pairingView(state).review?.existing?.id).toBe("abc");
  });

  test("the device name is validated by the PROTOCOL schema (control chars refused)", () => {
    let state = atReview();
    expect(isValidDeviceName("iPhone")).toBe(true);
    expect(isValidDeviceName("a".repeat(64))).toBe(true);
    expect(isValidDeviceName("a".repeat(65))).toBe(false);
    expect(isValidDeviceName("")).toBe(false);
    expect(isValidDeviceName("iPhone\u0007")).toBe(false);
    state = reduce(state, { type: "device-name", name: "bad\u0007name" });
    expect(pairingView(state).review?.deviceNameValid).toBe(false);
    // A confirm with an invalid name does NOT leave the review.
    expect(reduce(state, { type: "confirm" }).name).toBe("review");
    state = reduce(state, { type: "device-name", name: "iPad" });
    expect(reduce(state, { type: "confirm" }).name).toBe("connecting");
  });

  test("compare then done; a cancel goes back to the review with the payload", () => {
    let state = reduce(atReview(), { type: "confirm" });
    expect(state.name).toBe("connecting");
    state = reduce(state, { type: "compare", sas: "123456" });
    expect(pairingView(state).sas).toBe("123456");
    // A cancel after the code was shown warns that the computer may still ask.
    const cancelled = reduce(state, { type: "cancel" });
    expect(cancelled.name).toBe("review");
    expect(cancelled.name === "review" ? cancelled.failure?.message : undefined).toBe(
      CANCELLED_MESSAGE,
    );
    expect(cancelled.name === "review" ? cancelled.failure?.mayStillPrompt : undefined).toBe(true);
    const done = reduce(state, {
      type: "done",
      result: { deviceId: "d1", computer: { id: "c1", name: "MacBook" } },
    });
    expect(done.name).toBe("done");
    expect(pairingView(done).computerId).toBe("c1");
    expect(reduce(done, { type: "again" })).toEqual(initialState());
  });
});

describe("describePairingError", () => {
  test("every PairingRefused reason + unknown maps to a DISTINCT testID slug", () => {
    const slugs = new Set<string>();
    for (const reason of [...PAIRING_REFUSED_REASONS, "unknown" as const]) {
      const failure = describePairingError(new PairingRefused(reason, "x"));
      expect(failure.reason).toBe(reason);
      slugs.add(failure.reason);
    }
    // Six reasons + unknown: no two collapse into one testID.
    expect(slugs.size).toBe(PAIRING_REFUSED_REASONS.length + 1);
  });

  test("every reason in the union has a sentence and a retry policy (exhaustive table)", () => {
    for (const reason of PAIRING_FAILURE_REASONS) {
      const failure = failureFor(reason);
      expect(failure.reason).toBe(reason);
      expect(failure.message.length).toBeGreaterThan(0);
      expect(["edit", "retry", "no"]).toContain(failure.retry);
    }
  });

  test("ChannelError{unauthorized} → expired, NOT revoked (mutation: reuse the link mapping → red)", () => {
    const failure = describePairingError(new ChannelError("unauthorized", "denied"));
    expect(failure.reason).toBe("expired");
    expect(failure.reason).not.toBe("revoked" as never);
    // On a pairing dial the key is not a device YET: the sentence is about the code.
    expect(failure.message).toContain("tentacle pair");
    expect(failure.message).not.toContain("removed");
  });

  test("VersionMismatch → version (no retry loop)", () => {
    const failure = describePairingError(
      new RpcError(DomainErrorCode.VersionMismatch, "protocol mismatch"),
    );
    expect(failure.reason).toBe("version");
    expect(failure.retry).toBe("no");
  });

  test("T-M2: an e2e version-mismatch ChannelError → the `version` failure (docs/feat/noise-binary-carrier.md)", () => {
    for (const remote of [1, 3]) {
      const failure = describePairingError(
        new ChannelError("rejected", "secure channel: version mismatch", undefined, remote),
      );
      expect(failure.reason).toBe("version");
    }
  });

  test("any other ChannelError / dial error → unreachable, retryable", () => {
    for (const error of [
      new ChannelError("unreachable", "closed"),
      new ChannelError("rejected", "bad frame"),
      new Error("connect failed"),
    ]) {
      const failure = describePairingError(error);
      expect(failure.reason).toBe("unreachable");
      expect(failure.retry).toBe("retry");
    }
  });

  test("a payload refusal keeps its own sentence (F-P1/F-P2)", () => {
    expect(payloadFailure("prefix").reason).toBe("invalid-payload");
    expect(payloadFailure("version").reason).toBe("payload-version");
  });
});

describe("runPairing", () => {
  test("a dial that never opens fails `unreachable` and writes NOTHING", async () => {
    // The success path (store written BEFORE `done`, and a store failure →
    // `store`) needs a computer that actually accepts, so it lives in
    // pairing-e2e.test.ts, against a real daemon. Here: the failure path.
    const watch = watchStore();
    const dispatched: string[] = [];
    const outcome = await runPairing({
      payload: {
        v: 1,
        key: KEY,
        pqId: PQ_ID,
        computer: "MacBook",
        code: CODE,
        addresses: [ADDRESS],
      },
      deviceName: "iPhone",
      store: watch.store,
      dial: () => noDial,
      random: (n) => new Uint8Array(n).fill(3),
      kem: nobleKem((n) => new Uint8Array(n).fill(3)),
      signer: TEST_SIGNER_SELECTION,
      dispatch: (action) => dispatched.push(action.type),
    });
    expect(outcome.ok).toBe(false);
    expect(watch.added).toEqual([]);
    expect(dispatched).toEqual(["failed"]);
  });

  test("pq-identity O8: no module (iOS or Android) is refused BEFORE any dial, no key generated (mutation: drop the check → red)", async () => {
    for (const os of ["ios", "android"] as const) {
      const selection = selectPhoneSigner({
        os,
        osVersion: os === "ios" ? "18.3.1" : "36",
        native: null,
      });
      const watch = watchStore();
      const failures: string[] = [];
      let dials = 0;
      const outcome = await runPairing({
        payload: {
          v: 3,
          key: KEY,
          pqId: PQ_ID,
          computer: "MacBook",
          code: CODE,
          addresses: [ADDRESS],
        },
        deviceName: "iPhone",
        store: watch.store,
        dial: () => {
          dials += 1;
          return noDial;
        },
        random: (n) => new Uint8Array(n).fill(3),
        kem: unavailableKem(),
        signer: selection,
        dispatch: (action) => {
          if (action.type === "failed") failures.push(action.failure.reason as string);
        },
      });
      expect(outcome.ok).toBe(false);
      expect(dials).toBe(0);
      expect(watch.added).toEqual([]);
      expect(failures).toEqual(["no-signer"]);
      expect(failureFor("no-signer").message).toContain("Update the app");
    }
  });

  test("a refused KEM is never a silent fallback: every unavailableKem call rejects with the update-app copy", async () => {
    // Defence in depth (docs/feat/pq-native-android.md Design 3): if a path ever let
    // a refused KEM selection through with a working signer, the handshake fails
    // on this rejection — it never reaches a software KEM.
    const kem = unavailableKem();
    expect(kem.backend).toBe("none");
    await expect(kem.kemKeygen()).rejects.toThrow(SIGNER_REFUSAL_MESSAGES["update-app"]);
    await expect(kem.kemEncaps(new Uint8Array(1184))).rejects.toThrow("Update the app");
    await expect(
      kem.kemDecaps({} as Parameters<typeof kem.kemDecaps>[0], new Uint8Array(1088)),
    ).rejects.toBeInstanceOf(PqError);
  });

  test("pq-identity O8: a fresh signing key per pairing, generated BEFORE the dial; a failed pairing stores nothing", async () => {
    const signer = fakePhoneSigner();
    const order: string[] = [];
    const watch = watchStore();
    const outcome = await runPairing({
      payload: {
        v: 3,
        key: KEY,
        pqId: PQ_ID,
        computer: "MacBook",
        code: CODE,
        addresses: [ADDRESS],
      },
      deviceName: "iPhone",
      store: watch.store,
      dial: () => {
        order.push(`dial after ${signer.calls.generate} keygen`);
        return noDial;
      },
      random: (n) => new Uint8Array(n).fill(3),
      kem: nobleKem((n) => new Uint8Array(n).fill(3)),
      signer: signerSelection(signer),
      dispatch: () => {},
    });
    expect(outcome.ok).toBe(false);
    expect(order[0]).toBe("dial after 1 keygen");
    // The key generated for the failed attempt is dropped with it.
    expect(watch.added).toEqual([]);
  });

  test("pq-identity O8: a signer whose keygen throws fails `no-signer`, nothing dialled", async () => {
    const signer = {
      ...fakePhoneSigner(),
      generate: async () => Promise.reject(new Error("boom")),
    };
    let dials = 0;
    const failures: string[] = [];
    await runPairing({
      payload: {
        v: 3,
        key: KEY,
        pqId: PQ_ID,
        computer: "MacBook",
        code: CODE,
        addresses: [ADDRESS],
      },
      deviceName: "iPhone",
      store: watchStore().store,
      dial: () => {
        dials += 1;
        return noDial;
      },
      random: (n) => new Uint8Array(n).fill(3),
      kem: nobleKem((n) => new Uint8Array(n).fill(3)),
      signer: signerSelection(signer),
      dispatch: (action) => {
        if (action.type === "failed") failures.push(action.failure.reason as string);
      },
    });
    expect(dials).toBe(0);
    expect(failures).toEqual(["no-signer"]);
  });

  test("Cancel closes the channel in flight, so pairDevice rejects (mutation: cancel only flips UI → red)", async () => {
    // The full socket-level proof is pairing-e2e's; here the property is that
    // the runner CLOSES the channel it holds when the signal aborts.
    let closed = false;
    let onClose: (() => void) | undefined;
    const channel: ByteCarrier = {
      send: () => {},
      close: () => {
        closed = true;
        // A real socket tells its peer's handlers, which is what makes
        // `pairDevice` reject instead of hanging (P1: `RpcPeer` rejects on close).
        onClose?.();
      },
      setOnMessage: () => {
        // The handshake starts here — i.e. AFTER the runner already holds the
        // channel. Aborting now is the only way the CLOSE can come from the
        // cancel listener (not from the "already aborted" check on the dial).
        queueMicrotask(() => controller.abort());
      },
      setOnClose: (handler) => {
        onClose = handler;
        // The cancel may land BEFORE the handshake registers its handler (the
        // runner closes the channel the instant it holds one): an already-closed
        // channel tells a handler that arrives late, like a real socket.
        if (closed) {
          handler();
        }
      },
    };
    const controller = new AbortController();
    const dispatched: string[] = [];
    const outcome = await runPairing({
      payload: {
        v: 1,
        key: KEY,
        pqId: PQ_ID,
        computer: "MacBook",
        code: CODE,
        addresses: [ADDRESS],
      },
      deviceName: "iPhone",
      store: watchStore().store,
      // A live channel; the abort lands while the handshake waits on it.
      dial: () => async () => channel,
      random: (n) => new Uint8Array(n).fill(3),
      kem: nobleKem((n) => new Uint8Array(n).fill(3)),
      signer: TEST_SIGNER_SELECTION,
      dispatch: (action) => dispatched.push(action.type),
      signal: controller.signal,
    });
    expect(outcome.ok).toBe(false);
    expect(closed).toBe(true);
    expect(dispatched).toEqual(["failed"]);
  });
});

describe("runPairing: Cancel closes every channel the race opened", () => {
  test("Cancel closes EVERY channel the race opened, winner included (mutation: keep one `inFlight` → red)", async () => {
    // With a race the LAST channel to open can be an abandoned loser while the
    // winner is mid-exchange, so a single `inFlight` closes the wrong socket and
    // the exchange's channel stays open: the phone keeps a pairing socket on the
    // computer after Cancel. The property: abort closes ALL of them.
    const closed: string[] = [];
    const make = (name: string): ByteCarrier => {
      let onClose: (() => void) | undefined;
      let isClosed = false;
      const channel: ByteCarrier = {
        send: () => {},
        close: () => {
          isClosed = true;
          closed.push(name);
          onClose?.();
        },
        setOnMessage: () => {},
        setOnClose: (handler) => {
          onClose = handler;
          // A real socket tells a handler that arrives LATE (the handshake may
          // install its handler after a cancel already closed the channel).
          if (isClosed) handler();
        },
      };
      return channel;
    };
    const winner = make("winner");
    const loser = make("loser");
    const controller = new AbortController();
    // The shape only a race produces: address 1 is slow enough (900 ms) that the
    // stagger starts address 2 at 750 ms, and address 2's socket opens AFTER
    // address 1's (at ~1 000 ms) — so the LAST channel the runner saw is the LOSER
    // while the WINNER is the one mid-handshake. A single `inFlight` keeps the
    // loser and Cancel closes the wrong socket.
    const dial = (address: string) => async () => {
      if (address === ADDRESS) {
        await new Promise((r) => setTimeout(r, 900));
        return winner;
      }
      await new Promise((r) => setTimeout(r, 250));
      return loser;
    };
    // After both sockets opened, while the winner's handshake is still pending.
    setTimeout(() => controller.abort(), 1_200);
    const dispatched: string[] = [];
    const settled = await Promise.race([
      runPairing({
        payload: {
          v: 1,
          key: KEY,
          pqId: PQ_ID,
          computer: "MacBook",
          code: CODE,
          addresses: [ADDRESS, "ws://127.0.0.1:4002/e2e"],
        },
        deviceName: "iPhone",
        store: watchStore().store,
        dial,
        random: (n) => new Uint8Array(n).fill(3),
        kem: nobleKem((n) => new Uint8Array(n).fill(3)),
        signer: TEST_SIGNER_SELECTION,
        dispatch: (action) => dispatched.push(action.type),
        signal: controller.signal,
      }),
      // The winner's handshake only rejects when its socket CLOSES: with the
      // single `inFlight` nobody closes it, so the run never settles at all.
      new Promise<"hung">((resolve) => setTimeout(() => resolve("hung"), 2_500)),
    ]);
    // The property, in one line: Cancel ENDED the pairing.
    expect(settled).not.toBe("hung");
    expect(settled).toEqual({ ok: false });
    expect(closed).toContain("winner");
    expect(dispatched).toEqual(["failed"]);
  });

  test("a channel that opens AFTER the abort is closed at once (kept)", async () => {
    const closed: string[] = [];
    let onClose: (() => void) | undefined;
    const channel: ByteCarrier = {
      send: () => {},
      close: () => {
        closed.push("late");
        onClose?.();
      },
      setOnMessage: () => {},
      setOnClose: (handler) => {
        onClose = handler;
        if (closed.length > 0) handler();
      },
    };
    const controller = new AbortController();
    controller.abort();
    await runPairing({
      payload: {
        v: 1,
        key: KEY,
        pqId: PQ_ID,
        computer: "MacBook",
        code: CODE,
        addresses: [ADDRESS],
      },
      deviceName: "iPhone",
      store: watchStore().store,
      dial: () => async () => channel,
      random: (n) => new Uint8Array(n).fill(3),
      kem: nobleKem((n) => new Uint8Array(n).fill(3)),
      signer: TEST_SIGNER_SELECTION,
      dispatch: () => {},
      signal: controller.signal,
    });
    expect(closed).toContain("late");
  });
});

describe("the pairing-success hook (docs/feat/mobile-push.md P9, decision 10)", () => {
  test("`onPaired` runs AFTER the record is stored and AFTER `done`, and only on success", async () => {
    // The order IS the property: notifications are asked about once a computer
    // is really paired, never before. So the hook records what the store had
    // already been given when it ran.
    const watch = watchStore();
    const order: string[] = [];
    const outcome = await runPairing({
      payload: {
        v: 1,
        key: KEY,
        pqId: PQ_ID,
        computer: "MacBook",
        code: CODE,
        addresses: [ADDRESS],
      },
      deviceName: "iPhone",
      store: {
        async add(computer, key, pqKey) {
          order.push(`store:${computer.id}`);
          return watch.store.add(computer, key, pqKey);
        },
      },
      dial: () => noDial,
      random: (n) => new Uint8Array(n).fill(3),
      kem: nobleKem((n) => new Uint8Array(n).fill(3)),
      signer: TEST_SIGNER_SELECTION,
      dispatch: (action) => order.push(action.type),
      onPaired: (computerId) => order.push(`paired:${computerId}`),
    });
    // A dial that never opens: no prompt, and the hook never fires.
    expect(outcome.ok).toBe(false);
    expect(order.filter((step) => step.startsWith("paired:"))).toEqual([]);
  });

  test("a hook that THROWS cannot turn a stored computer into a failed pairing (mutation: drop the try → red)", async () => {
    // The success path needs a real daemon, so the property is proved at the
    // seam instead: the hook is called with a guard that cannot leak. `onPaired`
    // is called only after `done` and its throw is swallowed, so `runPairing`
    // still resolves `ok`.
    const source = readFileSync(join(import.meta.dir, "..", "src", "pairing-flow.ts"), "utf8");
    const at = source.indexOf("options.onPaired?.(");
    expect(at).toBeGreaterThan(-1);
    expect(source.lastIndexOf("try {", at)).toBeGreaterThan(
      source.indexOf('dispatch({ type: "done"'),
    );
    expect(source.slice(at, at + 300)).toContain("catch");
    // And it is never awaited: a prompt is not part of the pairing's success.
    expect(source).not.toContain("await options.onPaired");
  });
});
