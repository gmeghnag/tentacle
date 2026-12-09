import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ARGS, type ArgSpec, parseArgs } from "../src/flags.ts";
import { main } from "../src/index.ts";

// Strict, position-independent CLI arguments (docs/fix/cli-strict-args.md).
// Each rule names the mutation that turns it red (AGENTS §9).

const UID = "025e6a9d-d332-4a45-9051-8a957fa31811";

function ok(args: string[], spec: ArgSpec) {
  const result = parseArgs(args, spec);
  if (!result.ok) throw new Error(result.error);
  return {
    flags: Object.fromEntries(result.flags),
    bools: [...result.bools].sort(),
    positional: result.positional,
  };
}
const error = (args: string[], spec: ArgSpec): string => {
  const result = parseArgs(args, spec);
  return result.ok ? "(parsed)" : result.error;
};

describe("parseArgs: run/attach accept -n/--namespace anywhere", () => {
  test("before or after the pod name, long or short, with or without =", () => {
    // Mutation: drop the short alias → `-n` is an unknown option.
    for (const args of [
      ["-n", "dev", "pod"],
      ["pod", "-n", "dev"],
      ["--namespace", "dev", "pod"],
      ["pod", "--namespace=dev"],
      ["-n=dev", "pod"],
    ]) {
      expect(ok(args, ARGS.attach)).toEqual({
        flags: { namespace: "dev" },
        bools: [],
        positional: ["pod"],
      });
    }
    expect(ok(["--image", "busybox", "mypod", "-n", "dev"], ARGS.run)).toEqual({
      flags: { image: "busybox", namespace: "dev" },
      bools: [],
      positional: ["mypod"],
    });
    expect(ok(["-n", "dev", "--image", "busybox"], ARGS.run).positional).toEqual([]);
  });

  test("-c is --container for attach, anywhere", () => {
    expect(ok(["-c", "app", "pod", "-n", "dev"], ARGS.attach).flags).toEqual({
      container: "app",
      namespace: "dev",
    });
  });
});

