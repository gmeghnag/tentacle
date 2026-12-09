import type { ReactNode } from "react";
import type { MdBlock, MdInline, Parsed } from "../../../mobile/src/markdown.ts";
import { LANE_CLASS, mdBlockLane } from "../block-lane.ts";
import { safeHref } from "../safe-href.ts";

function Inline({ items }: { readonly items: readonly MdInline[] }): ReactNode {
  return items.map((item, i) => {
    const key = `${i}-${item.kind}`;
    switch (item.kind) {
      case "text":
        return <span key={key}>{item.text}</span>;
      case "code":
        return <code key={key}>{item.text}</code>;
      case "strong":
        return (
          <strong key={key}>
            <Inline items={item.children} />
          </strong>
        );
      case "em":
        return (
          <em key={key}>
            <Inline items={item.children} />
          </em>
        );
      case "del":
        return (
          <del key={key}>
            <Inline items={item.children} />
          </del>
        );
      case "link": {
        const href = safeHref(item.href);
        return href === null ? (
          <span key={key}>
            <Inline items={item.children} />
          </span>
        ) : (
          <a key={key} href={href} target="_blank" rel="noopener noreferrer">
            <Inline items={item.children} />
          </a>
        );
      }
    }
  });
}

function Block({ block }: { readonly block: MdBlock }): ReactNode {
  switch (block.kind) {
    case "paragraph":
      return (
        <p>
          <Inline items={block.children} />
        </p>
      );
    case "heading":
      return (
        <h3 className={`h${Math.min(block.depth, 4)}`}>
          <Inline items={block.children} />
        </h3>
      );
    case "list": {
      const items = block.items.map((item, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: list items have no identity of their own
        <li key={i}>
          {item.map((b, j) => (
            <Block key={`${j}-${b.kind}`} block={b} />
          ))}
        </li>
      ));
      return block.ordered ? <ol start={block.start ?? 1}>{items}</ol> : <ul>{items}</ul>;
    }
    case "code":
      return (
        <pre className="code">
          <code>{block.text}</code>
        </pre>
      );
    case "table":
      // S5a: a plain monospace block in the wide lane (rich tables are S5b).
      return (
        <pre className="table">
          {[block.header, ...block.rows].map((cells) => cells.join(" │ ")).join("\n")}
        </pre>
      );
    case "quote":
      return (
        <blockquote>
          {block.children.map((b, j) => (
            <Block key={`${j}-${b.kind}`} block={b} />
          ))}
        </blockquote>
      );
    case "rule":
      return <hr />;
    case "literal":
      return <p className="literal">{block.text}</p>;
  }
}

/** An assistant / reasoning row: each block in its own lane (variant B). */
export function Prose({ parsed, muted }: { readonly parsed: Parsed; readonly muted?: boolean }) {
  const tone = muted === true ? " muted" : "";
  if (parsed.kind === "chunked") {
    return (
      <div className={`row ${LANE_CLASS.prose}${tone}`}>
        <p className="literal">{parsed.shown}</p>
        <p className="more">[+{parsed.hidden} more]</p>
      </div>
    );
  }
  return parsed.blocks.map((block, i) => (
    <div key={`${i}-${block.kind}`} className={`row ${LANE_CLASS[mdBlockLane(block)]}${tone}`}>
      <Block block={block} />
    </div>
  ));
}
