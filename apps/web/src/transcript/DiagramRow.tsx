/**
 * A `diagram` tool row drawn inline (docs/feat/web-inline-visuals.md OD3): the
 * phone's render service asks ONE hidden sandboxed frame (`DiagramRenderHost`,
 * mounted once by the page) for the SVG, and the row shows the answer as an
 * inert `<img>` (never `innerHTML`) at the column width, under its caption. A
 * render the page refused shows the source instead (the phone's T6.2).
 * A dumb renderer: the phone's pure modules and `visual-web.ts` decide.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createDiagramCache } from "../../../mobile/src/diagram-cache.ts";
import { diagramBlockBody, diagramCaption } from "../../../mobile/src/diagram-display.ts";
import {
  type DiagramRendererPort,
  createDiagramRenderService,
} from "../../../mobile/src/diagram-render-service.ts";
import { diagramRowView } from "../../../mobile/src/diagram-row.ts";
import { diagramThemeVariables } from "../../../mobile/src/diagram-theme.ts";
import { darkPalette, lightPalette } from "../../../mobile/src/theme.ts";
import type { ToolRow as ToolRowT } from "../../../mobile/src/transcript-rows.ts";
import { LANE_CLASS, VISUAL_LANE } from "../block-lane.ts";
import { frameData, memoLoad } from "../scene3d-web.ts";
import { requestOfScript, svgDataUri, visualWords } from "../visual-web.ts";
import { ToolRow } from "./Rows.tsx";
import { useColumnWidth } from "./use-column-width.ts";

/** The page's renders: the phone's service, memory only (nothing persists on the web). */
const service = createDiagramRenderService({ cache: createDiagramCache() });
/** The page's service (the tests drive it through its port, as the host does). */
export const diagramRenderService = service;

/** The mermaid page, a LAZY chunk reached only by the first diagram; a failure is retried next time. */
const loadPage = memoLoad(() => import("virtual:diagram-page").then((m) => m.default));

export function DiagramRow({
  row,
  dark,
  locale,
  columnWidth,
}: {
  readonly row: ToolRowT;
  readonly dark: boolean;
  readonly locale: string;
  /** The column width before the first measure (tests; 0 = unmeasured). */
  readonly columnWidth?: number;
}) {
  const palette = dark ? darkPalette : lightPalette;
  const view = diagramRowView(row, { palette, fontScale: 1 });
  const { ref, width } = useColumnWidth(columnWidth ?? 0);
  const [expanded, setExpanded] = useState(false);
  const key = view?.renderKey ?? "";
  const source = view?.source.canonical ?? "";
  const subscribe = useCallback((l: () => void) => service.subscribe(key, l), [key]);
  const state = useSyncExternalStore(
    subscribe,
    () => service.state(key),
    () => service.state(key),
  );
  useEffect(() => {
    if (view === null) return;
    service.request({ key, source, variables: diagramThemeVariables(palette, view.style) });
  }, [key, source, palette, view]);
  if (view === null) return <ToolRow row={row} />;
  const words = visualWords(locale);
  const body = diagramBlockBody(state, width > 0 ? width : 720);
  return (
    <div className={`row ${LANE_CLASS[VISUAL_LANE]} vis-row vis-diagram`} ref={ref}>
      <div className="vis-caption">{diagramCaption(view)}</div>
      {body.kind === "source" ? (
        <pre className="vis-source">{view.source.canonical}</pre>
      ) : body.kind === "placeholder" ? (
        <div className="vis-placeholder" role="img" aria-label={view.accessibilityLabel}>
          {words.loading}
        </div>
      ) : (
        <>
          <div
            className="vis-diagram-box"
            data-clipped={body.box.clipped && !expanded ? "" : undefined}
          >
            <img
              className="vis-diagram-img"
              src={svgDataUri(body.render.svg)}
              alt={view.accessibilityLabel}
              width={body.box.width}
              height={
                expanded
                  ? Math.round((body.box.width * body.render.height) / body.render.width)
                  : body.box.height
              }
            />
          </div>
          {body.box.clipped && !expanded ? (
            <button type="button" className="vis-more" onClick={() => setExpanded(true)}>
              {words.showAll}
            </button>
          ) : null}
        </>
      )}
    </div>
  );
}

/**
 * The ONE hidden renderer frame (mounted once a diagram row exists): `sandbox=
 * "allow-scripts"` `srcdoc` — an opaque origin that inherits the page's CSP, whose
 * two scripts the CSP admits by exact hash. It is asked by `postMessage`; a reply
 * counts only from THIS frame's window (`frameData`), then the service's strict
 * validator with the in-flight id.
 */
export function DiagramRenderHost() {
  const [page, setPage] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);
  const frame = useRef<HTMLIFrameElement | null>(null);
  const detach = useRef<(() => void) | null>(null);
  useEffect(() => {
    let alive = true;
    loadPage().then(
      (html) => alive && setPage(html),
      () => undefined, // the service's timeout fails the key; the next row retries the chunk
    );
    const onMessage = (e: MessageEvent) => {
      const data = frameData(e, frame.current?.contentWindow);
      if (data !== null) service.receive(data);
    };
    window.addEventListener("message", onMessage);
    return () => {
      alive = false;
      detach.current?.();
      detach.current = null;
      window.removeEventListener("message", onMessage);
    };
  }, []);
  if (page === null) return null;
  const port: DiagramRendererPort = {
    inject: (script) => {
      const req = requestOfScript(script);
      if (req !== null) frame.current?.contentWindow?.postMessage(req, "*");
    },
    reload: () => setGeneration((g) => g + 1),
  };
  return (
    <iframe
      key={generation}
      ref={frame}
      className="vis-renderer"
      sandbox="allow-scripts"
      srcDoc={page}
      title="diagram renderer"
      aria-hidden="true"
      tabIndex={-1}
      onLoad={() => {
        detach.current?.();
        detach.current = service.attach(port);
      }}
    />
  );
}