describe("parseArgs: nothing is silently ignored", () => {
  test("the removed --in-process / --no-worker are unknown options now", () => {
    // docs/feat/remove-in-process.md T5. There is ONE local session path (the
    // worker over RPC, AGENTS §7), so both opt-outs are gone. Mutation: put
    // either bool back in `ARGS.tui` → the flag parses and this row fails.
    expect(error(["-i", "--in-process"], ARGS.tui)).toBe("unknown option --in-process");
    expect(error(["--no-worker"], ARGS.tui)).toBe("unknown option --no-worker");
    // Pre-public: no "was removed" shim, just the parser's own refusal.
    expect(error(["--in-process"], ARGS.tui)).toBe("unknown option --in-process");
  });

  test("neither the help nor the usage line offers a way off the worker", async () => {
    // `tentacle` with no args and no TTY prints HELP (the one-shot path, exit 1).
    const out: string[] = [];
    const code = await main(["bun", "tentacle"], {
      err: (t) => out.push(t),
      out: () => {},
      terminal: { stdin: false, stdout: false },
    });
    expect(code).toBe(2);
    const help = out.join("");
    expect(help).toContain("tentacle --plain");
    expect(help).not.toContain("in-process");
    expect(help).not.toContain("--no-worker");
    const { USAGE } = await import("../src/flags.ts");
    expect(USAGE.tui).not.toContain("in-process");
    expect(USAGE.tui).not.toContain("no-worker");
  });

  test("an unknown long or short option is an error naming it", () => {
    // Mutation: store unknown flags (the old parseFlags) → the typo is ignored.
    expect(error(["--image", "x", "--namspace", "dev"], ARGS.run)).toBe(
      "unknown option --namspace",
    );
    expect(error(["pod", "--contaner", "x"], ARGS.attach)).toBe("unknown option --contaner");
    expect(error(["pod", "-x"], ARGS.attach)).toBe("unknown option -x");
    expect(error(["--frobnicate"], ARGS.tui)).toBe("unknown option --frobnicate");
    expect(error(["--port", "1", "--prot", "2"], ARGS.daemon)).toBe("unknown option --prot");
  });

  test("a value flag needs a value; a value starting with '-' needs the = form", () => {
    expect(error(["pod", "-n"], ARGS.attach)).toBe("-n needs a value");
    expect(error(["-n", "--image", "x"], ARGS.run)).toBe("-n needs a value");
    expect(error(["--max-sessions", "--port", "1"], ARGS.daemon)).toBe(
      "--max-sessions needs a value",
    );
    expect(error(["pod", "--namespace="], ARGS.attach)).toBe("--namespace needs a value");
    expect(ok(["ws://h:1", "--token=-weird"], ARGS.connect).flags).toEqual({ token: "-weird" });
  });

  test("a flag given twice (any spelling) is an error", () => {
    expect(error(["pod", "-n", "a", "--namespace", "b"], ARGS.attach)).toBe(
      "--namespace given more than once",
    );
  });

  test("a bool takes no value", () => {
    expect(error(["--stdio=yes"], ARGS.daemon)).toBe("--stdio takes no value");
  });

  describe("connect TLS trust (docs/feat/client-tls-trust.md)", () => {
    test("--ca-cert takes a value; --insecure-skip-tls-verify is a bool; both are legal together", () => {
      expect(ok(["wss://h:443", "--ca-cert", "ca.pem"], ARGS.connect)).toEqual({
        flags: { "ca-cert": "ca.pem" },
        bools: [],
        positional: ["wss://h:443"],
      });
      // Mutation: `ca-cert` in bools (not values) → unknown option / takes no value.
      expect(
        ok(["wss://h:443", "--ca-cert=ca.pem", "--insecure-skip-tls-verify"], ARGS.connect),
      ).toEqual({
        flags: { "ca-cert": "ca.pem" },
        bools: ["insecure-skip-tls-verify"],
        positional: ["wss://h:443"],
      });
      expect(
        ok(
          ["wss://h:443", "--token", "t", "--ca-cert", "c.pem", "--insecure-skip-tls-verify"],
          ARGS.connect,
        ),
      ).toEqual({
        flags: { token: "t", "ca-cert": "c.pem" },
        bools: ["insecure-skip-tls-verify"],
        positional: ["wss://h:443"],
      });
    });

    test("--insecure-skip-tls-verify takes no value; --ca-cert needs one", () => {
      expect(error(["wss://h:443", "--insecure-skip-tls-verify=true"], ARGS.connect)).toBe(
        "--insecure-skip-tls-verify takes no value",
      );
      expect(error(["wss://h:443", "--ca-cert"], ARGS.connect)).toBe("--ca-cert needs a value");
    });
  });

  test("positional counts are enforced", () => {
    // `attach` takes NO argument (this folder's daemon) or exactly one target
    // (docs/feat/session-verbs.md D4) — never two.
    expect(ok([], ARGS.attach).positional).toEqual([]);
    expect(error(["a", "b"], ARGS.attach)).toBe('unexpected argument "b"');
    expect(error(["--image", "x", "a", "b"], ARGS.run)).toBe('unexpected argument "b"');
    expect(error(["extra"], ARGS.daemon)).toBe('unexpected argument "extra"');
  });

  test("`--` ends the options", () => {
    expect(ok(["--", "-n"], ARGS.attach).positional).toEqual(["-n"]);
  });
});

describe("parseArgs: --resume [uid]", () => {
  test("takes the next word only when it is a session uid", () => {
    // Mutation: always take the next word → `attach --resume mypod` has no pod.
    expect(ok(["--resume", "mypod", "-n", "dev"], ARGS.attach)).toEqual({
      flags: { namespace: "dev" },
      bools: ["resume"],
      positional: ["mypod"],
    });
    expect(ok(["--resume", UID, "mypod"], ARGS.attach)).toEqual({
      flags: { resume: UID },
      bools: [],
      positional: ["mypod"],
    });
    expect(ok(["--resume=custom-id", "mypod"], ARGS.attach).flags).toEqual({ resume: "custom-id" });
    expect(ok(["--resume"], ARGS.tui)).toEqual({ flags: {}, bools: ["resume"], positional: [] });
  });

  test("the TUI takes no positional: a non-uid after --resume is an error, not a prompt", () => {
    expect(error(["--resume", "nope"], ARGS.tui)).toBe('unexpected argument "nope"');
  });
});

