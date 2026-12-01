/**
 * `tentacle connect <x>` for an `x` that is no paired computer
 * (docs/feat/ps-how-to-reach.md D6, T8): `connectComputer`'s `explainMissing`
 * seam, `explainConnectTarget`'s bounded gather, and `main`'s wiring of the two.
 * No device is ever dialled: every case stops at the missing record.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MissingComputerError,
  connectComputer,
  connectErrorText,
  forgetComputer,
} from "../src/connect-device.ts";
import { defaultKeyStores } from "../src/connect-keys.ts";
import { USAGE } from "../src/flags.ts";
import { computersDir } from "../src/connect-store.ts";
import { main } from "../src/main.ts";
import { type PsDeps, type PsDial, explainConnectTarget } from "../src/ps-cmd.ts";

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "connect-hint-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const PLAIN =
  "no paired computer named 'dcc0ce' — none yet: run `tentacle pair` on the host, then `tentacle pair '<line>'` here";
const SEE = "\n        see what you can open: tentacle ps";

async function failure(
  configDir: string,
  name: string,
  explainMissing?: (arg: string) => Promise<string | undefined>,
): Promise<string> {
  try {
    await connectComputer(
      name,
      {},
      {
        configDir,
        keys: defaultKeyStores(configDir, "linux"),
        write: () => {},
        startTui: () => Promise.reject(new Error("must not start")),
        ...(explainMissing === undefined ? {} : { explainMissing }),
      },
    );
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "(connected)";
}

describe("connectComputer: a name that is no paired computer (T8)", () => {
  test("the hint IS the error; it is asked about the typed argument", async () => {
    // Mutation: ignore `explainMissing` → today's message.
    const asked: string[] = [];
    const message = await failure(tempDir(), "dcc0ce", async (arg) => {
      asked.push(arg);
      return "dcc0ce is a session in the docker container ssa";
    });
    expect(message).toBe("dcc0ce is a session in the docker container ssa");
    expect(asked).toEqual(["dcc0ce"]);
  });

  test("nothing matches (or the gather fails) → today's line + where to look", async () => {
    // Mutation: drop the `tentacle ps` line, or let the rejection escape → red.
    expect(await failure(tempDir(), "dcc0ce", async () => undefined)).toBe(`${PLAIN}${SEE}`);
    expect(
      await failure(tempDir(), "dcc0ce", () => Promise.reject(new Error("gather broke"))),
    ).toBe(`${PLAIN}${SEE}`);
  });

  test("an unreadable record keeps its own error: never explained", async () => {
    const configDir = tempDir();
    mkdirSync(computersDir(configDir), { recursive: true });
    writeFileSync(join(computersDir(configDir), "bad.json"), "{not json");
    let asked = 0;
    const message = await failure(configDir, "bad", async () => {
      asked++;
      return "a hint";
    });
    expect(message).toEndWith("— left untouched");
    expect(asked).toBe(0);
  });

  test("`forget` keeps the plain message", async () => {
    const configDir = tempDir();
    const forgetting = forgetComputer("dcc0ce", {
      configDir,
      keys: defaultKeyStores(configDir, "linux"),
      write: () => {},
    });
    await expect(forgetting).rejects.toThrow(PLAIN);
    await forgetting.catch((error: Error) => expect(error.message).toBe(PLAIN));
  });
});

/** A configDir with one local daemon record on `cwd`. */
function withDaemon(cwd: string): string {
  const configDir = tempDir();
  mkdirSync(join(configDir, "daemons"), { recursive: true });
  writeFileSync(
    join(configDir, "daemons", "501.json"),
    JSON.stringify({
      v: 1,
      pid: 501,
      host: "127.0.0.1",
      port: 1,
      tls: false,
      cwd,
      startedAt: Date.now() - 1000,
    }),
  );
  return configDir;
}

function psDeps(configDir: string, dial: PsDial): PsDeps & { cwd: string } {
  return {
    configDir,
    workloads: {
      hostFor: () => {
        throw new Error("the hint never asks an engine");
      },
    },
    out: () => {},
    err: () => {},
    now: () => Date.now(),
    home: "/Users/me",
    dim: (text) => text,
    procOf: () => undefined,
    alive: () => true,
    timeoutMs: 20,
    dial,
    cwd: "/Users/me",
  };
}

describe("explainConnectTarget: ps's bounded facts (OD5)", () => {
  /** A daemon that takes the connection and never answers. */
  const hung = (): { dial: PsDial; dialled: () => number } => {
    let count = 0;
    return {
      dial: () => {
        count++;
        return () => new Promise<never>(() => {});
      },
      dialled: () => count,
    };
  };

  test("a daemon that never answers: an id finds nothing, a folder is still named", async () => {
    // Mutation: let the timeout escape / wait unbounded → throws or hangs.
    const configDir = withDaemon("/Users/me/work");
    const daemon = hung();
    const deps = psDeps(configDir, daemon.dial);
    expect(await explainConnectTarget("dcc0ce", deps)).toBeUndefined();
    expect(await explainConnectTarget("~/work", deps)).toBe(
      "~/work is a folder; its daemon is not paired with this computer\n        open it with: tentacle attach ~/work",
    );
    expect(daemon.dialled()).toBe(2);
  });

  test("an argument that is neither id- nor path-shaped dials nothing", async () => {
    // Mutation: drop the `hintable` gate → the daemon is dialled.
    const daemon = hung();
    const deps = psDeps(withDaemon("/Users/me/work"), daemon.dial);
    expect(await explainConnectTarget("blogg", deps)).toBeUndefined();
    expect(daemon.dialled()).toBe(0);
  });
});

describe("`main attach <x>` names what to do", () => {
  async function attach(arg: string): Promise<{ code: number; err: string }> {
    const configDir = tempDir();
    const envKey = "TENTACLE_CONFIG_DIR";
    const saved = process.env[envKey];
    process.env[envKey] = configDir;
    let err = "";
    try {
      const code = await main(["bun", "tentacle", "attach", arg], {
        out: () => {},
        err: (text: string) => {
          err += text;
        },
      });
      return { code, err };
    } finally {
      if (saved === undefined) delete process.env[envKey];
      else process.env[envKey] = saved;
    }
  }

  test("a folder with no daemon names the command; an unknown id points at `ps`", async () => {
    // Mutation: return the picked daemon's URL for a folder with no record →
    // nothing names `tentacle daemon`; make rule 6 an error → the unknown id is
    // refused instead of reaching the workload attach.
    const folder = await attach("/nonexistent/place");
    expect(folder).toEqual({
      code: 1,
      err: `[error] /nonexistent/place has no daemon running — start one: cd /nonexistent/place && tentacle daemon, then retry\nusage: ${USAGE.attach}\n`,
    });
    // An id that fits nothing falls to rule 6, the workload attach — never the
    // daemon refusal a folder-shaped word gets.
    const id = await attach("dcc0ce");
    expect(id.code).toBe(1);
    expect(id.err).not.toContain("has no daemon running");
  });

  test("only our own message keeps its lines; each is still cleaned", () => {
    // Mutation: keep every error's newlines → a remote message forges lines.
    expect(connectErrorText(new Error("a\nforged\u001b[2J"))).not.toContain("\n");
    const own = connectErrorText(new MissingComputerError("x\u001b[2J\n        open it"));
    expect(own).toBe("x [2J\n        open it");
  });
});
