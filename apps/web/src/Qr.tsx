import { encode } from "uqr";

/** The link code as an SVG of dark modules (no inline style: CSP `style-src 'self'`). */
export function Qr({ text, label }: { readonly text: string; readonly label: string }) {
  const { data, size } = encode(text, { border: 2 });
  const cells: { x: number; y: number }[] = [];
  data.forEach((row, y) => {
    row.forEach((dark, x) => {
      if (dark) cells.push({ x, y });
    });
  });
  return (
    <svg
      className="qr"
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
    >
      <rect className="qr-bg" width={size} height={size} />
      {cells.map((c) => (
        <rect key={`${c.x}-${c.y}`} className="qr-dark" x={c.x} y={c.y} width={1} height={1} />
      ))}
    </svg>
  );
}
