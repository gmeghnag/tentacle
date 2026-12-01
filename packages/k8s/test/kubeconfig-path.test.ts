import { describe, expect, test } from "bun:test";
import { kubeconfigPath } from "../src/kube-auth.ts";

// feat/windows-k8s D1 (T1): KUBECONFIG is a PATH LIST whose separator is `;` on
// Windows — where `:` is part of every absolute path (`C:\…`), so today's
// `split(":")` reads the relative file `C`. Exact strings, never a host `join`:
// these assertions must mean the same thing on the Mac gate and on the PC.
describe("kubeconfigPath", () => {
  test("win32 splits on `;`, so a drive letter survives", () => {
    expect(kubeconfigPath({ KUBECONFIG: "C:\\a\\k;D:\\b\\k" }, "C:\\Users\\u", "win32")).toBe(
      "C:\\a\\k",
    );
  });

  test("win32 skips the empty entries kubectl ignores", () => {
    expect(kubeconfigPath({ KUBECONFIG: ";C:\\k" }, "C:\\Users\\u", "win32")).toBe("C:\\k");
    expect(kubeconfigPath({ KUBECONFIG: ";C:\\k;;" }, "C:\\Users\\u", "win32")).toBe("C:\\k");
  });

  test("posix keeps splitting on `:` — and now skips a leading empty entry", () => {
    expect(kubeconfigPath({ KUBECONFIG: "/a:/b" }, "/home/u", "linux")).toBe("/a");
    // Today: `""` → ENOENT on the empty path. One rule, both platforms.
    expect(kubeconfigPath({ KUBECONFIG: ":/a" }, "/home/u", "linux")).toBe("/a");
  });

  test("unset, empty or separators only ⇒ the home default, per platform", () => {
    for (const env of [{}, { KUBECONFIG: "" }, { KUBECONFIG: ";;" }]) {
      expect(kubeconfigPath(env, "C:\\Users\\u", "win32")).toBe("C:\\Users\\u\\.kube\\config");
    }
    for (const env of [{}, { KUBECONFIG: "" }, { KUBECONFIG: ":" }]) {
      expect(kubeconfigPath(env, "/home/u", "linux")).toBe("/home/u/.kube/config");
    }
  });
});
