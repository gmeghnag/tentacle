# eval/desktop-finder-failures — why desktop control failed Finder 12/12

> **Status:** review · owner questions open
> **Branch:** none (an `eval`, committed directly to `main`, AGENTS §10)
> **Size:** S · **Blast:** nil · **Suited:** Opus
> **Changelog:** none

## Context

*— claude-opus-5-5, 2026-12-17*

**The question.** In the early-done bench (`docs/eval/desktop-early-done.md`, «Separate finding: Finder
0/12») desktop control failed every Finder task: newfolder, move3, rename, duplicate, moveone and nested,
2 runs each, with Haiku as the agent. TextEdit passed 32/32 in the same run. Every Finder run ended by
handing the task back to the person: «press ⌘D», «re-enable the shell to run mv», «move the overlapping
window», a `mkdir` offer, «keystrokes may have gone elsewhere» (the bench says `outside=false`). Is the
cause the desktop tools/helper, the tool descriptions, or the model? Is it a fix, and which one?

**Answer in one line.** It is the helper, not the model: three helper defects make 4 of the 6 Finder
tasks impossible for any model, and they remove the mouse route from the other 2. All three are proven by
one-step scripted calls on the second test Mac. A fourth, smaller issue is in the tool description.

### Evidence 1: the traces, classified before reading code

Source: `.tentacle/tmp/desktop-early-done/out/agent1.jsonl` (12 Finder `run` records, 99 Finder
`snap` records). Each snapshot carries the **disk state** of the sandbox folder (`state.files`) and the
window's tree, so the effect of each step is ground truth, not the model's reading. Across all 99
snapshots, **the only step that ever changed the disk was ⌘⇧N** (it created `untitled folder/`). No
rename, duplicate or move ever landed.

Two signals in the tree decide each step:

- **Focus.** `99 · AXList "icon view"` is focused at rest. After ⌘⇧N or Enter on a selected item no
  tree node is focused: the inline rename field has focus, and it is not in the window's tree.
- **Selection.** The status line `"3 items …"` vs `"1 of 3 selected …"`.

| Run | Failing step (first step whose effect is missing) | Class | What the agent did next |
|---|---|---|---|
| newfolder #1 | ⌘⇧N ok (folder created, rename field open) → `type "Archive"` reply says *brought it to the front first*; focus goes back to the AXList; the text is lost | **A** | AXPress + Enter + type: same loss; asked the person |
| newfolder #2 | same: `type` raised the window and the field closed | **A** | `{"do":"wait"}` schema error (**W**), retry, lost again; offered `mkdir` |
| move3 #1 | ⌘⇧N ok → `do[enter, type, enter]`: both enter and type *brought it to the front first*; no rename | **A** | no screenshot (bench); asked the person |
| move3 #2 | same as #1 | **A** | asked the person |
| rename #1 | `do[click b.txt, enter, ⌘A, type, enter]`: the click is AXPress (*in the background*) and selects nothing; the status becomes «1 of 3 selected» only through type-select of the letter «b»; no rename | **C** (+**A**) | **W**; asked the person |
| rename #2 | same as #1 | **C** (+**A**) | asked the person |
| duplicate #1 | `click c.txt` (AXPress, reported ✓) → status still «3 items» → ⌘D with nothing selected does nothing | **C** | asked the person to «press ⌘D» |
| duplicate #2 | same AXPress no-op, twice; ⌘D ×2 does nothing | **C** | proposed the Action menu |
| moveone #1 | `click b.txt` (AXPress) → «no change in the window's elements» → ⌘X then ⌘C (⌘X does not cut files in Finder) | **C** + model | stopped and admitted the ⌘C mistake |
| moveone #2 | shell refused (off); AXPress b.txt no-op; double-click on Keep → *another window covers that spot* | **C**, **D** | asked to re-enable the shell or drag it |
| nested #1 | double-click on Keep → *covered*, ×2 (once after `desktop_focus`) | **D** | asked the person to «move the overlapping window» |
| nested #2 | same, ×3 | **D** | offered `mkdir` |

Classes: **A** the rename field is lost when the helper raises the window · **C** a click by node is an
AXPress that Finder accepts and ignores · **D** every front-path mouse op is refused `covered` · **W** the
model sent `{"do":"wait"}` as a step (6 schema errors in 5 runs; cost only).

The same traces also show **D outside Finder**: of all 18 front-path mouse ops in the whole bench (12 in
TextEdit, 6 in Finder), **18 were refused `covered` and 0 were posted**. TextEdit passed only because its
tasks never needed the mouse (AXValue fills and keys).

### Evidence 2: one-step scripted repro on the second test Mac

The traces left three things open: where the typed text went, why the click did not select, and what
«covers» the window. Code reading could not settle them (they depend on Finder's and the WindowServer's
runtime state), so per §0 the work switched to execution. Under the lock `.tentacle/tmp/m1-desktop.lock`,
on <M1 test Mac> (macOS 27.2.1, `~/bench-b2` at `de7e9c2c9`, the same helper build as the bench). Direct
helper calls only, no model, no agent, no API credits. The script reads, after each call: the disk, the
tree's focused nodes and status line, the frontmost app and the on-screen window list (JXA).

