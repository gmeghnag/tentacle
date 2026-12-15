import { type Notice, info, needsNewer } from "@tentacle/core";
import type { MessageAttachmentBlocks } from "@tentacle/protocol";
import type { AttachedDocument, AttachedImage } from "./attach-files.ts";
/**
 * The messages the user queued while a turn runs (steering), shown above the
 * input until the agent injects them. Pure. Each row keeps the id it was
 * enqueued with, so a send-now names exactly these rows (D4) and the daemon
 * can tell which of them it already injected (docs/feat/send-now-c.md).
 *
 * `sending`: taken by a send-now that has not settled yet. Such a row stays
 * visible (the feedback during a slow cancel), and the send-now owns its
 * text: it goes out with the new turn, or comes back to the input field.
 */

export interface QueuedRow {
  readonly id: string;
  readonly text: string;
  readonly state: "queued" | "sending";
  /** The daemon accepted its enqueue: from now on its list says where the row is. */
  readonly acked?: true;
  /** Wire blocks of this row's images / files (docs/feat/attachments-mid-turn.md): sent again by a send-now. */
  readonly blocks?: MessageAttachmentBlocks;
  /** `[image: name]` labels shown under the text. */
  readonly labels?: readonly string[];
  /** The chips behind `blocks` (bytes kept): a row that comes back gives them back with its text. */
  readonly images?: readonly AttachedImage[];
  readonly documentChips?: readonly AttachedDocument[];
}

/** The chips of each queued steer by row id, kept past the turn's end (which empties the rows). */
export type ChipMemory = ReadonlyMap<
  string,
  { readonly images: readonly AttachedImage[]; readonly documents: readonly AttachedDocument[] }
>;

/**
 * `memory` minus `ids` — a steer that was delivered, unqueued or taken by a
 * send-now keeps no chip behind: the memory holds the image BYTES, so a row
 * that can never come back must not be kept for the life of the process.
 */
export function forgetChips(memory: ChipMemory, ids: readonly string[]): ChipMemory {
  if (ids.length === 0 || memory.size === 0) return memory;
  const gone = new Set(ids);
  return new Map([...memory].filter(([id]) => !gone.has(id)));
}

/**
 * The turn end's own cleanup (review round 3 finding 2): once a turn is over,
 * the only row that can still come back to the input is one the daemon
 * ACCEPTED (`queued.returned` names it) — or one whose enqueue is still in
 * flight (`pending`: it may be accepted after this turn ended, and then it is
 * that turn's leftover). Everything else (a row typed during a compaction, a
 * refused enqueue that has not answered yet) keeps nothing: its own path hands
 * its chips back. `rows` is read BEFORE `onTurnEnd` empties them.
 */
export function forgetUnacked(
  memory: ChipMemory,
  rows: QueuedRows,
  pending: ReadonlySet<string>,
): ChipMemory {
  const keep = new Set([...pending, ...rows.filter((r) => r.acked === true).map((r) => r.id)]);
  return forgetChips(
    memory,
    [...memory.keys()].filter((id) => !keep.has(id)),
  );
}

/** `memory` plus the chips of `rows` (a pure copy; rows without chips add nothing). */
export function rememberChips(memory: ChipMemory, rows: QueuedRows): ChipMemory {
  const next = new Map(memory);
  for (const r of rows) {
    if ((r.images?.length ?? 0) + (r.documentChips?.length ?? 0) > 0) {
      next.set(r.id, { images: r.images ?? [], documents: r.documentChips ?? [] });
    }
  }
  return next;
}

/** The chips of `rows` (in order), for a restore: nothing is dropped silently. */
export function chipsOf(rows: QueuedRows): {
  readonly images: readonly AttachedImage[];
  readonly documents: readonly AttachedDocument[];
} {
  return {
    images: rows.flatMap((r) => r.images ?? []),
    documents: rows.flatMap((r) => r.documentChips ?? []),
  };
}

