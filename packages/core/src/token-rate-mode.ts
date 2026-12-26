/**
 * `tui.tokenRate` — the values and the ONE default (docs/fix/token-rate-default.md).
 * Every place that resolves "no setting" (the local TUI, `run`/`attach`,
 * `connect`, the TUI's own entry points, the key docs) reads `DEFAULT_TOKEN_RATE`,
 * so they cannot drift. Owner decision 2026-12-27: `both`; `off` stays selectable.
 */
export const TOKEN_RATE_VALUES = ["live", "summary", "both", "off"] as const;

/** `tui.tokenRate`. */
export type TokenRateMode = (typeof TOKEN_RATE_VALUES)[number];

/** What an unset `tui.tokenRate` means. */
export const DEFAULT_TOKEN_RATE: TokenRateMode = "both";