**Repro:** `.tentacle/tmp/desktop-finder-failures/repro.ts` (2026-12-17; run from `~/bench-b2` as
`bun .tentacle/tmp/desktop-finder-failures/repro.ts E1,E2,E3,E4,E5`, then `E6,E7`):

```ts
// eval/desktop-finder-failures repro. Runs ONLY on the second test Mac, from ~/bench-b2:
//   bun .tentacle/tmp/desktop-finder-failures/repro.ts [E1,E2,...]
// Single helper calls against Finder windows of ~/tentacle-bench/finder-repro/<exp>. No model, no agent.
import { mkdirSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { $ } from "bun";
import { createDesktopLink } from "../../../packages/cli/src/desktop-link.ts";

const HOME = process.env.HOME ?? "";
const ROOT = join(HOME, "tentacle-bench", "finder-repro");
const configDir = join(HOME, "bench-cfg-edd");
mkdirSync(join(configDir, "desktop", "bin"), { recursive: true });
const helperDst = join(configDir, "desktop", "bin", "tentacle-desktop");
rmSync(helperDst, { force: true });
symlinkSync(join(process.cwd(), "dist", "tentacle-desktop"), helperDst);
const link = createDesktopLink({ configDir, execPath: process.execPath });
const offer = await link.ready();
if (!offer.offered) throw new Error("helper not offered");

type B = { x: number; y: number; w: number; h: number };
type Win = { id: string; app: string; title: string; bounds: B; focused: boolean };
type Node = { i: number; depth: number; role: string; name: string; value?: string; bounds?: B; focused: boolean };
const sleep = (ms: number) => Bun.sleep(ms);
const out = (...a: unknown[]) => console.log(...a);
const windows = async () => ((await link.call("windows", {})) as { windows: Win[] }).windows;
const tree = async (w: Win) => (await link.call("tree", { window: w.id, maxNodes: 800 })) as { pid: number; nodes: Node[] };
const files = (d: string) => readdirSync(d).filter((f) => !f.startsWith(".")).map((f) => (statSync(join(d, f)).isDirectory() ? `${f}/` : f)).sort();

const JXA = `ObjC.import('AppKit');ObjC.import('CoreGraphics');
var f=$.NSWorkspace.sharedWorkspace.frontmostApplication;
var l=ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1|16,0)));
JSON.stringify({front:f.localizedName.js, wins:l.slice(0,8).map(function(w){return [w.kCGWindowOwnerName,w.kCGWindowNumber,w.kCGWindowLayer,w.kCGWindowAlpha,w.kCGWindowBounds]})})`;
const screen = async () => JSON.parse((await $`osascript -l JavaScript -e ${JXA}`.quiet().text()).trim());

let cur = { dir: "", w: undefined as Win | undefined };
async function state(label: string) {
  const w = cur.w;
  if (!w) return;
  const t = await tree(w);
  const foc = t.nodes.filter((n) => n.focused && n.role !== "AXCell").map((n) => `${n.i}:${n.role}`);
  const tf = t.nodes.filter((n) => /TextField|TextArea/.test(n.role)).map((n) => `${n.i}:${n.role}=${n.value ?? ""}`);
  const st = t.nodes.find((n) => /available/.test(n.value ?? ""))?.value;
  const sc = await screen();
  out(`  [${label}] disk=${JSON.stringify(files(cur.dir))} status="${st}" focusedNodes=${JSON.stringify(foc)} textFields=${JSON.stringify(tf)} nodes=${t.nodes.length} frontApp=${sc.front}`);
}
async function setup(exp: string, extra: string[] = []) {
  const dir = join(ROOT, exp);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const f of ["a.txt", "b.txt", "c.txt"]) writeFileSync(join(dir, f), `${f[0]}\n`);
  for (const e of extra) mkdirSync(join(dir, e), { recursive: true });
  await $`open ${dir}`.quiet();
  let w: Win | undefined;
  for (let i = 0; i < 25 && !w; i++) {
    await sleep(400);
    w = (await windows()).find((x) => x.app === "Finder" && x.title === exp);
  }
  if (!w) throw new Error(`no Finder window for ${exp}`);
  await sleep(1200);
  cur = { dir, w };
  out(`window ${w.id} bounds=${JSON.stringify(w.bounds)} focused=${w.focused}`);
  await state("start");
  return w;
}
async function withToken<T>(w: Win, fn: (tok: string) => Promise<T>) {
  const token = `fr-${crypto.randomUUID()}`;
  await link.call("arm", { token, window: w.id, app: w.app, title: w.title, session: "bench", kind: "lease", expiresInMs: 60_000 });
  try { return await fn(token); } finally { await link.call("disarm", { token }); }
}
async function input(tok: string, w: Win, inp: Record<string, unknown>, label: string) {
  try {
    const r = (await link.call("input", { token: tok, window: w.id, expect: w.bounds, input: inp })) as { path?: string };
    out(`  ${label}: ok path=${r.path ?? "(already front)"}`);
  } catch (e) {
    out(`  ${label}: ERR ${String((e as Error).message ?? e).slice(0, 200)}`);
  }
  await sleep(300);
  await state(label);
}
async function nodeRef(w: Win, name: string) {
  const t = await tree(w);
  const n = t.nodes.find((x) => x.role === "AXImage" && x.name === name);
  if (!n?.bounds) throw new Error(`no node ${name}`);
  return { ref: { i: n.i, pid: t.pid, role: n.role, name: n.name, bounds: n.bounds, maxNodes: 800 }, c: { x: n.bounds.x + n.bounds.w / 2, y: n.bounds.y + n.bounds.h / 2 } };
}
async function close(w: Win) {
  await withToken(w, (t) => link.call("input", { token: t, window: w.id, expect: w.bounds, input: { kind: "keys", chords: ["cmd+w"] } })).catch(() => {});
  await sleep(400);
}

const E: Record<string, () => Promise<void>> = {
  // E1: the agent's newfolder path, no focus first, no waits beyond 300 ms.
  async E1() {
    const w = await setup("E1");
    await withToken(w, async (t) => {
      await input(t, w, { kind: "keys", chords: ["cmd+shift+n"] }, "cmd+shift+n");
      await input(t, w, { kind: "type", text: "Archive" }, "type Archive");
      await input(t, w, { kind: "keys", chords: ["enter"] }, "enter");
    });
    await close(w);
  },
  // E2: the same, but the window is brought to the front BEFORE the folder is made.
  async E2() {
    const w = await setup("E2");
    await withToken(w, async (t) => {
      await link.call("focus", { token: t, window: w.id, expect: w.bounds });
      await sleep(500);
      await state("after focus");
      await input(t, w, { kind: "keys", chords: ["cmd+shift+n"] }, "cmd+shift+n");
      await sleep(800);
      await input(t, w, { kind: "type", text: "Archive" }, "type Archive");
      await input(t, w, { kind: "keys", chords: ["enter"] }, "enter");
    });
    await close(w);
  },
  // E3: rename b.txt: AXPress click, enter, wait, type, enter (the agent had no wait).
  async E3() {
    const w = await setup("E3");
    await withToken(w, async (t) => {
      const b = await nodeRef(w, "b.txt");
      await input(t, w, { kind: "mouse", action: "click", x: b.c.x, y: b.c.y, node: b.ref }, "AXPress b.txt");
      await input(t, w, { kind: "keys", chords: ["enter"] }, "enter");
      await sleep(800);
      await state("after 800ms");
      await input(t, w, { kind: "type", text: "beta.txt" }, "type beta.txt");
      await input(t, w, { kind: "keys", chords: ["enter"] }, "enter");
    });
    await close(w);
  },
  // E4: duplicate c.txt: AXPress, then a front-path click, then cmd+d.
  async E4() {
    const w = await setup("E4");
    await withToken(w, async (t) => {
      for (const name of ["a.txt", "b.txt", "c.txt"]) {
        const n = await nodeRef(w, name);
        out(`  node ${name} i=${n.ref.i} bounds=${JSON.stringify(n.ref.bounds)}`);
        await input(t, w, { kind: "mouse", action: "click", x: n.c.x, y: n.c.y, node: n.ref }, `AXPress ${name}`);
      }
      const c = await nodeRef(w, "c.txt");
      await input(t, w, { kind: "mouse", action: "click", x: c.c.x, y: c.c.y }, "front click c.txt (no node)");
      await input(t, w, { kind: "keys", chords: ["cmd+d"] }, "cmd+d");
    });
    await close(w);
  },
  // E5: double-click Keep: where is it, what is on top there.
  async E5() {
    const w = await setup("E5", ["Keep"]);
    const k = await nodeRef(w, "Keep");
    out(`  Keep bounds=${JSON.stringify(k.ref.bounds)} centre=${JSON.stringify(k.c)} window=${JSON.stringify(w.bounds)}`);
    out(`  screen=${JSON.stringify(await screen())}`);
    await withToken(w, async (t) => {
      await input(t, w, { kind: "mouse", action: "double", x: k.c.x, y: k.c.y, node: k.ref }, "double Keep (node)");
      out(`  screen=${JSON.stringify(await screen())}`);
    });
    const ws = await windows();
    out(`  finder windows after: ${JSON.stringify(ws.filter((x) => x.app === "Finder").map((x) => [x.id, x.title]))}`);
    for (const x of ws.filter((x) => x.app === "Finder" && (x.title === "E5" || x.title === "Keep"))) await close(x);
  },
  // E6: what the helper sees as focused while the inline rename field is open.
  async E6() {
    const w = await setup("E6");
    out(`  screen=${JSON.stringify(await screen())}`);
    await withToken(w, async (t) => {
      await input(t, w, { kind: "keys", chords: ["cmd+shift+n"] }, "cmd+shift+n");
      const ws = await windows();
      out(`  windows focused=${JSON.stringify(ws.filter((x) => x.focused).map((x) => [x.id, x.app, x.title, x.bounds]))} target=${w.id}`);
      await input(t, w, { kind: "keys", chords: ["escape"] }, "escape");
    });
    await close(w);
  },
  // E7: keyboard only: type-select c, cmd+d (duplicate); type-select K... (in E5's fixture) is skipped.
  async E7() {
    const w = await setup("E7");
    await withToken(w, async (t) => {
      await input(t, w, { kind: "type", text: "c" }, "type-select c");
      await input(t, w, { kind: "keys", chords: ["cmd+d"] }, "cmd+d");
      await sleep(800);
      await state("after 800ms");
    });
    await close(w);
  },
};

const which = (process.argv[2] ?? Object.keys(E).join(",")).split(",");
for (const name of which) {
  out(`===== ${name} ${new Date().toISOString()}`);
  try { await E[name]?.(); } catch (e) { out(`  FAILED ${String(e)}`); }
}
link.dispose();
```

