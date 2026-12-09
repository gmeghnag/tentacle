import type { SidebarView } from "./sidebar-view.ts";
import { S } from "./strings.ts";

const FACT_GLYPH: Readonly<Record<string, string>> = { Approvals: "📱", Expires: "◷" };

/** The 4B column: the grant's facts, «Agents in this session» (only with sub-agents), Disconnect. */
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
          <div key={fact.label} className="fact">
            <dt>{fact.label}</dt>
            <dd className={fact.mono ? "mono" : undefined}>
              {FACT_GLYPH[fact.label] !== undefined ? (
                <span className="glyph" aria-hidden="true">
                  {FACT_GLYPH[fact.label]}
                </span>
              ) : null}
              {fact.value}
            </dd>
          </div>
        ))}
      </dl>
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
      <button type="button" className="disconnect" onClick={onDisconnect}>
        <span aria-hidden="true">⏏</span> {S.disconnect}
      </button>
      <div className="side-foot">{S.disconnectFootnote}</div>
    </aside>
  );
}
