import type { WebLinkGranted } from "@tentacle/client/web-link";
import { useMemo, useSyncExternalStore } from "react";
import { createParseCache } from "../../../mobile/src/markdown.ts";
import { Composer } from "../Composer.tsx";
import { LANE_CLASS } from "../block-lane.ts";
import { S, headerLine, linkWords } from "../strings.ts";
import { Prose } from "../transcript/Prose.tsx";
import { AskWaiting, NoticeRow, PendingRow, ToolRow, UserBubble } from "../transcript/Rows.tsx";
import type { WebSession } from "../web-session.ts";

export function Session({
  session,
  granted,
  now,
}: {
  readonly session: WebSession;
  readonly granted: WebLinkGranted;
  readonly now: number;
}) {
  const view = useSyncExternalStore(session.subscribe, session.view);
  const cache = useMemo(() => createParseCache(), []);
  const t = view.transcript;
  const title = view.title ?? granted.projectLabel ?? S.untitled;
  return (
    <div className="session">
      <header className="header">
        <div className="header-line">
          {headerLine(title, granted.computerName, granted.expiresAt, now)}
        </div>
        <div className="header-link">{linkWords(view.link)}</div>
        <div className="banner">📱 {S.approvalsBanner}</div>
      </header>
      <main className="transcript">
        {t.rows.map((row) => {
          switch (row.kind) {
            case "user":
              return <UserBubble key={row.key} text={row.text} />;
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
            onAction={(action, id) => {
              if (action === "send-now") session.sendNow();
              else void session.withdraw(id);
            }}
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
        onSend={session.send}
        onQueue={session.queue}
        onStop={session.stop}
      />
    </div>
  );
}
