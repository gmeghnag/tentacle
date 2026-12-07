/**
 * The `ps` / `daemon stop` DISPATCH (docs/feat/tentacle-ps.md Design 5/6, T7):
 * which command a word runs, and that the flags a command does not own are
 * refused instead of silently ignored.
 *
 * Mutation: drop the `!parsed.bools.has("workloads")` guard → `--workloads` is
 * ignored (the filtered table is unreachable); drop the `--engine`/`--all`
 * refusal → they are accepted and mean nothing; leave `daemon stop` out of
 * `flags.ts`'s mode list → it is an extra positional again.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { posixOnly } from "../../../scripts/test/support/posix-only.ts";
import { main } from "../src/index.ts";
import { recordKept } from "../src/kept-index.ts";

const NO_TERMINAL = { stdin: false, stdout: false };

let dir: string;
const saved: Record<string, string | undefined> = {};

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "tentacle-ps-dispatch-"));
  for (const key of ["TENTACLE_CONFIG_DIR", "TENTACLE_CWD", "TENTACLE_MODEL_API_KEY"]) {
    saved[key] = process.env[key];
  }
  // A fresh config dir: no daemon record, no terminal, no kept run — so the
  // listing is the header only and nothing dials anything.
  process.env.TENTACLE_CONFIG_DIR = join(dir, "config");
  // Delete, never assign `undefined`: that stores the STRING "undefined".
  const key = "TENTACLE_MODEL_API_KEY";
  delete (process.env as Record<string, string | undefined>)[key];
});

afterAll(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  rmSync(dir, { recursive: true, force: true });
});

/** Run `tentacle <args>`, capturing both streams (the CLI's own IO seams). */
async function run(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(["bun", "cli", ...args], {
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    terminal: NO_TERMINAL,
  });
  return { code, out: out.join(""), err: err.join("") };
}