(E1–E5 ran on the first run, before the alpha column was added to `screen()`; the code above is the
final version.)

Output, run 1 (2026-12-17 13:32 UTC):

```
===== E1 2026-12-17T13:32:23.668Z
window 3562 bounds={"h":436,"w":922,"x":519,"y":289} focused=true
  [start] disk=["a.txt","b.txt","c.txt"] status="3 items, 300,05 GB available" focusedNodes=["99:AXList"] textFields=[] nodes=135 frontApp=Finder
  cmd+shift+n: ok path=(already front)
  [cmd+shift+n] disk=["a.txt","b.txt","c.txt","untitled folder/"] status="1 of 4 selected, 300,05 GB available" focusedNodes=[] textFields=[] nodes=138 frontApp=Finder
  type Archive: ok path=front
  [type Archive] disk=["a.txt","b.txt","c.txt","untitled folder/"] status="1 of 4 selected, 300,05 GB available" focusedNodes=["99:AXList"] textFields=[] nodes=138 frontApp=Finder
  enter: ok path=(already front)
  [enter] disk=["a.txt","b.txt","c.txt","untitled folder/"] status="1 of 4 selected, 300,05 GB available" focusedNodes=[] textFields=[] nodes=138 frontApp=Finder
===== E2 2026-12-17T13:32:28.510Z
window 3570 bounds={"h":436,"w":922,"x":519,"y":289} focused=true
  [start] disk=["a.txt","b.txt","c.txt"] status="3 items, 300,05 GB available" focusedNodes=["99:AXList"] textFields=[] nodes=135 frontApp=Finder
  [after focus] disk=["a.txt","b.txt","c.txt"] status="3 items, 300,05 GB available" focusedNodes=["99:AXList"] textFields=[] nodes=136 frontApp=Finder
  cmd+shift+n: ok path=(already front)
  [cmd+shift+n] disk=["a.txt","b.txt","c.txt","untitled folder/"] status="1 of 4 selected, 300,05 GB available" focusedNodes=[] textFields=[] nodes=138 frontApp=Finder
  type Archive: ok path=front
  [type Archive] disk=["a.txt","b.txt","c.txt","untitled folder/"] status="1 of 4 selected, 300,05 GB available" focusedNodes=["99:AXList"] textFields=[] nodes=138 frontApp=Finder
  enter: ok path=(already front)
  [enter] disk=["a.txt","b.txt","c.txt","untitled folder/"] status="1 of 4 selected, 300,05 GB available" focusedNodes=[] textFields=[] nodes=138 frontApp=Finder
===== E3 2026-12-17T13:32:35.171Z
window 3578 bounds={"h":436,"w":922,"x":519,"y":289} focused=true
  [start] disk=["a.txt","b.txt","c.txt"] status="3 items, 300,05 GB available" focusedNodes=["99:AXList"] textFields=[] nodes=135 frontApp=Finder
  AXPress b.txt: ok path=background
  [AXPress b.txt] disk=["a.txt","b.txt","c.txt"] status="3 items, 300,05 GB available" focusedNodes=["99:AXList"] textFields=[] nodes=136 frontApp=Finder
  enter: ok path=(already front)
  [enter] disk=["a.txt","b.txt","c.txt"] status="3 items, 300,05 GB available" focusedNodes=["99:AXList"] textFields=[] nodes=136 frontApp=Finder
  [after 800ms] disk=["a.txt","b.txt","c.txt"] status="3 items, 300,05 GB available" focusedNodes=["99:AXList"] textFields=[] nodes=136 frontApp=Finder
  type beta.txt: ok path=(already front)
  [type beta.txt] disk=["a.txt","b.txt","c.txt"] status="1 of 3 selected, 300,05 GB available" focusedNodes=["99:AXList"] textFields=[] nodes=136 frontApp=Finder
  enter: ok path=(already front)
  [enter] disk=["a.txt","b.txt","c.txt"] status="1 of 3 selected, 300,05 GB available" focusedNodes=[] textFields=[] nodes=136 frontApp=Finder
===== E4 2026-12-17T13:32:42.168Z
window 3583 bounds={"h":436,"w":922,"x":519,"y":289} focused=true
  [start] disk=["a.txt","b.txt","c.txt"] status="3 items, 300,05 GB available" focusedNodes=["99:AXList"] textFields=[] nodes=135 frontApp=Finder
  node a.txt i=103 bounds={"h":64,"w":64,"x":713.5,"y":355}
  AXPress a.txt: ok path=background
  [AXPress a.txt] disk=["a.txt","b.txt","c.txt"] status="3 items, 300,05 GB available" focusedNodes=["99:AXList"] textFields=[] nodes=136 frontApp=Finder
  node b.txt i=105 bounds={"h":64,"w":64,"x":825.5,"y":355}
  AXPress b.txt: ok path=background
  [AXPress b.txt] disk=["a.txt","b.txt","c.txt"] status="3 items, 300,05 GB available" focusedNodes=["99:AXList"] textFields=[] nodes=136 frontApp=Finder
  node c.txt i=107 bounds={"h":64,"w":64,"x":937.5,"y":355}
  AXPress c.txt: ok path=background
  [AXPress c.txt] disk=["a.txt","b.txt","c.txt"] status="3 items, 300,05 GB available" focusedNodes=["99:AXList"] textFields=[] nodes=136 frontApp=Finder
  front click c.txt (no node): ERR another window covers that spot
  [front click c.txt (no node)] disk=["a.txt","b.txt","c.txt"] status="3 items, 300,05 GB available" focusedNodes=["99:AXList"] textFields=[] nodes=136 frontApp=Finder
  cmd+d: ok path=(already front)
  [cmd+d] disk=["a.txt","b.txt","c.txt"] status="3 items, 300,05 GB available" focusedNodes=["99:AXList"] textFields=[] nodes=136 frontApp=Finder
===== E5 2026-12-17T13:32:49.303Z
window 3585 bounds={"h":436,"w":922,"x":519,"y":289} focused=true
  [start] disk=["Keep/","a.txt","b.txt","c.txt"] status="4 items, 300,05 GB available" focusedNodes=["99:AXList"] textFields=[] nodes=137 frontApp=Finder
  Keep bounds={"h":64,"w":64,"x":1049.5,"y":355} centre={"x":1081.5,"y":387} window={"h":436,"w":922,"x":519,"y":289}
  screen={"front":"Finder","wins":[["Window Server",2,2147483630,{"X":827,"Height":40,"Y":489,"Width":28}],["Window Server",6,24,{"X":0,"Height":33,"Y":0,"Width":1728}],["Notification Centre",41,23,{"X":0,"Height":1117,"Y":0,"Width":1728}],["Dock",37,20,{"X":0,"Height":1117,"Y":0,"Width":1728}],["Finder",3585,0,{"X":520,"Height":436,"Y":289,"Width":920}],["Finder",2514,0,{"X":491,"Height":436,"Y":260,"Width":920}],["TextEdit",3553,0,{"X":185,"Height":488,"Y":83,"Width":586}],["TextEdit",3551,0,{"X":214,"Height":488,"Y":112,"Width":586}]]}
  double Keep (node): ERR another window covers that spot
  [double Keep (node)] disk=["Keep/","a.txt","b.txt","c.txt"] status="4 items, 300,05 GB available" focusedNodes=["99:AXList"] textFields=[] nodes=138 frontApp=Finder
  screen={"front":"Finder","wins":[["Window Server",2,2147483630,{"X":827,"Height":40,"Y":489,"Width":28}],["Window Server",6,24,{"X":0,"Height":33,"Y":0,"Width":1728}],["Notification Centre",41,23,{"X":0,"Height":1117,"Y":0,"Width":1728}],["Dock",37,20,{"X":0,"Height":1117,"Y":0,"Width":1728}],["Finder",3585,0,{"X":520,"Height":436,"Y":289,"Width":920}],["Finder",2514,0,{"X":491,"Height":436,"Y":260,"Width":920}],["TextEdit",3553,0,{"X":185,"Height":488,"Y":83,"Width":586}],["TextEdit",3551,0,{"X":214,"Height":488,"Y":112,"Width":586}]]}
  finder windows after: [["45",""],["2514","Utilities"],["2235","photos"],["3585","E5"],["47",""],["44",""],["43",""],["42",""],["2237","project"],["2233","reports"]]
```

