/**
 * The workload detector `pair` refuses on (docs/feat/pair-offline.md D5, test 6).
 *
 * A table, because the rule is three independent signals and the interesting
 * half is what must NOT fire: a plain macOS/Linux laptop sets none of them, and
 * an EMPTY `KUBERNETES_SERVICE_HOST` (a shell that exported a blank variable) is
 * not a pod.
 */
import { describe, expect, test } from "bun:test";
import { INSIDE_WORKLOAD_REFUSAL, insideWorkload } from "../src/workload.ts";

const none = (): boolean => false;

describe("insideWorkload", () => {
  test("no signal at all: not a container (the ordinary laptop)", () => {
    expect(insideWorkload({}, none)).toBe(false);
    expect(insideWorkload({ HOME: "/Users/x", PATH: "/usr/bin" }, none)).toBe(false);
  });

  test("an empty KUBERNETES_SERVICE_HOST is not a pod", () => {
    expect(insideWorkload({ KUBERNETES_SERVICE_HOST: "" }, none)).toBe(false);
    expect(insideWorkload({ KUBERNETES_SERVICE_HOST: "   " }, none)).toBe(false);
  });

  test("KUBERNETES_SERVICE_HOST set is a pod", () => {
    expect(insideWorkload({ KUBERNETES_SERVICE_HOST: "10.43.0.1" }, none)).toBe(true);
  });

  test("Docker's marker file alone is enough", () => {
    expect(insideWorkload({}, (path) => path === "/.dockerenv")).toBe(true);
  });

  test("podman/nspawn's marker file alone is enough", () => {
    expect(insideWorkload({}, (path) => path === "/run/.containerenv")).toBe(true);
  });

  test("a DIFFERENT path existing is not a marker", () => {
    expect(insideWorkload({}, (path) => path === "/tmp")).toBe(false);
  });

  test("the refusal names the fix", () => {
    expect(INSIDE_WORKLOAD_REFUSAL).toContain("pair from your own computer");
  });
});
