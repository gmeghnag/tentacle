import type { WebLinkGranted } from "@tentacle/client/web-link";
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { jumpPill, jumpPillText } from "../../../mobile/src/follow.ts";
import { createParseCache } from "../../../mobile/src/markdown.ts";
import { toggleOpen } from "../../../mobile/src/tool-steps.ts";
import type { Row } from "../../../mobile/src/transcript-rows.ts";
import { Composer } from "../Composer.tsx";
import { Sidebar } from "../Sidebar.tsx";
import { bubbleLines } from "../attach-flow.ts";
import { LANE_CLASS } from "../block-lane.ts";
import { type Seen, initialSeen, onJump, onLayout, onScroll } from "../follow-dom.ts";
import { type TurnStamp, linkGlyph, turnSince, turnWords } from "../header-state.ts";
import { isSceneBlock, isWebBlockRow, webLiveReduce } from "../scene3d-web.ts";
import { sidebarView } from "../sidebar-view.ts";
import { railItems } from "../step-view.ts";
import { S, linkWords } from "../strings.ts";
import { DiagramRenderHost } from "../transcript/DiagramRow.tsx";
import { Prose } from "../transcript/Prose.tsx";
import { RailTranscript } from "../transcript/Rail.tsx";
import { AskWaiting, NoticeRow, PendingRow, UserBubble } from "../transcript/Rows.tsx";
import { Scene3dPosterHost, TranscriptTool } from "../transcript/Scene3dRow.tsx";
import { usePrefersReducedMotion } from "../transcript/use-reduce-motion.ts";
import { createImageReader, createMediaReader, isDiagramBlock } from "../visual-web.ts";
import type { WebSession } from "../web-session.ts";

const DARK = "(prefers-color-scheme: dark)";
const subscribeDark = (listener: () => void): (() => void) => {
  if (typeof matchMedia === "undefined") return () => {};
  const m = matchMedia(DARK);
  m.addEventListener("change", listener);
  return () => m.removeEventListener("change", listener);
};
const isDarkNow = (): boolean => typeof matchMedia !== "undefined" && matchMedia(DARK).matches;

