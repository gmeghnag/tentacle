/**
 * fix/mobile-builtin-bg-reload: the Tools sheet across a link drop, over a REAL
 * in-process daemon through the app's own foreground gate. A fake port cannot
 * show it: the bug is the ORDER of the client's `up` and its re-attach (the
 * harness is `session-resync-link.test.ts`'s).
 */
import { describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import { RemoteClient } from "@tentacle/client";
import {
  type ExecutionEnvironment,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
} from "@tentacle/core";
import { Connection, SessionHost } from "@tentacle/daemon";
import { DomainErrorCode } from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { type DuplexChannel, createChannelPair } from "@tentacle/transport";
import { createForegroundGate } from "../src/foreground-gate.ts";
import { createSessionController } from "../src/session-controller.ts";
import {
  type InfoPort,
  type SessionInfoController,
  createSessionInfo,
} from "../src/session-info-controller.ts";
import { type SendableHandle, createSessionScreen } from "../src/session-screen-controller.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(what: string, check: () => boolean, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error(`timed out: ${what}`);
    }
    await sleep(5);
  }
}

const echo: ModelProvider = {
  id: "echo",
  async *stream(): AsyncIterable<StreamEvent> {
    yield { type: "text", delta: "ok" };
    yield { type: "done" };
  },
};

function daemon(): SessionHost {
  return new SessionHost({
    defaultCwd: "/tmp/mobile-info-resume",
    createAgent: () => {
      const permissions = new PermissionBroker();
      const agent = new Agent({
        model: echo,
        tools: new ToolRegistry(),
        env: { id: "e" } as unknown as ExecutionEnvironment,
        requestPermission: (req, options) => permissions.request(req, options),
      });
      return { agent, permissions };
    },
  });
}

/** A client with one live session, dialling through the app's foreground gate. */
async function dial(host: SessionHost = daemon(), join?: string) {
  const connect = (): DuplexChannel => {
    const [server, client] = createChannelPair();
    let connection: Connection | null = null;
    const serverEnd: DuplexChannel = {
      send: (data) => server.send(data),
      sendBytes: (data) => server.sendBytes(data),
      close: () => server.close(),
      setOnMessage: (h) => server.setOnMessage(h),
      setOnBytes: (h) => server.setOnBytes(h),
      setOnClose: (h) =>
        server.setOnClose(() => {
          h();
          connection?.close();
        }),
    };
    connection = new Connection(serverEnd, host);
    return client;
  };
  const gate = createForegroundGate(async () => connect());
  const client = new RemoteClient(await gate.dial(), new PermissionBroker(), undefined, {
    channelFactory: gate.dial,
    random: () => 0,
    onError: () => {},
  });
  await client.initialize();
  const sid = join ?? crypto.randomUUID();
  // `join`: the session already runs on `host`, and the screen makes its own attach.
  const handle = client.newSession(undefined, sid);
  if (join === undefined) {
    for await (const _event of handle.send("hi")) {
      // drain: the session is open on the daemon
    }
  }
  return { host, client, gate, sid, handle };
}

/** The controller, wired like `App.tsx` wires it, with every session pull counted. */
async function sheet() {
  const phone = await dial();
  const asked = { skills: 0, tools: 0, context: 0 };
  const settled = { skills: 0, tools: 0, context: 0 };
  const count = <T>(name: keyof typeof asked, work: () => Promise<T>): Promise<T> => {
    asked[name] += 1;
    return work().finally(() => {
      settled[name] += 1;
    });
  };
  const reported: unknown[] = [];
  const info: SessionInfoController = createSessionInfo({
    daemon: () => phone.client.daemonInfo(),
    now: () => Date.now(),
    computerName: () => "mac",
    title: () => "t",
    phase: () => "open",
    sessionId: phone.sid,
    mcpStatus: () => phone.client.mcpStatus(),
    sessionList: () => phone.client.sessionList({ limit: 200 }),
    session: () => ({
      skills: () => count("skills", () => phone.handle.skills()),
      tools: () => count("tools", () => phone.handle.tools()),
      context: () => count("context", () => phone.handle.context()),
    }),
    onLink: (listener) =>
      phone.client.onLinkStatus((s) => listener(s.state === "up" ? "up" : "down")),
    onPullError: (section, failure) => reported.push({ section, ...failure }),
  });
  const kinds = () => {
    const tools = info.state().tools;
    const kind = (p: { readonly state: string; readonly kind?: string } | undefined) =>
      p?.state === "error" ? `error:${p.kind}` : p?.state;
    return {
      mcp: kind(tools.mcp),
      skills: kind(tools.skills),
      builtins: kind(tools.builtins),
      context: info.state().openContext === null ? "none" : "ready",
    };
  };
  const stop = () => {
    info.close();
    phone.client.close();
  };
  return { ...phone, info, asked, settled, reported, kinds, stop };
}