describe("parseArgs: a session-id prefix is a --resume value (docs/feat/session-short-id.md)", () => {
  test("a hex prefix of 4+ characters is taken by tui, run, attach and connect", () => {
    // RED before the change: only a full uuid was taken, so the prefix became
    // the positional (tui: an error; run: the PROMPT).
    expect(ok(["--resume", "ab12cd34"], ARGS.tui)).toEqual({
      flags: { resume: "ab12cd34" },
      bools: [],
      positional: [],
    });
    expect(ok(["--image", "x", "--resume", "ab12cd34"], ARGS.run)).toEqual({
      flags: { image: "x", resume: "ab12cd34" },
      bools: [],
      positional: [],
    });
    expect(ok(["mypod", "--resume", "ab12cd34"], ARGS.attach)).toEqual({
      flags: { resume: "ab12cd34" },
      bools: [],
      positional: ["mypod"],
    });
    expect(ok(["ws://h:1", "--resume", "ab12cd34"], ARGS.connect)).toEqual({
      flags: { resume: "ab12cd34" },
      bools: [],
      positional: ["ws://h:1"],
    });
  });

  test("fewer than 4 characters, or not hex, is not a ref", () => {
    expect(error(["--resume", "abc"], ARGS.tui)).toBe('unexpected argument "abc"');
    // A word that is not a ref is left where it was, exactly as today.
    expect(error(["--resume", "nope"], ARGS.tui)).toBe('unexpected argument "nope"');
    // Not taken: it stays a positional (`abc` counts against attach's max of 1).
    expect(error(["--resume", "abc", "mypod"], ARGS.attach)).toBe('unexpected argument "mypod"');
  });

  test("D4: with no other positional, a non-full word goes back to the target", () => {
    // `attach --resume cafe` still means "attach cafe": connect/attach need a target.
    expect(ok(["--resume", "cafe"], ARGS.attach)).toEqual({
      flags: {},
      bools: ["resume"],
      positional: ["cafe"],
    });
    expect(ok(["--resume", "cafe"], ARGS.connect)).toEqual({
      flags: {},
      bools: ["resume"],
      positional: ["cafe"],
    });
    // With a target already given the prefix IS the resume value (above);
    // `--resume=<word>` is explicit and is never given back.
    expect(ok(["ws://h:1", "--resume=cafe"], ARGS.connect).flags).toEqual({ resume: "cafe" });
    expect(ok(["mypod", "--resume", UID], ARGS.attach).flags).toEqual({ resume: UID });
  });
});

describe("parseArgs: --continue (docs/feat/resume-picker.md)", () => {
  test("a bool on the TUI, run and attach", () => {
    expect(ok(["--continue"], ARGS.tui).bools).toEqual(["continue"]);
    expect(ok(["--image", "x", "--continue"], ARGS.run).bools).toEqual(["continue"]);
    expect(ok(["mypod", "--continue"], ARGS.attach)).toEqual({
      flags: {},
      bools: ["continue"],
      positional: ["mypod"],
    });
  });

  test("with --resume (bare or with a uid) it is an error, in either order", () => {
    // Mutation: drop the conflict → one of the two is silently ignored.
    const message = "--resume and --continue cannot be used together";
    expect(error(["--resume", "--continue"], ARGS.tui)).toBe(message);
    expect(error(["--continue", "--resume", UID], ARGS.tui)).toBe(message);
    expect(error(["mypod", "--continue", `--resume=${UID}`], ARGS.attach)).toBe(message);
  });
});

