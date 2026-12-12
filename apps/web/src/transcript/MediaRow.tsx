/**
 * A presented video/audio played inline (docs/eval/session-video.md SV3): the
 * sha-verified bytes, read once through the session (`MediaReader`), on a
 * `blob:` URL this row makes and revokes on unmount (CSP `media-src blob:`).
 * Native controls, `preload="metadata"`, never autoplay. A file the page
 * cannot play keeps its download link. A dumb renderer: `visual-web.ts`
 * decides the type, the read and the words.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import type { ToolRow as ToolRowT } from "../../../mobile/src/transcript-rows.ts";
import { LANE_CLASS, VISUAL_LANE } from "../block-lane.ts";
import {
  type MediaReader,
  mediaAutoRead,
  mediaDownloadName,
  mediaElementOf,
  mediaMetaOf,
  mediaWords,
  visualWords,
} from "../visual-web.ts";
import { ToolRow } from "./Rows.tsx";

export function MediaRow({
  row,
  media,
  locale,
}: {
  readonly row: ToolRowT;
  readonly media: MediaReader;
  readonly locale: string;
}) {
  const meta = mediaMetaOf(row);
  const key = row.id;
  const state = useSyncExternalStore(
    (l) => media.subscribe(key, l),
    () => media.state(key),
    () => media.state(key),
  );
  const blob = state?.status === "done" ? state.blob : null;
  const [url, setUrl] = useState<string | null>(null);
  const [unplayable, setUnplayable] = useState(false);
  useEffect(() => {
    if (meta !== null && mediaAutoRead(meta)) media.request(key, meta);
  }, [media, key, meta]);
  useEffect(() => {
    if (blob === null) return;
    const made = URL.createObjectURL(blob);
    setUrl(made);
    return () => {
      URL.revokeObjectURL(made);
      setUrl(null);
    };
  }, [blob]);
  if (meta === null) return <ToolRow row={row} />;
  const words = mediaWords(locale, meta);
  const video = mediaElementOf(meta) === "video";
  return (
    <div className={`row ${LANE_CLASS[VISUAL_LANE]} vis-row vis-media-row`}>
      {url !== null && !unplayable ? (
        video ? (
          // biome-ignore lint/a11y/useMediaCaption: a model's render has no captions to offer
          <video
            className="vis-video"
            src={url}
            controls
            playsInline
            preload="metadata"
            title={meta.title}
            onError={() => setUnplayable(true)}
          />
        ) : (
          // biome-ignore lint/a11y/useMediaCaption: a model's audio has no captions to offer
          <audio
            className="vis-audio"
            src={url}
            controls
            preload="metadata"
            title={meta.title}
            onError={() => setUnplayable(true)}
          />
        )
      ) : null}
      <div className="vis-media-bar">
        <span>{meta.title}</span>
        {state === undefined && !mediaAutoRead(meta) ? (
          <button type="button" onClick={() => media.request(key, meta)}>
            {words.load}
          </button>
        ) : state === undefined || state.status === "loading" ? (
          <span>{visualWords(locale).loading}</span>
        ) : state.status === "failed" ? (
          <span>{words.failed}</span>
        ) : null}
        {unplayable ? <span>{words.unplayable}</span> : null}
        {url !== null ? (
          <a href={url} download={mediaDownloadName(meta)}>
            {words.download}
          </a>
        ) : null}
      </div>
    </div>
  );
}
