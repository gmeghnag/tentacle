/**
 * scene3d rows on the web (docs/feat/web-scene3d-view.md): the phone's row in the
 * ONE generated viewer page, drawn in opaque-origin `sandbox="allow-scripts"`
 * `srcdoc` frames under the page's own CSP (inherited; the page's two exact
 * hashes admit it, OD1/OD2). Posters come from ONE hidden frame through the
 * phone's render service (memory cache only, OD5); a click makes the row live
 * (one per page, OD7), ⤢ opens the full-window overlay.
 *
 * A dumb renderer: `scene3d-web.ts` and the phone's pure modules decide.
 */
import {
  SCENE3D_MARKS_DEFAULT,
  type Scene3dMarks,
  type Scene3dPhysicsState,
  type Scene3dRequest,
  markControls,
  scene3dPageStamp,
  sceneMarkCounts,
  toggleMarks,
} from "@tentacle/core";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createScene3dCache } from "../../../mobile/src/scene3d-cache.ts";
import {
  SCENE3D_FULL_TIMEOUT_MS,
  type Scene3dFullStatus,
  scene3dBlockBody,
  scene3dFullStatus,
} from "../../../mobile/src/scene3d-display.ts";
import { type Scene3dLiveChrome, scene3dLiveChrome } from "../../../mobile/src/scene3d-live.ts";
import {
  type Scene3dRendererSlot,
  createScene3dRenderService,
} from "../../../mobile/src/scene3d-render-service.ts";
import { type Scene3dRowView, scene3dRowView } from "../../../mobile/src/scene3d-row.ts";
import type { ToolRow as ToolRowT } from "../../../mobile/src/transcript-rows.ts";
import { LANE_CLASS, VISUAL_LANE } from "../block-lane.ts";
import {
  type WebScene3dLive,
  type WebScene3dLiveEvent,
  type WebScene3dShown,
  type WebScene3dWords,
  frameData,
  frameReply,
  liveUpdates,
  memoLoad,
  overlayKey,
  rowOptions,
  visibilityRequest,
  visualKind,
  webScene3dWords,
} from "../scene3d-web.ts";
import type { ImageReader, MediaReader } from "../visual-web.ts";
import { ChartRow } from "./ChartRow.tsx";
import { DiagramRow } from "./DiagramRow.tsx";
import { ImageRow } from "./ImageRow.tsx";
import { MediaRow } from "./MediaRow.tsx";
import { ToolDetails, ToolRow } from "./Rows.tsx";

type SceneView = Extract<Scene3dRowView, { kind: "scene" }>;
type Command = { readonly req: Scene3dRequest; readonly tick: number };

/** The page's posters: the phone's service, memory only (no `files`: nothing persists on the web). */
const service = createScene3dRenderService({ cache: createScene3dCache() });

/** The page, a LAZY chunk (OD4): reached only here, on the first scene; a failure is retried next time. */
const loadPage = memoLoad(() => import("virtual:scene3d-page").then((m) => m.default));

const post = (frame: HTMLIFrameElement | null, req: Scene3dRequest): void => {
  frame?.contentWindow?.postMessage(JSON.stringify(req), "*");
};

/**
 * A tool row: the visual it draws as (chart, diagram, scene, image — all inline,
 * in the prose column; `visualKind` decides), else the generic row.
 */
export function TranscriptTool(p: {
  readonly row: ToolRowT;
  readonly live: WebScene3dLive;
  readonly onLive: (e: WebScene3dLiveEvent) => void;
  readonly dark: boolean;
  readonly locale: string;
  /** Presented-image reads; `null`/absent → an image row stays the generic row. */
  readonly images?: ImageReader | null;
  /** Presented video/audio reads; `null`/absent → a media row stays the generic row. */
  readonly media?: MediaReader | null;
  /** The column's width before the first measure (tests). */
  readonly columnWidth?: number;
}) {
  switch (visualKind(p.row)) {
    case "chart":
      return (
        <ChartRow
          row={p.row}
          dark={p.dark}
          locale={p.locale}
          {...(p.columnWidth === undefined ? {} : { columnWidth: p.columnWidth })}
        />
      );
    case "diagram":
      return (
        <DiagramRow
          row={p.row}
          dark={p.dark}
          locale={p.locale}
          {...(p.columnWidth === undefined ? {} : { columnWidth: p.columnWidth })}
        />
      );
    case "scene":
      return <Scene3dRow {...p} />;
    case "image":
      return p.images === undefined || p.images === null ? (
        <ToolRow row={p.row} />
      ) : (
        <ImageRow row={p.row} images={p.images} locale={p.locale} />
      );
    case "media":
      return p.media === undefined || p.media === null ? (
        <ToolRow row={p.row} />
      ) : (
        <MediaRow row={p.row} media={p.media} locale={p.locale} />
      );
    case null:
      return <ToolRow row={p.row} />;
  }
}

