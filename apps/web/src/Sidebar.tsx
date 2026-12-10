import type { SidebarView } from "./sidebar-view.ts";
import { S } from "./strings.ts";

/**
 * The slim left bar: the grant's facts, «N waiting on your phone», «Agents in
 * this session» (only with sub-agents), Disconnect. At ≤ 800 px CSS collapses it
 * to an icon rail: each item keeps its word in `aria-label`/`title`.
 */
export function Sidebar({
  view,
  onDisconnect,
}: {
  readonly view: SidebarView;
  readonly onDisconnect: () => void;
}) {
  return (
    <aside className="sidebar">
      <div className="side-brand">tentacle</div>
      <dl className="facts">
        {view.facts.map((fact) => (
          <div key={fact.label} className="fact" title={`${fact.short}: ${fact.value}`}>
            <dt>
              <span className="glyph rail-glyph" aria-hidden="true">
                {fact.glyph}
              </span>
              <span className="fact-label">{fact.label}</span>
            </dt>
            <dd className={fact.mono ? "mono" : undefined}>{fact.value}</dd>
          </div>
        ))}
      </dl>
      {view.waiting !== null ? (
        <output className="waiting" title={view.waiting.words}>
          <span className="glyph rail-glyph" aria-hidden="true">
            📱
          </span>
          <span className="waiting-badge" aria-hidden="true">
            {view.waiting.count}
          </span>
          <span className="waiting-words">{view.waiting.words}</span>
        </output>
      ) : null}
      {view.agents !== null ? (
        <section className="agents" aria-label={S.agentsTitle}>
          <div className="side-caption">{S.agentsTitle}</div>
          {view.agents.map((agent) => (
            <div key={agent.key} className="agent">
              <div>
                {agent.kind === "child" ? (
                  <span className="glyph" aria-hidden="true">
                    ⑂
                  </span>
                ) : null}
                {agent.role}
                {agent.name !== null ? <span className="mono"> {agent.name}</span> : null}
              </div>
              <div className="agent-status">{agent.status}</div>
            </div>
          ))}
        </section>
      ) : null}
      <span className="side-fill" />
      <button
        type="button"
        className="disconnect"
        aria-label={S.disconnect}
        title={S.disconnect}
        onClick={onDisconnect}
      >
        <span aria-hidden="true">⏏</span> <span className="disconnect-word">{S.disconnect}</span>
      </button>
      <div className="side-foot">{S.disconnectFootnote}</div>
    </aside>
  );
}
