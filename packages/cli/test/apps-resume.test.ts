/**
 * The published apps across a laptop `--resume` (docs/fix/apps-down-on-exit.md
 * S2, D-W): the main thread keeps the WORKER's `apps` log entry and gives the
 * records back to its next worker, offline. Any other runtime's entry is never
 * written and never sent — a pod publishes nothing (AGENTS §7).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionRecord } from "@tentacle/agent";
import { PermissionBroker } from "@tentacle/core";
import { Connection, LogSessionStore } from "@tentacle/daemon";
import { createChannelPair } from "@tentacle/transport";
import { appsRig } from "../../daemon/test/support/apps-host.ts";
import { WORKER_TRUST, createLocalRuntime } from "../src/local-runtime.ts";
import { SessionSaver } from "../src/session-saver.ts";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function until(pred: () => Promise<boolean>, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await pred())) {
    if (Date.now() > deadline) throw new Error(`timed out: ${String(pred)}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

async function tempStore() {
  const dir = await mkdtemp(join(tmpdir(), "apps-resume-"));
  dirs.push(dir);
  return { dir, store: new LogSessionStore(join(dir, "sessions")) };
}

/** A runtime over a daemon that would take the seed; `worker`: the trusted one. */
async function start(
  store: LogSessionStore,
  dir: string,
  worker: boolean,
  resume: SessionRecord | null,
) {
  const rig = appsRig({ acceptsAppsSeed: true });
  const [daemonCh, clientCh] = createChannelPair();
  const connection = new Connection(daemonCh, rig.host);
  const saver = new SessionSaver(store, () => {});
  const runtime = await createLocalRuntime({
    ...WORKER_TRUST,
    ...(worker ? { keepArtifacts: true as const } : {}),
    channel: clientCh,
    disposeTransport: () => connection.close(),
    permissions: new PermissionBroker(),
    saver,
    cwd: dir,
    model: "m",
    resume,
  });
  return { rig, runtime, saver };
}

const loaded = async (store: LogSessionStore, id: string) => {
  const result = await store.load(id);
  return result.status === "ok" ? result.record : null;
};

/** A turn, then a publish while idle; resolves once the laptop's log has settled. */
async function publishIdle(worker: boolean) {
  const { dir, store } = await tempStore();
  const first = await start(store, dir, worker, null);
  const session = first.runtime.createSession();
  for await (const _ of session.send("go")) {
    // drain
  }
  await session.flushed();
  const id = session.sessionId;
  if (!id) throw new Error("the session did not open");
  const row = await first.rig.publish(id);
  const file = join(dir, "sessions", `${id}.jsonl`);
  return { dir, store, first, session, id, row, file };
}

describe("the laptop keeps its worker's published apps", () => {
  test("an idle publish reaches the file; --resume brings it back offline", async () => {
    const t = await publishIdle(true);
    await until(async () => (await loaded(t.store, t.id))?.apps?.length === 1);
    await t.first.runtime.dispose();
    await t.first.saver.drain();
    const record = await loaded(t.store, t.id);
    expect(record?.apps).toMatchObject([{ app: t.row.app, url: t.row.url }]);

    const second = await start(t.store, t.dir, true, record);
    const resumed = second.runtime.createSession();
    const seen: string[][] = [];
    resumed.onApps?.((rows) => seen.push(rows.map((r) => `${r.app} ${r.state}`)));
    for await (const _ of resumed.send("again")) {
      // drain
    }
    await until(async () => seen.length > 0);
    expect(seen.at(-1)).toEqual([`${t.row.app} offline`]);
    expect(second.rig.api.calls).toEqual([`offline ${t.row.app}`]);
    await resumed.flushed();
    await second.runtime.dispose();
    await second.saver.drain();
    expect((await loaded(t.store, t.id))?.apps).toMatchObject([{ app: t.row.app }]);
  }, 20_000);

  test("another runtime's `apps` entry is never written, and records never sent to it", async () => {
    const t = await publishIdle(false);
    const session = t.session;
    for await (const _ of session.send("more")) {
      // drain
    }
    await session.flushed();
    await t.first.runtime.dispose();
    await t.first.saver.drain();
    expect(await readFile(t.file, "utf8")).not.toContain('"type":"apps"');
    const record = await loaded(t.store, t.id);
    if (!record) throw new Error("not saved");
    expect(record.apps).toBeUndefined();
    // A laptop record WITH apps, resumed on a non-worker runtime: nothing goes.
    const other = await start(t.store, t.dir, false, {
      ...record,
      apps: [
        {
          app: t.row.app,
          url: t.row.url,
          artifactId: "page",
          version: 1,
          sha256: "ab".repeat(32),
          title: "Demo",
          publishedAt: 1,
        },
      ],
    });
    const resumed = other.runtime.createSession();
    for await (const _ of resumed.send("again")) {
      // drain
    }
    expect(other.rig.api.calls).toEqual([]);
    expect(other.rig.host.get(t.id)?.appsLink()?.list()).toEqual([]);
    await other.runtime.dispose();
  }, 20_000);
});

/**
 * decision-guard R5.1 / AGENTS §7: a guard verdict is the laptop's own, recorded
 * by ITS worker; a pod session records none — a `guard` entry another runtime's
 * `session/log` returns is never written to the laptop's file
 * (`local-runtime.ts`, the `entries` filter). Mutation: drop `entry.type !==
 * "guard"` from that filter → the pod's entry is on disk (red).
 */
describe("the laptop writes only its worker's guard verdicts", () => {
  /** A turn, then a verdict logged by the daemon's hosted session, then a turn that saves. */
  async function withVerdict(worker: boolean) {
    const { dir, store } = await tempStore();
    const first = await start(store, dir, worker, null);
    const session = first.runtime.createSession();
    for await (const _ of session.send("go")) {
      // drain
    }
    await session.flushed();
    const id = session.sessionId;
    if (!id) throw new Error("the session did not open");
    const hosted = first.rig.host.get(id);
    if (!hosted) throw new Error("no hosted session");
    // No desktop guard on this host: a block «unavailable», logged as the `guard` entry.
    await hosted.desktopGuard(
      { kind: "desktop_action", tool: "list_windows", args: {}, facts: { op: "list_windows" } },
      { callId: "c-guard" },
    );
    for await (const _ of session.send("more")) {
      // drain
    }
    await session.flushed();
    await first.runtime.dispose();
    await first.saver.drain();
    return readFile(join(dir, "sessions", `${id}.jsonl`), "utf8");
  }

  test("the worker's verdict reaches the file (the control: the entry is in the read)", async () => {
    expect(await withVerdict(true)).toContain('"type":"guard"');
  }, 20_000);

  test("a pod's (another runtime's) `guard` entry is never written", async () => {
    const text = await withVerdict(false);
    expect(text).toContain('"more"');
    expect(text).not.toContain('"type":"guard"');
  }, 20_000);
});
