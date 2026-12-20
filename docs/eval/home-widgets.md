# eval/home-widgets — iPhone Home Screen widgets the agent creates on the fly

> **Status:** context (eval — Review verdict left to the owner)
> **Branch:** none — an `eval` is committed directly to `main` (AGENTS §10)
> **Size:** L as a whole → split into S/M slices W0–W7 below (no XL) · **Blast:** load-bearing for W5 (the push path), cross-module for W2/W3, contained for the rest · **Suited:** Opus plans and reviews; W4/W6 need the simulator loop (Sonnet exec); W5 strong model + mandatory fresh-context Review
> **Changelog:** none (eval). A promoted `feat/home-widgets` would add `changelog.d/home-widgets.added.md`.

## Context

*— claude-opus-5-5, 2026-12-21*

**The owner's wish (2026-12-21, 00:00).** tentacle should create iPhone Home
Screen widgets on the fly, as the Claude app now does. What the owner saw in the
Claude app (their screenshots): ONE app widget offered in three sizes
(small/medium/large). Long-pressing it → «Modifica widget» shows «Widget: Scegli»,
a list of the widgets the user asked Claude to create (e.g. «Ciao»). In the chat,
Claude wrote files, rendered each size to check it fits (it fixed «small too tall»
and added the date from medium up), then said «Pubblico il widget» and showed an
inline preview. **No app update per widget:** the agent writes a DESCRIPTION, and
building blocks already in the app draw it.

**The question this eval decides.** Can tentacle do the same within its
invariants (AGENTS §7), and with which design, slices and owner decisions?
Specifically: (1) the iOS side; (2) how values reach the widget, and what is
honest to promise; (3) the agent's publish tool, its self-check of the three
sizes, and the inline preview on phone, TUI and web; (4) protocol and persistence,
and whether a pod may publish; (5) security on the Home/Lock Screen; (6) the
slices, the core journey and its failure modes.

**What exists today (verified 2026-12-21, `main` 6cb1554b5):**

- **A WidgetKit extension target already exists, but is switched off.**
  `apps/mobile/targets/live-activity/expo-target.config.js` declares
  `type: "widget"`, bundle id `.LiveActivity`, `deploymentTarget: "18.0"` and ONLY
  the shared keychain group `…so.tentacle.app.push`. It has no `@main
  WidgetBundle` (`grep -rn '@main\|WidgetBundle' apps/mobile/targets/live-activity`
  → nothing). App Store validation refused the appex («__swift5_entry section is
  missing»), so `apps/mobile/app.json:93-97` narrows `@bacons/apple-targets` to
  `"match": "notification-service"`. This is the open `feat/live-activity-widget`
  (`TODO.md:33`).
- **The app's floor is iOS 18.0** (`apps/mobile/app.json:51-52`; both target
  configs). AppIntent-configured widgets need iOS 17, so they are always
  available. WidgetKit push needs **iOS 26**: the SDK says
  `@available(iOS 26.0, …) public protocol WidgetPushHandler`, and the handler gets
  only a `token` (`WidgetPushInfo { public let token: Data }`). Source:
  `iPhoneOS27.2.sdk/…/WidgetKit.swiftmodule/arm64e-apple-ios.swiftinterface:832-842`.
  `AppIntentConfiguration` is `@available(iOS 17.0, …)` (same file, :64).
- **No App Group today.** The app and its extensions share data only through the
  shared **keychain** group (`app.json` `keychain-access-groups`). The extensions
  are deliberately NOT entitled to the app's own group, which holds the Noise
  device key (`targets/notification-service/expo-target.config.js` comment,
  `targets/live-activity/PushCore/PushDirectory.swift:11-14`).
- **Push.** APNs goes daemon → relay → Apple as an opaque, end-to-end sealed
  envelope. The relay template is an `alert` with `"mutable-content": 1`
  (`apps/relay/src/apns.ts:28-30, :110-111`), and the NSE decrypts it
  (`targets/notification-service/NotificationService.swift`). Background
  (silent) pushes are OFF (`app.json:90`,
  `enableBackgroundRemoteNotifications: false`). Pushes fire only for a
  permission request unanswered past `push.graceSeconds` and for a turn's
  end/failure (`docs/feat/mobile-push.md` Context, decision 8;
  `packages/daemon/src/push-notifier.ts:130`). The relay keeps no payload, by
  design (`apps/relay/src/mailbox-core.ts:1-15`).
- **Session apps are the closest existing "publish" seam.** The tools are
  `app_publish` / `app_unpublish` (`packages/tools/src/app-publish.ts:1-7`): they
  raise their OWN ask kind on the session's one broker, and the daemon does the
  checks. They are registered only with the host's link (`serve`, worker) or the
  laptop proxy for pods (`packages/cli/src/wiring.ts:1725-1740`). Records are
  `AppRecordSchema` (`packages/protocol/src/session.ts:1701-1718`). They are kept
  in the `serve` sidecar and in the session log's non-critical `apps` entry
  (`packages/protocol/src/session-log.ts:224-234, :626-627`). A pod reaches them
  only through the laptop (`docs/feat/app-publish-in-pod.md`).
