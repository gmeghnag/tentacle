/**
 * The look of `tentacle pair` on a terminal (docs/feat/pair-qr-layout.md): pure
 * text layout, no I/O. Variant B puts the QR beside the instructions (80+
 * columns); variant A stacks the blocks (narrow, no QR, unknown width). The
 * confirmation is a small box set apart by a blank line. Peer-chosen text goes
 * through `untrustedText` BEFORE it is measured or cut.
 */
import { cutToCells } from "./status-line.ts";
import { dimIf } from "./streams.ts";
import { untrustedText } from "./untrusted-text.ts";

export type PairStyle = { readonly colour: boolean; readonly columns: number | undefined };

export const PLAIN_STYLE: PairStyle = { colour: false, columns: undefined };

/** The style of `pair` on a terminal; JSON mode never styles (stderr is not a terminal). */
export function pairStyleFor(
  json: boolean,
  term: { readonly colour: boolean; columns(): number | undefined },
): PairStyle {
  return json ? PLAIN_STYLE : { colour: term.colour, columns: term.columns() };
}

export type PairWindowView = {
  readonly qr: string;
  readonly label: string;
  readonly cwd: string;
  readonly minutes: number;
};

/** Narrowest terminal that gets the QR beside the text. */
const SIDE_BY_SIDE_MIN = 80;
const GAP = 3;
const INDENT = 2;

function fit(text: string, cells: number): string {
  const budget = Math.max(1, cells);
  const cut = cutToCells(text, budget);
  if (cut === text) {
    return text;
  }
  return `${cutToCells(text, Math.max(0, budget - 1))}…`;
}

function cells(text: string): number {
  return [...text].length;
}

/** The stderr lines BEFORE the payload, and those AFTER it (the payload is on stdout). */
export function layoutPairWindow(
  view: PairWindowView,
  style: PairStyle,
): { readonly before: string[]; readonly after: string[] } {
  const label = untrustedText(view.label);
  const cwd = untrustedText(view.cwd);
  const dim = (t: string) => dimIf(t, style.colour);
  const expires = `Expires in ${view.minutes} min · waiting for the phone…`;
  const qrRows = view.qr === "" ? [] : view.qr.replace(/\n+$/, "").split("\n");
  const columns = style.columns;
  if (qrRows.length > 0 && columns !== undefined && columns >= SIDE_BY_SIDE_MIN) {
    const qrWidth = Math.max(...qrRows.map(cells));
    const budget = columns - INDENT - qrWidth - GAP - 1;
    const side = [
      "",
      "",
      "Pair a phone",
      `with ${fit(label, budget - 5)}`,
      dim(fit(cwd, budget)),
      "",
      "In the app:",
      "Add a computer",
      "→ scan this code",
      "",
      dim(fit(`Expires in ${view.minutes} min`, budget)),
      dim("waiting for the phone…"),
    ];
    const rows = Math.max(qrRows.length, side.length);
    const before: string[] = [""];
    for (let i = 0; i < rows; i++) {
      const q = qrRows[i] ?? "";
      const pad = " ".repeat(Math.max(0, qrWidth - cells(q)) + GAP);
      const right = side[i] ?? "";
      before.push(`${" ".repeat(INDENT)}${q}${right === "" ? "" : pad}${right}`.trimEnd());
    }
    before.push("", dim(`${" ".repeat(INDENT)}or paste (below):`));
    return { before, after: [""] };
  }
  const width = columns === undefined ? undefined : Math.max(1, columns - 4);
  const cut = (t: string) => (width === undefined ? t : fit(t, width));
  const before: string[] = [""];
  if (qrRows.length > 0) {
    for (const row of qrRows) {
      before.push(`${" ".repeat(INDENT)}${row}`);
    }
    before.push("");
  }
  before.push(
    `${" ".repeat(INDENT)}${cut(`Pair a phone with ${label}  (${cwd})`)}`,
    `${" ".repeat(INDENT)}${cut("In the app: Add a computer → scan the code, or paste the line below")}`,
    "",
  );
  return { before, after: ["", `${" ".repeat(INDENT)}${dim(cut(expires))}`] };
}

/** The question, set apart: ALWAYS begins with a blank line (the owner's bug: it stuck to the QR). */
export function layoutPairConfirm(
  name: string,
  sas: string,
  project: string,
  style: PairStyle = PLAIN_STYLE,
): string {
  const grouped = sas.length === 6 ? `${sas.slice(0, 3)} ${sas.slice(3)}` : sas;
  const columns = style.columns;
  const n = untrustedText(name);
  const p = untrustedText(project);
  const bold = (t: string) => (style.colour ? `\x1b[1m\x1b[36m${t}\x1b[0m` : t);
  if (columns === undefined || columns < 40) {
    return `\n'${n}' wants to join ${p}.\nCheck the phone shows ${bold(grouped)}\nAdd it? [y/N] `;
  }
  const inner = Math.max(10, columns - 4 - 2);
  const title = fit(`'${n}' wants to join ${p}`, inner - 3);
  const check = `Check the phone shows   ${grouped}`;
  const checkLine = fit(check, inner - 2);
  const styled = checkLine.endsWith(grouped)
    ? checkLine.slice(0, -grouped.length) + bold(grouped)
    : checkLine;
  const w = Math.max(cells(title) + 2, cells(checkLine) + 2);
  const top = `┌ ${title} ${"─".repeat(Math.max(0, w - cells(title) - 2))}┐`;
  const mid = `│ ${styled}${" ".repeat(Math.max(0, w - cells(checkLine) - 2))} │`;
  const bottom = `└${"─".repeat(cells(top) - 2)}┘`;
  const pad = " ".repeat(INDENT);
  return `\n${pad}${top}\n${pad}${mid}\n${pad}${bottom}\n${pad}Add it? [y/N] `;
}