const allReady = { mcp: "ready", skills: "ready", builtins: "ready", context: "ready" } as const;

describe("the Tools sheet across a link drop", () => {
  test("idle sheet: background, resume → the session pulls are asked again and land", async () => {
    const s = await sheet();
    await s.info.open();
    expect(s.kinds()).toEqual(allReady);
    s.gate.suspend();
    await until("link down", () => s.info.state().link === "down");
    s.gate.resume();
    await until(
      "second round of session pulls",
      () => s.settled.skills === 2 && s.settled.tools === 2 && s.settled.context === 2,
    );
    await until("sheet settled", () => !Object.values(s.kinds()).includes("loading"));
    expect(s.kinds()).toEqual(allReady);
    expect(s.asked).toEqual({ skills: 2, tools: 2, context: 2 });
    expect(s.reported).toEqual([]);
    s.stop();
  });

  test("pulls cut in flight read offline while down, then reload", async () => {
    const s = await sheet();
    await s.info.open();
    let down = false;
    const off = s.client.onLinkStatus((status) => {
      down = status.state !== "up";
    });
    const cut = s.info.refresh();
    s.gate.suspend();
    await cut;
    // The CLIENT's status, not the sheet's `link`: that one is what is asserted.
    await until("client link down", () => down);
    off();
    expect(s.kinds()).toEqual({
      mcp: "error:offline",
      skills: "error:offline",
      builtins: "error:offline",
      context: "none",
    });
    expect(s.info.state().link).toBe("down");
    expect(s.info.state().view.banner?.kind).toBe("offline");
    expect(s.reported).toEqual([]);
    s.gate.resume();
    await until("all ready again", () => Object.values(s.kinds()).every((k) => k === "ready"));
    expect(s.info.state().link).toBe("up");
    expect(s.reported).toEqual([]);
    s.stop();
  });
});

/**
 * Amendment 1: the REAL screen. After a background it resyncs on `up` (leaves the
 * session and attaches again), so the sheet's reads on the old handle are refused.
 */
describe("the Tools sheet on the real screen", () => {
  test("background with the sheet open, resume → the resync's attach reloads it", async () => {
    const laptop = await dial();
    const phone = await dial(laptop.host, laptop.sid);
    const trace: string[] = [];
    const screen = createSessionScreen({
      sessionId: phone.sid,
      archived: false,
      title: "t",
      project: "p",
      controller: createSessionController<SendableHandle>({
        newSession: (id) =>
          phone.client.newSession(undefined, id, undefined, {
            attach: {},
          }) as unknown as SendableHandle,
      }),
      broker: new PermissionBroker(),
      now: () => Date.now(),
      trace: (event) => {
        if (event.kind === "attach" || event.kind === "resync") {
          trace.push(`${event.kind} ${event.state}`);
        }
      },
      info: (handle): InfoPort => ({
        daemon: () => phone.client.daemonInfo(),
        now: () => Date.now(),
        computerName: () => "mac",
        title: () => "t",
        phase: () => (handle() === null ? "failed" : "open"),
        sessionId: phone.sid,
        mcpStatus: () => phone.client.mcpStatus(),
        sessionList: () => phone.client.sessionList({ limit: 200 }),
        session: () => {
          const live = handle() as unknown as typeof phone.handle | null;
          return live === null
            ? null
            : {
                skills: () => live.skills(),
                tools: () => live.tools(),
                context: () => live.context(),
              };
        },
        onLink: (listener) =>
          phone.client.onLinkStatus((s) => listener(s.state === "up" ? "up" : "down")),
      }),
    });
    const off = phone.client.onLinkStatus((s) => screen.link(s.state === "up"));
    const kinds = () => {
      const info = screen.state().info;
      const kind = (p: { readonly state: string; readonly kind?: string } | undefined) =>
        p?.state === "error" ? `error:${p.kind}` : p?.state;
      return {
        mcp: kind(info?.tools.mcp),
        skills: kind(info?.tools.skills),
        builtins: kind(info?.tools.builtins),
        context: (info?.openContext ?? null) === null ? "none" : "ready",
      };
    };
    screen.appState("active");
    await screen.open();
    await screen.openInfo();
    expect(kinds()).toEqual(allReady);

    screen.appState("background");
    phone.gate.suspend();
    await until("link down", () => screen.state().info?.link === "down");
    screen.appState("active");
    phone.gate.resume();
    await until("the resync ended", () =>
      trace.some((line) => line === "resync kept" || line === "resync done"),
    );
    await until("sheet settled", () => !Object.values(kinds()).includes("loading"));
    expect(kinds()).toEqual(allReady);

    off();
    screen.dispose();
    laptop.client.close();
    phone.client.close();
  });
});

