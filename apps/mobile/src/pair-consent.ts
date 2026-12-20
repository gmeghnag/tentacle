/**
 * The permission before the first pairing (docs/feat/app-privacy-consent.md):
 * what is said, and which step is on screen. Pure and React-free.
 *
 * One rule: the pairing (its camera, its paste field, its dial) exists ONLY on
 * the `pair` step, and only a stored yes or a tap on Continue leads there.
 */

/** The public privacy policy; opened in the browser. */
export const PRIVACY_POLICY_URL = "https://tentacle.so/privacy";

export const PRIVACY_POLICY_LABEL = "Privacy policy";

export const CONSENT_COPY = {
  title: "Before you pair",
  body: [
    "What you write or attach in tentacle goes to your computer, then to the AI model set up on it.",
    "That model may be a company’s, such as Anthropic, or one you run at home. It depends on the computer you pair.",
    "Tap “Continue” to allow this.",
  ],
  allow: "Continue",
  refuse: "Not now",
  refusedTitle: "Pairing is off",
  refusedBody: "tentacle needs your OK before it pairs a computer.",
  readAgain: "Read again",
} as const;

/**
 * Open the policy. A link that cannot be opened is said, with the address to
 * read or copy: never a tap that does nothing.
 */
export async function openPolicy(ports: {
  readonly open: (url: string) => Promise<unknown>;
  readonly failed: (notice: { readonly title: string; readonly message: string }) => void;
}): Promise<void> {
  try {
    await ports.open(PRIVACY_POLICY_URL);
  } catch {
    ports.failed({ title: "Couldn't open the link", message: PRIVACY_POLICY_URL });
  }
}

/** `reading`: the stored answer is not known yet, so nothing is asked or opened. */
export type ConsentStep = "reading" | "ask" | "refused" | "pair";

export type ConsentEvent =
  | { readonly type: "read"; readonly allowed: boolean }
  | { readonly type: "continue" }
  | { readonly type: "not-now" }
  | { readonly type: "read-again" };

/** An event that does not belong to the step changes nothing. */
export function consentStep(step: ConsentStep, event: ConsentEvent): ConsentStep {
  switch (event.type) {
    case "read":
      return step === "reading" ? (event.allowed ? "pair" : "ask") : step;
    case "continue":
      return step === "ask" ? "pair" : step;
    case "not-now":
      return step === "ask" ? "refused" : step;
    case "read-again":
      return step === "refused" ? "ask" : step;
  }
}
