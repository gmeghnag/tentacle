import { useEffect, useState } from "react";
import { composerAction, sendSlot } from "../../mobile/src/composer.ts";
import type { TurnRow } from "../../mobile/src/transcript-rows.ts";
import { keyAction } from "./composer-keys.ts";
import { S } from "./strings.ts";

const SLOT_FACE = { up: "↑", "up-dim": "↑", stop: "■", clock: "◷" } as const;

export interface ComposerProps {
  readonly link: "up" | "down";
  readonly turn: TurnRow | null;
  readonly ended: boolean;
  /** Text the page gives back (refusal, my returned rows): put in the field once per `seq`. */
  readonly giveBack: { readonly seq: number; readonly text: string };
  readonly onSend: (text: string) => void;
  readonly onQueue: (text: string) => void;
  readonly onStop: () => void;
}

export function Composer(props: ComposerProps) {
  const [text, setText] = useState("");
  const { seq, text: given } = props.giveBack;
  useEffect(() => {
    if (seq > 0 && given !== "") setText((t) => (t.trim() === "" ? given : `${given}\n\n${t}`));
  }, [seq, given]);
  const action = composerAction({
    link: props.link,
    text,
    turn: props.turn,
    ended: props.ended ? "closed" : null,
  });
  const slot = sendSlot(action);
  const fire = (kind: "send" | "queue" | "stop"): void => {
    if (kind === "stop") {
      props.onStop();
      return;
    }
    if (action.kind !== kind) return;
    (kind === "send" ? props.onSend : props.onQueue)(action.text);
    setText("");
  };
  return (
    <div className="composer lane-wide">
      <div className="paperclip-wrap">
        <button
          type="button"
          className="paperclip"
          aria-disabled="true"
          aria-label={S.paperclipLabel}
          aria-describedby="paperclip-why"
          title={S.paperclip}
          onClick={(e) => e.preventDefault()}
        >
          📎
        </button>
        <span id="paperclip-why" role="tooltip" className="paperclip-why">
          {S.paperclip}
        </span>
      </div>
      <textarea
        aria-label={S.composerLabel}
        placeholder={S.composerPlaceholder}
        value={text}
        rows={2}
        onChange={(e) => setText(e.target.value)}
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
  );
}