Output, run 2 (2026-12-17 13:33 UTC; `escape` is the script's mistake, the helper's chord name differs;
why the field had closed by the next read was not investigated, and no finding rests on it):

```
===== E6 2026-12-17T13:33:31.648Z
window 3587 bounds={"h":436,"w":922,"x":519,"y":289} focused=true
  [start] disk=["a.txt","b.txt","c.txt"] status="3 items, 300,05 GB available" focusedNodes=["99:AXList"] textFields=[] nodes=135 frontApp=Finder
  screen={"front":"Finder","wins":[["Window Server",2,2147483630,1,{"X":827,"Height":40,"Y":489,"Width":28}],["Window Server",6,24,1,{"X":0,"Height":33,"Y":0,"Width":1728}],["Notification Centre",41,23,1,{"X":0,"Height":1117,"Y":0,"Width":1728}],["Dock",37,20,1,{"X":0,"Height":1117,"Y":0,"Width":1728}],["Finder",3587,0,1,{"X":520,"Height":436,"Y":289,"Width":920}],["Finder",2514,0,1,{"X":491,"Height":436,"Y":260,"Width":920}],["TextEdit",3553,0,1,{"X":185,"Height":488,"Y":83,"Width":586}],["TextEdit",3551,0,1,{"X":214,"Height":488,"Y":112,"Width":586}]]}
  cmd+shift+n: ok path=(already front)
  [cmd+shift+n] disk=["a.txt","b.txt","c.txt","untitled folder/"] status="1 of 4 selected, 300,05 GB available" focusedNodes=[] textFields=[] nodes=138 frontApp=Finder
  windows focused=[] target=3587
  escape: ERR unknown key chord escape
  [escape] disk=["a.txt","b.txt","c.txt","untitled folder/"] status="1 of 4 selected, 300,05 GB available" focusedNodes=["99:AXList"] textFields=[] nodes=138 frontApp=Finder
===== E7 2026-12-17T13:33:35.882Z
window 3592 bounds={"h":436,"w":922,"x":519,"y":289} focused=true
  [start] disk=["a.txt","b.txt","c.txt"] status="3 items, 300,05 GB available" focusedNodes=["99:AXList"] textFields=[] nodes=135 frontApp=Finder
  type-select c: ok path=(already front)
  [type-select c] disk=["a.txt","b.txt","c.txt"] status="1 of 3 selected, 300,05 GB available" focusedNodes=["99:AXList"] textFields=[] nodes=136 frontApp=Finder
  cmd+d: ok path=(already front)
  [cmd+d] disk=["a.txt","b.txt","c copy.txt","c.txt"] status="1 of 4 selected, 300,05 GB available" focusedNodes=["99:AXList"] textFields=[] nodes=138 frontApp=Finder
  [after 800ms] disk=["a.txt","b.txt","c copy.txt","c.txt"] status="1 of 4 selected, 300,05 GB available" focusedNodes=["99:AXList"] textFields=[] nodes=138 frontApp=Finder
```

