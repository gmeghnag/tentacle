/**
 * What changed between two reads of a window's accessibility tree
 * (docs/feat/desktop-act-observe.md D3): pure, no I/O, so `desktop_do` can tell
 * the model the effect of its steps without a second look.
 *
 * Rows are keyed by `(depth, role, name)` — never by index, which an inserted row
 * shifts for everything after it. The common prefix and suffix are trimmed, an LCS
 * runs on the middle, and a matched pair whose value/enabled/focused differ is a
 * `~`. A change too big to read (many lines, or a middle too large to align) is
 * `large`: the caller sends the full tree instead.
 */

/** One row of a rendered tree, already made safe for the model (`net`, password dropped). */
export interface TreeRow {
  readonly i: number;
  readonly depth: number;
  readonly role: string;
  readonly name: string;
  /** The field's text; "" for none. Never set for a password field. */
  readonly value: string;
  readonly password: boolean;
  readonly enabled: boolean;
  readonly focused: boolean;
}

/** The most change lines a diff may carry; more is a «large change». */
export const DESKTOP_DIFF_MAX_LINES = 60;
/** The most LCS cells (old × new, after trimming) a diff may fill. */
export const DESKTOP_DIFF_MAX_CELLS = 250_000;

export type TreeDiff =
  | { readonly kind: "same" }
  | { readonly kind: "changes"; readonly lines: readonly string[] }
  | { readonly kind: "large" };

const keyOf = (r: TreeRow): string => `${r.depth}\u0000${r.role}\u0000${r.name}`;

const labelOf = (r: TreeRow): string => (r.name === "" ? "" : ` ${JSON.stringify(r.name)}`);

const valueText = (r: TreeRow): string =>
  r.password ? " = ••• (password field)" : r.value === "" ? "" : ` = ${JSON.stringify(r.value)}`;

const stateOf = (r: TreeRow): string => {
  const s = [r.enabled ? "" : "disabled", r.focused ? "focused" : ""]
    .filter((x) => x !== "")
    .join(" · ");
  return s === "" ? "" : ` · ${s}`;
};

/** One row as `desktop_tree` prints it (indented by depth). */
export function renderTreeRow(r: TreeRow): string {
  return `${"  ".repeat(Math.min(r.depth, 32))}${r.i} · ${r.role}${labelOf(r)}${valueText(r)}${stateOf(r)}`;
}

/** A row without its indent: what a change line says about it. */
const plain = (r: TreeRow): string => `${r.i} · ${r.role}${labelOf(r)}${valueText(r)}${stateOf(r)}`;

/** A matched pair differs when its value (never a password's), enabled or focused does. */
const differs = (a: TreeRow, b: TreeRow): boolean =>
  (!a.password && !b.password && a.value !== b.value) ||
  a.enabled !== b.enabled ||
  a.focused !== b.focused;

function was(a: TreeRow, b: TreeRow): string {
  const parts: string[] = [];
  if (!a.password && !b.password && a.value !== b.value) parts.push(`= ${JSON.stringify(a.value)}`);
  if (a.enabled !== b.enabled) parts.push(a.enabled ? "enabled" : "disabled");
  if (a.focused !== b.focused) parts.push(a.focused ? "focused" : "not focused");
  return `(was ${parts.join(", ")})`;
}

/** The row that holds the keyboard focus, as a line; `undefined` when none does. */
export function focusLine(rows: readonly TreeRow[]): string | undefined {
  const focused = rows.find((r) => r.focused);
  return focused === undefined ? undefined : `${focused.i} · ${focused.role}${labelOf(focused)}`;
}

/** The difference `before` → `after`; indexes in the lines are the NEW tree's (`- was N` the old's). */
export function diffTreeRows(before: readonly TreeRow[], after: readonly TreeRow[]): TreeDiff {
  let head = 0;
  while (
    head < before.length &&
    head < after.length &&
    keyOf(before[head] as TreeRow) === keyOf(after[head] as TreeRow)
  ) {
    head++;
  }
  let tail = 0;
  while (
    tail < before.length - head &&
    tail < after.length - head &&
    keyOf(before[before.length - 1 - tail] as TreeRow) ===
      keyOf(after[after.length - 1 - tail] as TreeRow)
  ) {
    tail++;
  }
  const a = before.slice(head, before.length - tail);
  const b = after.slice(head, after.length - tail);
  if (a.length * b.length > DESKTOP_DIFF_MAX_CELLS) return { kind: "large" };

  // LCS table over the middle, built from the end so the walk below runs forward.
  const w = b.length + 1;
  const table = new Uint32Array((a.length + 1) * w);
  for (let x = a.length - 1; x >= 0; x--) {
    for (let y = b.length - 1; y >= 0; y--) {
      table[x * w + y] =
        keyOf(a[x] as TreeRow) === keyOf(b[y] as TreeRow)
          ? (table[(x + 1) * w + y + 1] ?? 0) + 1
          : Math.max(table[(x + 1) * w + y] ?? 0, table[x * w + y + 1] ?? 0);
    }
  }
  const lines: string[] = [];
  const addMatched = (o: TreeRow, n: TreeRow): void => {
    if (differs(o, n)) lines.push(`~ ${plain(n)} ${was(o, n)}`);
  };
  for (let k = 0; k < head; k++) addMatched(before[k] as TreeRow, after[k] as TreeRow);
  let x = 0;
  let y = 0;
  while (x < a.length || y < b.length) {
    const o = a[x];
    const n = b[y];
    if (o !== undefined && n !== undefined && keyOf(o) === keyOf(n)) {
      addMatched(o, n);
      x++;
      y++;
    } else if (
      o !== undefined &&
      (n === undefined || (table[(x + 1) * w + y] ?? 0) >= (table[x * w + y + 1] ?? 0))
    ) {
      lines.push(`- was ${plain(o)}`);
      x++;
    } else if (n !== undefined) {
      lines.push(`+ ${plain(n)}`);
      y++;
    }
  }
  for (let k = 0; k < tail; k++) {
    addMatched(
      before[before.length - tail + k] as TreeRow,
      after[after.length - tail + k] as TreeRow,
    );
  }
  if (lines.length === 0) return { kind: "same" };
  if (lines.length > DESKTOP_DIFF_MAX_LINES) return { kind: "large" };
  return { kind: "changes", lines };
}