describe("parseArgs: connect --resume / --continue (docs/feat/connect-sessions.md)", () => {
  test("bare, with a uid next, with = for any daemon id; --continue; the url anywhere", () => {
    expect(ok(["ws://h:1", "--resume"], ARGS.connect)).toEqual({
      flags: {},
      bools: ["resume"],
      positional: ["ws://h:1"],
    });
    expect(ok(["--resume", UID, "ws://h:1"], ARGS.connect)).toEqual({
      flags: { resume: UID },
      bools: [],
      positional: ["ws://h:1"],
    });
    // A word that is not a uid is not taken: it is the url.
    expect(ok(["--resume", "ws://h:1"], ARGS.connect)).toEqual({
      flags: {},
      bools: ["resume"],
      positional: ["ws://h:1"],
    });
    expect(ok(["ws://h:1", "--resume=any-id"], ARGS.connect).flags).toEqual({ resume: "any-id" });
    expect(ok(["ws://h:1", "--continue"], ARGS.connect).bools).toEqual(["continue"]);
  });

  test("--resume with --continue is an error", () => {
    expect(error(["ws://h:1", "--resume", "--continue"], ARGS.connect)).toBe(
      "--resume and --continue cannot be used together",
    );
  });
});

// End to end through `main`: the same fake k8s API server as the repro logs the
// first pod request and refuses it, so nothing is created anywhere.
describe("tentacle run/attach (end to end, fake API server)", () => {
  let k8s: ReturnType<typeof Bun.serve>;
  let model: ReturnType<typeof Bun.serve>;
  let dir: string;
  const seen: string[] = [];
  /** The `TENTACLE_*` config env every command of this suite runs WITH. */
  let env: Record<string, string> = {};

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "tentacle-args-"));
    k8s = Bun.serve({
      port: 0,
      fetch(req) {
        seen.push(`${req.method} ${new URL(req.url).pathname}`);
        return new Response(JSON.stringify({ kind: "Status", code: 403, message: "refused" }), {
          status: 403,
        });
      },
    });
    model = Bun.serve({
      port: 0,
      async fetch(req) {
        // The server-window probe (`GET /props`, `/v1/models`): no window here.
        if (req.method === "GET") {
          return new Response("not found", { status: 404 });
        }
        const body = (await req.json()) as { messages: Array<{ content: unknown }> };
        // The context line (docs/feat/context-awareness.md) and the first message's
        // date line (docs/feat/oneshot-session-log.md) are the only additions.
        const content = String(body.messages.at(-1)?.content)
          .replace(/\n\n\[context: [^\]]+\]$/, "")
          .replace(/^\[[A-Z][a-z]{2} \d{4}-\d{2}-\d{2} [^\]]+\]\n/, "");
        seen.push(`MODEL ${JSON.stringify(content)}`);
        return new Response("no", { status: 500 });
      },
    });
    env = {
      TENTACLE_CONFIG_DIR: join(dir, "config"),
      TENTACLE_K8S_SERVER: `http://127.0.0.1:${k8s.port}`,
      TENTACLE_K8S_TOKEN: "t",
      TENTACLE_POD_BIN: "/bin/sh",
      TENTACLE_MODEL_BASE_URL: `http://127.0.0.1:${model.port}/v1`,
      TENTACLE_MODEL: "default",
      TENTACLE_NO_AGENTS_MD: "1",
    };
  });

  afterAll(async () => {
    k8s.stop(true);
    model.stop(true);
    await rm(dir, { recursive: true, force: true });
  });

  /**
   * `body` runs with ONLY this suite's `TENTACLE_*`: every other one is dropped
   * and put back afterwards. A serial `bun test` shares one process, hence one
   * `process.env`, so a file that leaves a config variable behind
   * (`config-main.test.ts` and `connect-theme.test.ts` both set
   * `TENTACLE_PROFILE`) would otherwise make `loadConfig` refuse the run in
   * ~1 ms and the prompt would never reach the model.
   */
  const withCleanEnv = async <T>(body: () => Promise<T>): Promise<T> => {
    const saved = new Map<string, string | undefined>();
    for (const key of Object.keys(process.env)) {
      if (key.startsWith("TENTACLE_")) {
        saved.set(key, process.env[key]);
        delete process.env[key];
      }
    }
    try {
      Object.assign(process.env, env);
      return await body();
    } finally {
      for (const key of Object.keys(process.env)) {
        if (key.startsWith("TENTACLE_")) {
          delete process.env[key];
        }
      }
      for (const [key, value] of saved) {
        process.env[key] = value;
      }
    }
  };

  const firstRequest = async (
    args: string[],
  ): Promise<{ code: number; seen?: string; out: string }> => {
    seen.length = 0;
    // `out`: every line run/attach print — stderr's (docs/fix/cli-output-streams.md);
    // their stdout carries no data, so it must stay empty.
    const out: string[] = [];
    const stdout: string[] = [];
    const code = await withCleanEnv(() =>
      main(["bun", "tentacle", ...args], {
        err: (t) => out.push(t),
        out: (t) => stdout.push(t),
      }),
    );
    expect(stdout).toEqual([]);
    return { code, ...(seen[0] ? { seen: seen[0] } : {}), out: out.join("") };
  };

  /** A missing request says WHY (the CLI's own line), never a bare `undefined`. */
  const expectPrompt = (result: { code: number; seen?: string; out: string }, want: string) => {
    expect(result.seen ?? `(no model request: exit ${result.code}) ${result.out.trim()}`).toBe(
      want,
    );
  };

  test("-n before or after the name reaches the API as the namespace", async () => {
    expect((await firstRequest(["attach", "-n", "dev", "mypod"])).seen).toBe(
      "GET /api/v1/namespaces/dev/pods/mypod",
    );
    expect((await firstRequest(["attach", "mypod", "-n", "dev"])).seen).toBe(
      "GET /api/v1/namespaces/dev/pods/mypod",
    );
    expect((await firstRequest(["attach", "--resume", "mypod", "-n", "dev"])).seen).toBe(
      "GET /api/v1/namespaces/dev/pods/mypod",
    );
    expect((await firstRequest(["run", "-n", "dev", "--image", "busybox", "mypod"])).seen).toBe(
      "POST /api/v1/namespaces/dev/pods",
    );
    expect((await firstRequest(["run", "--image", "busybox", "mypod", "-n", "dev"])).seen).toBe(
      "POST /api/v1/namespaces/dev/pods",
    );
  });

  test("a typo is refused before any cluster or model call", async () => {
    for (const args of [
      ["run", "--image", "busybox", "--namspace", "dev"],
      ["attach", "mypod", "--contaner", "x"],
      ["--frobnicate", "say", "hi"],
    ]) {
      const result = await firstRequest(args);
      expect(result.code).toBe(2);
      expect(result.seen).toBeUndefined();
      expect(result.out).toContain("unknown option");
    }
  });

  test("a one-shot prompt keeps its words verbatim; `--` starts one that begins with '-'", async () => {
    // The fake model refuses: what matters is that the prompt reached it.
    const inside = await firstRequest(["fix", "the", "--resume", "docs"]);
    expectPrompt(inside, 'MODEL "fix the --resume docs"');
    const dashed = await firstRequest(["--", "-x", "is", "broken"]);
    expectPrompt(dashed, 'MODEL "-x is broken"');
  });

  test("a config variable leaked by another file in the process cannot break the prompt", async () => {
    // Serial `bun test` shares one process, hence one `process.env`: a file that
    // leaves `TENTACLE_PROFILE` behind (`config-main.test.ts` and
    // `connect-theme.test.ts` both set it) makes `loadConfig` refuse the whole
    // run in ~1 ms — `[config error] … unknown profile` — so the one-shot
    // prompt never reaches the model. That is the signature of the gate flake
    // this guards: `Received: undefined` on the prompt assertion, no request.
    process.env.TENTACLE_PROFILE = "leaked-by-another-file";
    try {
      const inside = await firstRequest(["say", "hi"]);
      expectPrompt(inside, 'MODEL "say hi"');
    } finally {
      const key = "TENTACLE_PROFILE";
      delete process.env[key]; // computed, so `noDelete` allows it (AGENTS §6)
    }
  });
});
