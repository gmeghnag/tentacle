import type { ToolDiffDetail } from "@tentacle/core";
import { useMemo } from "react";
import { diffRows } from "../diff-rows.ts";

/** A tool row's diff: old no · new no · SIGN (always text) · line, then the add/del background. */
export function DiffBody({ diff }: { readonly diff: ToolDiffDetail }) {
  const view = useMemo(() => diffRows(diff), [diff]);
  return (
    <div className="diff">
      <div className="diff-head">
        <span className="diff-path">{view.path}</span>
        <span className="diff-counts">{view.counts}</span>
      </div>
      {view.hunks.map((hunk) => (
        <div key={hunk.heading + hunk.lines[0]?.key} className="diff-hunk">
          <div className="diff-heading">{hunk.heading}</div>
          {hunk.lines.map((line) => (
            <div
              key={line.key}
              className={`diff-line diff-${line.kind}`}
              aria-label={line.label === null ? undefined : `${line.label}: ${line.text}`}
            >
              <span className="diff-no">{line.oldNo ?? ""}</span>
              <span className="diff-no">{line.newNo ?? ""}</span>
              <span className="diff-sign">{line.sign}</span>
              <span className="diff-text">{line.text === "" ? " " : line.text}</span>
            </div>
          ))}
        </div>
      ))}
      {view.more !== null ? <div className="diff-more">{view.more}</div> : null}
    </div>
  );
}