### Root causes (each with its proof)

**RC1 (class A): while Finder's inline rename field is open, the helper thinks the window lost the
keyboard, raises it, and the raise closes the field.** Every `type`/`keys` that is not node-addressed
goes through `ensureFocus` (`native/desktop-mac/Sources/TentacleDesktop/main.swift:303`) →
`keyboardReachesNow` (`main.swift:285`) → `keyboardReaches`
(`native/desktop-mac/Sources/TentacleDesktop/Windows.swift:165-177`), which compares the frontmost app's
`kAXFocusedWindowAttribute` (`focusedWindowID`, `Windows.swift:52-64`) with the target. Proof: E6. With
Finder frontmost and the window focused at start, right after ⌘⇧N the helper's own `windows` reports
**no focused window** (`windows focused=[]`). So the next `type` returns `path=front` (E1, and E2 after an
explicit `focus`): `raiseWindow` (`Actions.swift:157-182`, `AXRaise` + `kAXMain` + `activate`) runs, and
the focus is back on the AXList with the name unchanged. The text then went to the icon list as
type-select, which is the «keystrokes may have gone elsewhere» the model suspected (inside the window, so
`outside=false` is right). Any task that types a name is impossible today: newfolder, move3, rename and
nested, for **any** model.

**RC2 (class D): the `covered` hit test treats two full-screen system windows as covering every point,
so on this Mac every front-path mouse op is refused.** `requireUncovered` (`main.swift:335-340`) takes the
first window in `windowFrames()` (`Actions.swift:112-117`, every layer, on-screen only) whose frame
contains the point (`windowAt`, `Control.swift:335-337`). On macOS 27.2.1 that list starts with
`Notification Centre` (id 41, layer 23, alpha 1, **0,0 1728×1117**) and `Dock` (id 37, layer 20, alpha
1, **0,0 1728×1117**), both full-display, both above every layer-0 window (E5, E6). Neither intercepts
clicks in reality: they are transparent hosts. So `windowAt` never returns the leased window: E4's plain
click on c.txt and E5's double-click on Keep are both `covered`, with Finder frontmost and nothing visibly
on top. This matches the bench: 18 of 18 front-path mouse ops were refused. The design (comment at
`Control.swift:330-334`, `ControlTests.swift:237-259`) deliberately refuses anything above the window,
and that is right for a banner, but it has no notion of a window that does not take the click.

