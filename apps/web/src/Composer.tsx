import { useEffect, useRef, useState } from "react";
import type { Chips } from "../../mobile/src/compose-chips.ts";
import { composerAction } from "../../mobile/src/composer.ts";
import type { TurnRow } from "../../mobile/src/transcript-rows.ts";
import { attachGate, chipCount, chipLine, slotOf } from "./attach-flow.ts";
import { keyAction } from "./composer-keys.ts";
import { S } from "./strings.ts";
import type { AttachState } from "./web-session.ts";

const SLOT_FACE = { up: "↑", "up-dim": "↑", stop: "■", clock: "◷" } as const;

export interface ComposerProps {
  readonly link: "up" | "down";
  readonly turn: TurnRow | null;
  readonly ended: boolean;
  /** Text the page gives back (refusal, my returned rows): put in the field once per `seq`. */
  readonly giveBack: { readonly seq: number; readonly text: string };
  readonly chips: Chips;
  readonly attach: AttachState;
  readonly onSend: (text: string) => void;
  readonly onQueue: (text: string) => void;
  readonly onStop: () => void;
  readonly onAttach: (files: readonly File[]) => void;
  readonly onRemoveChip: (key: string) => void;
}

/** Thin-stroke line paperclip; `currentColor` follows the theme (presentation only). */
function PaperclipIcon() {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
    </svg>
  );
}

export function Composer(props: ComposerProps) {
  const [text, setText] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const { seq, text: given } = props.giveBack;
  useEffect(() => {
    if (seq > 0 && given !== "") setText((t) => (t.trim() === "" ? given : `${given}\n\n${t}`));
  }, [seq, given]);
  const action = attachGate(
    composerAction({
      link: props.link,
      text,
      turn: props.turn,
      ended: props.ended ? "closed" : null,
      photos: chipCount(props.chips),
    }),
    props.chips,
  );
  const slot = slotOf(action);
  const on = props.attach.kind === "on";
  const fire = (kind: "send" | "queue" | "stop"): void => {
    if (kind === "stop") {
      props.onStop();
      return;
    }
    if (action.kind !== kind) return;
    (kind === "send" ? props.onSend : props.onQueue)(action.text);
    setText("");
  };
  const take = (files: FileList | null | undefined): boolean => {
    const list = files ? [...files] : [];
    if (!on || list.length === 0) return false;
    props.onAttach(list);
    return true;
  };
  return (
    <>
      {props.chips.length > 0 ? (
        <ul className="chips lane-wide" aria-label={S.attachTitle}>
          {props.chips.map((chip) => (
            <li key={chip.key} className={`chip chip-${chip.state}`}>
              {chip.state === "uploading" ? (
                <span className="chip-busy" role="img" aria-label={S.attachUploading}>
                  ◌
                </span>
              ) : null}
              <span className="chip-name">{chipLine(chip)}</span>
              <button
                type="button"
                className="chip-remove"
                aria-label={`${S.removeChip} ${chipLine(chip)}`}
                onClick={() => props.onRemoveChip(chip.key)}
              >
                ✕
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div
        className="composer lane-wide"
        onDragOver={(e) => {
          if (on) e.preventDefault();
        }}
        onDrop={(e) => {
          if (take(e.dataTransfer?.files)) e.preventDefault();
        }}
      >
        <div className="paperclip-wrap">
          <button
            type="button"
            className="paperclip"
            aria-disabled={on ? undefined : "true"}
            aria-label={S.attachLabel}
            aria-describedby={on ? undefined : "paperclip-why"}
            title={props.attach.kind === "off" ? props.attach.reason : S.attachTitle}
            onClick={(e) => {
              e.preventDefault();
              if (on) picker.current?.click();
            }}
          >
            <PaperclipIcon />
          </button>
          {props.attach.kind === "off" ? (
            <span id="paperclip-why" role="tooltip" className="paperclip-why">
              {props.attach.reason}
            </span>
          ) : null}
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            accept="image/*,application/pdf,.heic,.heif,.pdf"
            onChange={(e) => {
              take(e.target.files);
              e.target.value = "";
            }}
          />
        </div>
        <textarea
          aria-label={S.composerLabel}
          placeholder={S.composerPlaceholder}
          value={text}
          rows={2}
          onChange={(e) => setText(e.target.value)}
          onPaste={(e) => {
            // A paste with no files stays a text paste.
            if (take(e.clipboardData?.files)) e.preventDefault();
          }}
          onKeyDown={(e) => {
            const k = keyAction({
              key: e.key,
              shift: e.shiftKey,
              isComposing: e.nativeEvent.isComposing,
              running: props.turn !== null,
              text,
            });
            if (k === "newline" || k === "none") return;
            e.preventDefault();
            fire(k);
          }}
        />
        <button
          type="button"
          className={`slot slot-${slot}`}
          aria-label={slot === "stop" ? S.stop : props.turn !== null ? S.queue : S.send}
          disabled={action.kind === "none" || action.kind === "send-later"}
          onClick={() => {
            if (action.kind === "send" || action.kind === "queue") fire(action.kind);
            else if (action.kind === "stop") fire("stop");
          }}
        >
          {SLOT_FACE[slot]}
        </button>
      </div>
    </>
  );
}
