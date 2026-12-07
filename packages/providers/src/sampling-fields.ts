/**
 * The newer sampling fields (`top_p`, the reasoning effort) a server may not
 * know (docs/feat/model-session-params.md S5a). Kept per field because a 400
 * that names ONE of them must not cost the other: a configured value is never
 * dropped silently for the provider's lifetime.
 */
export interface SamplingDrop {
  /** Omit `top_p` from the body. */
  readonly topP: boolean;
  /** Omit the reasoning effort from the body. */
  readonly effort: boolean;
}

/** Send both. */
export const NO_SAMPLING_DROP: SamplingDrop = { topP: false, effort: false };

/** Send neither (a probe body that carries no generation fields anyway). */
export const DROP_ALL_SAMPLING: SamplingDrop = { topP: true, effort: true };

/** Which fields a 400 body names; `any` = it named at least one of them. */
export interface NamedSamplingFields {
  readonly topP: boolean;
  readonly effort: boolean;
  readonly any: boolean;
}

/** The body named none of them: drop both for the retry, latch neither. */
export const NO_NAMED_SAMPLING: NamedSamplingFields = { topP: false, effort: false, any: false };
