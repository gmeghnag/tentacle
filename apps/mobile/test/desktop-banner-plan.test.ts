/**
 * The banner's three moments (docs/fix/live-video-encoder.md, the owner's variant A):
 * only the lines and the buttons change; in the third there is only «Close». Every word
 * is the app's own, in English and in Italian, and never meaning by colour.
 */
import { describe, expect, test } from "bun:test";
import {
  liveStatusLabel,
  pauseInputWords,
  planBanner,
  siteEndedWords,
} from "../src/desktop-banner-plan.ts";
import type { DesktopBannerView } from "../src/desktop-lease-view.ts";
import type { DesktopLiveView } from "../src/desktop-live-attempt.ts";
import { DESKTOP_VIEW_WORDS, desktopViewWords } from "../src/desktop-view-copy.ts";

const EN = DESKTOP_VIEW_WORDS.en;
const IT = DESKTOP_VIEW_WORDS.it;

const live = (status: DesktopLiveView["status"]): DesktopLiveView => ({
  mode: "live",
  mount: true,
  attempt: 1,
  status,
  answer: null,
  size: null,
  iceServers: [],
  quality: "auto",
  appliedQuality: null,
});
const LIVE = live({ code: "live", glyph: "●", text: "Live" });

type Paused = Extract<DesktopBannerView, { kind: "paused" }>;
type Kept = Extract<DesktopBannerView, { kind: "kept" }>;
const PAUSED: Paused = {
  kind: "paused",
  pauseId: "P1",
  holder: "proj · s1",
  app: "Mail",
  title: "Quote",
  input: "you moved the mouse",
  inputCode: "pointer",
  left: "1:48",
  canResume: true,
  canStop: true,
  note: null,
  live: LIVE,
};
const KEPT: Kept = {
  kind: "kept",
  viewId: "view-1",
  holder: "proj · s1",
  app: "Mail",
  title: "Quote",
  reason: "x",
  why: "no-answer",
  left: "27:48",
  canStop: true,
  note: null,
  live: LIVE,
};

describe("moment 2: paused, the picture on", () => {
  test("says what the person did, the time to the cap on the status line, Resume and Stop", () => {
    const plan = planBanner(PAUSED, EN);
    expect(plan.head.map((l) => l.text)).toEqual([
      "⏸\uFE0E Paused on the computer — you moved the mouse",
      "Mail · Quote",
    ]);
    expect(plan.status).toEqual({
      glyph: "●",
      label: "Live",
      detail: "With no answer, control ends in 1:48",
    });
    expect(plan.buttons.map((b) => [b.id, b.label, b.enabled])).toEqual([
      ["resume", "Resume", true],
      ["stop", "Stop", true],
    ]);
  });

  test("a site that ended the picture is said in the head, in words", () => {
    const plan = planBanner({ ...PAUSED, site: "never-page" }, EN);
    expect(plan.head.at(-1)).toEqual({ text: EN.siteNever, tone: "note" });
  });

  test("a disabled button stays, with its word", () => {
    const plan = planBanner({ ...PAUSED, canResume: false }, EN);
    expect(plan.buttons[0]).toMatchObject({ id: "resume", label: "Resume", enabled: false });
  });
});

describe("moment 3: the model gave up, the picture stays", () => {
  test("says so, the time that is left on the status line, and offers only Close", () => {
    const plan = planBanner(KEPT, EN);
    expect(plan.head.map((l) => l.text)).toEqual([
      "tentacle stopped: no answer",
      "The next action asks again",
    ]);
    expect(plan.status).toEqual({
      glyph: "●",
      label: "Live",
      detail: "The picture stays on for 27:48 more",
    });
    expect(plan.buttons.length).toBe(1);
    expect(plan.buttons[0]).toMatchObject({ id: "close", label: "Close", tone: "stop" });
    // No Resume, no extend: the model is out.
    expect(plan.buttons.map((b) => b.id)).not.toContain("resume");
  });

  test("the person's own input says the control ended, not that nobody answered", () => {
    expect(planBanner({ ...KEPT, why: "stopped" }, EN).head[0]?.text).toBe("Control already ended");
  });

  test("a turn that simply ended says that tentacle has finished, in both languages", () => {
    expect(planBanner({ ...KEPT, why: "finished" }, EN).head[0]?.text).toBe(
      "tentacle has finished",
    );
    expect(planBanner({ ...KEPT, why: "finished" }, IT).head[0]?.text).toBe("tentacle ha finito");
  });

  test("Close keeps the testID the Stop of the kept picture always had", () => {
    expect(planBanner(KEPT, EN).buttons[0]?.testID).toBe("desktop-banner-stop");
  });
});

describe("the same status line through the three moments", () => {
  test("a picture that is still connecting says so in both, with the time", () => {
    const connecting = live({ code: "connecting", glyph: "◌", text: "Connecting…" });
    expect(planBanner({ ...PAUSED, live: connecting }, EN).status?.label).toBe("Connecting…");
    expect(planBanner({ ...KEPT, live: connecting }, IT).status?.label).toBe("Mi collego…");
  });

  test("with no picture state it says only the time", () => {
    const quiet = planBanner({ ...KEPT, live: live(null) }, EN).status;
    expect(quiet).toEqual({ glyph: "", label: "", detail: "The picture stays on for 27:48 more" });
  });
});

describe("Italian, the mockup's words", () => {
  test("Riprendi / Ferma, then Chiudi alone", () => {
    expect(planBanner(PAUSED, IT).buttons.map((b) => b.label)).toEqual(["Riprendi", "Ferma"]);
    expect(planBanner(KEPT, IT).buttons.map((b) => b.label)).toEqual(["Chiudi"]);
    expect(planBanner(KEPT, IT).head.map((l) => l.text)).toEqual([
      "tentacle ha smesso: nessuna risposta",
      "La prossima azione chiede di nuovo",
    ]);
    expect(planBanner(KEPT, IT).status?.detail).toBe("L'immagine resta ancora 27:48");
    expect(planBanner(PAUSED, IT).status?.detail).toBe("Senza risposta termino tra 1:48");
    expect(planBanner(PAUSED, IT).head[0]?.text).toBe(
      "⏸\uFE0E In pausa sul computer — hai mosso il mouse",
    );
  });

  test("English is the default for any other language", () => {
    expect(desktopViewWords("fr-FR")).toBe(DESKTOP_VIEW_WORDS.en);
    expect(desktopViewWords("it-IT")).toBe(DESKTOP_VIEW_WORDS.it);
  });

  test("every status code and every input has words in both languages", () => {
    const codes = [
      "connecting",
      "live",
      "hidden",
      "no-path",
      "relay-limit",
      "failed",
      "lost",
      "busy",
    ] as const;
    for (const words of [EN, IT]) {
      for (const code of codes) expect(liveStatusLabel(code, words).length).toBeGreaterThan(0);
      for (const input of ["key", "pointer", "click", "scroll", "gesture", ""]) {
        expect(pauseInputWords(input, words).length).toBeGreaterThan(0);
      }
      for (const site of ["never-page", "page-unknown"] as const) {
        expect(siteEndedWords(site, words).length).toBeGreaterThan(0);
      }
    }
    expect(siteEndedWords("never-page", IT)).not.toBe(siteEndedWords("never-page", EN));
  });
});
