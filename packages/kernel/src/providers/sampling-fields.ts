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
  /**
   * Omit the non-standard group: `top_k`, `min_p`, `repetition_penalty`
   * (OpenAI-compatible) or `top_k` (Anthropic) — docs/feat/model-sampling-params.md.
   * ONE flag: the same kind of server refuses them together.
   */
  readonly extra: boolean;
}

/** Send all. */
export const NO_SAMPLING_DROP: SamplingDrop = { topP: false, effort: false, extra: false };

/** Send none (a probe body that carries no generation fields anyway). */
export const DROP_ALL_SAMPLING: SamplingDrop = { topP: true, effort: true, extra: true };

/** Which fields a 400 body names; `any` = it named at least one of them. */
export interface NamedSamplingFields {
  readonly topP: boolean;
  readonly effort: boolean;
  readonly extra: boolean;
  readonly any: boolean;
}

/** The body named none of them: drop all for the retry, latch none. */
export const NO_NAMED_SAMPLING: NamedSamplingFields = {
  topP: false,
  effort: false,
  extra: false,
  any: false,
};
