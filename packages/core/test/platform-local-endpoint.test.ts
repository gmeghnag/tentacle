/**
 * The local-IPC vocabulary (docs/feat/windows-local-ipc.md): what guards a
 * laptop-local socket, a pipe name that cannot be squatted, and the in-band
 * proof POSIX's 0600 is replaced with on win32.
 *
 * A new module cannot be red on the property, so every assertion here was shown
 * failing by mutation instead (Execution lists the swaps: the win32 row of
 * `endpointAuth`, the randomness of `pipeName`, each field of the MAC's text).
 */
import { describe, expect, test } from "bun:test";
import {
  endpointAuth,
  isPipePath,
  newToken,
  pipeName,
  proof,
  proofOk,
} from "../src/platform/local-endpoint.ts";

describe("endpointAuth: POSIX keeps its file mode, win32 has none", () => {
  test("only win32 needs the token", () => {
    expect(endpointAuth("darwin")).toBe("file-mode");
    expect(endpointAuth("linux")).toBe("file-mode");
    expect(endpointAuth("win32")).toBe("token");
  });
});

describe("pipeName: random, recorded, never derived from the run dir", () => {
  test("the shape, and two calls never agree", () => {
    const one = pipeName("control");
    expect(one.startsWith("\\\\.\\pipe\\tentacle-control-")).toBe(true);
    expect(one.slice("\\\\.\\pipe\\tentacle-control-".length)).toMatch(/^[0-9a-f]{32}$/);
    expect(pipeName("hub").includes("tentacle-hub-")).toBe(true);
    // Mutation: a hash of the run dir here → the two are equal, a squattable name.
    expect(pipeName("control")).not.toBe(one);
  });
});

describe("isPipePath: the one branch the IO code needs", () => {
  test("the namespace, case-insensitively; a unix socket is not one", () => {
    expect(isPipePath("\\\\.\\pipe\\tentacle-control-abc")).toBe(true);
    expect(isPipePath("\\\\.\\PIPE\\tentacle-control-abc")).toBe(true);
    expect(isPipePath("/tmp/r/control.sock")).toBe(false);
    expect(isPipePath("C:\\runs\\control.sock")).toBe(false);
  });
});

describe("proof: the token never travels, and one proof proves one thing", () => {
  const token = "a".repeat(64);
  const cn = "client-nonce";
  const sn = "server-nonce";

  test("32 bytes of secret, hex; two callings differ", () => {
    const t = newToken();
    expect(t).toMatch(/^[0-9a-f]{64}$/);
    expect(newToken()).not.toBe(t);
  });

  test("the same inputs agree; role, kind and either nonce change it", () => {
    const base = proof(token, "server", "control", cn, sn);
    expect(base).toBe(proof(token, "server", "control", cn, sn));
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    // Mutation: drop any field from the MAC's text → that row stops differing.
    expect(proof(token, "client", "control", cn, sn)).not.toBe(base);
    expect(proof(token, "server", "hub", cn, sn)).not.toBe(base);
    expect(proof(token, "server", "control", `${cn}x`, sn)).not.toBe(base);
    expect(proof(token, "server", "control", cn, `${sn}x`)).not.toBe(base);
    expect(proof("b".repeat(64), "server", "control", cn, sn)).not.toBe(base);
  });

  test("proofOk: equal passes; a wrong length or one flipped bit does not", () => {
    const good = proof(token, "client", "hub", cn, sn);
    expect(proofOk(good, good)).toBe(true);
    expect(proofOk(good, proof("c".repeat(64), "client", "hub", cn, sn))).toBe(false);
    expect(proofOk("", good)).toBe(false);
    expect(proofOk(good.slice(0, -1), good)).toBe(false);
    const flipped = `${good.slice(0, -1)}${good.endsWith("0") ? "1" : "0"}`;
    expect(proofOk(flipped, good)).toBe(false);
  });
});
