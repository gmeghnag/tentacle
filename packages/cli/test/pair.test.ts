/**
 * `tentacle pair`, driven with an injected clock, random and stdin
 * (docs/feat/device-pairing.md 9d; the plan's 9d test list).
 *
 * The seam that makes this a real test: `sleep` is where a live phone acts. It
 * reads the code out of the payload `pair` just printed and claims the window
 * exactly as 9c's daemon does (the key taken from the channel, never from the
 * claim's input) — so the poll, the prompt and the writes are the real ones and
 * only the waiting is fake.
 *
 * One property per block, each naming its mutation:
 * - the claim's name is printed SANITIZED (mutation: raw print → a `\x1b[2J` in
 *   a device name clears the user's terminal);
 * - `y` writes the registry entry, `N` writes none (mutation: always accept);
 * - the registry is written BEFORE the decision (F3; mutation: swap them — a
 *   `pair` that dies in between leaves a phone that is not paired). Pinned by
 *   the injected `writes` seam, which is the only place the two synchronuous
 *   writes can be observed in order (review round 1, finding 3);
 * - a `y` typed after the window closed pairs nobody (mutation: drop the expiry
 *   check at answer time → a device the phone was told `timeout` for), and the
 *   question is BOUNDED by the window (mutation: await `ask` → hangs);
 * - a wildcard `serve` record expands to this machine's real interfaces when
 *   none are injected, which is what `main` passes (mutation: default to `[]`
 *   → the CLI refuses the `serve` its own hint recommends);
 * - the window's files are gone when `pair` returns, on every path (mutation:
 *   close only on the success path);
 * - nothing reachable → exit 1 with the hint, and NO window opened.
 */
