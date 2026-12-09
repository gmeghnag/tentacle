/**
 * docs/feat/tui-detach.md T8 — what a detach leaves behind. Pure: the caller
 * supplies the facts (the uid, whether its relay is on, or the workload), so
 * every form is pinned here instead of being assembled inside `main.ts`.
 * docs/feat/cli-voice.md D6: a grey fact, then the bare command, last.
 */
import { describe, expect, test } from "bun:test";
import { detachedLine } from "../src/detach-line.ts";
import { createVoice } from "../src/say.ts";

const text = (lines: ReturnType<typeof detachedLine>) =>
  createVoice({ colour: false }).render(lines);

describe("detachedLine: the daemon form (D6)", () => {
  test("says where the session went, then the way back — alone, last", () => {
    // Mutation: dropping the `attach` command → the person cannot come back, and
    // this row (the whole point of the line) goes red. ONE verb
    // (docs/feat/session-verbs.md D1): `tentacle attach <id>`, the full uid.
    expect(text(detachedLine({ kind: "daemon", uid: "abc12345-0000" }))).toBe(
      "Detached · the session runs in the daemon\ntentacle attach abc12345-0000\n",
    );
  });

  test("the messages carry level and code (the JSON form needs no call-site change)", () => {
    const [fact, command] = detachedLine({ kind: "daemon", uid: "u1" });
    expect(fact).toMatchObject({ level: "info", code: "detach.daemon" });
    expect(command).toEqual({
      level: "command",
      code: "detach.daemon",
      command: "tentacle attach u1",
    });
  });

  test("a daemon with a relay says phones can follow; one without says nothing", () => {
    // Mutation: always appending the suffix → a `--no-relay` detach claims a
    // phone can follow a session no phone can reach.
    expect(text(detachedLine({ kind: "daemon", uid: "u1", relay: true }))).toContain(
      "Detached · the session runs in the daemon · paired phones can follow it\n",
    );
    expect(text(detachedLine({ kind: "daemon", uid: "u1", relay: false }))).not.toContain("phone");
    expect(text(detachedLine({ kind: "daemon", uid: "u1" }))).not.toContain("phone");
  });
});

describe("detachedLine: the pod form (D6)", () => {
  test("names the workload that stays and the attach back", () => {
    // Mutation: the daemon form for a pod → it names a daemon the run has not
    // got, and hides the workload the person still has to remove.
    expect(text(detachedLine({ kind: "workload", engine: "docker", name: "box" }))).toBe(
      "Detached · docker:box stays\ntentacle attach box\n",
    );
  });

  test("a k8s container is named the way every other line names it", () => {
    expect(
      text(
        detachedLine({
          kind: "workload",
          engine: "kubernetes",
          name: "web-0",
          namespace: "team",
          container: "app",
        }),
      ),
    ).toBe("Detached · kubernetes:team/web-0/app stays\ntentacle attach web-0\n");
  });

  test("a workload name is one line, never two (the pod supplies it)", () => {
    // AGENTS §7: the name is pod-supplied, so `oneLine` is not optional.
    const out = text(detachedLine({ kind: "workload", engine: "docker", name: "a\nb" }));
    expect(out.split("\n").length).toBe(3);
  });
});
