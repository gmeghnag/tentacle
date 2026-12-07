import { describe, expect, test } from "bun:test";
import type {
  BackgroundJob,
  ExecOptions,
  ExecResult,
  ExecutionEnvironment,
  JobController,
  JobMeta,
  JobOutput,
  ToolContext,
} from "@tentacle/core";
import { assignName, servedReadRange, toolLabel } from "@tentacle/core";
import { BackgroundJobs, HostExecution } from "@tentacle/exec";
import { hostShell } from "@tentacle/exec/shell";
import {
  ToolRegistry,
  builtinTools,
  fsEditTool,
  fsMultiEditTool,
  fsReadTool,
  fsWriteTool,
  shellKillTool,
  shellOutputTool,
  shellTool,
} from "../src/index.ts";

interface FakeEnv extends ExecutionEnvironment {
  readonly files: Record<string, string>;
}

function fakeEnv(
  files: Record<string, string> = {},
  exec: (command: string) => ExecResult = (command) => ({
    stdout: `ran: ${command}`,
    stderr: "",
    exitCode: 0,
  }),
): FakeEnv {
  return {
    id: "fake",
    files,
    async exec(command) {
      return exec(command);
    },
    async readFile(path) {
      const value = files[path];
      if (value === undefined) {
        throw new Error(`no such file: ${path}`);
      }
      return value;
    },
    async writeFile(path, contents) {
      files[path] = contents;
    },
  };
}

function ctx(env: ExecutionEnvironment, jobs?: JobController, toolCallId?: string): ToolContext {
  return {
    sessionId: "s1",
    signal: new AbortController().signal,
    env,
    ...(jobs ? { jobs } : {}),
    ...(toolCallId ? { toolCallId } : {}),
  };
}

/** A minimal in-memory JobController recording calls, for the shell tools. */
function fakeJobs(): JobController & {
  readonly starts: string[];
  readonly metas: (JobMeta | undefined)[];
  readonly kills: string[];
  setOutput(id: string, out: JobOutput): void;
} {
  const starts: string[] = [];
  const metas: (JobMeta | undefined)[] = [];
  const kills: string[] = [];
  const outputs = new Map<string, JobOutput>();
  // The REAL name rule: the tool shows what a registry that honours the ask
  // returns (docs/feat/job-rows-s3.md D3), so `-2` and a refusal are real too.
  const names = new Set<string>();
  let seq = 0;
  return {
    starts,
    metas,
    kills,
    setOutput(id, out) {
      outputs.set(id, out);
    },
    start(command, _options, meta) {
      starts.push(command);
      metas.push(meta);
      const job: BackgroundJob = {
        id: `bg-${++seq}`,
        command,
        pid: 100 + seq,
        ...(() => {
          const name = assignName(meta?.requestedName, names);
          return name === undefined ? {} : { name };
        })(),
        startedAt: 0,
        status: "running",
        exitCode: null,
      };
      return job;
    },
    read(id) {
      return outputs.get(id);
    },
    kill(id) {
      kills.push(id);
      return true;
    },
    list() {
      return [];
    },
    onStart() {
      return () => {};
    },
    onExit() {
      return () => {};
    },
    dispose() {},
  };
}

