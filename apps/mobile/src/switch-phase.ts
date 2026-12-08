/**
 * Whether the switches can be used now: `on`; `not-open` (no attach answered,
 * F4); `unsupported` (the daemon reported no switches: an older one, F7);
 * `offline` (the link is down, F1).
 *
 * A React-free leaf on purpose, with no imports: `scripts/mockup-kit/sources.ts`
 * pulls `permission-sheet.ts` into the ROOT tsc program, so taking this type
 * from `session-info.ts` would drag `ui/StatusDot.tsx` (and react-native's
 * globals, where `setTimeout` is a `number`) in with it.
 */
export type SwitchPhase = "on" | "not-open" | "unsupported" | "offline";