function Scene3dRow(p: {
  readonly row: ToolRowT;
  readonly live: WebScene3dLive;
  readonly onLive: (e: WebScene3dLiveEvent) => void;
  readonly dark: boolean;
  readonly locale: string;
}) {
  const [selected, setSelected] = useState<number | null>(null);
  const ratio = typeof window === "undefined" ? 1 : window.devicePixelRatio;
  const view = scene3dRowView(p.row, rowOptions(p.dark, ratio, p.locale, selected));
  if (view === null) return <ToolRow row={p.row} />;
  if (view.kind === "newer") {
    return (
      <div className={`row ${LANE_CLASS[VISUAL_LANE]} s3-row`}>
        <div className="s3-caption">{view.caption}</div>
        <div className="s3-hintline">{view.message}</div>
      </div>
    );
  }
  return <SceneBlock {...p} view={view} onSelect={setSelected} />;
}

function SceneBlock({
  row,
  view,
  live,
  onLive,
  locale,
  onSelect,
}: {
  readonly row: ToolRowT;
  readonly view: SceneView;
  readonly live: WebScene3dLive;
  readonly onLive: (e: WebScene3dLiveEvent) => void;
  readonly locale: string;
  readonly onSelect: (variant: number | null) => void;
}) {
  const words = webScene3dWords(locale);
  const key = row.key;
  const job = view.poster;
  const subscribe = useCallback((l: () => void) => service.subscribe(job.key, l), [job.key]);
  const state = useSyncExternalStore(
    subscribe,
    () => service.state(job.key),
    () => undefined,
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: the job is a new object each render; its key is its identity
  useEffect(() => {
    service.request(job);
  }, [job.key]);
  const body = scene3dBlockBody(state);
  // The previous preset's poster stays until the new one lands.
  const [shown, setShown] = useState<string | null>(null);
  const doneUri = body.kind === "poster" ? body.uri : null;
  useEffect(() => {
    if (doneUri !== null) setShown(doneUri);
  }, [doneUri]);
  useEffect(() => () => onLive({ t: "unmount", key }), [key, onLive]);
  const [marks, setMarks] = useState<Scene3dMarks>(SCENE3D_MARKS_DEFAULT);
  const marksUi = markControls(sceneMarkCounts(view.spec), marks);
  const [status, setStatus] = useState<Scene3dFullStatus>("loading");
  const [moved, setMoved] = useState(false);
  const [failedLast, setFailedLast] = useState(false);
  const [physics, setPhysics] = useState<Scene3dPhysicsState | null>(null);
  const [command, setCommand] = useState<Command | null>(null);
  const isLive = live !== null && live.key === key && live.where === "row";
  const isFull = live !== null && live.key === key && live.where === "full";
  const activate = () => {
    setFailedLast(false);
    setStatus("loading");
    setMoved(false);
    setPhysics(null); // a new frame: a new world, `idle` again
    setCommand(null);
    onLive({ t: "click", key });
  };
  const onStatus = useCallback(
    (s: Scene3dFullStatus) => {
      setStatus(s);
      if (s === "failed") {
        setFailedLast(true);
        onLive({ t: "release", key });
      }
    },
    [key, onLive],
  );
  const onMoved = useCallback(() => setMoved(true), []);
  const send = (req: Scene3dRequest) => setCommand((c) => ({ req, tick: (c?.tick ?? 0) + 1 }));
  const chrome = scene3dLiveChrome({
    live: isLive,
    status,
    moved,
    failedLast,
    physics,
    physicsDropped: view.physicsDropped ?? undefined,
    hasLabels: marksUi.labels !== null,
    measures: marks.measures,
  });
  const posterUri = body.kind === "poster" ? body.uri : body.kind === "loading" ? shown : null;
  const failed = body.kind === "failed" && !chrome.webView;
  return (
    <div className={`row ${LANE_CLASS[VISUAL_LANE]} s3-row`}>
      <div className="s3-caption">{view.caption}</div>
      <div className="s3-box" data-live={chrome.frame ? "" : undefined}>
        <button
          type="button"
          className="s3-view"
          aria-label={view.a11yLabel}
          disabled={chrome.webView}
          onClick={activate}
        >
          {posterUri !== null ? (
            <img className="s3-poster" src={posterUri} alt="" />
          ) : failed ? (
            <span className="s3-note">{words.failed}</span>
          ) : body.kind === "loading" ? (
            <span className="s3-note">{words.loading}</span>
          ) : null}
        </button>
        {chrome.webView ? (
          <LiveFrame
            key={view.background}
            view={view}
            variant={view.selected}
            marks={marks}
            command={command}
            onStatus={onStatus}
            onMoved={onMoved}
            onPhysics={setPhysics}
          />
        ) : null}
        {posterUri !== null || chrome.webView ? (
          <Controls
            chrome={chrome}
            words={words}
            onReset={() => {
              setMoved(false);
              send({ op: "reset" });
            }}
            onPhysics={(action) => send({ op: "physics", action })}
            onExpand={() => onLive({ t: "expand", key })}
          />
        ) : null}
      </div>
      <Chips
        view={view}
        words={words}
        chrome={chrome}
        hasMeasures={marksUi.measures !== null}
        labels={chrome.labels ? marksUi.labels : null}
        onChip={(variant) => {
          if (variant !== view.selected) onSelect(variant);
          if (!isLive) activate();
        }}
        onLabels={() => setMarks((m) => toggleMarks(m, "labels"))}
        onMeasures={() => {
          // On a poster (always drawn without measures) it turns them on, like a preset chip.
          setMarks((m) => (isLive ? toggleMarks(m, "measures") : { ...m, measures: true }));
          if (!isLive) activate();
        }}
      />
      {view.skippedNote !== null ? <div className="s3-hintline">{view.skippedNote}</div> : null}
      {chrome.physicsNotice !== null ? (
        <div className="s3-hintline">
          {chrome.physicsNotice === "newer" ? words.physicsNewer : words.physicsUnavailable}
        </div>
      ) : null}
      {failed ? <ToolDetails row={row} /> : null}
      {isFull ? (
        <FullOverlay
          view={view}
          words={words}
          marks={marks}
          onMarks={setMarks}
          onSelect={onSelect}
          onClose={() => onLive({ t: "close" })}
        />
      ) : null}
    </div>
  );
}

/** ↺ (top left, after a rotation), ⤢ (top right), the pill, the physics capsule. */
function Controls({
  chrome,
  words,
  onReset,
  onPhysics,
  onExpand,
}: {
  readonly chrome: Scene3dLiveChrome;
  readonly words: WebScene3dWords;
  readonly onReset: () => void;
  readonly onPhysics: (action: Scene3dLiveChrome["physics"][number]["action"]) => void;
  readonly onExpand?: () => void;
}) {
  const pill =
    chrome.pill === "tap" ? words.tap : chrome.pill === "drag" ? words.hint : words.failed;
  return (
    <>
      <span className="s3-hint" aria-hidden="true">
        {pill}
      </span>
      {chrome.reset ? (
        <button
          type="button"
          className="s3-glass s3-tl"
          aria-label={words.reset}
          title={words.reset}
          onClick={onReset}
        >
          ↺
        </button>
      ) : null}
      {onExpand !== undefined ? (
        <button
          type="button"
          className="s3-glass s3-tr"
          aria-label={words.fullScreen}
          title={words.fullScreen}
          onClick={onExpand}
        >
          ⤢
        </button>
      ) : null}
      {chrome.physics.length > 0 ? (
        <div className="s3-capsule">
          {chrome.physics.map((b) => (
            <button
              key={b.action}
              type="button"
              className="s3-chip"
              aria-label={words[b.action]}
              onClick={() => onPhysics(b.action)}
            >
              {`${b.glyph} ${words[b.action]}`}
            </button>
          ))}
        </div>
      ) : null}
    </>
  );
}

/** The preset chips (exactly one lit: ✓ + fill + bold, never hue alone), the labels toggle, «Measures». */
function Chips({
  view,
  words,
  chrome,
  hasMeasures,
  labels,
  onChip,
  onLabels,
  onMeasures,
}: {
  readonly view: SceneView;
  readonly words: WebScene3dWords;
  readonly chrome: Scene3dLiveChrome;
  readonly hasMeasures: boolean;
  readonly labels: ReturnType<typeof markControls>["labels"];
  readonly onChip: (variant: number | null) => void;
  readonly onLabels: () => void;
  readonly onMeasures: () => void;
}) {
  return (
    <div className="s3-chips">
      {view.chips.map((c) => (
        <button
          key={c.variant ?? "base"}
          type="button"
          className="s3-chip"
          data-on={c.lit ? "" : undefined}
          aria-pressed={c.lit}
          onClick={() => onChip(c.variant)}
        >
          {c.lit ? `✓ ${c.label}` : c.label}
        </button>
      ))}
      {labels !== null ? (
        <button
          type="button"
          className="s3-chip s3-labels"
          aria-pressed={labels.on}
          onClick={onLabels}
        >
          {labels.on ? words.labelsOn : words.labelsOff}
        </button>
      ) : null}
      {hasMeasures ? (
        <button
          type="button"
          className="s3-chip s3-measures"
          data-on={chrome.measuresLit ? "" : undefined}
          aria-pressed={chrome.measuresLit}
          onClick={onMeasures}
        >
          {chrome.measuresLit ? `✓ ${words.measures}` : words.measures}
        </button>
      ) : null}
    </div>
  );
}

/** ⤢: the scene in the whole window (a new frame). Esc or ✕ closes; L / M toggle the marks (OD11). */
function FullOverlay({
  view,
  words,
  marks,
  onMarks,
  onSelect,
  onClose,
}: {
  readonly view: SceneView;
  readonly words: WebScene3dWords;
  readonly marks: Scene3dMarks;
  readonly onMarks: (update: (m: Scene3dMarks) => Scene3dMarks) => void;
  readonly onSelect: (variant: number | null) => void;
  readonly onClose: () => void;
}) {
  const [status, setStatus] = useState<Scene3dFullStatus>("loading");
  const [moved, setMoved] = useState(false);
  const [physics, setPhysics] = useState<Scene3dPhysicsState | null>(null);
  const [command, setCommand] = useState<Command | null>(null);
  const send = (req: Scene3dRequest) => setCommand((c) => ({ req, tick: (c?.tick ?? 0) + 1 }));
  const marksUi = markControls(sceneMarkCounts(view.spec), marks);
  const hasLabels = marksUi.labels !== null;
  const hasMeasures = marksUi.measures !== null;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const what = overlayKey(e, { labels: hasLabels, measures: hasMeasures });
      if (what === null) return;
      e.preventDefault();
      if (what === "close") onClose();
      else onMarks((m) => toggleMarks(m, what));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hasLabels, hasMeasures, onClose, onMarks]);
  const onMoved = useCallback(() => setMoved(true), []);
  const chrome = scene3dLiveChrome({
    live: true,
    status,
    moved,
    failedLast: false,
    physics,
    physicsDropped: view.physicsDropped ?? undefined,
    hasLabels,
    measures: marks.measures,
  });
  return (
    <dialog open className="s3-full" aria-label={view.title}>
      <div className="s3-box s3-full-box">
        {chrome.webView ? (
          <LiveFrame
            view={view}
            variant={view.selected}
            marks={marks}
            command={command}
            onStatus={setStatus}
            onMoved={onMoved}
            onPhysics={setPhysics}
          />
        ) : null}
        <Controls
          chrome={chrome}
          words={words}
          onReset={() => {
            setMoved(false);
            send({ op: "reset" });
          }}
          onPhysics={(action) => send({ op: "physics", action })}
        />
      </div>
      <div className="s3-fullbar">
        <span className="s3-caption">{view.caption}</span>
        <button
          type="button"
          className="s3-glass s3-close"
          aria-label={words.close}
          title={words.close}
          onClick={onClose}
        >
          ✕
        </button>
      </div>
      <div className="s3-fullfoot">
        <Chips
          view={view}
          words={words}
          chrome={chrome}
          hasMeasures={hasMeasures}
          labels={chrome.labels ? marksUi.labels : null}
          onChip={(variant) => {
            if (variant !== view.selected) onSelect(variant);
          }}
          onLabels={() => onMarks((m) => toggleMarks(m, "labels"))}
          onMeasures={() => onMarks((m) => toggleMarks(m, "measures"))}
        />
      </div>
    </dialog>
  );
}

