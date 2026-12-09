/**
 * The browser's session (docs/feat/web-app-chat.md §2-§4, §7-§9): a thin
 * effects layer over the SAME `RemoteClient` the phone drives (AGENTS §7, one
 * session path) — only the carrier differs. The dial is the phone's:
 * `firstAnswering` over the dialable relay addresses, a browser `WebSocket`
 * carrier, then the E2E handshake with the keys of THIS tab's code and the
 * card's computer key (the IK responder key, so a swapped relay cannot MITM).
 *
 * The client carries NO trust bit (`sharedAutoAccept`, `daemonWakes`,
 * `hostDesktop`, `hostLabel`, `hooksTrust` all absent: fail closed; the browser
 * is the least trusted client). One broker per page, its requester set once to
 * the asks store (single broker), which never answers. The transcript is the
 * phone's `createSessionFeed` + `apply` fold. The page never calls
 * `session/reclaim` and never subscribes `onReturned` (which reclaims): its
 * queue goes through `compose-adapter.ts`.
 */
import {
  type DialSteps,
  type LinkStatus,
  RemoteClient,
  type RemoteClientOptions,
  type RemoteSession,
  firstAnswering,
  webSocketCarrierFactory,
} from "@tentacle/client";
import { secureChannelFactory } from "@tentacle/client/secure-channel";
import type { WebLinkCode, WebLinkGranted } from "@tentacle/client/web-link";
import { PermissionBroker } from "@tentacle/core";
import type { QueueState, SubagentRow } from "@tentacle/protocol";
import type { DuplexChannel } from "@tentacle/transport";
import type { Random } from "@tentacle/transport/noise";
import type { WebCryptoPq } from "@tentacle/transport/pq-webcrypto";
import type { BubbleAction } from "../../mobile/src/compose-queue.ts";
import { restoreAfterFailure } from "../../mobile/src/composer.ts";
import { type ForeignTurn, createSessionFeed } from "../../mobile/src/session-feed.ts";
import { type State, initialState } from "../../mobile/src/transcript.ts";
import {
  type ComposeState,
  type ComposeView,
  acked,
  composeView,
  initialCompose,
  onQueueState,
  queued,
  rejected,
  unqueued,
} from "./compose-adapter.ts";
import { type EndedWhy, endedWhy } from "./page.ts";
import { type AskRow, createWebAsks } from "./web-asks.ts";

/** A socket that never opens must not wait for a TCP timeout (the phone's bound). */
const OPEN_DEADLINE_MS = 10_000;

type ByteCarrier = Awaited<ReturnType<ReturnType<typeof webSocketCarrierFactory>>>;

export interface DialDeps {
  readonly WebSocket: typeof globalThis.WebSocket;
  readonly random: Random;
  readonly pq: WebCryptoPq;
}

/** The redial-able factory: the phone's race over `relays`, a fresh handshake per dial. */
export function webChannelFactory(
  linked: {
    readonly granted: WebLinkGranted;
    readonly code: WebLinkCode;
    readonly relays: readonly string[];
  },
  deps: DialDeps,
): () => Promise<DuplexChannel> {
  const { granted, code, relays } = linked;
  const remoteStatic = decodeKey(granted.computerKey);
  const remotePqId = decodeKey(granted.computerPqId);
  const memory: { lastGood: number | undefined } = { lastGood: undefined };
  const steps: DialSteps<ByteCarrier, DuplexChannel> = {
    open: (address) =>
      webSocketCarrierFactory(address, {}, { WebSocket: deps.WebSocket as never })(),
    abandon: (carrier) => carrier.close(),
    confirm: (carrier) =>
      secureChannelFactory(async () => carrier, {
        staticKey: code.browserPrivate,
        remoteStatic,
        random: deps.random,
        kem: deps.pq,
        remotePqId,
        identity: code.identity,
        verify: deps.pq.sigVerify,
      })(),
  };
  return () => firstAnswering(relays, steps, memory, { openDeadlineMs: OPEN_DEADLINE_MS });
}