/** Run `work` synchronously inside the next `up`: before the re-attach has landed. */
async function atNextUp<T>(
  phone: Awaited<ReturnType<typeof dial>>,
  work: () => Promise<T>,
): Promise<{ readonly outcome: Promise<{ value?: T; error?: unknown }> }> {
  let outcome: Promise<{ value?: T; error?: unknown }> | null = null;
  let sawDown = false;
  const off = phone.client.onLinkStatus((s) => {
    if (s.state !== "up") {
      sawDown = true;
      return;
    }
    if (sawDown && outcome === null) {
      outcome = work().then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
    }
  });
  phone.gate.suspend();
  await until("link down", () => sawDown);
  phone.gate.resume();
  await until("next up", () => outcome !== null);
  off();
  // Wrapped, so awaiting this helper does not await the read itself.
  return { outcome: outcome as unknown as Promise<{ value?: T; error?: unknown }> };
}

const codeOf = (error: unknown) => (error as { code?: number } | undefined)?.code;

describe("session reads issued before the re-attach", () => {
  test("browserStatus from inside `up` is not refused with UnknownSession", async () => {
    const phone = await dial();
    const { outcome } = await atNextUp(phone, () => phone.client.browserStatus(phone.sid));
    expect(codeOf((await outcome).error)).not.toBe(DomainErrorCode.UnknownSession);
    phone.client.close();
  });

  test("while the link is down a read still rejects at once", async () => {
    const phone = await dial();
    let down = false;
    phone.client.onLinkStatus((s) => {
      down = s.state !== "up";
    });
    phone.gate.suspend();
    await until("link down", () => down);
    for (const read of [
      () => phone.client.sessionTools(phone.sid),
      () => phone.client.sessionSkills(phone.sid),
      () => phone.client.sessionContext(phone.sid),
      // The sheet's `run()` awaits this one too: a waiting read would hold a
      // pull-to-refresh for the whole outage.
      () => phone.client.browserStatus(phone.sid),
    ]) {
      let message = "pending";
      read().catch((error: Error) => {
        message = error.message;
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(message).toBe("not connected to the daemon");
    }
    phone.client.close();
  });

  test("a drop while a read waits: it lands on a later live link", async () => {
    const phone = await dial();
    let reads = 0;
    const { outcome } = await atNextUp(phone, () => {
      const read = phone.client.sessionTools(phone.sid);
      read.then(
        () => {
          reads += 1;
        },
        () => {},
      );
      phone.gate.suspend();
      return read;
    });
    expect(reads).toBe(0);
    phone.gate.resume();
    const landed = await outcome;
    expect(landed.error).toBeUndefined();
    expect(landed.value).toBeDefined();
    phone.client.close();
  });

  test("a client closed while a read waits rejects it (no hang)", async () => {
    const phone = await dial();
    const { outcome } = await atNextUp(phone, () => {
      const read = phone.client.sessionTools(phone.sid);
      phone.client.close();
      return read;
    });
    expect((await outcome).error).toBeInstanceOf(Error);
  });

  test("an id this client never registered is sent at once and refused by the daemon", async () => {
    const phone = await dial();
    const { outcome } = await atNextUp(phone, () => phone.client.sessionTools(crypto.randomUUID()));
    expect(codeOf((await outcome).error)).toBe(DomainErrorCode.UnknownSession);
    phone.client.close();
  });
});