- **Artifacts carry a FREE `kind` string.** An unknown kind narrows to `"other"`
  on an older client (`packages/protocol/src/artifact.ts:22-25, :95-96,
  :117-123`). So a new `widget` artifact kind is forward-compatible without a
  version bump.
- **The app's Swift logic is unit-tested on macOS.**
  `apps/mobile/native-tests/PushCoreTests/Package.swift` compiles the extension's
  UIKit-free sources through symlinks, against shared JSON vectors (one spec, two
  implementations). That is the pattern for the widget's decoder.

**Repro / spikes** (2026-12-21, run in `.tentacle/tmp/home-widgets/`, gitignored;
pasted in full below):

1. `Spike.swift` is a full WidgetKit widget: `AppIntentConfiguration` with an
   `AppEntity` parameter whose `EntityQuery.suggestedEntities()` is the dynamic
   «Scegli» list, the 3 system families, the block renderer, `widgetURL` deep
   link, a non-black `containerBackground`, and a `@main WidgetBundle`.
   **Typechecks against the iOS 18 floor without signing:**
   ```
   $ xcrun --sdk iphoneos swiftc -typecheck -parse-as-library -target arm64-apple-ios18.0 Spike.swift && echo TYPECHECK_OK
   TYPECHECK_OK            (4.1 s)
   ```
2. `Decode.swift` exercises the description decoder on macOS, and **found a
   trap.** An unknown block and an unknown field are tolerated, but one
   malformed KNOWN block fails the WHOLE widget under plain `Codable`:
   ```
   $ swiftc -o decode Decode.swift && ./decode
   unknown block + unknown field -> ["ok", "unknown(sparkline)"]
   unknown version -> ["nil → whole-widget fallback"]
   malformed known block -> ["nil → whole-widget fallback"]
   ```
   → The design decodes each block on its own (a lossy array). A bad block
   becomes a visible «can't show this block» row, never a blank widget.
3. `NSE.swift`: `WidgetCenter.shared.reloadTimelines(ofKind:)` inside a
   `UNNotificationServiceExtension` **typechecks as extension-safe code**
   (`-application-extension`):
   ```
   $ xcrun --sdk iphoneos swiftc -typecheck -application-extension -target arm64-apple-ios18.0 NSE.swift && echo NSE_TYPECHECK_OK
   NSE_TYPECHECK_OK
   ```
   **Unverified:** that iOS honours a reload requested from an NSE at runtime,
   and how that reload is budgeted. Verify on the owner's device in W5 (one
   push, watch the widget change).
4. `fit.ts` is a pure fit model, the agent's own 3-size check. It reproduces
   «small too tall» and the fix:
   ```
   $ bun fit.ts
   draft 1 -> small: TOO TALL by 16 pt | medium: TOO TALL by 16 pt | large: fits (154/350 pt)
   draft 2 -> small: fits (112/138 pt)
   ```
   Spike finding: «medium too tall» is WRONG for the real layout, because medium
   is two columns. So the fit model must use the same per-family LAYOUT as the
   SwiftUI view (W1), not one stack. That is exactly the drift the fidelity gate
   (W6) must catch.

Apple's public doc pages render client-side and could not be read by fetch. The
SDK interface above is the source instead. Two things are NOT verified here
(Apple states them in its docs, not in the SDK): the per-day refresh budget for
a widget, and the rule that a reload from the foreground app does not count
against it. Verify both in Xcode's documentation viewer before W3/W5 promise a
cadence.

<details><summary><code>Spike.swift</code> (typechecked)</summary>