function decodeKey(text: string): Uint8Array {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/** The browser client's options: who it is, how it redials, where errors go — and nothing else. */
export function webClientOptions(o: {
  readonly version: string;
  readonly channelFactory: () => Promise<DuplexChannel>;
  readonly onError: (error: Error) => void;
}): RemoteClientOptions {
  return {
    clientInfo: { name: "tentacle-web", version: o.version },
    channelFactory: o.channelFactory,
    onError: o.onError,
  };
}

export interface WebSessionView {
  readonly transcript: State;
  readonly asks: readonly AskRow[];
  readonly compose: ComposeView;
  readonly link: LinkStatus;
  readonly title: string | null;
  /** The live sub-agent rows the daemon reports (the sidebar draws its group only when non-empty). */
  readonly subagents: readonly SubagentRow[];
  /** Text the page puts back in the field (a refusal, my returned rows); the screen takes it once. */
  readonly giveBack: { readonly seq: number; readonly text: string };
  readonly notice: string;
}

export interface WebSession {
  view(): WebSessionView;
  subscribe(listener: () => void): () => void;
  send(text: string): void;
  queue(text: string): void;
  stop(): void;
  /** Withdraw one of my pending rows; resolves with its text (Edit puts it in the field). */
  withdraw(id: string): Promise<string | null>;
  sendNow(): void;
  /** A pending bubble's button: Edit withdraws it INTO the field, Cancel withdraws it, Send now sends. */
  act(action: BubbleAction, id: string): Promise<void>;
  close(): void;
}

export interface StartInput {
  readonly channelFactory: () => Promise<DuplexChannel>;
  readonly sessionId: string;
  readonly version: string;
  /** The link/session ended for good (called at most once). */
  readonly onEnded: (why: EndedWhy) => void;
  readonly newId?: () => string;
  readonly now?: () => number;
  /** Test seam: the client the session runs on (default `new RemoteClient`). */
  readonly makeClient?: (
    channel: DuplexChannel,
    broker: PermissionBroker,
    options: RemoteClientOptions,
  ) => RemoteClient;
}

/** Dial, attach, and run the session. Resolves null when it ended before it opened (`onEnded` told why). */
export async function startWebSession(input: StartInput): Promise<WebSession | null> {
  const newId = input.newId ?? (() => crypto.randomUUID());
  let ended = false;
  const end = (why: EndedWhy): void => {
    if (ended) return;
    ended = true;
    input.onEnded(why);
  };
  let lastDialError: unknown;
  const factory = async (): Promise<DuplexChannel> => {
    try {
      return await input.channelFactory();
    } catch (error) {
      lastDialError = error;
      throw error;
    }
  };
  let channel: DuplexChannel;
  try {
    channel = await factory();
  } catch (error) {
    end(endedWhy(error));
    return null;
  }

  const listeners = new Set<() => void>();
  const emit = (): void => {
    for (const listener of [...listeners]) listener();
  };
  let subagents: readonly SubagentRow[] = [];
  const asks = createWebAsks({ hasSubagents: () => subagents.length > 0 });
  asks.subscribe(emit);
  // ONE broker for the page; its requester is set once (AGENTS §7 single broker).
  const broker = new PermissionBroker(undefined, { holdUntilSet: true });
  broker.setRequester(asks.requester);
  const options = webClientOptions({
    version: input.version,
    channelFactory: factory,
    // A re-attach the daemon refuses after a drop — the session was lost and
    // the client's recreate (`create`/`messages`) is not on the web allowlist,
    // or it was archived meanwhile — surfaces only here: the session is gone
    // for this page. Any other client error is not an end.
    onError: (error) => {
      if (endedWhy(error) === "session-gone") end("session-gone");
    },
  });
  const client = (input.makeClient ?? ((c, b, o) => new RemoteClient(c, b, undefined, o)))(
    channel,
    broker,
    options,
  );

  let link: LinkStatus = { state: "up" };
  let transcript: State = initialState;
  let foreign: ForeignTurn | null = null;
  let compose: ComposeState = initialCompose;
  let title: string | null = null;
  let giveBack = { seq: 0, text: "" };
  let notice = "";
  let own: { readonly turnId: string; readonly control: AbortController } | null = null;
  let stoppedHere = false;
  const give = (text: string): void => {
    if (text !== "") giveBack = { seq: giveBack.seq + 1, text };
  };

  const feed = createSessionFeed({
    state: () => transcript,
    put: (next) => {
      transcript = next;
      if (next.closed !== null) end("session-gone");
      emit();
    },
    setForeign: (turn) => {
      foreign = turn;
      emit();
    },
    ...(input.now ? { now: input.now } : {}),
  });

  client.onLinkStatus((status) => {
    link = status;
    if (status.state === "stopped") {
      end(endedWhy(lastDialError, status.reason));
    } else {
      feed.link(status.state === "up");
    }
    emit();
  });

  let session: RemoteSession;
  try {
    await client.initialize();
    session = client.newSession(undefined, input.sessionId, undefined, { attach: {} });
    session.watch((activity) => feed.activity(activity));
    session.onQueued((state: QueueState) => {
      const step = onQueueState(compose, state, stoppedHere);
      compose = step.state;
      give(step.giveText);
      if (step.notice !== "") notice = step.notice;
      emit();
    });
    session.onSubagents((rows) => {
      subagents = rows;
      emit();
    });
    session.onTitle((n) => {
      title = n.title;
      emit();
    });
    await session.open();
  } catch (error) {
    end(endedWhy(error));
    client.close();
    return null;
  }

  const running = (): boolean => transcript.turn !== null;

  const withdraw = async (id: string): Promise<string | null> => {
    const text = compose.own.get(id) ?? null;
    try {
      const outcome = await session.unqueue([id]);
      if (outcome === "unsupported" || !outcome.removed.includes(id)) return null;
    } catch {
      return null;
    }
    compose = unqueued(compose, [id]);
    emit();
    return text;
  };
  const sendNow = (): void => {
    const messages = compose.local
      .filter((r) => r.state === "queued")
      .map(({ id, text }) => ({ id, text }));
    if (messages.length === 0) return;
    const turnId = newId();
    void session
      .sendNow(messages, "turn", undefined, turnId)
      .then((events) => feed.successorTurn(turnId, events))
      .catch(() => {});
  };

  return {
    view: () => ({
      transcript,
      asks: asks.rows(),
      compose: composeView(compose, {
        link: link.state === "up",
        turn: running(),
        sendNow: running() && compose.local.some((r) => r.state === "queued"),
        unqueue: true,
      }),
      link,
      title,
      subagents,
      giveBack,
      notice,
    }),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    send(text) {
      if (ended || running()) return;
      const turnId = newId();
      const control = new AbortController();
      own = { turnId, control };
      stoppedHere = false;
      notice = "";
      let streamed = false;
      const events = (async function* guarded() {
        for await (const event of session.send(text, control.signal, { turnId })) {
          streamed = true;
          yield event;
        }
      })();
      void feed
        .ownTurn(turnId, events, { text })
        .catch(() => {
          // Never reached the daemon: the words go back to the field.
          if (!streamed) give(restoreAfterFailure("", text));
        })
        .finally(() => {
          if (own?.turnId === turnId) own = null;
          emit();
        });
      emit();
    },
    queue(text) {
      if (ended || !running()) return;
      const id = newId();
      compose = queued(compose, text, id);
      emit();
      session.enqueue(text, id).then(
        () => {
          compose = acked(compose, id);
          emit();
        },
        () => {
          const r = rejected(compose, id);
          compose = r.state;
          give(r.text);
          emit();
        },
      );
    },
    stop() {
      const turn = transcript.turn;
      if (turn === null) return;
      stoppedHere = true;
      if (foreign !== null && foreign.turnId === turn.turnId) {
        foreign.cancel();
      } else {
        client.cancel(input.sessionId, turn.turnId);
      }
    },
    withdraw,
    sendNow,
    async act(action, id) {
      if (action === "send-now") {
        sendNow();
        return;
      }
      const text = await withdraw(id);
      // Edit hands the words back to the field; Cancel drops them (the user asked).
      if (action === "edit" && text !== null) {
        give(text);
        emit();
      }
    },
    close() {
      ended = true;
      own?.control.abort();
      client.close();
    },
  };
}
