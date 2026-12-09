import type { WebLinkGranted } from "@tentacle/client/web-link";
import { useMemo, useRef, useSyncExternalStore } from "react";
import { createParseCache } from "../../../mobile/src/markdown.ts";
import { Composer } from "../Composer.tsx";
import { Sidebar } from "../Sidebar.tsx";
import { bubbleLines } from "../attach-flow.ts";
import { LANE_CLASS } from "../block-lane.ts";
import { type TurnStamp, turnSince, turnWords } from "../header-state.ts";
import { sidebarView } from "../sidebar-view.ts";
import { S, linkWords } from "../strings.ts";
import { Prose } from "../transcript/Prose.tsx";
import { AskWaiting, NoticeRow, PendingRow, ToolRow, UserBubble } from "../transcript/Rows.tsx";
import type { WebSession } from "../web-session.ts";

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
  return (
    <div className="session">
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
          <span className="header-link">{linkWords(view.link)}</span>
        </header>
        <main className="transcript">
          {t.rows.map((row) => {
            switch (row.kind) {
              case "user":
                return <UserBubble key={row.key} text={row.text} lines={bubbleLines(row)} />;
              case "assistant":
                return (
                  <Prose key={row.key} parsed={cache.get(row.key, row.version, () => row.text)} />
                );
              case "reasoning":
                return row.text === "" ? null : (
                  <Prose
                    key={row.key}
                    muted
                    parsed={cache.get(row.key, row.version, () => row.text)}
                  />
                );
              case "tool":
                return <ToolRow key={row.key} row={row} />;
              case "notice":
                return <NoticeRow key={row.key} row={row} />;
              case "context":
                return (
                  <div key={row.key} className={`row ${LANE_CLASS.prose} notice`}>
                    {row.event === "compact" ? "⇣ Context compacted" : "↻ Context reset"}
                    {row.figures !== undefined ? ` · ${row.figures}` : ""}
                  </div>
                );
            }
          })}
          {view.asks.map((ask) => (
            <AskWaiting key={ask.id} ask={ask} />
          ))}
          {t.turn !== null ? (
            <div className={`row ${LANE_CLASS.prose} muted`}>◌ {S.running}</div>
          ) : null}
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
