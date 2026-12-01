/**
 * docs/feat/tui-detach.md T8 — the ONE line a detach leaves behind. Pure: the
 * caller supplies the facts (the uid, the folder, the daemon's pid, whether its
 * relay is on), so every form is pinned here instead of being assembled inside
 * `main.ts`.
 */
import { describe, expect, test } from "bun:test";
import { detachedLine } from "../src/detach-line.ts";

describe("detachedLine: the daemon form (D6)", () => {
  test("names the session, the folder, the pid, and the way back", () => {
    // Mutation: dropping the `attach` hint → the person cannot come back, and
    // this row (the whole point of the line) goes red. ONE verb
    // (docs/feat/session-verbs.md D1): the way back to a daemon-held session is
    // `tentacle attach <id>`, `--resume` staying a working synonym.
    expect(detachedLine({ kind: "daemon", uid: "abc12345", cwd: "~/work", pid: 4711 })).toBe(
      "detached · session abc12345 runs in the daemon for ~/work (pid 4711) · back: tentacle attach abc12345",
    );
  });

  test("a pid that is not found is OMITTED, never invented", () => {
    // Mutation: printing `(pid undefined)` → an unreadable exit line.
    expect(detachedLine({ kind: "daemon", uid: "abc12345", cwd: "/srv/app" })).toBe(
      "detached · session abc12345 runs in the daemon for /srv/app · back: tentacle attach abc12345",
    );
  });

  test("a daemon with a relay says phones can follow; one without says nothing", () => {
    // Mutation: always appending the suffix → a `--no-relay` detach claims a
    // phone can follow a session no phone can reach.
    expect(detachedLine({ kind: "daemon", uid: "u1", cwd: "/w", relay: true })).toContain(
      "· paired phones can follow it",
    );
    expect(detachedLine({ kind: "daemon", uid: "u1", cwd: "/w", relay: false })).not.toContain(
      "phone",
    );
    expect(detachedLine({ kind: "daemon", uid: "u1", cwd: "/w" })).not.toContain("phone");
  });
});

describe("detachedLine: the pod form (D6)", () => {
  test("names the workload that stays and the attach back", () => {
    // Mutation: the daemon form for a pod → it names a daemon the run has not
    // got, and hides the workload the person still has to remove.
    expect(detachedLine({ kind: "workload", engine: "docker", name: "box" })).toBe(
      "detached · docker:box stays · back: tentacle attach box",
    );
  });

  test("a k8s container is named the way every other line names it", () => {
    expect(
      detachedLine({
        kind: "workload",
        engine: "kubernetes",
        name: "web-0",
        namespace: "team",
        container: "app",
      }),
    ).toBe("detached · kubernetes:team/web-0/app stays · back: tentacle attach web-0");
  });

  test("a workload name is one line, never two (the pod supplies it)", () => {
    // AGENTS §7: the name is pod-supplied, so `oneLine` is not optional.
    const line = detachedLine({ kind: "workload", engine: "docker", name: "a\nb" });
    expect(line.split("\n").length).toBe(1);
  });
});