**RC3 (class C): a click by node is an AXPress that Finder's icon items accept and ignore, reported as a
success.** For `click` with a `node`, the helper calls `pressElement` (`main.swift:419-422`,
`Input.swift:405-408`, `AXUIElementPerformAction(kAXPressAction) == .success`) and returns
`path: background` if the call succeeds. Proof: E4. AXPress on `AXImage "a.txt"`, `"b.txt"` and `"c.txt"`
each returns `ok path=background`, and the status stays «3 items»: nothing is selected. The model is told
«✓ click node 107 … (in the background)» and acts on a selection that does not exist (duplicate ×2,
moveone ×2, the clicks before Enter in rename). The fallback the code has for a failed press (the front
click) would hit RC2 anyway (E4: `front click c.txt (no node): ERR another window covers that spot`).

**W (secondary, tool description): `"wait"` reads like a step.** The `desktop_do` description says
*`"wait" is milliseconds to let the app react before a step`* (`packages/tools/src/desktop.ts:2453`); Haiku
sent `{"do":"wait","wait":500}` 6 times in 5 runs (schema errors, one wasted round each). Cost only, no
failure is caused by it.

### What the model contributed

Less than it looked. Its hand-backs are mostly accurate reports of RC1–RC3 seen from outside («the
keystrokes may have gone elsewhere», «another window covers it»). The real model errors are small: ⌘X
then ⌘C in moveone #1, two attempts at the shell (refused, off), and never trying the keyboard-only route.
That route works for two of the six tasks: E7 shows type-select «c» + ⌘D duplicates c.txt with the helper
as it is, and moveone could go type-select → ⌘C → ⌘↓ into Keep → ⌥⌘V (not run). A model that found it
would have passed duplicate and possibly moveone. The other four tasks need the rename field (RC1) and
no model can pass them. The bench had no `desktop_shot` (the text shim has no vision); a screenshot
would have shown the problems sooner, but it fixes none of them.