describe("built-in tools", () => {
  test("fs_read returns file contents via the environment", async () => {
    const env = fakeEnv({ "a.txt": "hello" });
    expect(await fsReadTool.execute({ path: "a.txt" }, ctx(env))).toEqual({ content: "hello" });
  });

  test("fs_read returns a line range via offset/limit with a header", async () => {
    const env = fakeEnv({ "big.txt": "l1\nl2\nl3\nl4\nl5" });
    const result = await fsReadTool.execute({ path: "big.txt", offset: 2, limit: 2 }, ctx(env));
    expect(result.content).toBe("[big.txt lines 2-3 of 5]\nl2\nl3");
  });

  test("fs_read parses a path:start:end range", async () => {
    const env = fakeEnv({ "big.txt": "l1\nl2\nl3\nl4\nl5" });
    const result = await fsReadTool.execute({ path: "big.txt:3:4" }, ctx(env));
    expect(result.content).toBe("[big.txt lines 3-4 of 5]\nl3\nl4");
  });

  test("fs_read with path:start reads to end of file", async () => {
    const env = fakeEnv({ "big.txt": "l1\nl2\nl3" });
    const result = await fsReadTool.execute({ path: "big.txt:2" }, ctx(env));
    expect(result.content).toBe("[big.txt lines 2-3 of 3]\nl2\nl3");
  });

  test("the range header fs_read writes is the one servedReadRange reads", async () => {
    const env = fakeEnv({ "big.txt": "l1\nl2\nl3\nl4\nl5" });
    for (const input of [{ path: "big.txt", offset: 2, limit: 9 }, { path: "big.txt:2:9" }]) {
      const { content } = await fsReadTool.execute(input, ctx(env));
      const args = JSON.stringify(input);
      expect(servedReadRange({ name: "fs_read", status: "ok", args, output: content })).toEqual({
        path: "big.txt",
        label: "lines 2–5 of 5",
        headerLine: 0,
      });
    }
  });

  test("fs_write writes through the environment", async () => {
    const env = fakeEnv();
    const result = await fsWriteTool.execute({ path: "b.txt", content: "data" }, ctx(env));
    expect(env.files["b.txt"]).toBe("data");
    expect(result.content).toContain("b.txt");
  });

  test("fs_write attaches a diff for a new file", async () => {
    const env = fakeEnv();
    const result = await fsWriteTool.execute(
      { path: "n.txt", content: "line1\nline2\n" },
      ctx(env),
    );
    expect(result.details?.kind).toBe("diff");
    if (result.details?.kind === "diff") {
      expect(result.details.added).toBeGreaterThan(0);
      expect(result.details.removed).toBe(0);
      expect(result.details.patch).toContain("line1");
    }
  });

  test("fs_edit replaces a unique string and reports a diff", async () => {
    const env = fakeEnv({ "c.txt": "hello world\n" });
    const result = await fsEditTool.execute(
      { path: "c.txt", old_string: "world", new_string: "there" },
      ctx(env),
    );
    expect(env.files["c.txt"]).toBe("hello there\n");
    expect(result.isError).toBeUndefined();
    expect(result.details?.kind).toBe("diff");
  });

  test("fs_edit inserts `$` patterns in new_string literally", async () => {
    const env = fakeEnv({ "c.txt": "echo HERE\n" });
    const result = await fsEditTool.execute(
      // new_string carries every String.replace special pattern: $&, $$, $`, $'
      { path: "c.txt", old_string: "HERE", new_string: "a$&b$$c$`d$'e" },
      ctx(env),
    );
    expect(result.isError).toBeUndefined();
    expect(env.files["c.txt"]).toBe("echo a$&b$$c$`d$'e\n");
  });

  test("fs_edit fails when the string is missing", async () => {
    const env = fakeEnv({ "c.txt": "hello\n" });
    const result = await fsEditTool.execute(
      { path: "c.txt", old_string: "absent", new_string: "x" },
      ctx(env),
    );
    expect(result.isError).toBe(true);
    expect(result.content).toContain("not found");
  });

  test("fs_edit refuses a non-unique string unless replace_all", async () => {
    const env = fakeEnv({ "c.txt": "a a a" });
    const ambiguous = await fsEditTool.execute(
      { path: "c.txt", old_string: "a", new_string: "b" },
      ctx(env),
    );
    expect(ambiguous.isError).toBe(true);

    const all = await fsEditTool.execute(
      { path: "c.txt", old_string: "a", new_string: "b", replace_all: true },
      ctx(env),
    );
    expect(all.isError).toBeUndefined();
    expect(env.files["c.txt"]).toBe("b b b");
  });

  test("fs_multi_edit applies edits in order and writes once", async () => {
    const env = fakeEnv({ "f.ts": "const a = 1;\nconst b = 2;\n" });
    const result = await fsMultiEditTool.execute(
      {
        path: "f.ts",
        edits: [
          { old_string: "a = 1", new_string: "a = 10" },
          { old_string: "b = 2", new_string: "b = 20" },
        ],
      },
      ctx(env),
    );
    expect(result.isError).toBeUndefined();
    expect(env.files["f.ts"]).toBe("const a = 10;\nconst b = 20;\n");
    expect(result.details?.kind).toBe("diff");
    expect(result.content).toContain("2 edits");
  });

  test("fs_multi_edit sees the previous edit's result (sequential)", async () => {
    const env = fakeEnv({ "f.txt": "foo" });
    await fsMultiEditTool.execute(
      {
        path: "f.txt",
        edits: [
          { old_string: "foo", new_string: "bar" },
          { old_string: "bar", new_string: "baz" },
        ],
      },
      ctx(env),
    );
    expect(env.files["f.txt"]).toBe("baz");
  });

  test("fs_multi_edit is atomic: a failing edit writes nothing", async () => {
    const env = fakeEnv({ "f.txt": "hello world" });
    const result = await fsMultiEditTool.execute(
      {
        path: "f.txt",
        edits: [
          { old_string: "hello", new_string: "hi" },
          { old_string: "absent", new_string: "x" },
        ],
      },
      ctx(env),
    );
    expect(result.isError).toBe(true);
    expect(result.content).toContain("edit #2");
    expect(result.content).toContain("no changes written");
    expect(env.files["f.txt"]).toBe("hello world"); // untouched
  });

  test("fs_multi_edit rejects a non-unique string unless replace_all", async () => {
    const env = fakeEnv({ "f.txt": "x x x" });
    const ambiguous = await fsMultiEditTool.execute(
      { path: "f.txt", edits: [{ old_string: "x", new_string: "y" }] },
      ctx(env),
    );
    expect(ambiguous.isError).toBe(true);
    expect(env.files["f.txt"]).toBe("x x x");

    const all = await fsMultiEditTool.execute(
      { path: "f.txt", edits: [{ old_string: "x", new_string: "y", replace_all: true }] },
      ctx(env),
    );
    expect(all.isError).toBeUndefined();
    expect(env.files["f.txt"]).toBe("y y y");
  });

  test("shell reports stdout and success", async () => {
    const env = fakeEnv();
    const result = await shellTool.execute({ command: "ls" }, ctx(env));
    expect(result.content).toBe("exit=0\nran: ls");
    expect(result.isError).toBe(false);
  });

  test("shell flags a non-zero exit as an error", async () => {
    const env = fakeEnv({}, () => ({ stdout: "", stderr: "nope", exitCode: 2 }));
    const result = await shellTool.execute({ command: "bad" }, ctx(env));
    expect(result.isError).toBe(true);
    expect(result.content).toContain("exit=2");
    expect(result.content).toContain("nope");
  });

  test("shell advertises an optional `description` (the intent sentence) to the model", () => {
    const [def] = new ToolRegistry().register(shellTool).definitions();
    const params = def?.parameters as {
      properties?: Record<string, { description?: string }>;
      required?: string[];
    };
    expect(params.properties?.description?.description).toContain("WHAT this command does");
    expect(params.properties?.description?.description).toContain("language the user");
    expect(params.required ?? []).not.toContain("description");
    expect(def?.description).toContain("Always give `description`");
  });

  test("job-rows-s3: shell advertises an optional `name`, tied to run_in_background", () => {
    const [def] = new ToolRegistry().register(shellTool).definitions();
    const params = def?.parameters as {
      properties?: Record<string, { description?: string }>;
      required?: string[];
    };
    expect(params.properties?.name?.description).toContain("run_in_background");
    expect(params.properties?.name?.description).toContain("slug");
    expect(params.required ?? []).not.toContain("name");
  });

  test("shell never rejects an over-long description, and its output ignores it", async () => {
    const env = fakeEnv();
    const reg = new ToolRegistry().register(shellTool);
    const withIt = await reg.execute(
      "shell",
      JSON.stringify({ command: "ls", description: "x".repeat(5000) }),
      ctx(env),
    );
    const without = await reg.execute("shell", JSON.stringify({ command: "ls" }), ctx(env));
    expect(withIt).toEqual({ content: "exit=0\nran: ls", isError: false });
    expect(withIt).toEqual(without);
  });

  test("shell passes a default timeout and flags a killed command", async () => {
    let seenTimeout: number | undefined;
    const env: ExecutionEnvironment = {
      id: "rec",
      async exec(_command, options) {
        seenTimeout = options?.timeoutMs;
        return { stdout: "", stderr: "", exitCode: 124 }; // killed
      },
      async readFile() {
        return "";
      },
      async writeFile() {},
    };
    const result = await shellTool.execute({ command: "python3 -m http.server" }, ctx(env));
    expect(seenTimeout).toBe(120000); // default 120s
    expect(result.isError).toBe(true);
    expect(result.content).toContain("killed");
    expect(result.content).toContain("run_in_background");
  });

  test("shell honours an explicit timeout", async () => {
    let seenTimeout: number | undefined;
    const env: ExecutionEnvironment = {
      id: "rec",
      async exec(_command, options) {
        seenTimeout = options?.timeoutMs;
        return { stdout: "ok", stderr: "", exitCode: 0 };
      },
      async readFile() {
        return "";
      },
      async writeFile() {},
    };
    await shellTool.execute({ command: "sleep 1", timeout: 5 }, ctx(env));
    expect(seenTimeout).toBe(5000);
  });

  test("job-rows-s3: a named background launch says so, and the meta carries the ask", async () => {
    const env = fakeEnv();
    const jobs = fakeJobs();
    const result = await shellTool.execute(
      {
        command: "sleep 100",
        description: "Wait a bit",
        run_in_background: true,
        name: "nap",
      },
      ctx(env, jobs),
    );
    expect(jobs.metas[0]).toMatchObject({ requestedName: "nap" });
    expect(result.content).toStartWith("started background job bg-1 (name: nap) (pid 101): ");
    // The handle the model must use is still the id.
    expect(result.content).toContain(`shell_output({ job_id: "bg-1" })`);
    expect(result.content).not.toContain("was not used");
    // A second ask for the same name gets `-2`, never the same label twice.
    const again = await shellTool.execute(
      { command: "sleep 100", run_in_background: true, name: "nap" },
      ctx(env, jobs),
    );
    expect(again.content).toStartWith("started background job bg-2 (name: nap-2) ");
  });

  test("job-rows-s3: a refused name is the one sentence, never an error", async () => {
    const env = fakeEnv();
    const jobs = fakeJobs();
    const result = await shellTool.execute(
      { command: "sleep 100", run_in_background: true, name: "Nap" },
      ctx(env, jobs),
    );
    expect(result.isError).toBe(false);
    expect(result.content).toStartWith("started background job bg-1 (pid 101): ");
    expect(result.content).not.toContain("(name:");
    expect(result.content).toContain(
      ` The name "Nap" was not used (lowercase a-z, 0-9, '-', at most 20, starting with a letter); call it bg-1.`,
    );
  });

  test("job-rows-s3: a foreground call ignores `name` (no meta, no sentence)", async () => {
    const env = fakeEnv();
    const jobs = fakeJobs();
    env.exec = async (c) => ({ stdout: `ran: ${c}`, stderr: "", exitCode: 0 });
    const result = await shellTool.execute(
      { command: "echo hi", run_in_background: false, name: "nap" },
      ctx(env, jobs),
    );
    expect(jobs.starts).toEqual([]);
    expect(result.content).not.toContain("nap");
    expect(result.content).not.toContain("was not used");
  });

  test("shell run_in_background starts a job and returns its id", async () => {
    const env = fakeEnv();
    const jobs = fakeJobs();
    let execRan = false;
    env.exec = async (c) => {
      execRan = true;
      return { stdout: `ran: ${c}`, stderr: "", exitCode: 0 };
    };
    const result = await shellTool.execute(
      { command: "python3 -m http.server", run_in_background: true },
      ctx(env, jobs),
    );
    expect(execRan).toBe(false); // did not block on exec
    expect(jobs.starts).toEqual(["python3 -m http.server"]);
    expect(result.isError).toBe(false);
    expect(result.content).toContain("bg-1");
    expect(result.content).toContain("shell_output");
  });

  test("shell run_in_background hands the launch metadata to start", async () => {
    const env = fakeEnv();
    const jobs = fakeJobs();
    await shellTool.execute(
      { command: "sleep 100", description: "Wait for the build", run_in_background: true },
      ctx(env, jobs, "call_7"),
    );
    // The intent and the launching call id, RAW: the daemon owns the cut (it is
    // where the wire starts), and the row/exit labels come from here.
    expect(jobs.metas).toEqual([{ description: "Wait for the build", callId: "call_7" }]);
  });

  test("shell run_in_background without a description or a call id adds no metadata key", async () => {
    const env = fakeEnv();
    const jobs = fakeJobs();
    await shellTool.execute({ command: "sleep 100", run_in_background: true }, ctx(env, jobs));
    // Never an empty-string placeholder: the keys are simply absent.
    expect(jobs.metas).toEqual([{}]);
  });

  test("shell run_in_background errors when no job controller is wired", async () => {
    const env = fakeEnv();
    const result = await shellTool.execute({ command: "serve", run_in_background: true }, ctx(env));
    expect(result.isError).toBe(true);
    expect(result.content).toContain("not available");
  });

  test("shell_output returns new output and status", async () => {
    const env = fakeEnv();
    const jobs = fakeJobs();
    jobs.setOutput("bg-1", {
      job: { id: "bg-1", command: "serve", startedAt: 0, status: "exited", exitCode: 0 },
      output: "listening\n",
    });
    const result = await shellOutputTool.execute({ job_id: "bg-1" }, ctx(env, jobs));
    expect(result.isError).toBe(false);
    expect(result.content).toContain("exited (exit=0)");
    expect(result.content).toContain("listening");
  });

  test("owner A: shell_output prints ONE stream in arrival order, no fabricated join", async () => {
    const env = fakeEnv();
    const jobs = fakeJobs();
    // What exec's arrival-ordered buffer hands over: stdout and stderr as the
    // process interleaved them. The tool must not re-merge it (a join of two
    // halves is the bug owner A removed) — it prints the string as it is.
    jobs.setOutput("bg-2", {
      job: { id: "bg-2", command: "make", startedAt: 0, status: "running", exitCode: null },
      output: "compiling\nerr: no rule\nlinking\n",
    });
    const result = await shellOutputTool.execute({ job_id: "bg-2" }, ctx(env, jobs));
    expect(result.content).toContain("compiling\nerr: no rule\nlinking");
    expect(result.content).toContain("[bg-2 · running]");
  });

  test("shell_output flags an unknown job", async () => {
    const result = await shellOutputTool.execute({ job_id: "ghost" }, ctx(fakeEnv(), fakeJobs()));
    expect(result.isError).toBe(true);
    expect(result.content).toContain("no such background job");
  });

  test("shell_kill terminates a job", async () => {
    const jobs = fakeJobs();
    const result = await shellKillTool.execute({ job_id: "bg-1" }, ctx(fakeEnv(), jobs));
    expect(jobs.kills).toEqual(["bg-1"]);
    expect(result.isError).toBe(false);
    expect(result.content).toContain("killed background job bg-1");
  });
});

