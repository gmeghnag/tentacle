/**
 * `PairFeed` on the CLI side (docs/feat/remote-access-pair.md S1.2): the TUI's
 * host seam onto `pairCommand`, wired through the I/O that command already
 * takes. No pairing step is re-implemented here — the window, the claim, the
 * SAS and the registry-vs-decision order stay inside `pair.ts` (the load-bearing
 * assumption). This file maps a question to a keystroke and a line to a notice.
 *
 * P1 (AGENTS §7): the command's `out`/`err` become notices, NEVER a terminal
 * write — Ink owns the screen. Its default `exitHooks` re-raises SIGINT/SIGTERM
 * (`main.ts`), which a TUI must not do (it owns its signals, W4), so we register
 * an `exit`-only net instead: it closes the window if the process leaves before
 * the run settles.
 */
import type { TentacleConfig } from "@tentacle/config";
import type { PairFeed, PairRun, PairSink } from "@tentacle/tui";
import { pairCommand } from "./pair.ts";
import { createVoice } from "./say.ts";

/** The command's `out`/`err` writes arrive as whole lines; one notice each. */
function lineSink(sink: PairSink, text: string): void {
  for (const line of text.split("\n")) {
    if (line.trim() !== "") {
      sink.line(line);
    }
  }
}

// Chat-side: plain text lines into the view, never colour or JSON.
const chatVoice = createVoice({ colour: false });

/**
 * One feed per TUI. `start` opens ONE window; a second call while a run is live
 * is the caller's bug (`/pair` is refused while the view is open by the key
 * layer owning every key), so it throws rather than opening two.
 */
export function createPairFeed(input: { readonly config: TentacleConfig }): PairFeed {
  return {
    start: (sink: PairSink): PairRun => {
      const abort = new AbortController();
      const exitHooks = (onExit: () => void): (() => void) => {
        process.on("exit", onExit);
        return () => {
          process.off("exit", onExit);
        };
      };
      const done = pairCommand({
        configDir: input.config.configDir,
        projectDir: input.config.cwd,
        ...(input.config.relay !== undefined ? { relay: input.config.relay } : {}),
        qr: true,
        say: chatVoice,
        // The window's facts go over as DATA (the QR whole or not at all, the
        // paste line, the project, the expiry) — the view decides how to paint.
        show: (view) => sink.show(view),
        out: (text) => lineSink(sink, text),
        err: (text) => lineSink(sink, text),
        // P2: the SAS confirm is a human act on THIS computer. It is a keystroke
        // in the TUI, never a broker request, so auto-accept cannot add a phone.
        ask: async (prompt: string): Promise<string> => ((await sink.ask(prompt)) ? "y" : "n"),
        signal: abort.signal,
        exitHooks,
      });
      return {
        cancel: () => {
          abort.abort();
        },
        done,
      };
    },
  };
}