/** The daemon's queue as it reports it (structurally the protocol's `QueueState`). */
export interface DaemonQueue {
  readonly entries: readonly {
    readonly id: string;
    readonly text: string;
    readonly attachments?: readonly { readonly name?: string; readonly mimeType: string }[];
    readonly media?: readonly { readonly name: string }[];
  }[];
}

export type QueuedRows = readonly QueuedRow[];

/** What a send-now cites: the enqueue key and the text. */
export interface QueuedMessage {
  readonly attachments?: MessageAttachmentBlocks;
  readonly id: string;
  readonly text: string;
}

/** The texts, in order, for the renderer. */
export const rowTexts = (rows: QueuedRows): readonly string[] =>
  rows.map((r) => [r.text, ...(r.labels ?? [])].filter((t) => t !== "").join(" "));

/** Queued texts become one prompt joined by a blank line (D1, the daemon's own join). */
const join = (rows: QueuedRows): string => rows.map((r) => r.text).join("\n\n");

export function addRow(
  rows: QueuedRows,
  text: string,
  id: string,
  extra: {
    readonly blocks?: MessageAttachmentBlocks;
    readonly labels?: readonly string[];
    readonly images?: readonly AttachedImage[];
    readonly documentChips?: readonly AttachedDocument[];
  } = {},
): QueuedRows {
  return [...rows, { id, text, state: "queued", ...extra }];
}

/**
 * A `steer` echo: the daemon injected the row `id` — `sending` or not (a text
 * injected just before the send-now's cancel is left out of its prompt by the
 * daemon). Another writer's steer names a row this list does not have, so
 * none of mine goes (review F1: dropping the front one lost it). No `id` (an
 * older daemon): the oldest text, the daemon injecting in enqueue order.
 */
export const onSteer = (rows: QueuedRows, id?: string): QueuedRows =>
  id === undefined ? rows.slice(1) : rows.filter((r) => r.id !== id);

/**
 * The enqueue of `id` was refused: that text never reached the daemon this
 * way, so its row goes and the user is told (`notify`) — also when the row is
 * already gone (the turn ended under it). Unless a send-now took it (`owned`:
 * every id `takeForSendNow` returned): its text travels with the send-now,
 * which decides its fate, so the row stays and nothing is said.
 */
export function onReject(
  rows: QueuedRows,
  id: string,
  owned: ReadonlySet<string>,
): { readonly rows: QueuedRows; readonly notify: boolean } {
  if (owned.has(id)) {
    return { rows, notify: false };
  }
  return { rows: rows.filter((r) => r.id !== id), notify: true };
}

/** Mark every `queued` row `sending` and return them, for the send-now request. */
export function takeForSendNow(rows: QueuedRows): {
  readonly rows: QueuedRows;
  readonly messages: readonly QueuedMessage[];
} {
  const messages = rows
    .filter((r) => r.state === "queued")
    .map(({ id, text, blocks }) => ({
      id,
      text,
      ...(blocks !== undefined ? { attachments: blocks } : {}),
    }));
  return { rows: rows.map((r) => ({ ...r, state: "sending" as const })), messages };
}

/** The daemon accepted the enqueue of `id` (its `session/enqueue` resolved). */
export const markAcked = (rows: QueuedRows, id: string): QueuedRows =>
  rows.map((r) => (r.id === id ? { ...r, acked: true } : r));

/**
 * The rows shown (docs/feat/tui-foreign-turns.md C7). With a daemon report:
 * its `entries` in order — every writer's waiting rows (decision 5: no
 * per-device label); one of mine keeps my text and its local state
 * (`sending`) — then my local rows the daemon does not list and has not
 * acked: in flight, or a compaction's (never enqueued). An acked row of mine
 * the daemon no longer lists is gone there (drained, returned): not shown.
 * With no report yet (a fresh session, a local one): the local rows, as
 * before. What a send-now sends is still the LOCAL rows (mine only, D4).
 */