describe("tentacle ps = one table", () => {
  test("`ps` with nothing at all says so, exit 0", async () => {
    const { code, out, err } = await run(["ps"]);
    expect(code).toBe(0);
    expect(out).toBe(
      "No TUIs, daemons or workloads.\nstart one: tentacle  ·  keep one running for your phone: tentacle daemon --pair\n",
    );
    expect(err).toBe("");
  });

  test("`ps` with a kept workload on a dead engine: one row, unreachable, one note", async () => {
    // Mutation: plain `ps` without the workload deps → no row at all.
    const kept = join(dir, "config", "kept");
    recordKept(kept, {
      schemaVersion: 1,
      name: "box",
      engine: "docker",
      endpoint: "unix:///nonexistent/kept.sock",
      model: "m",
      created: new Date().toISOString(),
    });
    try {
      const { code, out, err } = await run(["ps"]);
      expect(code).toBe(0);
      expect(out).toMatch(/^NAME +ENGINE .*\nbox +docker +— +unreachable +—\n$/);
      expect(err).toBe("docker local: not reachable — is Docker Desktop running?\n");
    } finally {
      rmSync(kept, { recursive: true, force: true });
    }
  });

  posixOnly("bin")(
    "`ps` kills a slow kubeconfig exec plugin at its bound (the async host builder is wired)",
    async () => {
      // Mutation: `main`'s plain-`ps` `hostFor` back to the synchronous
      // `buildEngineHost` → the plugin is waited for (8 s), another note.
      const config = join(dir, "kubeconfig");
      writeFileSync(
        config,
        JSON.stringify({
          apiVersion: "v1",
          kind: "Config",
          "current-context": "c",
          contexts: [{ name: "c", context: { cluster: "x", user: "u" } }],
          clusters: [{ name: "x", cluster: { server: "https://127.0.0.1:1" } }],
          users: [{ name: "u", user: { exec: { command: "sh", args: ["-c", "exec sleep 8"] } } }],
        }),
      );
      const kept = join(dir, "config", "kept");
      recordKept(kept, {
        schemaVersion: 1,
        name: "pod-a",
        engine: "kubernetes",
        context: "c",
        namespace: "agents",
        model: "m",
        created: new Date().toISOString(),
      });
      const before = process.env.KUBECONFIG;
      process.env.KUBECONFIG = config;
      try {
        const { code, out, err } = await run(["ps"]);
        expect(err).toBe(
          'kubernetes x/agents: not reachable — exec credential plugin "sh" failed: no answer within 1.3s\n',
        );
        expect(out).toMatch(/\npod-a +kubernetes +agents +unreachable +—\n$/);
        expect(code).toBe(0);
      } finally {
        process.env.KUBECONFIG = before;
        rmSync(kept, { recursive: true, force: true });
      }
    },
    20_000,
  );

  test("each filter prints only its own bare table (OD3)", async () => {
    const headers = {
      "--sessions": "ID   WHAT   STATE   HOW TO OPEN IT\n",
      "--daemons": "NAME   ENGINE   WHERE   STATE   SESSIONS\n",
      "--workloads": "NAME   ENGINE   WHERE   MOUNT   AGE   STATUS\n",
    };
    for (const [flag, header] of Object.entries(headers)) {
      expect(await run(["ps", flag])).toEqual({ code: 0, out: header, err: "" });
    }
  });

  test("`-o wide` adds the columns; another format, or a view with no table, is refused", async () => {
    // Mutation: drop the `wide` wiring in `main` → no PID column; accept any value → exit 0.
    expect(await run(["ps", "--daemons", "-o", "wide"])).toEqual({
      code: 0,
      out: "NAME   ENGINE   WHERE   STATE   SESSIONS   PID   PORT   AGE   HOST\n",
      err: "",
    });
    for (const args of [
      ["ps", "-o", "json"],
      ["ps", "-o", "wide", "-q"],
      ["ps", "-o", "wide", "-v"],
      ["ps", "-o", "wide", "--sessions"],
      ["ps", "-o", "wide", "--workloads"],
    ]) {
      const { code, out, err } = await run(args);
      expect([code, out]).toEqual([1, ""]);
      expect(err).toContain("-o wide");
      expect(err).toContain("usage: tentacle ps");
    }
  });

  test("two filters are a usage error, whichever pair", async () => {
    // Mutation: drop one pair from `conflicts` → that pair silently picks one.
    for (const pair of [
      ["--sessions", "--daemons"],
      ["--sessions", "--workloads"],
      ["--daemons", "--workloads"],
    ]) {
      const { code, out, err } = await run(["ps", ...pair]);
      expect(code).toBe(1);
      expect(out).toBe("");
      expect(err).toContain("usage: tentacle ps [--sessions|--daemons|--workloads]");
      expect(err).toContain(pair[0]?.slice(2) ?? "?");
    }
  });

  test("`-q` prints ids only: nothing live ⇒ nothing at all, still exit 0", async () => {
    const { code, out } = await run(["ps", "-q"]);
    expect(code).toBe(0);
    expect(out).toBe("");
  });

  test("`-v` prints the verbose blocks: nothing live ⇒ nothing at all", async () => {
    const { code, out } = await run(["ps", "-v"]);
    expect(code).toBe(0);
    expect(out).toBe("");
  });

  test("`ps --engine docker` without `--workloads` is a USAGE ERROR (never silently ignored)", async () => {
    // Mutation: accept and ignore the flag → the user's filter quietly does
    // nothing and they read a session list as if it were workloads.
    const { code, out, err } = await run(["ps", "--engine", "docker"]);
    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toContain("--engine and --all filter workloads: add --workloads");
    expect(err).toContain("usage: tentacle ps");
  });

  test("`ps --all` without `--workloads` is refused the same way", async () => {
    for (const args of [
      ["ps", "-a"],
      ["ps", "--daemons", "-a"],
    ]) {
      const { code, err } = await run(args);
      expect(code).toBe(1);
      expect(err).toContain("add --workloads");
    }
  });
});

describe("tentacle daemon stop", () => {
  // `daemon stop` IS the SIGTERM path, and win32 has no SIGTERM to send: the
  // source refuses there (pinned by daemon-stop.test.ts's win32 row).
  posixOnly("os")("no daemon for this folder ⇒ exit 0, nothing signalled", async () => {
    const { code, err } = await run(["daemon", "stop"]);
    expect(code).toBe(0);
    expect(err).toContain("no tentacle daemon runs for");
  });

  test("`--path <missing>` is refused before anything", async () => {
    // Mutation: resolve `--path` leniently → a typo'd folder silently stops
    // the cwd's daemon instead.
    const { code, out, err } = await run(["daemon", "stop", "--path", join(dir, "no-such-folder")]);
    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toContain("no-such-folder");
  });

  test("`daemon stop extra` is refused: the command takes no positional", async () => {
    const { code, err } = await run(["daemon", "stop", "extra"]);
    expect(code).toBe(1);
    expect(err).toContain("extra");
  });
});