```swift
import WidgetKit
import SwiftUI
import AppIntents

// ---- description format v1 (decoded leniently: an unknown block is kept as .unknown) ----
struct WidgetDoc: Decodable { let v: Int; let id: String; let title: String
  let small: [Block]; let medium: [Block]?; let large: [Block]? }
enum Block: Decodable {
  case text(String, role: String?), number(String, label: String?), list([String], max: Int?)
  case gauge(Double, label: String?), symbol(String), date(String), status(String, label: String)
  case unknown(String)
  enum K: String, CodingKey { case t, text, role, value, label, items, max, name, style, state }
  init(from d: Decoder) throws {
    let c = try d.container(keyedBy: K.self); let t = try c.decode(String.self, forKey: .t)
    switch t {
    case "text": self = .text(try c.decode(String.self, forKey: .text), role: try? c.decode(String.self, forKey: .role))
    case "number": self = .number(try c.decode(String.self, forKey: .value), label: try? c.decode(String.self, forKey: .label))
    case "list": self = .list(try c.decode([String].self, forKey: .items), max: try? c.decode(Int.self, forKey: .max))
    case "gauge": self = .gauge(try c.decode(Double.self, forKey: .value), label: try? c.decode(String.self, forKey: .label))
    case "symbol": self = .symbol(try c.decode(String.self, forKey: .name))
    case "date": self = .date(try c.decode(String.self, forKey: .style))
    case "status": self = .status(try c.decode(String.self, forKey: .state), label: try c.decode(String.self, forKey: .label))
    default: self = .unknown(t)
    }
  }
}
func decodeDoc(_ data: Data) -> WidgetDoc? {
  guard let doc = try? JSONDecoder().decode(WidgetDoc.self, from: data), doc.v == 1 else { return nil }
  return doc
}

// ---- dynamic «Scegli» list ----
struct CreatedWidget: AppEntity {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Widget"
  static let defaultQuery = CreatedWidgetQuery()
  let id: String; let title: String
  var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(title)") }
}
struct CreatedWidgetQuery: EntityQuery {
  func entities(for ids: [String]) async throws -> [CreatedWidget] { try await suggestedEntities().filter { ids.contains($0.id) } }
  func suggestedEntities() async throws -> [CreatedWidget] { [CreatedWidget(id: "w1", title: "Ciao")] } // real: read the shared store
}
struct PickWidget: WidgetConfigurationIntent {
  static let title: LocalizedStringResource = "Widget"
  @Parameter(title: "Widget") var widget: CreatedWidget?
}
struct Entry: TimelineEntry { let date: Date; let doc: WidgetDoc? }
struct Provider: AppIntentTimelineProvider {
  func placeholder(in context: Context) -> Entry { Entry(date: .now, doc: nil) }
  func snapshot(for c: PickWidget, in context: Context) async -> Entry { Entry(date: .now, doc: nil) }
  func timeline(for c: PickWidget, in context: Context) async -> Timeline<Entry> { Timeline(entries: [Entry(date: .now, doc: nil)], policy: .never) }
}
struct BlockView: View { let b: Block
  var body: some View {
    switch b {
    case .text(let s, _): Text(s).lineLimit(2)
    case .number(let v, let l): VStack(alignment: .leading) { Text(v).font(.system(size: 40, weight: .light)); if let l { Text(l).font(.caption) } }
    case .list(let xs, let m): VStack(alignment: .leading) { ForEach(Array(xs.prefix(m ?? 3).enumerated()), id: \.offset) { Text("· \($0.element)").lineLimit(1) } }
    case .gauge(let v, let l): Gauge(value: v) { Text(l ?? "") }
    case .symbol(let n): Image(systemName: n).fontWeight(.light)
    case .date: Text(Date.now, style: .date)
    case .status(let s, let l): Label(l, systemImage: s == "ok" ? "checkmark.circle" : "exclamationmark.circle")
    case .unknown(let t): Label("Update tentacle to show “\(t)”", systemImage: "questionmark.square.dashed").font(.caption2)
    }
  }
}
struct HomeView: View { @Environment(\.widgetFamily) var family; let e: Entry
  var blocks: [Block] { guard let d = e.doc else { return [] }
    switch family { case .systemLarge: return d.large ?? d.medium ?? d.small
                    case .systemMedium: return d.medium ?? d.small; default: return d.small } }
  var body: some View {
    VStack(alignment: .leading, spacing: 4) { ForEach(Array(blocks.enumerated()), id: \.offset) { BlockView(b: $0.element) } }
      .containerBackground(for: .widget) { Color(white: 0.11) }
      .widgetURL(URL(string: "tentacle://widget/\(e.doc?.id ?? "none")"))
  }
}
struct HomeWidget: Widget {
  var body: some WidgetConfiguration {
    AppIntentConfiguration(kind: "so.tentacle.home", intent: PickWidget.self, provider: Provider()) { HomeView(e: $0) }
      .configurationDisplayName("tentacle").supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
  }
}
@main struct Bundle_: WidgetBundle { var body: some Widget { HomeWidget() } }

// unknown-block probe (runs only in the macOS check below)
func probe() -> String {
  let json = #"{"v":1,"id":"w1","title":"Ciao","small":[{"t":"text","text":"Ciao"},{"t":"sparkline","pts":[1,2]}]}"#
  guard let d = decodeDoc(Data(json.utf8)) else { return "nil" }
  return d.small.map { if case .unknown(let t) = $0 { return "unknown(\(t))" }; return "ok" }.joined(separator: ",")
}
```
</details>

<details><summary><code>Decode.swift</code> additions, <code>NSE.swift</code>, <code>fit.ts</code></summary>

Decode.swift = the `// ---- description format` section of Spike.swift (with `import Foundation`) plus:

