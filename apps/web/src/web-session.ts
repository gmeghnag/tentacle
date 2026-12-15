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
import {
  type ArtifactMeta,
  type AttachmentRef,
  type DocumentContent,
  DomainErrorCode,
  type MessageAttachmentBlocks,
  type QueueState,
  type SubagentRow,
} from "@tentacle/protocol";
import type { DuplexChannel } from "@tentacle/transport";
import type { Random } from "@tentacle/transport/noise";
import type { WebPq } from "@tentacle/transport/pq-webcrypto";
import {
  type Chip,
  type Chips,
  addPicks,
  chipDocumentReady,
  chipRefused,
  chipRemoved,
  chipUploaded,
  counted,
  splitTaken,
  takeChips,
} from "../../mobile/src/compose-chips.ts";
import type { BubbleAction } from "../../mobile/src/compose-queue.ts";
import { restoreAfterFailure } from "../../mobile/src/composer.ts";
import { sha256Hex } from "../../mobile/src/hash.ts";
import { type ForeignTurn, createSessionFeed } from "../../mobile/src/session-feed.ts";
import { documentRowText } from "../../mobile/src/transcript-rows.ts";
import { type State, initialState } from "../../mobile/src/transcript.ts";
import {
  type AttachModes,
  type ImageEffects,
  chipRef,
  prepareFile,
  uploadRefusal,
} from "./attach-flow.ts";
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
import { browserImageEffects } from "./image-effects.ts";
import { type EndedWhy, endedWhy } from "./page.ts";
import { S } from "./strings.ts";
import { type AskRow, createWebAsks } from "./web-asks.ts";

/** A socket that never opens must not wait for a TCP timeout (the phone's bound). */
const OPEN_DEADLINE_MS = 10_000;

type ByteCarrier = Awaited<ReturnType<ReturnType<typeof webSocketCarrierFactory>>>;