let seq = 0;

/**
 * A live view: the page in a sandboxed frame, `show` on load, replies only from
 * THIS frame through the strict acceptor with our id; a failure, or a page still
 * silent at the timeout, is `failed`. Hidden (opacity 0) until `ready`: the
 * poster stays visible under it, no blank flash.
 */
function LiveFrame({
  view,
  variant,
  marks,
  command,
  onStatus,
  onMoved,
  onPhysics,
}: {
  readonly view: SceneView;
  readonly variant: number | null;
  readonly marks: Scene3dMarks;
  readonly command: Command | null;
  readonly onStatus: (s: Scene3dFullStatus) => void;
  readonly onMoved: () => void;
  readonly onPhysics: (s: Scene3dPhysicsState) => void;
}) {
  const [page, setPage] = useState<string | null>(null);
  const [status, setStatus] = useState<Scene3dFullStatus>("loading");
  const frame = useRef<HTMLIFrameElement | null>(null);
  const id = useMemo(() => {
    seq += 1;
    return `w${seq}-${Math.random().toString(36).slice(2, 10)}`;
  }, []);
  // What the frame shows (null until `show`), and what is wanted.
  const shown = useRef<WebScene3dShown | null>(null);
  const want = useRef<WebScene3dShown>({ variant, marks });
  want.current = { variant, marks };

  useEffect(() => {
    let alive = true;
    loadPage().then(
      (html) => alive && setPage(html),
      () => alive && setStatus((s) => scene3dFullStatus(s, "failed")),
    );
    const timer = setTimeout(
      () => setStatus((s) => scene3dFullStatus(s, "timeout")),
      SCENE3D_FULL_TIMEOUT_MS,
    );
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    onStatus(status);
  }, [status, onStatus]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `want` is a ref; the preset and the marks drive this
  useEffect(() => {
    for (const req of liveUpdates(shown.current, want.current)) post(frame.current, req);
    if (shown.current !== null) shown.current = want.current;
  }, [variant, marks.labels, marks.measures]);

  useEffect(() => {
    if (command !== null) post(frame.current, command.req);
  }, [command]);

  // The tab hidden pauses a running world (OD10).
  useEffect(() => {
    const onVisibility = () => {
      const req = visibilityRequest(document.hidden);
      if (req !== null) post(frame.current, req);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const reply = frameReply(e, frame.current?.contentWindow, new Set([id]));
      if (reply?.t === "ready") setStatus((s) => scene3dFullStatus(s, "ready"));
      else if (reply?.t === "failed") setStatus((s) => scene3dFullStatus(s, "failed"));
      else if (reply?.t === "moved") onMoved();
      else if (reply?.t === "physics") onPhysics(reply.state);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [id, onMoved, onPhysics]);

  if (page === null || status === "failed") return null;
  return (
    <iframe
      ref={frame}
      className="s3-frame"
      data-shown={status === "ready" ? "" : undefined}
      sandbox="allow-scripts"
      srcDoc={page}
      title={view.title}
      onLoad={() => {
        shown.current = want.current;
        post(frame.current, {
          op: "show",
          id,
          scene: view.canonical,
          variant: want.current.variant,
          background: view.background,
          marks: want.current.marks,
        });
      }}
    />
  );
}

/**
 * The ONE hidden poster frame of a session (mounted once a scene row exists):
 * a slot of the service, attached on load with the page's stamp. Its messages
 * reach the service only from THIS frame; the service's acceptor is strict.
 */
export function Scene3dPosterHost() {
  const [page, setPage] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);
  const frame = useRef<HTMLIFrameElement | null>(null);
  const slot = useRef<Scene3dRendererSlot | null>(null);
  useEffect(() => {
    let alive = true;
    const mine = service.open();
    slot.current = mine;
    loadPage().then(
      (html) => alive && setPage(html),
      () => alive && mine.unavailable(),
    );
    const onMessage = (e: MessageEvent) => {
      const data = frameData(e, frame.current?.contentWindow);
      if (data !== null) service.receive(data);
    };
    window.addEventListener("message", onMessage);
    return () => {
      alive = false;
      slot.current = null;
      mine.close();
      window.removeEventListener("message", onMessage);
    };
  }, []);
  if (page === null) return null;
  const stamp = scene3dPageStamp(page);
  return (
    <iframe
      key={generation}
      ref={frame}
      className="s3-renderer"
      sandbox="allow-scripts"
      srcDoc={page}
      title="scene3d renderer"
      aria-hidden="true"
      tabIndex={-1}
      onLoad={() =>
        slot.current?.attach(
          {
            send: (req) => post(frame.current, req),
            reload: () => setGeneration((n) => n + 1),
          },
          stamp,
        )
      }
    />
  );
}