```swift
let ok = #"{"v":1,"id":"w1","title":"Ciao","small":[{"t":"text","text":"Ciao"},{"t":"sparkline","pts":[1,2]}],"extra":true}"#
let v2 = #"{"v":2,"id":"w1","title":"Ciao","small":[]}"#
let bad = #"{"v":1,"id":"w1","title":"Ciao","small":[{"t":"number"}]}"#
for (n, j) in [("unknown block + unknown field", ok), ("unknown version", v2), ("malformed known block", bad)] {
  let d = decodeDoc(Data(j.utf8))
  print(n, "->", d.map { $0.small.map { b -> String in if case .unknown(let t) = b { return "unknown(\(t))" }; return "ok" } } ?? ["nil → whole-widget fallback"])
}
```

`NSE.swift`:

```swift
import UserNotifications
import WidgetKit
final class NS: UNNotificationServiceExtension {
  override func didReceive(_ r: UNNotificationRequest, withContentHandler h: @escaping (UNNotificationContent) -> Void) {
    WidgetCenter.shared.reloadTimelines(ofKind: "so.tentacle.home")
    h(r.content)
  }
}
```

`fit.ts`:

```ts
// Spike: a pure fit model — the agent's own check of the 3 sizes (points, iPhone 402-pt class).
type Block = { t: string; text?: string; items?: string[]; max?: number };
const FAMILY = { small: { w: 170, h: 170 }, medium: { w: 364, h: 170 }, large: { w: 364, h: 382 } } as const;
const PAD = 16, GAP = 4, CHAR_W = 7.2; // footnote-ish average glyph width (to calibrate against SwiftUI snapshots)
const lineH: Record<string, number> = { text: 18, number: 46, list: 20, gauge: 22, symbol: 20, date: 16, status: 18 };
function height(b: Block, innerW: number): number {
  const perLine = Math.max(1, Math.floor(innerW / CHAR_W));
  if (b.t === "text") return Math.min(2, Math.ceil((b.text ?? "").length / perLine)) * lineH.text;
  if (b.t === "list") return Math.min(b.max ?? 3, b.items?.length ?? 0) * lineH.list;
  return lineH[b.t] ?? 28; // unknown block: the fallback label's height
}
export function fit(fam: keyof typeof FAMILY, blocks: Block[]) {
  const { w, h } = FAMILY[fam]; const innerH = h - 2 * PAD;
  const used = blocks.reduce((s, b, i) => s + height(b, w - 2 * PAD) + (i ? GAP : 0), 0);
  return used <= innerH ? `${fam}: fits (${used}/${innerH} pt)` : `${fam}: TOO TALL by ${used - innerH} pt`;
}
const v1: Block[] = [{ t: "text", text: "Coda" }, { t: "date" }, { t: "number" }, { t: "text", text: "da approvare" }, { t: "list", items: ["a", "b"] }];
const v2: Block[] = [{ t: "text", text: "Coda" }, { t: "number" }, { t: "text", text: "da approvare" }, { t: "text", text: "1 in corso" }];
console.log("draft 1 ->", fit("small", v1), "|", fit("medium", v1), "|", fit("large", v1));
console.log("draft 2 ->", fit("small", v2));
```
</details>

## Implementation

*— claude-opus-5-5, 2026-12-21*

A **proposed** design for the owner's verdict. An eval carries no code. This
section becomes `feat/home-widgets`' plan on promotion, and is re-verified then.

### Load-bearing assumption

**One WidgetKit kind with an AppIntent parameter whose `EntityQuery` reads a
store the APP fills at runtime gives a dynamic «Scegli» list, and new widgets
need no app update.** Proven at compile time by spike 1 against the iOS 18 SDK.
The runtime half (the edit sheet re-queries `suggestedEntities()` after the app
writes the store) is Apple's documented AppIntents behaviour. Prove it first in
W4 on a simulator: write two records, open «Modifica widget», see both.

### Preconditions

- The extension target exists and its config (shared group only) is right; it
  only lacks a `@main WidgetBundle` (Context, bullet 1). **W4 supplies the bundle
  this target is missing**, so home-widgets and `feat/live-activity-widget`
  (`TODO.md:33`) share ONE target and one `WidgetBundle { HomeWidget();
  LiveActivity() }`. Whichever lands first widens `app.json`'s `match` and
  `apps/mobile/test/app-config.test.ts`.
- Floor iOS 18 ≥ 17 for `AppIntentConfiguration` (SDK :64).
- The single broker, the persistence ownership and the pod-not-trusted rules
  (AGENTS §7) are unchanged. Widgets add no new principal: the phone is already
  a paired device of a `serve` daemon.
- A free artifact `kind` (`artifact.ts:95-96`) and display-class updates
  (`UPDATE_CLASS`, `packages/protocol/src/updates.ts:663`) let new kinds ship
  without a version bump.

### Design