import { afterEach, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { hostname, networkInterfaces, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { projectKey } from "@tentacle/agent";
import {
  addDevice,
  claimPairing,
  deviceIdOf,
  findPairing,
  loadOrCreateIdentity,
  readRegistry,
  writeDaemonRecord,
  writePairingDecision,
} from "@tentacle/daemon";
import { encodeBase64Url } from "@tentacle/protocol";
import { pairingSas } from "@tentacle/transport/noise";
import { PQ_CLAIM, computerPqIdOf } from "../../daemon/test/support/pq.ts";
import type { InterfaceEntry } from "../src/pair-addresses.ts";
import {
  PAIR_POLL_MS,
  type PairReview,
  type PairShow,
  type PairTimer,
  type PairWrites,
  newPairingCode,
  pairCommand,
  pairPrompt,
  pairTargetOf,
} from "../src/pair.ts";
import { createVoice } from "../src/say.ts";

/** The folder `pair` targets (`--project`), whose live `serve` record it pairs with. */
const PROJECT_DIR = "/elsewhere";
const PROJECT_KEY = projectKey(PROJECT_DIR);

const LAN: readonly InterfaceEntry[] = [
  { address: "203.0.113.8", family: "IPv4", internal: false },
];

const dirs: string[] = [];
const newDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "pair-cmd-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A live daemon record, so `pair` has an address to publish. */
const recordServing = (configDir: string, port = 4000): void => {
  const written = writeDaemonRecord(configDir, {
    pid: process.pid,
    host: "0.0.0.0",
    port,
    tls: false,
    cwd: PROJECT_DIR,
    startedAt: 1,
  });
  if (!written.ok) throw new Error(written.reason);
};

interface PairRun {
  readonly code: number;
  readonly out: readonly string[];
  readonly err: readonly string[];
  readonly addresses: readonly string[];
  readonly payload: string;
}

const payloadCode = (payload: string): string => /[?&]c=([A-Z0-9]{10})/.exec(payload)?.[1] ?? "";
const key32 = (fill: number): Uint8Array => new Uint8Array(32).fill(fill);

/**
 * Run `pair`; `phone` is called once with the payload it printed, so it can
 * claim the window exactly as a real daemon would (and read the code).
 */
async function runPair(input: {
  readonly configDir: string;
  readonly answer?: string;
  readonly extraAddresses?: readonly string[];
  readonly ttlMs?: number;
  readonly name?: string;
  readonly writes?: PairWrites;
  /** A timer that replaces the default (the prompt's bound). */
  readonly timer?: (ms: number) => PairTimer;
  /** The human answers this long after the prompt (the window can expire first). */
  readonly lateAnswerMs?: number;
  readonly phone?: (payload: string) => void;
  readonly signalled?: (cleanup: () => void) => (() => void) | undefined;
  /** The config file's `relay` section (the offline path's switch). */
  readonly relay?: { readonly enabled?: boolean; readonly url?: string };
  /** This project's daemon store (the offline path's `relay.json` + lock). */
  readonly storeDir?: string;
  /** The review computer's grant (docs/feat/review-pairing-code.md). */
  readonly review?: PairReview;
}): Promise<PairRun> {
  const out: string[] = [];
  const err: string[] = [];
  let claimed = false;
  const code = await pairCommand({
    say: createVoice({ colour: false }),
    projectDir: PROJECT_DIR,
    configDir: input.configDir,
    interfaces: LAN,
    ...(input.relay !== undefined ? { relay: input.relay } : {}),
    ...(input.storeDir !== undefined ? { storeDir: input.storeDir } : {}),
    ...(input.extraAddresses !== undefined ? { extraAddresses: input.extraAddresses } : {}),
    ...(input.ttlMs !== undefined ? { ttlMs: input.ttlMs } : {}),
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.writes !== undefined ? { writes: input.writes } : {}),
    ...(input.review !== undefined ? { review: input.review } : {}),
    ...(input.timer !== undefined ? { timer: input.timer } : {}),
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    ...(input.answer !== undefined
      ? {
          ask: async () => {
            if (input.lateAnswerMs !== undefined) {
              await Bun.sleep(input.lateAnswerMs);
            }
            return input.answer ?? "";
          },
        }
      : {}),
    ...(input.signalled !== undefined ? { exitHooks: input.signalled } : {}),
    pollMs: PAIR_POLL_MS,
    // The only fake: waiting. The first call is the phone's moment.
    sleep: async () => {
      if (!claimed) {
        claimed = true;
        input.phone?.(out[0] ?? "");
      }
    },
  });
  const payload = out[0] ?? "";
  return {
    code,
    out,
    err,
    payload,
    addresses: [...payload.matchAll(/[?&]a=([^&]*)/g)].map((m) =>
      decodeURIComponent((m[1] ?? "").trim()),
    ),
  };
}

/** The session file names left in the pairing dir (the window's own files). */
const pairingFiles = (configDir: string): string[] => {
  try {
    return readdirSync(join(configDir, "devices", "pairing")).sort();
  } catch {
    return [];
  }
};

describe("the code", () => {
  test("is 10 Crockford base32 characters", () => {
    expect(newPairingCode((n) => new Uint8Array(n).fill(0))).toBe("0000000000");
    expect(newPairingCode((n) => new Uint8Array(n).fill(31))).toBe("ZZZZZZZZZZ");
  });

  test("takes each byte's low five bits, so no modulo bias shrinks the space", () => {
    // 0xe1 & 31 = 1: the high bits are discarded, all 32 symbols stay reachable.
    expect(newPairingCode((n) => new Uint8Array(n).fill(0b11100001))).toBe("1111111111");
    expect(newPairingCode((n) => new Uint8Array(n).fill(0b10100011))).toBe("3333333333");
  });
});

describe("the prompt", () => {
  test("carries the name, the PROJECT and the grouped compare code", () => {
    expect(pairPrompt("iPhone", "123456", "assistant")).toBe(
      "\n'iPhone' wants to join assistant.\nCheck the phone shows 123 456\nAdd it? [y/N] ",
    );
  });

  test("a control character in the name cannot reach the terminal (mutation: raw print)", () => {
    const prompt = pairPrompt("evil\x1b[2Jname\x07", "123456", "pro\x1bject");
    expect(prompt).not.toContain("\x1b");
    expect(prompt).not.toContain("\x07");
    expect(prompt).toContain("evil");
  });
});

describe("nothing reachable", () => {
  test("no live serve in the target folder and the relay off: exit 1 with the start hint, NO window (Owner Q6)", async () => {
    const configDir = newDir();
    const run = await runPair({ configDir, relay: { enabled: false } });
    expect(run.code).toBe(1);
    expect(run.err.join("")).toContain(
      `No \`tentacle daemon\` is running in ${resolve(PROJECT_DIR)} — start it there first`,
    );
    // A window left behind would be one a daemon could still find.
    expect(pairingFiles(configDir)).toEqual([]);
    expect(run.out).toEqual([]);
  });

  test("a serve of ANOTHER folder does not count (mutation: pick any live record)", async () => {
    const configDir = newDir();
    writeDaemonRecord(configDir, {
      pid: process.pid,
      host: "0.0.0.0",
      port: 4001,
      tls: false,
      cwd: "/u/assistant",
      startedAt: 1,
    });
    const run = await runPair({ configDir, relay: { enabled: false } });
    expect(run.code).toBe(1);
    expect(run.err.join("")).toContain("No `tentacle daemon` is running");
    expect(pairingFiles(configDir)).toEqual([]);
  });

  test("a STALE record of the folder (no heartbeat) is not offered (F6)", async () => {
    const configDir = newDir();
    recordServing(configDir);
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(join(configDir, "daemons", `${process.pid}.json`), old, old);
    const run = await runPair({ configDir, relay: { enabled: false } });
    expect(run.code).toBe(1);
    expect(run.err.join("")).toContain("No `tentacle daemon` is running");
  });

  test("the folder's serve binds loopback with no address: exit 1 with the reachability hint", async () => {
    const configDir = newDir();
    writeDaemonRecord(configDir, {
      pid: process.pid,
      host: "127.0.0.1",
      port: 4000,
      tls: false,
      cwd: PROJECT_DIR,
      startedAt: 1,
    });
    const run = await runPair({ configDir });
    expect(run.code).toBe(1);
    expect(run.err.join("")).toContain("daemon --host 0.0.0.0");
    expect(pairingFiles(configDir)).toEqual([]);
  });
});

describe("one project per QR (docs/feat/mobile-projects.md §5 — the repro's (4), inverted)", () => {
  test("pair in P prints ONLY P's addresses, its `/s/<serveId>/e2e` form, and `p=<label>`", async () => {
    // Mutation: publish every live record → Q's addresses join the QR.
    const configDir = newDir();
    writeDaemonRecord(configDir, {
      pid: process.pid,
      host: "0.0.0.0",
      port: 4000,
      tls: false,
      cwd: PROJECT_DIR,
      startedAt: 1,
      serveId: "AAAAAAAAAAAAAAAAAAAAAA",
      addresses: ["wss://relay.example/d/AAAAAAAAAAAAAAAAAAAAAA/e2e"],
    });
    // A sibling serve of another project, same computer, same config dir.
    writeDaemonRecord(configDir, {
      pid: process.ppid,
      host: "0.0.0.0",
      port: 4001,
      tls: false,
      cwd: "/u/assistant",
      startedAt: 2,
      serveId: "BBBBBBBBBBBBBBBBBBBBBB",
      addresses: ["wss://relay.example/d/BBBBBBBBBBBBBBBBBBBBBB/e2e"],
    });
    const run = await runPair({ configDir, ttlMs: 0 });
    expect(run.addresses).toEqual([
      "ws://203.0.113.8:4000/s/AAAAAAAAAAAAAAAAAAAAAA/e2e",
      "wss://relay.example/d/AAAAAAAAAAAAAAAAAAAAAA/e2e",
    ]);
    expect(run.payload).toContain("&p=elsewhere");
  });

  test("the window is opened for THAT project: another project's serve cannot find it", async () => {
    const configDir = newDir();
    recordServing(configDir);
    let mine: string | undefined;
    let theirs: string | undefined;
    await runPair({
      configDir,
      ttlMs: 300,
      phone: (payload) => {
        mine = findPairing(configDir, { project: PROJECT_KEY, code: payloadCode(payload) })?.sid;
        theirs = findPairing(configDir, {
          project: projectKey("/u/assistant"),
          code: payloadCode(payload),
        })?.sid;
      },
    });
    expect(mine).toBeDefined();
    expect(theirs).toBeUndefined();
  });
});

describe("the payload", () => {
  test("names the computer, carries the key and every reachable address", async () => {
    const configDir = newDir();
    recordServing(configDir);
    const run = await runPair({ configDir, ttlMs: 0 });
    expect(run.addresses).toEqual(["ws://203.0.113.8:4000/e2e"]);
    expect(run.payload).toStartWith("tentacle://pair?v=3&k=");
    // `q=` pins the fingerprint of the ML-DSA key this computer signs with.
    expect(run.payload).toContain(`&q=${encodeBase64Url(await computerPqIdOf(configDir))}&`);
    // No --name: the identity is created with this machine's hostname.
    expect(run.payload).toContain(`n=${encodeURIComponent(hostname())}`);
    expect(payloadCode(run.payload)).toMatch(/^[0-9A-Z]{10}$/);
  });

  test("--name names a new identity, and is NOT silently applied to an existing one", async () => {
    const created = newDir();
    recordServing(created);
    const first = await runPair({ configDir: created, name: "gabriel-laptop", ttlMs: 0 });
    expect(first.payload).toContain(`n=${encodeURIComponent("gabriel-laptop")}`);
    // A second pair with another name keeps the identity's (a phone that pinned
    // this computer's name must not see it change under it).
    const second = await runPair({ configDir: created, name: "renamed", ttlMs: 0 });
    expect(second.payload).toContain(`n=${encodeURIComponent("gabriel-laptop")}`);
    expect(second.err.join("")).toContain("already named");
  });

  test("--address is appended after the daemon's own", async () => {
    const configDir = newDir();
    recordServing(configDir);
    const run = await runPair({
      configDir,
      ttlMs: 0,
      extraAddresses: ["ws://relay.test:8443/e2e"],
    });
    expect(run.addresses).toEqual(["ws://203.0.113.8:4000/e2e", "ws://relay.test:8443/e2e"]);
  });

  test("an --address a phone cannot dial is refused before a window opens", async () => {
    const configDir = newDir();
    recordServing(configDir);
    const run = await runPair({ configDir, extraAddresses: ["https://example.test/"] });
    // A bad `--address` is a usage error (exit 2), said as `Error ·` with the reason under it.
    expect(run.code).toBe(2);
    expect(run.err.join("")).toContain(
      "is not an address a phone can dial\n  ⎿ a ws(s) URL ending in /e2e",
    );
    expect(pairingFiles(configDir)).toEqual([]);
  });
});

describe("the human's answer", () => {
  test("the prompt carries the CLAIM's name and the SAS from both keys", async () => {
    // The one check that defeats a photographed QR: the terminal must show the
    // compare code computed from THIS computer's key and the key the channel
    // authenticated — not one from the claim (mutation: print the claim's `sas`
    // field, or none → the human has nothing to compare).
    const configDir = newDir();
    recordServing(configDir);
    const deviceKey = key32(21);
    const identity = loadOrCreateIdentity(configDir, { name: "gabriel-laptop" });
    const expected = identity.ok
      ? pairingSas(
          identity.identity.publicKey,
          PQ_CLAIM.computerPqId,
          deviceKey,
          PQ_CLAIM.devicePqId,
        )
      : "?";
    const prompts: string[] = [];
    const out: string[] = [];
    const code = await pairCommand({
      say: createVoice({ colour: false }),
      projectDir: PROJECT_DIR,
      configDir,
      interfaces: LAN,
      out: (text) => out.push(text),
      err: () => {},
      ask: async (prompt) => {
        prompts.push(prompt);
        return "y";
      },
      sleep: async () => {
        const pairingCode = /[?&]c=([A-Z0-9]{10})/.exec(out[0] ?? "")?.[1];
        if (pairingCode === undefined) return;
        const sid = findPairing(configDir, { project: PROJECT_KEY, code: pairingCode })?.sid;
        if (sid === undefined) return;
        claimPairing(configDir, {
          ...PQ_CLAIM,
          project: PROJECT_KEY,
          sid,
          deviceKey,
          name: "iPhone di Gabriel",
        });
      },
    });
    expect(code).toBe(0);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("iPhone di Gabriel");
    // Grouped as the mockup shows it, and equal to the independent computation.
    expect(prompts[0]).toContain(`${expected.slice(0, 3)} ${expected.slice(3)}`);
  });

  test("y writes the registry entry, and the decision says accepted", async () => {
    const configDir = newDir();
    recordServing(configDir);
    const deviceKey = key32(7);
    const run = await runPair({
      configDir,
      answer: "y",
      phone: (payload) => {
        const sid = findPairing(configDir, {
          project: PROJECT_KEY,
          code: payloadCode(payload),
        })?.sid;
        if (sid === undefined) throw new Error("no window to claim");
        const claimed = claimPairing(configDir, {
          ...PQ_CLAIM,
          project: PROJECT_KEY,
          sid,
          deviceKey,
          name: "iPhone di Gabriel",
        });
        if (!claimed.ok) throw new Error(claimed.reason);
      },
    });
    expect(run.code).toBe(0);
    const registry = readRegistry(configDir);
    expect(registry.ok).toBe(true);
    expect(registry.ok ? registry.registry.devices.map((d) => d.name) : []).toEqual([
      "iPhone di Gabriel",
    ]);
    expect(registry.ok ? registry.registry.devices[0]?.id : "").toBe(deviceIdOf(deviceKey));
    // The entry opens THIS project only (docs/feat/mobile-projects.md §1).
    expect(registry.ok ? registry.registry.devices[0]?.project : undefined).toEqual({
      key: PROJECT_KEY,
      cwd: PROJECT_DIR,
    });
    expect(run.out.join("")).toContain(deviceIdOf(deviceKey));
    expect(run.out.join("")).toContain("project elsewhere");
  });

  test("N writes NO entry (mutation: always accept)", async () => {
    const configDir = newDir();
    recordServing(configDir);
    const run = await runPair({
      configDir,
      answer: "n",
      phone: (payload) => {
        const sid = findPairing(configDir, {
          project: PROJECT_KEY,
          code: payloadCode(payload),
        })?.sid;
        if (sid === undefined) throw new Error("no window to claim");
        claimPairing(configDir, {
          ...PQ_CLAIM,
          project: PROJECT_KEY,
          sid,
          deviceKey: key32(9),
          name: "stranger",
        });
      },
    });
    expect(run.code).toBe(130);
    const registry = readRegistry(configDir);
    expect(registry.ok ? registry.registry.devices : []).toEqual([]);
    expect(run.err.join("")).toContain("Not paired");
  });

  test("with no terminal the claim is DECLINED, never auto-accepted", async () => {
    const configDir = newDir();
    recordServing(configDir);
    // `answer` omitted ⇒ no `ask` seam ⇒ nobody can confirm (decision 2).
    const run = await runPair({
      configDir,
      phone: (payload) => {
        const sid = findPairing(configDir, {
          project: PROJECT_KEY,
          code: payloadCode(payload),
        })?.sid;
        if (sid === undefined) throw new Error("no window to claim");
        claimPairing(configDir, {
          ...PQ_CLAIM,
          project: PROJECT_KEY,
          sid,
          deviceKey: key32(3),
          name: "phone",
        });
      },
    });
    expect(run.code).toBe(1);
    const registry = readRegistry(configDir);
    expect(registry.ok ? registry.registry.devices : []).toEqual([]);
    expect(run.err.join("")).toContain(
      "Error · A device is trying to pair\n  ⎿ no terminal to confirm it",
    );
  });
});

describe("the window's files", () => {
  test("are gone when pair returns, whatever the answer (mutation: close only on success)", async () => {
    for (const answer of ["y", "n"]) {
      const configDir = newDir();
      recordServing(configDir);
      const run = await runPair({
        configDir,
        answer,
        phone: (payload) => {
          const sid = findPairing(configDir, {
            project: PROJECT_KEY,
            code: payloadCode(payload),
          })?.sid;
          if (sid === undefined) throw new Error("no window to claim");
          claimPairing(configDir, {
            ...PQ_CLAIM,
            project: PROJECT_KEY,
            sid,
            deviceKey: key32(4),
            name: "phone",
          });
        },
      });
      expect(run.code).toBe(answer === "y" ? 0 : 130);
      expect(pairingFiles(configDir)).toEqual([]);
    }
  });

  test("an interrupted pair closes its window (F2: the exit hook really fires)", async () => {
    const configDir = newDir();
    recordServing(configDir);
    const hooks: (() => void)[] = [];
    const run = await runPair({
      configDir,
      ttlMs: 0,
      signalled: (cleanup) => {
        hooks.push(cleanup);
        return () => {};
      },
    });
    expect(run.code).toBe(1); // expired
    expect(hooks).toHaveLength(1);
    // An expiry already used the hook's effect; a second call is idempotent.
    hooks[0]?.();
    expect(pairingFiles(configDir)).toEqual([]);
  });

  test("expiry with no claim says so and pairs nobody", async () => {
    const configDir = newDir();
    recordServing(configDir);
    const run = await runPair({ configDir, ttlMs: 0 });
    expect(run.code).toBe(1);
    expect(run.err.join("")).toContain("expired");
    const registry = readRegistry(configDir);
    expect(registry.ok ? registry.registry.devices : []).toEqual([]);
  });
});

describe("a 'yes' that cannot be recorded", () => {
  test("pairs nobody, says why, and leaves the unreadable registry byte-for-byte alone", async () => {
    // The human said yes but the phone cannot be written down: it must not be
    // reported paired (mutation: ignore `addDevice`'s result → a phone the
    // registry never held is announced as paired, and F14's refusal is lost).
    const configDir = newDir();
    recordServing(configDir);
    mkdirSync(join(configDir, "devices"), { recursive: true, mode: 0o700 });
    writeFileSync(join(configDir, "devices", "registry.json"), "{ not json", { mode: 0o600 });
    const run = await runPair({
      configDir,
      answer: "y",
      phone: (payload) => {
        const sid = findPairing(configDir, {
          project: PROJECT_KEY,
          code: payloadCode(payload),
        })?.sid;
        if (sid === undefined) throw new Error("no window to claim");
        claimPairing(configDir, {
          ...PQ_CLAIM,
          project: PROJECT_KEY,
          sid,
          deviceKey: key32(8),
          name: "phone",
        });
      },
    });
    expect(run.code).toBe(1);
    expect(run.err.join("")).toContain("device registry");
    expect(run.out.join("")).not.toContain("Paired");
    expect(readFileSync(join(configDir, "devices", "registry.json"), "utf8")).toBe("{ not json");
  });
});

describe("the addresses of THIS machine (review round 1, finding 1)", () => {
  test("a loopback serve with a relay address pairs at all — the zero-config case", async () => {
    // docs/feat/mobile-relay.md R5b, the gap the plan's Preconditions names: the
    // DEFAULT bind is `--host 127.0.0.1` (a loopback record contributes no
    // bind-derived address), so with the relay's `/d/<id>/e2e` sitting in the
    // record's `addresses` the QR must carry it. Red before R5b: `pair` refused
    // with REACHABLE_HINT, i.e. the relay existed and no phone could pair.
    const configDir = newDir();
    const relay = "wss://relay.tentacle.so/d/AbCdEfGhIjKlMnOpQrStUv/e2e";
    writeDaemonRecord(configDir, {
      pid: process.pid,
      host: "127.0.0.1",
      port: 4000,
      tls: false,
      cwd: PROJECT_DIR,
      startedAt: 1,
      addresses: [relay],
    });
    // `ttlMs: 0`: the window expires at once (no phone claims it here); the
    // payload is printed BEFORE that, which is where the addresses are.
    const run = await runPair({ configDir, ttlMs: 0 });
    expect(run.addresses).toEqual([relay]);
    expect(run.err.join("")).not.toContain("daemon --host 0.0.0.0");
  });

  test("direct addresses come first, the relay LAST (the order the phone tries)", async () => {
    const configDir = newDir();
    const relay = "wss://relay.tentacle.so/d/AbCdEfGhIjKlMnOpQrStUv/e2e";
    writeDaemonRecord(configDir, {
      pid: process.pid,
      host: "0.0.0.0",
      port: 4000,
      tls: false,
      cwd: PROJECT_DIR,
      startedAt: 1,
      addresses: [relay],
    });
    const run = await runPair({ configDir, ttlMs: 0 });
    // The LAN address this machine's injected `LAN` interface implies, then the
    // relay: R6's stagger prefers direct paths and falls back to the relay.
    expect(run.addresses).toEqual(["ws://203.0.113.8:4000/e2e", relay]);
  });

  test("a wildcard record expands to the real interfaces when none are injected", async () => {
    // `main` injects nothing, so the DEFAULT is what a user gets: a `0.0.0.0`
    // serve — the very configuration REACHABLE_HINT recommends — must yield
    // addresses. Read the machine's own IPv4 addresses straight from `os`, not
    // through the helper `pair` uses, so the two are independent (mutation:
    // default `interfaces` to `[]` → the payload carries only `--address`, or
    // `pair` refuses outright).
    const v4 = Object.values(networkInterfaces())
      .flat()
      .filter((entry) => entry !== undefined && entry.family === "IPv4" && !entry.internal)
      .map((entry) => entry?.address ?? "");
    if (v4.length === 0) {
      // A machine with no LAN address has nothing to expand; the refusal is the
      // right answer there and `pair-addresses.test.ts` owns the rule itself.
      return;
    }
    const configDir = newDir();
    recordServing(configDir, 4321);
    const out: string[] = [];
    const code = await pairCommand({
      say: createVoice({ colour: false }),
      projectDir: PROJECT_DIR,
      configDir,
      ttlMs: 0,
      out: (text) => out.push(text),
      err: () => {},
      sleep: async () => {},
    });
    expect(code).toBe(1); // expired, no claim — but only AFTER printing a payload
    const printed = decodeURIComponent(out.join(""));
    for (const address of v4) {
      expect(printed).toContain(`ws://${address}:4321/e2e`);
    }
  });
});

describe("a 'y' that arrives after the window closed (review round 1, finding 2)", () => {
  test("pairs nobody, and tells the daemon the answer is DECLINED", async () => {
    // The daemon has already told the phone `timeout` at expiry; a `pair` that
    // still writes the registry leaves a device the phone thinks failed
    // (mutation: drop the expiry check at answer time → exit 0 and one device).
    const configDir = newDir();
    recordServing(configDir);
    const decisions: boolean[] = [];
    let adds = 0;
    const run = await runPair({
      configDir,
      ttlMs: 300,
      writes: {
        add: (device) => {
          adds++;
          return addDevice(configDir, device);
        },
        decide: (accepted) => {
          decisions.push(accepted);
          return { ok: true };
        },
      },
      answer: "y",
      lateAnswerMs: 450,
      phone: (payload) => {
        const sid = findPairing(configDir, {
          project: PROJECT_KEY,
          code: payloadCode(payload),
        })?.sid;
        if (sid === undefined) throw new Error("no window to claim");
        claimPairing(configDir, {
          ...PQ_CLAIM,
          project: PROJECT_KEY,
          sid,
          deviceKey: key32(9),
          name: "late",
        });
      },
    });
    expect(run.code).toBe(1);
    expect(adds).toBe(0);
    expect(decisions).toEqual([false]);
    const registry = readRegistry(configDir);
    expect(registry.ok ? registry.registry.devices : []).toEqual([]);
  });

  test("the CLOCK alone refuses a late 'y', with a timer that never fires", async () => {
    // The other guard, on its own: a `y` typed after `expiresAt` is refused even
    // when nothing interrupted the prompt (mutation: drop the `io.now() >=
    // expiresAt` check → exit 0, one device, and the phone was told `timeout`).
    const configDir = newDir();
    recordServing(configDir);
    const decisions: boolean[] = [];
    let adds = 0;
    const run = await runPair({
      configDir,
      // The window is real (the first poll finds the claim) and the human
      // answers well after it closes. The window must outlast the setup before
      // the first poll (on win32 a 50 ms window had expired by then: the pair
      // ended «expired without being used» and never asked).
      ttlMs: 300,
      answer: "y",
      lateAnswerMs: 450,
      // A timer that never fires: only the clock check can stop this pair.
      timer: () => ({ elapsed: new Promise<void>(() => {}), cancel: () => {} }),
      writes: {
        add: (device) => {
          adds++;
          return addDevice(configDir, device);
        },
        decide: (accepted) => {
          decisions.push(accepted);
          return { ok: true };
        },
      },
      phone: (payload) => {
        const sid = findPairing(configDir, {
          project: PROJECT_KEY,
          code: payloadCode(payload),
        })?.sid;
        if (sid === undefined) throw new Error("no window to claim");
        claimPairing(configDir, {
          ...PQ_CLAIM,
          project: PROJECT_KEY,
          sid,
          deviceKey: key32(17),
          name: "late",
        });
      },
    });
    expect(run.code).toBe(1);
    expect(adds).toBe(0);
    expect(decisions).toEqual([false]);
    expect(run.err.join("")).toContain("expired before you answered");
  });

  test("a prompt nobody answers does not hold pair past the window", async () => {
    // The same rule from the other side: the question is BOUNDED, so a claim
    // whose human walked away releases the terminal at the expiry instead of
    // blocking `pair` forever (mutation: await `ask` unbounded → this never
    // returns; the 5 s `Promise.race` is what keeps the suite from hanging).
    const configDir = newDir();
    recordServing(configDir);
    const out: string[] = [];
    let claimed = false;
    const code = await Promise.race([
      pairCommand({
        say: createVoice({ colour: false }),
        projectDir: PROJECT_DIR,
        configDir,
        interfaces: LAN,
        ttlMs: 300,
        out: (text) => out.push(text),
        err: () => {},
        ask: () => new Promise<string>(() => {}),
        sleep: async () => {
          if (claimed) return;
          const sid = findPairing(configDir, {
            project: PROJECT_KEY,
            code: payloadCode(out[0] ?? ""),
          })?.sid;
          if (sid === undefined) return;
          claimed = claimPairing(configDir, {
            ...PQ_CLAIM,
            project: PROJECT_KEY,
            sid,
            deviceKey: key32(6),
            name: "away",
          }).ok;
        },
      }),
      Bun.sleep(5_000).then(() => "hung" as const),
    ]);
    // A claim really was made, so the prompt really was reached.
    expect(claimed).toBe(true);
    expect(code).toBe(1);
    const registry = readRegistry(configDir);
    expect(registry.ok ? registry.registry.devices : []).toEqual([]);
  });
});

describe("the write ORDER (F3; review round 1, finding 3)", () => {
  test("the registry holds the key BEFORE the decision is written", async () => {
    // F3's whole point: a `pair` that dies between the two writes must leave a
    // PAIRED phone (the daemon accepts a claim whose key the registry holds),
    // never a decision with no device behind it. Both writes are synchronous
    // and the window is deleted on the way out, so only the `writes` seam can
    // see the order (mutation: swap the two calls in `answerClaim` → the
    // decision is written for a registry that is still empty).
    const configDir = newDir();
    recordServing(configDir);
    const deviceKey = key32(31);
    const order: string[] = [];
    let registryAtDecision: readonly string[] | undefined;
    let claimSid = "";
    const run = await runPair({
      configDir,
      answer: "y",
      writes: {
        add: (device) => {
          order.push("add");
          return addDevice(configDir, device);
        },
        decide: (accepted) => {
          order.push("decide");
          const registry = readRegistry(configDir);
          registryAtDecision = registry.ok ? registry.registry.devices.map((d) => d.id) : [];
          return writePairingDecision(configDir, claimSid, accepted);
        },
      },
      phone: (payload) => {
        const sid = findPairing(configDir, {
          project: PROJECT_KEY,
          code: payloadCode(payload),
        })?.sid;
        if (sid === undefined) throw new Error("no window to claim");
        claimSid = sid;
        claimPairing(configDir, {
          ...PQ_CLAIM,
          project: PROJECT_KEY,
          sid,
          deviceKey,
          name: "iPhone",
        });
      },
    });
    expect(run.code).toBe(0);
    expect(order).toEqual(["add", "decide"]);
    // The property, not just the call order: at the moment the decision is
    // written, the key it accepts is already authorised.
    expect(registryAtDecision).toEqual([deviceIdOf(deviceKey)]);
  });
});

describe("the seams a host drives (docs/feat/remote-access-pair.md S1.1)", () => {
  /** A `writes` spy: what a cancelled window wrote (and what it did not). */
  const spyWrites = () => {
    const added: string[] = [];
    const decided: boolean[] = [];
    const writes: PairWrites = {
      add: (device) => {
        added.push(device.name);
        return { ok: false, path: "/dev/null", reason: "the spy adds nothing" };
      },
      decide: (accepted) => {
        decided.push(accepted);
        return { ok: true };
      },
    };
    return { writes, added, decided };
  };

  test("a signal aborted during the wait cancels: exit 1, the window is gone, nothing paired", async () => {
    // Mutation: ignore `signal` → the wait runs to the window's expiry and the
    // answer is the expiry line (`the code expired without being used`).
    const configDir = newDir();
    recordServing(configDir);
    const out: string[] = [];
    const err: string[] = [];
    const controller = new AbortController();
    controller.abort();
    const exitHooksCalls: number[] = [];
    const code = await pairCommand({
      say: createVoice({ colour: false }),
      projectDir: PROJECT_DIR,
      configDir,
      interfaces: LAN,
      ttlMs: 300,
      pollMs: 5,
      signal: controller.signal,
      out: (text) => out.push(text),
      err: (text) => err.push(text),
      ask: async () => "y",
      exitHooks: (cleanup) => {
        exitHooksCalls.push(1);
        return () => {};
      },
      sleep: async () => {
        await Bun.sleep(5);
      },
    });
    expect(code).toBe(130);
    expect(err.join("")).toContain("Pairing cancelled");
    expect(err.join("")).not.toContain("expired");
    // The `finally` still did its job: nothing of the window survives.
    expect(pairingFiles(configDir)).toEqual([]);
    expect(exitHooksCalls).toHaveLength(1);
  });

  test("a signal aborted WHILE asking writes the decline and adds nothing", async () => {
    // Mutation: skip `refuse` on the abort path → a waiting daemon keeps the
    // phone at `waiting` until the window expires. Mutation: drop
    // `aborted.promise` from the race → the cancel is answered by the window
    // instead, so `err` is the EXPIRY line (review round 1, finding 1): the
    // short `ttlMs` below makes that mutant end within the test.
    const configDir = newDir();
    recordServing(configDir);
    const spy = spyWrites();
    const controller = new AbortController();
    const out: string[] = [];
    const err: string[] = [];
    let asked = 0;
    const code = await pairCommand({
      say: createVoice({ colour: false }),
      projectDir: PROJECT_DIR,
      configDir,
      interfaces: LAN,
      ttlMs: 500,
      pollMs: PAIR_POLL_MS,
      signal: controller.signal,
      writes: spy.writes,
      out: (text) => out.push(text),
      err: (text) => err.push(text),
      ask: async () => {
        asked += 1;
        controller.abort(); // cancelled with the question on screen
        return await new Promise<string>(() => {}); // the human never answers
      },
      sleep: async () => {
        const sid = findPairing(configDir, {
          project: PROJECT_KEY,
          code: payloadCode(out[0] ?? ""),
        })?.sid;
        if (sid === undefined) return;
        claimPairing(configDir, {
          ...PQ_CLAIM,
          project: PROJECT_KEY,
          sid,
          deviceKey: key32(9),
          name: "iPhone",
        });
      },
    });
    expect(asked).toBe(1);
    expect(code).toBe(130);
    expect(spy.decided).toEqual([false]);
    expect(spy.added).toEqual([]);
    // The cancel ends the question NOW: the expiry line here would mean the
    // window (not the cancel) answered it.
    expect(err.at(-1)).toBe("Pairing cancelled\n");
    expect(err.some((line) => line.includes("expired before you answered"))).toBe(false);
  });

  test("`show` takes the QR, the payload and the facts; out/err get none of them", async () => {
    // Mutation: also write the payload to `out`/`err` → a TUI writes into a
    // terminal Ink owns (AGENTS §7), and the frame is corrupted.
    const configDir = newDir();
    recordServing(configDir);
    const shown: PairShow[] = [];
    const out: string[] = [];
    const err: string[] = [];
    const code = await pairCommand({
      say: createVoice({ colour: false }),
      projectDir: PROJECT_DIR,
      configDir,
      interfaces: LAN,
      ttlMs: 5,
      pollMs: 5,
      qr: true,
      show: (view) => shown.push(view),
      out: (text) => out.push(text),
      err: (text) => err.push(text),
      sleep: async () => {
        await Bun.sleep(5);
      },
    });
    expect(code).toBe(1); // it expired: nobody claimed it
    expect(shown).toHaveLength(1);
    const view = shown[0];
    if (view === undefined) throw new Error("no view");
    expect(view.payload).toContain("tentacle://");
    expect(view.qr).toContain("\u2588"); // the QR really was rendered
    expect(view.label).toBe("elsewhere");
    // The serve's own record, verbatim (no host `resolve`).
    expect(view.cwd).toBe(PROJECT_DIR);
    expect(view.expiresAt).toBeGreaterThan(Date.now() - 1_000);
    // No QR, no payload, no instruction line reached the terminal's writers.
    const written = [...out, ...err].join("");
    expect(written).not.toContain(view.payload);
    expect(written).not.toContain("\u2588");
    expect(written).not.toContain("scan the code");
  });

  test("`requireLive` with no live record refuses and takes no store lock", async () => {
    // Mutation: fall through to the offline path → the daemon that holds
    // `storeDir`'s lock would find it taken by its own `--pair`.
    const configDir = newDir();
    const storeDir = newDir();
    const err: string[] = [];
    const code = await pairCommand({
      say: createVoice({ colour: false }),
      projectDir: PROJECT_DIR,
      configDir,
      interfaces: LAN,
      requireLive: true,
      relay: { enabled: true, url: "wss://relay.example/e2e" },
      storeDir,
      out: () => {},
      err: (text) => err.push(text),
    });
    expect(code).toBe(1);
    expect(err.join("")).toContain("this daemon's record is not readable");
    expect(err.join("")).toContain("tentacle pair");
    expect(readdirSync(storeDir)).toEqual([]); // no `.lock`, no `relay.json`
    expect(pairingFiles(configDir)).toEqual([]);
  });
});

describe("the review computer's grant (docs/feat/review-pairing-code.md)", () => {
  const CODE = "K7M2QX9AB3";
  const claimOn = (configDir: string, payload: string, deviceKey: Uint8Array) => {
    const sid = findPairing(configDir, { project: PROJECT_KEY, code: payloadCode(payload) })?.sid;
    if (sid === undefined) throw new Error("no window to claim");
    const claimed = claimPairing(configDir, {
      ...PQ_CLAIM,
      project: PROJECT_KEY,
      sid,
      deviceKey,
      name: "Reviewer iPhone",
    });
    if (!claimed.ok) throw new Error(claimed.reason);
    return sid;
  };

  test("a valid grant auto-accepts with NO ask: reserve, registry, decision, one audit line", async () => {
    // Red today: with no terminal the claim is DECLINED (`pair.no_terminal`).
    // Mutation: let `answerClaim` auto-accept whenever `ask` is absent → (d) red.
    const configDir = newDir();
    recordServing(configDir);
    const order: string[] = [];
    const reserved: { id: string; name: string }[] = [];
    const deviceKey = key32(5);
    let sid = "";
    const run = await runPair({
      configDir,
      review: {
        code: CODE,
        expiresAt: Date.now() + 60_000,
        accept: (claim) => {
          order.push("reserve");
          reserved.push(claim);
          return true;
        },
      },
      writes: {
        add: (device) => {
          order.push("registry");
          return addDevice(configDir, device);
        },
        decide: (accepted) => {
          order.push("decision");
          return writePairingDecision(configDir, sid, accepted);
        },
      },
      phone: (payload) => {
        expect(payload).toContain(`c=${CODE}`);
        sid = claimOn(configDir, payload, deviceKey);
      },
    });
    expect(run.code).toBe(0);
    // The human's place was the grant, and the ORDER fails closed (decision 3).
    expect(reserved).toEqual([{ id: deviceIdOf(deviceKey), name: "Reviewer iPhone" }]);
    expect(order).toEqual(["reserve", "registry", "decision"]);
    const registry = readRegistry(configDir);
    expect(registry.ok ? registry.registry.devices.map((d) => d.id) : []).toEqual([
      deviceIdOf(deviceKey),
    ]);
    // Exactly one audit line, with the id, the name and a timestamp.
    const audit = run.err.filter((line) => line.includes("review-pairing-accepted"));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toContain(deviceIdOf(deviceKey));
    expect(audit[0]).toContain("Reviewer iPhone");
    expect(audit[0]).toMatch(/\d{2}:\d{2}:\d{2}/);
    expect(run.err.join("")).not.toContain(CODE);
  });

  test("a refused slot declines the claim and leaves the registry untouched (the (N+1)th phone)", async () => {
    const configDir = newDir();
    recordServing(configDir);
    const writes: string[] = [];
    let sid = "";
    const run = await runPair({
      configDir,
      review: { code: CODE, expiresAt: Date.now() + 60_000, accept: () => false },
      writes: {
        add: (device) => {
          writes.push("add");
          return addDevice(configDir, device);
        },
        decide: (accepted) => {
          writes.push(`decide:${accepted}`);
          return writePairingDecision(configDir, sid, accepted);
        },
      },
      phone: (payload) => {
        sid = claimOn(configDir, payload, key32(6));
      },
    });
    expect(run.code).toBe(1);
    expect(writes).toEqual(["decide:false"]);
    const registry = readRegistry(configDir);
    expect(registry.ok ? registry.registry.devices : []).toEqual([]);
  });

  test("after `until` the claim pairs nobody and the window's files are gone", async () => {
    const configDir = newDir();
    recordServing(configDir);
    const run = await runPair({
      configDir,
      review: { code: CODE, expiresAt: Date.now() - 1, accept: () => true },
      phone: () => {},
    });
    expect(run.code).toBe(1);
    const registry = readRegistry(configDir);
    expect(registry.ok ? registry.registry.devices : []).toEqual([]);
    expect(pairingFiles(configDir)).toEqual([]);
  });

  test("NO grant means no auto-accept, even with a review state file for the same code", async () => {
    // Mutation: accept whenever `ask` is absent → this claim is paired.
    const configDir = newDir();
    recordServing(configDir);
    writeFileSync(
      join(configDir, "review-pairing.json"),
      JSON.stringify({ v: 1, codeHash: CODE, accepted: [], max: 2 }),
    );
    const declined = await runPair({
      configDir,
      phone: (payload) => {
        claimOn(configDir, payload, key32(7));
      },
    });
    expect(declined.code).toBe(1);
    expect(declined.err.join("")).toContain("no terminal to confirm it");
    const registry = readRegistry(configDir);
    expect(registry.ok ? registry.registry.devices : []).toEqual([]);
    // With a human the same state asks the `[y/N]` (the grant is the only switch).
    const accepted = await runPair({
      configDir,
      answer: "y",
      phone: (payload) => {
        claimOn(configDir, payload, key32(8));
      },
    });
    expect(accepted.code).toBe(0);
    expect(accepted.out.join("")).toContain("Paired");
  });
});

describe("`pair` prunes the records it reads (docs/fix/daemon-records-stale.md)", () => {
  test("a dead pid's record is deleted, not merely skipped", () => {
    const configDir = newDir();
    writeDaemonRecord(configDir, {
      pid: 999_001,
      host: "0.0.0.0",
      port: 4000,
      tls: false,
      cwd: PROJECT_DIR,
      startedAt: 1,
    });
    const target = pairTargetOf(configDir, { projectDir: PROJECT_DIR, alive: () => false });
    expect(target.ok).toBe(false);
    expect(readdirSync(join(configDir, "daemons"))).toEqual([]);
  });
});
