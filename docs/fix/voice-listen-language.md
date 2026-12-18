# fix/voice-listen-language — The voice conversation ignores `voice.language`

> **Status:** execution (gate green; review and the owner's live use pending)
> **Branch:** `fix/voice-listen-language`
> **Size:** S · **Blast:** cross-module (TUI ↔ Mac helper wire) · **Suited:** Opus + standard Review
> **Changelog:** `changelog.d/voice-listen-language.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-18*

`listen` (the hands-free mode, `/voice`) carried no language, and the Mac helper opened it with a
hardcoded `.auto` (`TentacleVoice.swift:409` on `21370657d`). `auto` is not detection: it is the
Mac's own locale (`Transcribe.swift`, `localeId(for:)`). So with `voice.language: "it"` on a Mac
set to English, dictation (`start{lang}`) heard Italian and the conversation heard English. It blocks
the owner's live voice test.

**Repro** (2026-12-18, `main` at `21370657d`, Mac region language English). The tree's real
conversation adapter drives the real helper protocol loop over stdin/stdout: toggle → `listen` →
`utter` → `vad`/`turn` → `stop` → `final` → send. Only the audio source in `Capture` is replaced, by
synthetic macOS `say -v Alice` WAVs fed at real time into the same ring. The microphone is never
opened, and no human recording is used. Phrases: «apri Mail», «chiudi TextEdit senza salvare»,
«no, l'altra finestra», «scorri verso il basso e rileggi l'errore».

```
== before, voice.language=it
-> {"t":"listen","id":1,"mode":"continuous"}
SENT: Agrimail.
   reply spoken in: en
SENT: To detect, study to sense a salvare.
   reply spoken in: en
SENT: No, l'altra finestra.
   reply spoken in: en
SENT: Scu reverse, il basse, il agile, rore.
   reply spoken in: en
== before, voice.language=auto
-> {"t":"listen","id":1,"mode":"continuous"}
SENT: Agrimail.
   reply spoken in: en
SENT: Q detects, study, sense a salvare.
   reply spoken in: en
SENT: No, l'altra finestra.
   reply spoken in: en
SENT: Scu reverse, il baso, il gilerore.
   reply spoken in: en
```

The setting changes nothing, and the replies follow the misheard language.

## Implementation

*— claude-opus-5-5, 2026-12-18*

### Load-bearing assumption

Every recogniser of a conversation takes its language from the one the take was opened with. True:
`Session.language` is set once, at `start`/`listen`; the two live lanes (final and partial) are opened
by one `LiveTranscription.open(language:)`; the reopening after each `stop` and the batch fallback
read `live.language`. So fixing the opening fixes all four.

### Design

- The TUI sends `listen{id, mode, lang}` with the resolved `voice.language` (`auto|it|en`), taken from
  the adapter's settings, on every (re)listen.
- The helper opens the take with it. `Command.take` (pure, tested) is the one place that says what
  `start` and `listen` ask for. `auto` behaves as before.
- **The helper protocol moves 3 → 4, and `lang` is mandatory on `listen`.** With the same number, a
  new TUI with an old helper would have its `lang` ignored and listen in the wrong language, silently.
  With 4, either mismatch is refused at `ready`, before any `listen`. The TUI's notice now also says
  what to do (update both). This number is local to the helper, unrelated to `PROTOCOL_VERSION`, so
  there is no `protocol.d/` note.
- The `voice.language` docs said the recogniser "detects" with `auto`. It does not; corrected.

### The same class elsewhere

| Where | Verdict |
|---|---|
| Final and partial recognisers, reopening after an utterance, batch fallback | one language per take; correct once `listen` is |
| Language a reply is spoken in | the last utterance's, else the setting (`spokenLang`). It was wrong only as a consequence; correct now |
| `auto`, something spoken before the first utterance | English, even on an Italian Mac. Left: `auto` keeps today's behaviour |
| Language change while listening | cannot happen: the config is read once, at launch. A change needs a restart |
| Phone | not affected: dictation passes a locale at each start (`apps/mobile/src/voice-controller.ts`), and the phone has no conversation mode yet. Reported only: read-aloud picks the voice by a closed Italian/English stopword list (`speech-language.ts`) |

### Files

`packages/tui/src/voice-protocol.ts`, `voice-conversation.ts`;
`native/voice-mac/Sources/TentacleVoice/Protocol.swift`, `TentacleVoice.swift`;
`packages/config/src/key-docs.ts`, `schema.ts` (text only); tests.

### Failure modes

| Failure | Convergence |
|---|---|
| Old helper, new TUI; or the reverse | refused at `ready`, child killed, one notice; never a `listen` |
| `listen` without a language, or with an unknown one | `bad_request` on both decoders; the mode goes off with a notice |
| The language's speech asset is not installed | existing path: `models_missing` at the first utterance → notice "run: tentacle voice setup", mode off |
| The config accepts a language the helper does not know | a gate test compares the two sets |

### Tests

- TUI: the adapter sends the configured language on the first and on a second `listen`, for each
  value; through the App, `voice.language: "it"` reaches the helper; `/voice` with a v3 helper shows
  the notice and never sends `listen`; decoders refuse a missing or unknown language.
- Helper: `testAListenOpensItsTakeInTheLanguageItCarries`, malformed `listen`.
- Both: the Swift `Language` cases equal the config's `voice.language` values.

## Execution

*— claude-opus-5-5, 2026-12-18*

- **Red first.** TUI, on the unchanged source: 7 fail, on the missing `lang`. Helper, with `lang`
  decoded and `take` still returning `.auto`: `TakeRequest(… language: .auto …)` is not equal to
  `(… .it …)`. Then green. The set-equality and the v3-helper App tests were added as guards; the
  first was green from the start, the second was written after the version moved.
- **Replay after the fix**, same phrases, same Mac:

```
== after, voice.language=it
-> {"t":"listen","id":1,"mode":"continuous","lang":"it"}
SENT: Apri mail
   reply spoken in: it
SENT: Chiudi text edit senza salvare
   reply spoken in: it
SENT: No, l'altra finestra
   reply spoken in: it
SENT: Scorri verso il basso e rileggi l'errore.
   reply spoken in: it
== after, voice.language=auto
-> {"t":"listen","id":1,"mode":"continuous","lang":"auto"}
SENT: Agrimail.
   reply spoken in: en
SENT: To detect Senza Salvare.
   reply spoken in: en
SENT: No, l'altra finestra.
   reply spoken in: en
SENT: Scu reverse, il basse, il i gile rore.
   reply spoken in: en
== after, voice.language=en
-> {"t":"listen","id":1,"mode":"continuous","lang":"en"}
SENT: Agrimail.
   reply spoken in: en
SENT: QD type studied Sensa Salvare.
   reply spoken in: en
SENT: Noc l'altra finestra.
   reply spoken in: en
SENT: Scu reverse, il baso, il gilerore.
   reply spoken in: en
== new TUI, old helper
REFUSED: version_mismatch - voice helper speaks protocol 3, this TUI speaks 4 — update both: curl -fsSL tentacle.so/install | sh (from source: bun run voice:build)
== old TUI, new helper
REFUSED: version_mismatch - voice helper speaks protocol 4, this TUI speaks 3
```

- `bun run voice:test`: 89 run, 1 skipped (it needs the microphone, opt-in), 0 failures.
- `bun run check`: green: 28 468 pass, 24 skip, 0 fail. A first run, at machine
  load 42, had 3 fails by timeout in files this change does not touch (`harness-permissions`,
  `serve-autowake`, `app-panels-structure`); they pass alone and in the full rerun.
- **Not done:** the owner's live use with his voice and the real microphone, after `tentacle` and
  `tentacle-voice` are rebuilt together.

**Found, not fixed here (its own task).** In the replay every utterance closed only after 3 008 ms
below the speech level: the 3 s hard stop, never the 500 ms floor. At the floor the TUI asks
`turn{id}`, and the helper answers `turnp` with the speech probability of the last window, which is
silence (0.02), so the fold reads "not finished" each time. Every hands-free turn waits about 3 s.

## Review

Pending.

## Appendix — the replay scripts

`build.sh <tree> <out>`, then `bun replay.ts <tree> <helper> <language> <wav>…` (48 kHz mono WAVs).
The outputs above omit the `stop after … ms` lines.

```bash
#!/bin/bash
# build.sh <tree> <out>: the tree's REAL helper, with only Capture's audio source
# replaced: WAV files fed at real time into the same ring. The microphone code is never called.
set -euo pipefail
tree="$1"; out="$2"; rm -rf "$out/Sources"; mkdir -p "$out/Sources/TentacleVoice"
cp "$tree"/native/voice-mac/Sources/TentacleVoice/*.swift "$out/Sources/TentacleVoice/"
cat > "$out/Package.swift" <<'P'
// swift-tools-version:5.9
import PackageDescription
let package = Package(name: "TentacleVoice", platforms: [.macOS("26.0")],
  targets: [.executableTarget(name: "tentacle-voice", path: "Sources/TentacleVoice")])
P
python3 - "$out/Sources/TentacleVoice/Capture.swift" <<'P'
import re,sys
p=sys.argv[1]; s=open(p).read()
def cut(sig, body):
    """replace one function body"""
    global s
    i=s.index(sig); j=s.index("{\n",i); k=s.index("\n    }\n",j)
    s=s[:j]+"{\n"+body+s[k:]
cut("public static func ensureAuthorized()","        return true")
cut("private func startedEngine(","        throw HelperError.noInput")
cut("private func bringUp(","        lock.lock(); nativeRate = 48000; lock.unlock()\n        WavSource.shared.begin(ring)")
s+='''
/// The fake microphone: WAVs (48 kHz mono) one after another, 4 s of silence after each.
final class WavSource: @unchecked Sendable {
    static let shared = WavSource()
    private var timer: DispatchSourceTimer?
    private var samples: [Float] = []
    private var at = 0
    private var started = Date()
    func begin(_ ring: SampleRing) {
        guard timer == nil else { return }
        samples = [Float](repeating: 0, count: 24000)
        for path in (ProcessInfo.processInfo.environment["REPLAY_WAVS"] ?? "").split(separator: ":") {
            let f = try! AVAudioFile(forReading: URL(fileURLWithPath: String(path)))
            let b = AVAudioPCMBuffer(pcmFormat: f.processingFormat, frameCapacity: AVAudioFrameCount(f.length))!
            try! f.read(into: b)
            precondition(f.processingFormat.sampleRate == 48000)
            samples += UnsafeBufferPointer(start: b.floatChannelData![0], count: Int(b.frameLength))
            samples += [Float](repeating: 0, count: 192000)
        }
        started = Date()
        let t = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "wav"))
        t.schedule(deadline: .now(), repeating: .milliseconds(10))
        t.setEventHandler { [self] in
            let due = Int(Date().timeIntervalSince(started) * 48000)
            var chunk = [Float](repeating: 0, count: max(0, due - at))
            for i in chunk.indices where at + i < samples.count { chunk[i] = samples[at + i] }
            at = due
            chunk.withUnsafeBufferPointer { if let p = $0.baseAddress { ring.write(p, count: chunk.count) } }
        }
        t.resume(); timer = t
    }
}
'''
open(p,"w").write(s)
P
swift build -c release --package-path "$out" 2>&1 | grep -E "error|Compiling|Complete" | tail -5
```

```ts
// bun replay.ts <tree> <helper> <language> <wav>… — the tree's REAL conversation adapter
// drives the real helper protocol loop: toggle -> listen -> utter -> vad/turn -> stop -> final -> send.
const [tree, helper, language, ...wavs] = process.argv.slice(2);
const a = await import(`${tree}/packages/tui/src/voice-conversation.ts`);
const p = await import(`${tree}/packages/tui/src/voice-protocol.ts`);
const child = Bun.spawn([helper, "--earcon", "off"], {
  stdin: "pipe", stdout: "pipe", stderr: "inherit", env: { ...process.env, REPLAY_WAVS: wavs.join(":") },
});
let state = a.adapterStart({ reasoningOff: true, bargeIn: true, tts: "system", idleOffMinutes: 10, language });
let turns = 0, silent = 0, lastMs = 0;
const queue: unknown[] = [];
function feed(input: unknown) {
  const step = a.foldConversation(state, input);
  state = step.state;
  for (const e of step.effects) {
    if (e.kind === "helper") {
      if (e.command.t === "listen") console.log("->", JSON.stringify(e.command));
      if (e.command.t === "speak") {
        console.log(`   reply spoken in: ${e.command.lang}`);
        queue.push({ kind: "helper", message: { t: "spoken", seq: e.command.seq }, atMs: Date.now() });
        continue; // never sent: no sound
      }
      if (e.command.t === "stop") console.log(`   stop after ${silent} ms below the speech level`);
      child.stdin.write(p.encodeHelperLine(e.command)); child.stdin.flush();
    } else if (e.kind === "send") {
      console.log("SENT:", e.text);
      const turnId = `t${++turns}`;
      queue.push({ kind: "turnStarted", turnId, own: true }, { kind: "text", turnId, text: "Ok. " }, { kind: "turnEnded", turnId });
    } else console.log("NOTICE/OTHER:", JSON.stringify(e));
  }
  while (queue.length > 0) feed(queue.shift());
}
const timer = setTimeout(() => { console.log("TIMEOUT"); child.kill(); }, 60000);
let buf = "";
const dec = new TextDecoder();
out: for await (const c of child.stdout) {
  buf += dec.decode(c, { stream: true });
  const lines = buf.split("\n"); buf = lines.pop() ?? "";
  for (const line of lines) {
    const m = p.parseHelperLine(line);
    if (m === null) continue;
    if (!m.ok) { console.log("REFUSED:", m.error.code, "-", m.error.message); break out; }
    if (m.message.t === "vad") { silent = m.message.p >= 0.5 ? 0 : silent + (m.message.ms - lastMs); lastMs = m.message.ms; }
    if (m.message.t === "ready") feed({ kind: "toggle", atMs: Date.now() });
    else feed({ kind: "helper", message: m.message, atMs: Date.now() });
    if (m.message.t === "final" && turns >= wavs.length) break out;
  }
}
clearTimeout(timer); child.stdin.end(); child.kill();
```
