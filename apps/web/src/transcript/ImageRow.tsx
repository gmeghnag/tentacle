/**
 * A presented image drawn inline (docs/feat/web-inline-visuals.md OD4): the bytes
 * read once through the session (`ImageReader`), shown as an `<img>` at the
 * column width. A refused or failed read is the generic tool row, never blank.
 * A dumb renderer: `visual-web.ts` decides the type, the cap and the state.
 */
import { useEffect, useSyncExternalStore } from "react";
import type { ToolRow as ToolRowT } from "../../../mobile/src/transcript-rows.ts";
import { LANE_CLASS, VISUAL_LANE } from "../block-lane.ts";
import { type ImageReader, imageMetaOf, visualWords } from "../visual-web.ts";
import { ToolRow } from "./Rows.tsx";

export function ImageRow({
  row,
  images,
  locale,
}: {
  readonly row: ToolRowT;
  readonly images: ImageReader;
  readonly locale: string;
}) {
  const meta = imageMetaOf(row);
  const key = row.id;
  const state = useSyncExternalStore(
    (l) => images.subscribe(key, l),
    () => images.state(key),
    () => images.state(key),
  );
  useEffect(() => {
    if (meta !== null) images.request(key, meta);
  }, [images, key, meta]);
  if (meta === null || state?.status === "failed") return <ToolRow row={row} />;
  return (
    <div className={`row ${LANE_CLASS[VISUAL_LANE]} vis-row vis-image-row`}>
      {state?.status === "done" ? (
        <img className="vis-image" src={state.uri} alt={meta.title} />
      ) : (
        <div className="vis-note">{visualWords(locale).loading}</div>
      )}
    </div>
  );
}