**D1 — iOS side.** Add to the existing widget target (`targets/live-activity`;
renaming the folder is optional):

- `HomeWidget`: `AppIntentConfiguration(kind: "so.tentacle.home", intent:
  PickWidget.self, …)` with `.supportedFamilies([.systemSmall, .systemMedium,
  .systemLarge])`. **Home Screen only in v1, no `accessory*` (Lock Screen)
  families** (owner decision 2).
- `PickWidget: WidgetConfigurationIntent` has one `@Parameter var widget:
  CreatedWidget?`. `CreatedWidgetQuery.suggestedEntities()` lists the store's
  records (title, plus the computer's name when the phone is paired with more
  than one computer). If no widget is picked, a quiet placeholder reads «Scegli un
  widget: tieni premuto → Modifica widget».
- **Shared storage: a NEW App Group** `group.so.tentacle.app.widgets` on the app
  and on the widget extension ONLY (not the NSE: see D2), holding
  `widgets-v1.json`. Every item in it is safe to show: no key material. That
  keeps the existing rule intact: the device key stays in the app's own keychain
  group, which no extension holds. The alternative is one more shared keychain
  item (no Apple-console step, but keychain items are a poor fit for an
  ever-growing JSON list). Owner decision 6.
- **Description format v1** (`WidgetDocV1`, one shared truth in
  `@tentacle/protocol`, plus a JSON vectors file read by both the TS tests and
  `swift test`):
  `{v:1, id, title, small:[Block], medium?:[Block], large?:[Block]}`. A missing
  medium/large falls back to the next smaller size, so a v1 author may write only
  `small`.
  - **Blocks (closed v1 set, field `t`):**
    - `text{text, role?: title|body|caption}`
    - `number{value | bind, label?}`
    - `list{items[] | bind, max?}`
    - `gauge{value 0…1 | bind, label}`: the fraction is ALSO written as words
      («62%»), never a bar alone
    - `symbol{name}`: an allowlisted thin SF Symbol, rendered `.light`
    - `date{style: day|time|relative}`
    - `status{state: ok|wait|run|fail, label}`: glyph + word, never a colour
      dot alone (the owner is colour-blind)
    - `link{session?}`: what a tap opens
  - **Decoding is per block (lossy), per spike 2.**
    - An unknown `t` → a small «Aggiorna tentacle per vedere questo blocco»
      row.
    - A malformed known block → the same row, saying «blocco non valido».
    - An unknown field → dropped.
    - An unknown `v` → the whole-widget fallback «Questo widget richiede una
      versione più recente di tentacle». Never a crash, never a blank.
  - **Caps:** ≤ 12 blocks per size, text ≤ 200 chars, ≤ 8 list items,
    ≤ 16 KiB per document, ≤ 50 widgets per computer. Validated twice: by the
    daemon (the tool's refusal, in words) and by the phone (the extension trusts
    nothing it did not re-validate).
- **Taps.** `widgetURL` / `Link` → `tentacle://widget/<computer>/<id>[?session=…]`.
  The app opens on that session, or on the widget's own chat. **No App Intent
  buttons, no action from the widget in v1** (owner decision 3).
- **Look:** mockup A (below). The background is the app's card token (light
  white, dark petrol), never pure black. Large numbers are light weight, symbols
  are thin, every state has a glyph + a word. `.privacySensitive()` on
  user-content blocks, so a locked device or StandBy redacts them.

**D2 — Data: what is honest to promise.** A widget is either **static** (only
literal values) or **bound**: a block's `bind` names a value the daemon computes.