export function shownRows(local: QueuedRows, daemon: DaemonQueue | undefined): QueuedRows {
  if (!daemon) {
    return local;
  }
  const mine = new Map(local.map((r) => [r.id, r]));
  const listed = new Set(daemon.entries.map((e) => e.id));
  return [
    ...daemon.entries.map(
      (e): QueuedRow =>
        mine.get(e.id) ?? {
          id: e.id,
          text: e.text,
          state: "queued",
          labels: [
            ...(e.attachments ?? []).map((a) => `[image: ${a.name ?? a.mimeType}]`),
            ...(e.media ?? []).map((m) => `[pdf: ${m.name}]`),
          ],
        },
    ),
    ...local.filter((r) => !listed.has(r.id) && r.acked !== true),
  ];
}

/** The turn is over and nothing follows it: nothing stays queued. */
export const onTurnEnd = (_rows: QueuedRows): QueuedRows => [];

/**
 * The send-now turn started: its prompt holds the `sending` texts. Rows typed
 * after the chord stay — the daemon carries them into the new turn, whose
 * `steer` echoes drop them.
 */
export const handOff = (rows: QueuedRows): QueuedRows => rows.filter((r) => r.state === "queued");

/**
 * A refused send-now. `held`: the ids the daemon reports it still holds
 * (`error.data.held`) — those rows are queued texts again, not restored;
 * null when there is no report (an older daemon, or a failure that is not the
 * daemon's answer): every `sending` text is restored. `oldRunning`: the old
 * turn still streams here, so its queue (held rows, rows typed after the
 * chord) stays on screen until its `steer` echoes or its end; once it is over
 * those rows are the daemon's, not ours to show or restore.
 */
export function afterRefusal(
  rows: QueuedRows,
  held: ReadonlySet<string> | null,
  oldRunning: boolean,
): { readonly rows: QueuedRows; readonly text: string } {
  const isHeld = (r: QueuedRow): boolean => held?.has(r.id) ?? false;
  const back = rows.filter((r) => r.state === "sending" && !isHeld(r));
  const kept = oldRunning
    ? rows
        .filter((r) => r.state === "queued" || isHeld(r))
        .map((r) => ({ ...r, state: "queued" as const }))
    : [];
  return { rows: kept, text: join(back) };
}

/**
 * A compaction's send-now that an older daemon refused (`MethodNotFound`):
 * no text left, so every row is queued again — they go out when the
 * compaction ends (docs/feat/send-now-d.md).
 */
export const requeue = (rows: QueuedRows): QueuedRows =>
  rows.map((r) => ({ ...r, state: "queued" as const }));

/**
 * `session/unqueue`'s answer as the TUI sees it (structurally the client's
 * `UnqueueOutcome`): the daemon's per-id facts, or an older daemon.
 */
export type UnqueueAnswer =
  | { readonly removed: readonly string[]; readonly delivered: readonly string[] }
  | "unsupported";

/**
 * ↑ on an empty input pulls the last queued message back to edit
 * (docs/feat/queue-unqueue.md, Q1): my newest row the daemon ACCEPTED (an
 * unacked enqueue may still be in flight — an unqueue could overtake it and
 * miss) that no send-now has taken. `null`: ↑ keeps its history meaning.
 */
export function pullBackTarget(rows: QueuedRows): QueuedMessage | null {
  const row = rows.findLast((r) => r.acked === true && r.state === "queued");
  return row ? { id: row.id, text: row.text } : null;
}

/**
 * What a pull-back's answer does: `removed` → the row goes and its text comes
 * back to the field (edit, ↑ queues it again under a new id); otherwise the
 * row stays — the model reads it (`delivered`) or this daemon cannot take it
 * back — and the user is told, never a silent no-op.
 */
