/**
 * Force the COLOUR-terminal fact BEFORE `@colors/colors` loads.
 *
 * A Markdown table's head/border colour comes from `cli-table3`'s
 * `@colors/colors`, which decides once at import time from the environment
 * (`supports-color`): on a CI host with no `TERM` (and no TTY) it turns every
 * style off, so `\x1b[31m` becomes `\x1b[0m` and `bold` disappears. The table
 * tests assert what a colour terminal shows, so this module — imported FIRST
 * in `markdown-tables.test.ts`, before `markdown.ts` pulls the library in —
 * sets the switch that both `@colors/colors` and chalk read.
 */
process.env.FORCE_COLOR = "3";