- **v1 bindings, a closed allowlist** (each computed by the daemon from state it
  already holds):
  - `asks.pending` (count)
  - `asks.last` (the last question's one-line title)
  - `turns.running` (count)
  - `sessions.recent` (list of titles + state word)
  - `context.main` (fraction)
- **Agent-defined values** (a number the agent computes, e.g. a build count) go
  through `widget_set{id, values}` from any later turn or a scheduled job. They
  are NOT pushed in v1: they reach the phone when the app next connects.

How values reach the widget, and with what freshness:

| Path | When | What it carries | Promise |
|---|---|---|---|
| App connected (foreground, or the few seconds iOS gives after backgrounding) | `widgets/list` on connect + `widgets_changed` while connected | all records + values | Fresh. The app writes the App Group file, then `WidgetCenter.reloadTimelines(ofKind:)` |
| Existing alert push (an ask unanswered past the grace, a turn end) | NSE, already running for that push | a small sealed `w` section of the SAME envelope: the bound values only (`asks.*`, `turns.running`) | «The queue widget updates when tentacle would notify you anyway». The NSE can't write the App Group (D1), so it writes ONE shared-keychain item `tentacle.widget.values`, which the widget reads; then `reloadTimelines`. Runtime honouring is unverified (spike 3) |
| WidgetKit push (iOS 26+) | any time, budgeted by iOS | **no data**: `WidgetPushInfo` has only a token (SDK :834-836), so a push can only trigger a reload | **v2, not promised now.** It needs a place to fetch from, and the relay stores nothing by design (`mailbox-core.ts:1-15`). A separate eval |
| Timeline `.after(date)` | iOS refresh budget | nothing new: re-reads the store | used only for `date` blocks / relative times |

**Honest promise (copy for Settings/help):** «I widget mostrano quello che
tentacle sapeva l'ultima volta che l'app si è collegata; la coda si aggiorna
anche quando arriva una notifica di tentacle. Non sono in tempo reale.» Every
bound widget shows its age when it is older than 15 min («di 2 h fa»): stale
data is visible, never passed off as live. Real-time live state is the Live
Activity's job (`docs/feat/mobile-live-activity.md`), not a widget's.

**D3 — The agent side.** Three tools, registered like `app_publish`, with the
host's link only (`wiring.ts:1725-1740` pattern), in v1 on a `serve` daemon only
(D4):

- `widget_check{doc}` → for each family: «fits» or «too tall by N pt in block
  #k». It also returns the preview artifact (below). It is pure and has no ask;
  the agent runs it as many times as it likes. The renderer is **a pure TS fit
  model** (`@tentacle/protocol` or `core`). It uses the same per-family layout as
  the SwiftUI view (small: one stack; medium: two columns; large: one stack with
  a header row), and per-block heights from a metrics table. It is
  deterministic, has no browser, and runs anywhere.
- `widget_publish{doc}` → validates (caps, binds in the allowlist). It refuses if
  `widget_check` would fail any family, so the agent cannot skip the check.
  Then it stores the record (D4) and emits `widgets_changed`. **No permission
  ask by default** (owner decision 5): the widget goes only to the owner's own
  phone, and a tap can only open the app. The record names its session, and the
  chat shows «Pubblicato» with Remove.
- `widget_remove{id}` / `widget_set{id, values}`.

**Preview, one per client** (the `present` artifact path,
`packages/tools/src/present.ts:126-135`, with artifact kind `widget` and the doc
as the body):

- **phone:** the REAL SwiftUI block views, hosted in a small Expo module view.
  The same source files are compiled into the app and into the extension, so the
  preview is faithful by construction. Chat mockup 1: the three sizes in a row,
  each with «entra» or «troppo alto», then «Pubblicato · in Modifica widget →
  Scegli» with «Come aggiungerlo». That is a 3-step explanation, because iOS lets
  no app add a widget to the Home Screen.
- **web:** an HTML/CSS twin of the blocks.
- **TUI:** a text twin (three framed boxes, glyph + word per block).
- Older clients see kind `"other"` (`artifact.ts:117-123`), and the tool's text
  result still says what was published.

**Keeping the fit model faithful (W6).** A simulator snapshot gate in
`bun run e2e:mobile`, not in `bun run check` (it needs Xcode, as L10/L11 did). It
renders each fixture in `widget-fit-v1.json` through the SwiftUI views with
`ImageRenderer` at each family's size, measures the content height, and asserts
the fit model's verdict (fits / too tall) for every fixture, with the boundary
cases ±4 pt. A metrics change in Swift without the TS table → red. The HTML twin
is display-only and is NOT the check, so its drift is cosmetic.

**D4 — Protocol and persistence (AGENTS §7).**

- **Where widget records live:** on the `serve` daemon, as daemon-owned state:
  `<configDir>/daemon/<projectKey>/widgets.json` (whole-file atomic write,
  `{schemaVersion:1, widgets:[WidgetRecord]}`; an unknown version → refused and
  untouched, never written, like the sidecars). They are per computer and
  project, NOT in a session log. A widget outlives the chat that made it; the
  record keeps `sessionUid` only for the deep link.
  - Not on the laptop: a laptop worker session has no path to the phone.
  - Not in a pod: pod daemons store nothing durable.
  - On the phone: a cache (the App Group file), re-synced from `widgets/list` at
    every connect. The daemon's copy wins.
  - Each record = `{id, title, doc, values, sessionUid, publishedAt,
    updatedAt}`.
- **Who may publish (owner decision 4):**
  - **v1: a `serve` session only.** That is where the phone's own chats run,
    and the core journey.
  - **A worker/`connect`** session: the tool is not offered (no phone link).
  - **A pod session: NOT in v1.** A widget sits on the owner's Home Screen. If
    a pod could publish, an untrusted workload could plant text there that
    looks like it comes from tentacle («Approva qui: …»). If later wanted: the
    `app-publish-in-pod` shape (the pod requests → the laptop re-validates →
    an ask on the single broker, every time, never a lasting approval). It
    would only reach a phone through a `serve` daemon anyway.
- **Wire, all additive and none breaking → no `protocol.d/` note:**
  - New methods `widgets/list`, `widgets/remove` (an older daemon →
    `MethodNotFound` → the phone shows «aggiorna tentacle sul computer»).
  - A new `session/update` variant `widgets_changed`, `UPDATE_CLASS` =
    **display** (a client re-reads `widgets/list`; an older client shows
    `unsupported` once), plus its mapping in `client/mapping.ts`.
  - Artifact kind `widget` (a free string).
  - Strip schemas everywhere, so unknown fields are dropped.
- **Push envelope:** the optional `w` section lives INSIDE the sealed push body,
  a push format (vectors `push-v2.json`), not the RPC wire. W5 must verify that
  PushCore's parser ignores an unknown member. If it does not, that is a
  push-format version step (`push-v3`), decided in W5's own plan, still not
  `PROTOCOL_VERSION`.

**D5 — Security (owner decision 2 + 3).** A Home Screen widget is visible
without Face ID, to anyone holding the phone, and in StandBy.

**Proposed:**

- (a) Home Screen families only, no Lock Screen in v1.
- (b) `.privacySensitive()` on every `text`/`list`/`asks.last` block, so iOS
  redacts them when the device is locked or in StandBy. Numbers and states stay
  visible.
- (c) Never a secret: the daemon runs the same `findSecrets` scan as
  `app_publish` (`app-publish.ts`) on the doc and refuses a hit. Bound values are
  titles and counts, never tool arguments, command lines or file contents.
  `asks.last` is the ask's TITLE as the broker shows it, cut to one line.
- (d) A tap only OPENS the app. Approving stays inside the app, behind Face ID
  (task 17's coordinator), never from a widget. No interactive App Intents in v1.
- (e) Removing a computer's pairing deletes its widgets from the App Group store
  at once, and they fall back to the placeholder.

### Files (on promotion; dependency order)

protocol (`widget.ts` schemas + `widget-fit-v1.json`, `widget-doc-v1.json`
vectors, `updates.ts` variant) → core/tools (`widget-fit.ts`, `widget-tools.ts`)
→ daemon (`widget-store.ts`, `widgets/*` handlers, bindings, push `w` section)
→ client (`mapping.ts`) → cli (`wiring.ts` registration for `serve` only) → tui
(text twin) → web (HTML twin) → mobile JS (`widgets-sync.ts` pure + Expo module
`modules/tentacle-widgets`) → native (`targets/live-activity/Home/*.swift`, NSE
values write, `native-tests` package target `WidgetCore`, `app.json` App Group +
`match`, `app-config.test.ts`).

### Slices (no XL)

| # | Slice | Size | Blast |
|---|---|---|---|
| W0 | **Owner, Apple console:** App Group `group.so.tentacle.app.widgets` on the app + widget extension IDs; regenerate profiles | — | account |
| W1 | Protocol: `WidgetDocV1` + caps + per-block lossy parse (TS) + vectors; the pure fit model with per-family layout | M | contained |
| W2 | Daemon: `widgets.json` store, `widget_check/publish/remove/set` tools (`serve` only), the `widgets/list` / `widgets/remove` RPCs, the `widgets_changed` display update + mapping, the v1 bindings | M | cross-module |
| W3 | Phone JS: `widgets-sync` (pure) + Expo module (write the App Group file, reload), deep links, chat preview (mockup 1) | M | cross-module |
| W4 | Swift: `HomeWidget`, `PickWidget`/`EntityQuery`, block views, lossy decoder over the shared vectors in `swift test`; the `@main WidgetBundle` (unblocks the target, shared with `feat/live-activity-widget`) | M | contained |
| W5 | Push piggyback: the sealed `w` section → NSE → keychain item → reload; verify on the owner's device | M | **load-bearing** (push path, §7) |
| W6 | Fidelity gate: `ImageRenderer` snapshots vs the fit model in `e2e:mobile` | S | contained |
| W7 | TUI text twin + web HTML twin of the preview | S | contained |

Order: W0 ∥ W1 → W2 → W4 → W3 → W6 → W7 → W5 (W5 last: the product works
without it, only less fresh).

### Failure modes (each converges)

- **Malformed/unknown block, unknown version** → a per-block row or a
  whole-widget fallback, in words (spike 2). Never blank, never a crash.
- **Daemon unreachable / phone offline** → the widget keeps its last store
  contents with its age («di 3 h fa»), never «0 da approvare» passed off as
  fresh.
- **A widget removed while placed on the Home Screen** → `entities(for:)` finds
  no record → the placeholder «Questo widget è stato rimosso» plus a tap to
  open. It converges at the next sync.
- **Two computers** → ids are namespaced `<computer>/<id>`, and «Scegli» shows
  the computer name. Unpairing deletes that computer's records.
- **The agent skips the check / the check lies** → `widget_publish` re-runs the
  check and refuses. W6 keeps the check honest against SwiftUI.
- **Caps exceeded / a secret found** → a refusal in words to the agent; nothing
  is stored.
- **Version skew:**
  - an old daemon → `MethodNotFound` → a phone message;
  - an old phone → the display update shows `unsupported` once, and the artifact
    shows as `other`;
  - an old app with a newer doc `v` → the fallback.
- **Race: publish during a phone sync** → the store is whole-file atomic, and
  `updatedAt` makes `widgets/list` idempotent; the last write wins on the
  daemon, the phone converges at the next `widgets_changed`.
- **iOS budget exhausted** → the reload is deferred by iOS. The age label stays
  honest.
- **A push-path reload ignored** (spike 3 unverified) → the widget refreshes at
  the next app connect, so nothing is lost; W5 measures it.

### Tests

- **W1:**
  - the vectors in TS and in Swift (the same file);
  - the lossy parse: an unknown block, a malformed block, an unknown `v`;
  - the caps at the boundary;
  - the fit model on the spike's «small too tall» case and the medium
    two-column case. Red first: the spike's one-stack model gets medium wrong.
- **W2:**
  - publish refuses without a passing check;
  - a pod / worker session is not offered the tools (the
    `apps-hosts.test.ts` pattern);
  - a store with an unknown `schemaVersion` is refused untouched;
  - `findSecrets` refuses a hit;
  - the bindings compute from a `SessionHost` with a pending ask.
- **W4:** `swift test` for `WidgetCore` (decode + `suggestedEntities` from a fake
  store).
- **Core journey test (gate, RED before the feature).** *The owner, on the phone,
  asks for a queue widget → the agent checks the three sizes and publishes → the
  phone's widget list contains it with three fitting families → an ask is raised
  in another session → the widget's `asks.pending` value becomes 1 on the
  phone.*
  - The test uses the real daemon (`startDaemon` with a persister), a fake model
    scripted to call `widget_check` ×3 then `widget_publish`, and the phone as a
    fake client at its real `initialize` capabilities over its real channel.
  - It asserts `widgets/list` + `widgets_changed`, then the value update.
  - It crosses: the single broker (the other session's ask), display-class
    forward compatibility (a second fake client that does not declare the update
    still finishes its turn), and persistence ownership (a daemon restart → the
    widget is still listed).
- **The Home Screen half** (pick under «Scegli», it shows, it updates) is native:
  W4's simulator check, plus the owner's **live use** on their iPhone, recorded in
  Execution (AGENTS §10).

### Mockups

`.tentacle/mockups/home-widgets/index.inline.html` (source `index.html`; review
with `?nuovo=1`). Every frame is in light and dark (petrol).

- **(a) A — «Tipografia quieta»** *(recommended)*: a big light number +
  «da approvare» in small; the list and the date from medium; the full last
  question + a context gauge in large.
- **(a) B — «Binario»**: groups on the step rail's hairline; denser, less
  legible at a glance.
- **(b) 1 — three sizes in a row + «Pubblicato»** *(recommended)*.
- **(b) 2 — one size at a time with a selector.**

Meaning is never carried by colour alone: ring = waiting for you, check = done,
filled dot = running, always with the word.

## Execution

*(empty — an eval; filled on promotion to `feat/home-widgets`)*

## Review

*— claude-opus-5-5, 2026-12-21* (proposer's notes; **the verdict is the owner's**)

**Recommendation:** build it, as static + bound widgets refreshed on app connect
and piggybacked on the existing pushes. Mockups A + chat 1. Home Screen only, taps
open the app. Not real time: the Live Activity stays the real-time surface.

**Owner decisions** (each with my recommendation):

1. **Freshness promise.** I recommend: «aggiornato quando l'app si collega, e la
   coda anche a ogni notifica». WidgetKit push (iOS 26) is a later eval, because
   it carries no data and the relay stores nothing.
2. **Where it shows.** I recommend: the Home Screen only; `privacySensitive`
   text, redacted when locked or in StandBy; no Lock Screen families in v1.
3. **Taps.** I recommend: open the app only; no approve/deny from a widget.
4. **Pod sessions.** I recommend: they may NOT publish in v1 (`serve` only);
   later, only via the laptop proxy with an ask every time.
5. **Ask on publish.** I recommend: no ask for `serve` sessions; secret scan +
   caps + Remove in the chat. The alternative is an `app_publish`-style ask
   every time.
6. **Storage.** I recommend: a new App Group (one Apple-console step, W0), kept
   off the NSE. The alternative is a shared keychain item.
7. **Look.** I recommend: mockup A for the widget, chat variant 1.

**What is not proven here:**

- the runtime reload from the NSE (spike 3);
- Apple's refresh-budget numbers (docs unreadable by fetch: check in Xcode);
- the edit sheet re-querying the dynamic list (W4's first simulator check).
