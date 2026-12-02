import { expect, test } from "bun:test";

// QA build 5 (01/12): on a 402 pt iPhone the desktop ask's four actions
// (… · Deny · Allow once · Allow 10 min) did not fit one row and the primary
// ran off screen. The row must wrap, so every action stays reachable.
const CARD = await Bun.file(`${import.meta.dir}/../src/ui/AskCard.tsx`).text();

test("the AskCard actions row wraps instead of running off screen", () => {
  const actions = CARD.match(/^\s*actions: \{[^}]*\}/m)?.[0] ?? "";
  expect(actions).toContain('flexWrap: "wrap"');
});