export function afterUnqueue(
  rows: QueuedRows,
  target: QueuedMessage,
  answer: UnqueueAnswer,
): {
  readonly rows: QueuedRows;
  readonly text: string | null;
  readonly notice: Notice | null;
  /** The row's chips, to put back with its text. */
  readonly chips: ReturnType<typeof chipsOf>;
} {
  const none = { images: [], documents: [] };
  if (answer === "unsupported") {
    return {
      rows,
      text: null,
      chips: none,
      notice: info(needsNewer("taking back queued messages")),
    };
  }
  if (answer.removed.includes(target.id)) {
    // The text comes back even when the row is already gone locally (the turn's
    // end can clear rows before this answer lands): the daemon dropped it, so
    // this is its only way back. One answer per id is the caller's job (review R2-1).
    return {
      rows: dropIds(rows, [target.id]),
      text: target.text,
      chips: chipsOf(rows.filter((r) => r.id === target.id)),
      notice: null,
    };
  }
  return { rows, text: null, chips: none, notice: info("Already sent · can't take it back") };
}

/** The rows minus `ids` (the ones the daemon gave back). */
export function dropIds(rows: QueuedRows, ids: readonly string[]): QueuedRows {
  const gone = new Set(ids);
  return rows.filter((r) => !gone.has(r.id));
}

/** Why my rows came back: the daemon's fact (`ReturnCause`). */
export type ReturnedCause = "cancelled" | "failed" | "ended";

/**
 * The notice for `n` rows given back (docs/feat/queued-broadcast.md).
 * `stoppedHere`: this TUI stopped that turn itself (a client fact) — then
 * "from another device" would be false.
 */
export function returnedNotice(n: number, cause: ReturnedCause, stoppedHere: boolean): Notice {
  const rows =
    n === 1 ? "queued message is back in the input" : `${n} queued messages are back in the input`;
  switch (cause) {
    case "cancelled":
      return stoppedHere ? info(upper(rows)) : info(`Turn stopped on another device · ${rows}`);
    case "failed":
      return info(upper(rows));
    case "ended":
      return info(`Session ended · ${rows}`);
  }
}

const upper = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * My rows came back from the daemon (never re-sent by themselves): drop them
 * from the list if still there, and put their texts in the input field,
 * joined like a send-now (D1), with the notice of the first one's cause.
 * `restored`: the ids this TUI already put back itself (a send-now cancelled
 * before it started restores every row it holds) — not given twice. Nothing
 * left to give: no text, no notice.
 */
export function handBackRows(
  rows: QueuedRows,
  back: readonly { readonly id: string; readonly text: string; readonly cause: ReturnedCause }[],
  stoppedHere: boolean,
  restored: ReadonlySet<string> = new Set(),
  memory: ChipMemory = new Map(),
): {
  readonly rows: QueuedRows;
  readonly text: string;
  readonly notice: Notice | null;
  readonly chips: ReturnType<typeof chipsOf>;
} {
  const give = back.filter((r) => !restored.has(r.id));
  const first = give[0];
  const ids = new Set(give.map((r) => r.id));
  return {
    // The rows are empty when the turn's end ran first (`onTurnEnd`): the
    // memory (kept outside the rows) still holds the chips of an acked steer.
    chips: chipsOf(
      give.flatMap((g): QueuedRow[] => {
        const row = rows.find((r) => r.id === g.id);
        if (row !== undefined) return [row];
        const kept = memory.get(g.id);
        return kept === undefined
          ? []
          : [
              {
                id: g.id,
                text: g.text,
                images: kept.images,
                documentChips: kept.documents,
              } as QueuedRow,
            ];
      }),
    ),
    rows: dropIds(
      rows,
      back.map((r) => r.id),
    ),
    text: give.map((r) => r.text).join("\n\n"),
    notice: first ? returnedNotice(give.length, first.cause, stoppedHere) : null,
  };
}

/** Every remaining text, in order, and no row left (a fallback send, or a full restore). */
export function takeAll(rows: QueuedRows): {
  readonly rows: QueuedRows;
  readonly text: string;
  readonly chips: ReturnType<typeof chipsOf>;
} {
  return { rows: [], text: join(rows), chips: chipsOf(rows) };
}