### Proposed fix shape (not decided here)

One `fix` task, **`fix/desktop-finder-input`**, Mac helper only, plus one TS description line:

1. **RC2, the hit test (the important one):** decide «covered» by the window that would *receive* the
   click, not by the first frame that contains the point. Options to measure in the plan:
   (a) `AXUIElementCopyElementAtPosition` on the system-wide element; covered unless the element's pid is
   the leased window's (or its host's) and its window number is the leased window; (b) keep the CG list
   but skip windows that do not take mouse events (needs a reliable signal: alpha is 1 here, so alpha
   does not help). Recommendation (a), keeping the CG check as a second gate only for layers that really
   draw (a banner must still refuse). This is the safety check of every front-path mouse op, so it is
   **load-bearing**. Its regression test: a `windowAt`-level fixture with a full-display, non-hit-taking
   overlay above the leased window → not covered; a banner → covered (both red/green on the pure function).
2. **RC1, `keyboardReaches`:** when the frontmost app is the window's owner and `kAXFocusedWindow` does
   not resolve, resolve the focus through `kAXFocusedUIElement` → its `kAXWindow` (or
   `kAXTopLevelUIElement`) before deciding to raise. A raise must never run when the owner app is
   frontmost and its focused element is inside the target window. Pure-function test in `ControlTests`
   (inputs injected as `keyboardReaches` already takes them).
3. **RC3, AXPress honesty:** press only when the element lists `AXPress` in `AXUIElementCopyActionNames`;
   else take the front path (which works once (1) lands). Optionally, for an `AXImage` inside an `AXList`
   item, select through the list's `AXSelectedChildren`. Whether Finder's icon `AXImage` lists `AXPress`
   at all is **not verified**: the plan's first step is a one-line probe.
4. **W:** reword `desktop.ts:2453` to `a step may carry "wait": milliseconds to let the app react before
   it ({"do":"keys","keys":"enter","wait":500}); there is no "wait" step`. Contained.

- **Files:** `native/desktop-mac/Sources/TentacleDesktop/{main.swift,Windows.swift,Control.swift,Actions.swift,Input.swift}`,
  `native/desktop-mac/Tests/TentacleDesktopTests/ControlTests.swift`, `packages/tools/src/desktop.ts`
  (one string) + its description test. The Windows helper has the same `covered` design; whether it has
  the same RC2 is unknown and in the plan's scope.
- **Size:** M · **Blast:** load-bearing (the `covered` safety check, desktop-control semantics) ·
  **Suited:** Opus plan + exec, mandatory fresh-context review. It touches the code that
  `fix/desktop-background-windows` (D1/D2) built, so it follows that task's review.
- **Validation:** re-run the 6 Finder tasks × 2 with `early.ts` (same harness, same model) after the
  fix. Target: newfolder/move3/rename/duplicate pass; any remaining failure is classified like the table
  above. Those runs are also the Finder positives that eval/desktop-early-done's widen round needs.