describe("the shell tool and the host's shell (docs/fix/shell-bash.md)", () => {
  /** This host's answer — the same one the environment will spawn. */
  const shell = hostShell();

  /**
   * `$0` as that shell itself reports it when spawned directly: its path on
   * POSIX, the MSYS form (`/usr/bin/bash`) under Git Bash. Never empty, so the
   * `toContain` below cannot pass on nothing.
   */
  function ownName(): string {
    const out = Bun.spawnSync([shell.path, "-c", 'echo "$0"']).stdout.toString().trim();
    expect(out).not.toBe("");
    return out;
  }

  /** The `command` argument's description, as the model reads it. */
  function commandDescription(): string {
    const [def] = new ToolRegistry().register(shellTool).definitions();
    const params = def?.parameters as { properties?: Record<string, { description?: string }> };
    return params.properties?.command?.description ?? "";
  }

  test("tells the model which shell will run its command", () => {
    const described = commandDescription();
    if (shell.kind === "bash") {
      expect(described).toContain(shell.path);
      expect(described).not.toContain("/bin/sh");
    } else if (shell.kind === "pwsh") {
      // No POSIX shell on this host (docs/feat/windows-shell.md D2): the model
      // must not be told to write bash.
      expect(described).toContain(shell.path);
      expect(described).toContain("PowerShell");
      expect(described).not.toContain("/bin/sh");
    } else {
      expect(described).toContain("/bin/sh");
      expect(described).toContain("no bash-only syntax");
    }
  });

  test("Git Bash also says how to write a Windows path", () => {
    const described = commandDescription();
    if (shell.gitRoot === undefined) {
      // POSIX bash: a `C:/x` hint would be noise.
      expect(described).not.toContain("Git Bash on Windows");
      return;
    }
    expect(described).toContain("Git Bash on Windows");
    expect(described).toContain("C:/x");
  });

  test("asks the environment for the model shell on the foreground path", async () => {
    let seen: ExecOptions | undefined;
    const base = fakeEnv();
    const env: ExecutionEnvironment = {
      ...base,
      async exec(command, options) {
        seen = options;
        return base.exec(command);
      },
    };
    await shellTool.execute({ command: "ls" }, ctx(env));
    expect(seen?.modelShell).toBe(true);
  });

  test("really runs the command in that shell (a real HostExecution)", async () => {
    const result = await shellTool.execute({ command: 'echo "$0"' }, ctx(new HostExecution()));
    expect(result.content).toContain(ownName());
  });

  test("a background job really runs there too (real HostExecution + BackgroundJobs)", async () => {
    const real = new HostExecution();
    const jobs = new BackgroundJobs(real);
    try {
      const started = await shellTool.execute(
        { command: 'echo "$0"', run_in_background: true },
        ctx(real, jobs),
      );
      const id = /started background job (\S+?)[\s(:]/.exec(started.content)?.[1];
      expect(id).toBeDefined();
      const out = await shellOutputTool.execute({ job_id: id ?? "", wait_s: 5 }, ctx(real, jobs));
      expect(out.content).toContain(ownName());
    } finally {
      jobs.dispose();
    }
  });
});

describe("tool display labels", () => {
  test("every built-in tool (plus agent_task and skill) has a label distinct from its name", () => {
    const names = [...builtinTools.map((t) => t.name), "agent_task", "skill"];
    const unlabelled = names.filter((name) => toolLabel(name) === name);
    expect(unlabelled).toEqual([]);
  });
});