export function Session({
  session,
  granted,
  now,
  onDisconnect,
}: {
  readonly session: WebSession;
  readonly granted: WebLinkGranted;
  readonly now: number;
  readonly onDisconnect: () => void;
}) {
  const view = useSyncExternalStore(session.subscribe, session.view);
  const cache = useMemo(() => createParseCache(), []);
  // Presented images (docs/feat/web-inline-visuals.md OD4): read once each, through this session.
  const images = useMemo(() => createImageReader((meta) => session.readArtifact(meta)), [session]);
  // Presented video/audio (docs/eval/session-video.md SV3): the same read, played from a blob: URL.
  const media = useMemo(() => createMediaReader((meta) => session.readArtifact(meta)), [session]);
  // scene3d (docs/feat/web-scene3d-view.md): one live scene per page, the scheme, the locale.
  const [live, onLive] = useReducer(webLiveReduce, null);
  const dark = useSyncExternalStore(subscribeDark, isDarkNow, () => false);
  const locale = typeof navigator === "undefined" ? "en" : navigator.language;
  const reduce = usePrefersReducedMotion();
  // The rail's open sets live here, so a re-render never loses them: group headers and step bodies.
  const [openGroups, setOpenGroups] = useState<readonly string[]>([]);
  const [openSteps, setOpenSteps] = useState<readonly string[]>([]);
  const stamp = useRef<TurnStamp | null>(null);
  const t = view.transcript;
  const title = view.title ?? granted.projectLabel ?? S.untitled;
  stamp.current = turnSince(stamp.current, t.turn?.turnId ?? null, now);
  const state = turnWords({
    running: t.turn !== null,
    asks: view.asks.length,
    since: stamp.current,
    now,
  });
  const side = sidebarView({
    granted,
    title,
    subagents: view.subagents,
    asks: view.asks,
    running: t.turn !== null,
    now,
  });
  const scroller = useRef<HTMLElement | null>(null);
  const seenRef = useRef<Seen>(initialSeen);
  const [seen, setSeen] = useState<Seen>(initialSeen);
  const measure = useCallback((): void => {
    const el = scroller.current;
    if (el === null) {
      return;
    }
    const r = onLayout(seenRef.current, {
      offset: el.scrollTop,
      content: el.scrollHeight,
      viewport: el.clientHeight,
    });
    if (r.scrollTo !== null) {
      el.scrollTop = r.scrollTo;
    }
    if (r.seen !== seenRef.current) {
      seenRef.current = r.seen;
      setSeen(r.seen);
    }
  }, []);
  const onScrolled = useCallback((): void => {
    const el = scroller.current;
    if (el === null) {
      return;
    }
    const next = onScroll(seenRef.current, {
      offset: el.scrollTop,
      content: el.scrollHeight,
      viewport: el.clientHeight,
    });
    if (next.follow !== seenRef.current.follow) {
      seenRef.current = next;
      setSeen(next);
    }
  }, []);
  const onJumpClick = useCallback((): void => {
    const el = scroller.current;
    if (el === null) {
      return;
    }
    const r = onJump(seenRef.current, {
      offset: el.scrollTop,
      content: el.scrollHeight,
      viewport: el.clientHeight,
    });
    seenRef.current = r.seen;
    setSeen(r.seen);
    if (r.scrollTo !== null) {
      el.scrollTop = r.scrollTo;
    }
  }, []);
  // After every render: the rows may have grown (a delta, a row).
  useLayoutEffect(measure);
  // Late layout (images, code blocks) with no React render, and the composer
  // resizing the viewport: the same step. Feature-checked.
  const observer = useRef<ResizeObserver | null>(null);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el === null || typeof ResizeObserver === "undefined") {
      return;
    }
    const ro = new ResizeObserver(measure);
    observer.current = ro;
    ro.observe(el);
    return () => {
      ro.disconnect();
      observer.current = null;
    };
  }, [measure]);
  // Rows come and go: watch the current children too (observe is idempotent).
  useLayoutEffect(() => {
    const el = scroller.current;
    const ro = observer.current;
    if (el === null || ro === null) {
      return;
    }
    for (const child of Array.from(el.children)) {
      ro.observe(child);
    }
  });
  const rail = railItems({
    rows: t.rows,
    running: t.turn !== null,
    isBlock: isWebBlockRow,
    openGroups,
    openSteps,
  });
  const renderRow = (row: Row) => {
    switch (row.kind) {
      case "user":
        return <UserBubble key={row.key} text={row.text} lines={bubbleLines(row)} />;
      case "assistant":
        return <Prose key={row.key} parsed={cache.get(row.key, row.version, () => row.text)} />;
      case "tool":
        return (
          <TranscriptTool
            key={row.key}
            row={row}
            live={live}
            onLive={onLive}
            dark={dark}
            locale={locale}
            images={images}
            media={media}
          />
        );
      case "notice":
        return <NoticeRow key={row.key} row={row} />;
      default:
        // reasoning and context rows are the rail's own (`railItems`); nothing else reaches here.
        return null;
    }
  };
  return (
    <div className="session">
      {t.rows.some((r) => r.kind === "tool" && isSceneBlock(r)) ? <Scene3dPosterHost /> : null}
      {t.rows.some((r) => r.kind === "tool" && isDiagramBlock(r)) ? <DiagramRenderHost /> : null}
      <Sidebar view={side} onDisconnect={onDisconnect} />
      <div className="conversation">
        <header className="header">
          <h1 className="header-title">{title}</h1>
          {state !== "" ? (
            <span className="header-state">
              <span className="dot" aria-hidden="true">
                ●
              </span>{" "}
              {state}
            </span>
          ) : null}
          <span className="header-fill" />
          <span className="header-link">
            <span aria-hidden="true">{linkGlyph(view.link.state)}</span> {linkWords(view.link)}
          </span>
        </header>
        <div className="transcript-wrap">
          <main className="transcript" ref={scroller} onScroll={onScrolled}>
            <RailTranscript
              rail={rail}
              now={now}
              reduce={reduce}
              onToggleGroup={(key) => setOpenGroups((ids) => toggleOpen(ids, key))}
              onToggleStep={(key) => setOpenSteps((ids) => toggleOpen(ids, key))}
              renderRow={renderRow}
            />
            {view.asks.map((ask) => (
              <AskWaiting key={ask.id} ask={ask} />
            ))}
            {view.compose.pending.map((bubble) => (
              <PendingRow
                key={bubble.id}
                bubble={bubble}
                onAction={(action, id) => void session.act(action, id)}
              />
            ))}
            {view.compose.others.length > 0 ? (
              <div className={`row ${LANE_CLASS.wide} muted`}>
                {S.othersReturned} {view.compose.others.map((r) => r.text).join(" · ")}
              </div>
            ) : null}
            {view.notice !== "" ? (
              <div className={`row ${LANE_CLASS.prose} notice`}>ℹ {view.notice}</div>
            ) : null}
            {t.closed !== null ? (
              <div className={`row ${LANE_CLASS.prose} notice`}>{S.sessionClosed}</div>
            ) : null}
          </main>
          {jumpPill(seen.follow) ? (
            <button
              type="button"
              className="jump-pill"
              aria-label={S.jumpToLatest}
              onClick={onJumpClick}
            >
              ↓{jumpPillText(seen.follow) !== null ? ` ${S.newMessages}` : ""}
            </button>
          ) : null}
        </div>
        <Composer
          link={view.link.state === "up" ? "up" : "down"}
          turn={t.turn}
          ended={t.closed !== null}
          giveBack={view.giveBack}
          chips={view.chips}
          attach={view.attach}
          onSend={session.send}
          onQueue={session.queue}
          onStop={session.stop}
          onAttach={(files) => void session.attach(files)}
          onRemoveChip={session.removeChip}
        />
      </div>
    </div>
  );
}