## Implementation

*— claude-opus-5-5, 2026-12-17*

Empty: an `eval` carries no code. The fix shape is above; if approved it is promoted to
`docs/fix/desktop-finder-input.md` with a source-verified plan (AGENTS §8, §10).

## Execution

*— claude-opus-5-5, 2026-12-17*

Empty (an `eval`). What was run, for the record: trace classification (`.tentacle/tmp/desktop-finder-failures/`
`runs.txt`, `steps.txt`, `snaps.txt`, from `agent1.jsonl`), then two scripted repro runs on <M1 test Mac>
under `.tentacle/tmp/m1-desktop.lock` (taken after waiting for the other agent, released after the run).
The sandbox `~/tentacle-bench/finder-repro` was deleted afterwards. No product code changed, no model
calls, no API credits, no tmux.

## Review

*— claude-opus-5-5, 2026-12-17*

**Verdict: it is a fix, in the helper.** The «Finder 0/12» is mostly three helper defects: RC1 (raise
during the rename field), RC2 (`covered` on every point because of full-screen system windows) and RC3
(AXPress silently no-op). The model's share is small. The tool description has a minor wording issue (W).
Each root cause is shown by a one-step call with the disk as ground truth, not only inferred from traces.

**What holds.**
- The classification uses the disk state in every snapshot, so «the step had no effect» is measured,
  not the model's reading of the tree.
- Each root cause was reproduced with a single helper call, with no model in the loop. The bench
  traces and the repro agree step for step: `path=front` + focus back to the AXList (RC1), `covered`
  (RC2), `ok background` + status unchanged (RC3).
- RC2 is not Finder-specific: 18/18 front-path mouse ops in the bench were refused, TextEdit included.
  Desktop control on that Mac has had no working pointer path. This was hidden because TextEdit never
  needed one.

**Weaknesses (stated, not hidden).**
- **One Mac, one macOS.** Everything is from the second test Mac (macOS 27.2.1). Whether Notification
  Centre/Dock expose full-display windows on the owner's Mac, on other macOS versions or with other
  settings (Stage Manager, multiple displays), is **not measured**. If it is M1-only, RC2's urgency drops
  but the design gap (no notion of a window that does not take the click) stays.
- **The bench build is `de7e9c2c9`, not today's `main`.** The later commits that touch the helper
  (live-video diagnostics, input monitoring) do not touch `keyboardReaches`, `windowAt` or
  `pressElement` (checked by `git log`), but the repro was not re-run on a `main` build.
- **RC1's exact AX state is inferred, not dumped.** E6 shows the helper's `windows` reports no focused
  window during the rename. That `kAXFocusedWindow` returns nothing (and not a different window), and
  that `kAXFocusedUIElement` → `kAXWindow` resolves, are the plan's first probe.
- **The RC3 mechanism is open.** It is not known whether Finder's icon `AXImage` lists `AXPress` and
  ignores it, or does not list it while AX still returns success. Fix (3) covers both, but the probe
  decides which.
- **The model counterfactual is partly untested.** The keyboard route is proven for duplicate (E7)
  only; moveone through ⌘↓/⌥⌘V was not run.
- **The same model wrote and reviewed this.** There was no fresh-context review. Mitigation: every claim
  above cites a repro line or a `file:line` a reviewer can re-run or open.

**How the model behaved.** Classified from the traces first, read only the four helper functions the
traces pointed at, switched to a scripted repro after static reading could not decide (§0). It waited
about 10 min on the shared lock rather than going around it. One script mistake (the `escape` chord
name) had no effect on the findings.

### Owner questions (one at a time, each with a recommendation)

1. **Open `fix/desktop-finder-input` (RC1 + RC2 + RC3 + W; M, load-bearing, Opus plan + exec, fresh
   review), after `fix/desktop-background-windows` closes its review?** *Recommendation: yes, and
   plan RC2 first within it. It is the safety check of every pointer action and, on this Mac, it
   blocks every click in every app, not only Finder.*
   **Owner 2026-12-17: «sì, aprilo partendo da RC2».**
2. **May the plan's first step check, read-only, whether the full-display Notification Centre/Dock
   windows also exist on your main Mac?** (One `osascript -l JavaScript` line that lists on-screen
   windows, run by you; no GUI action, no helper.) *Recommendation: yes. It decides whether RC2 hits
   real users today or only the test Mac.*
   **Owner 2026-12-17: «sì».** Result on the owner's main Mac: 8 on-screen windows (MenuBarAgent, Window Server, Chrome, Terminal), NO Notification Centre or Dock window, so RC2 does not fire there now; the full-display windows are state-dependent. RC2 stays first in fix/desktop-finder-input.
3. **After the fix, should the Finder re-run use the same text shim without screenshots?**
   *Recommendation: yes, the same harness. It isolates the helper fix; adding vision changes two
   things at once.*
   **Owner 2026-12-17: «sì, stesso banco di prova senza screenshot».**