export interface DialDeps {
  readonly WebSocket: typeof globalThis.WebSocket;
  readonly random: Random;
  readonly pq: WebPq;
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

/**
 * The browser client's options: who it is, how it redials, where errors go, and
 * the binary sha-256 an upload needs (the phone's `@noble/hashes` one: the
 * default is Bun's, absent in a browser — docs/feat/web-attachments.md OD8) —
 * and nothing else.
 */
export function webClientOptions(o: {
  readonly version: string;
  readonly channelFactory: () => Promise<DuplexChannel>;
  readonly onError: (error: Error) => void;
}): RemoteClientOptions {
  return {
    clientInfo: { name: "tentacle-web", version: o.version },
    channelFactory: o.channelFactory,
    onError: o.onError,
    sha256Bytes: sha256Hex,
  };
}

/** A picked/dropped/pasted file: a browser `File` satisfies it. */
export interface AttachFile {
  readonly name: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

/** The paperclip: usable, or dimmed with the reason (UI empty-action rule, OD10). */
export type AttachState =
  | { readonly kind: "on" }
  | { readonly kind: "off"; readonly reason: string };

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
  /** The next message's attachment chips (`uploading → ready | refused`, OD6). */
  readonly chips: Chips;
  readonly attach: AttachState;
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
  /** Take files (paperclip, drop, paste) as chips; each uploads at once (OD6). */
  attach(files: readonly AttachFile[]): Promise<void>;
  /** Remove a chip; an upload still running is aborted. */
  removeChip(key: string): void;
  /** One presented artifact's bytes, verified against `meta` (`artifact/read`); rejects when refused or gone. */
  readArtifact(meta: ArtifactMeta): Promise<Uint8Array>;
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
  /** The grant's scope; absent = Read-only (fail closed: no paperclip). */
  readonly scope?: "chat" | "read";
  /** Test seam: the image effects (default: the browser's canvas, `image-effects.ts`). */
  readonly imageEffects?: ImageEffects;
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
  // `view` is React's `getSnapshot` (Session.tsx): it must return the SAME
  // object until the store changes, or React re-renders until error #185 and
  // unmounts the page (docs/fix/web-blank-after-pair.md). Every change emits,
  // and `emit` drops the snapshot BEFORE notifying, so a listener reads fresh.
  let snapshot: WebSessionView | null = null;
  const emit = (): void => {
    snapshot = null;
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

  // Attachments (docs/feat/web-attachments.md OD6/OD12): the chips, the bytes
  // of the ones still uploading (memory only, keyed by the chip's `file`
  // handle, dropped as soon as the upload settles or the chip goes), and each
  // upload's abort.
  let chips: Chips = [];
  const bytesOf = new Map<string, Uint8Array>();
  const uploads = new Map<string, AbortController>();
  const fx = input.imageEffects ?? browserImageEffects;
  const attachState = (): AttachState => {
    if (input.scope !== "chat") return { kind: "off", reason: S.attachReadOnly };
    const images = session.imageInput();
    const documents = session.documentsInput();
    if (images.kind === "off" && documents.kind === "off") {
      return { kind: "off", reason: images.reason };
    }
    return { kind: "on" };
  };
  const modes = (): AttachModes => {
    const images = session.imageInput();
    const documents = session.documentsInput();
    return {
      imagesOff: images.kind === "off" ? images.reason : null,
      documentsOff: documents.kind === "off" ? documents.reason : null,
      ...(documents.kind === "off" ? {} : { documentMaxBytes: documents.maxBytes }),
    };
  };
  const upload = (chip: Chip): void => {
    if (chip.state !== "uploading") return;
    const bytes = bytesOf.get(chip.file);
    if (bytes === undefined) return;
    const control = new AbortController();
    uploads.set(chip.key, control);
    const options = { signal: control.signal };
    const done: Promise<unknown> =
      chip.kind === "image"
        ? session
            .attachImage(bytes, { mimeType: chip.mimeType, name: chip.name }, options)
            .then((ref) => {
              chips = chipUploaded(chips, chip.key, ref.id, ref.size);
            })
        : session.attachDocument(bytes, { name: chip.name }, options).then((block) => {
            chips = chipDocumentReady(chips, chip.key, block);
          });
    void done
      .catch((error: unknown) => {
        if (!control.signal.aborted) chips = chipRefused(chips, chip.key, uploadRefusal(error));
      })
      .finally(() => {
        uploads.delete(chip.key);
        bytesOf.delete(chip.file);
        emit();
      });
  };
  let handles = 0;
  const attach = async (files: readonly AttachFile[]): Promise<void> => {
    if (ended || attachState().kind === "off") return;
    for (const file of files) {
      const handle = `file-${++handles}`;
      const bytes = new Uint8Array(await file.arrayBuffer());
      const prepared = await prepareFile(
        { name: file.name, bytes },
        { handle, taken: counted(chips), modes: modes() },
        fx,
      );
      if (ended) return;
      if (prepared.bytes !== null) bytesOf.set(handle, prepared.bytes);
      const before = new Set(chips.map((c) => c.key));
      chips = addPicks(chips, [prepared.pick], newId).chips;
      emit();
      for (const chip of chips) {
        if (!before.has(chip.key)) {
          if (chip.state === "uploading") upload(chip);
          else bytesOf.delete(handle);
        }
      }
    }
  };
  const removeChip = (key: string): void => {
    const chip = chips.find((c) => c.key === key);
    uploads.get(key)?.abort();
    uploads.delete(key);
    if (chip !== undefined && chip.state !== "refused") bytesOf.delete(chip.file);
    chips = chipRemoved(chips, key);
    emit();
  };
  /** A send refused before the ack: its chips come back — refused when the daemon lost the blobs. */
  const giveChipsBack = (sent: Chips, error: unknown): void => {
    const lost =
      (error as { code?: number }).code === DomainErrorCode.AttachmentRefused &&
      (error as { data?: { reason?: string } }).data?.reason === "not_uploaded";
    const back: Chips = lost
      ? sent.map((c) => ({ key: c.key, state: "refused", detail: uploadRefusal(error) }))
      : sent;
    chips = [...back, ...chips];
  };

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

  const build = (): WebSessionView => ({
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
    chips,
    attach: attachState(),
  });

  return {
    view: () => {
      if (snapshot === null) snapshot = build();
      return snapshot;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    send(text) {
      if (ended || running()) return;
      // OD7: Send waits for every upload (the button is disabled; this is the belt).
      if (chips.some((c) => c.state === "uploading")) return;
      const sent = chips.filter((c) => c.state === "ready");
      if (text.trim() === "" && sent.length === 0) return;
      // Taken and cleared in the same call: a double send cannot repeat them.
      const take = takeChips(chips);
      chips = take.chips;
      const { documents } = splitTaken(take.taken);
      const attachments: AttachmentRef[] = sent.flatMap((c) => {
        const ref = chipRef(c);
        return ref === null ? [] : [ref];
      });
      const blocks: DocumentContent[] = documents.map((d) => d.block);
      const turnId = newId();
      const control = new AbortController();
      own = { turnId, control };
      stoppedHere = false;
      notice = "";
      let streamed = false;
      const events = (async function* guarded() {
        for await (const event of session.send(text, control.signal, {
          turnId,
          ...(attachments.length > 0 ? { attachments } : {}),
          ...(blocks.length > 0 ? { documents: blocks } : {}),
        })) {
          streamed = true;
          yield event;
        }
      })();
      void feed
        .ownTurn(turnId, events, {
          text,
          ...(attachments.length > 0 ? { attachments } : {}),
          ...(documents.length > 0
            ? { documents: documents.map((d) => documentRowText(d.name)) }
            : {}),
        })
        .catch((error: unknown) => {
          // Never reached the daemon: the words and the chips go back.
          if (!streamed) {
            give(restoreAfterFailure("", text));
            if (sent.length > 0) giveChipsBack(sent, error);
          }
        })
        .finally(() => {
          if (own?.turnId === turnId) own = null;
          emit();
        });
      emit();
    },
    queue(text) {
      if (ended || !running()) return;
      // Photos / files ride the steer like text (docs/feat/attachments-mid-turn.md):
      // the ready chips are taken in this call (a double Queue cannot repeat them).
      if (chips.some((c) => c.state === "uploading")) return;
      const sent = chips.filter((c) => c.state === "ready");
      if (text.trim() === "" && sent.length === 0) return;
      const take = takeChips(chips);
      chips = take.chips;
      const { documents } = splitTaken(take.taken);
      const refs: AttachmentRef[] = sent.flatMap((c) => {
        const ref = chipRef(c);
        return ref === null ? [] : [ref];
      });
      const blocks = [
        ...refs.map((ref) => ({ type: "attachment" as const, ref })),
        ...documents.map((d) => d.block),
      ];
      const id = newId();
      compose = queued(compose, text, id);
      emit();
      session
        .enqueue(
          text,
          id,
          undefined,
          blocks.length > 0 ? (blocks as MessageAttachmentBlocks) : undefined,
        )
        .then(
          () => {
            compose = acked(compose, id);
            emit();
          },
          (error: unknown) => {
            const r = rejected(compose, id);
            compose = r.state;
            give(r.text);
            // The chips come back with the text, as a refused send's do.
            if (sent.length > 0) giveChipsBack(sent, error);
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
    attach,
    removeChip,
    readArtifact: (meta) => session.readArtifact(meta),
    close() {
      ended = true;
      own?.control.abort();
      for (const control of uploads.values()) control.abort();
      uploads.clear();
      bytesOf.clear();
      chips = [];
      snapshot = null;
      client.close();
    },
  };
}
