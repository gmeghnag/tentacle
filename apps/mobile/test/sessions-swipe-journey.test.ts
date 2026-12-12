/**
 * The core journey of docs/feat/sessions-swipe.md (AGENTS §8): the person
 * swipes a RUNNING session on the phone → «Stop & archive» → the laptop's
 * `/sessions` (`session/list`) lists it archived, its turn stopped → Unarchive
 * on the phone → listed live, and it survives the next reaper sweep → Delete →
 * an `open` of it is `SessionDeleted`.
 *
 * Real `SessionHost` (persisting, like `serve`) + `Connection`; the phone is a
 * `RemoteClient` built from the app's own `APP_CLIENT_OPTIONS`, driven through
 * the app's own controller (`createDrawerRowActions`) and view-models
 * (`rows` → `swipeActions`); the laptop is a second client, attached to the
 * session. Crosses: persistence ownership (a daemon session, archived and
 * revived by the daemon), the archive/reopen rule (only an explicit act
 * revives), a turn on another device stopped by one request (D2).
 */
import { describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import { RemoteClient } from "@tentacle/client";
import {
  type ChatRequest,
  type ExecutionEnvironment,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
} from "@tentacle/core";
import { Connection, SessionHost, SessionPersister } from "@tentacle/daemon";
import { DomainErrorCode } from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { RpcError, createChannelPair } from "@tentacle/transport";
import { SpyDaemonStore } from "../../../packages/daemon/test/support/daemon-store-spy.ts";
import { APP_CLIENT_OPTIONS } from "../src/connection.ts";
import { createDrawerRowActions } from "../src/drawer-row-actions.ts";
import { archiveConfirm, swipeActions } from "../src/drawer-row-menu.ts";
import { rows } from "../src/session-list.ts";

const CWD = "/tmp/sessions-swipe-journey";
const TTL = 24 * 3_600_000;

/** A turn that runs until it is aborted (the archive's abort ends it). */
class UntilAborted implements ModelProvider {
  readonly id = "until-aborted";
  calls = 0;
  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    this.calls++;
    await new Promise<void>((resolve) => {
      if (request.signal?.aborted) resolve();
      request.signal?.addEventListener("abort", () => resolve(), { once: true });
    });
    throw new Error("aborted");
  }
}

async function until(pred: () => boolean | Promise<boolean>, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await pred())) {
    if (Date.now() > deadline) throw new Error("timed out waiting for the condition");
    await new Promise((r) => setTimeout(r, 2));
  }
}

function dial(host: SessionHost, phone: boolean): RemoteClient {
  const [d, c] = createChannelPair();
  new Connection(d, host);
  return phone
    ? new RemoteClient(c, new PermissionBroker(), undefined, APP_CLIENT_OPTIONS)
    : new RemoteClient(c, new PermissionBroker());
}

describe("journey: swipe Stop & archive → Unarchive → Delete", () => {
  test("phone and laptop see the same daemon truth at every step", async () => {
    const clock = { t: 1_000_000 };
    const model = new UntilAborted();
    const host = new SessionHost({
      defaultCwd: CWD,
      now: () => clock.t,
      persister: new SessionPersister({
        store: new SpyDaemonStore(),
        cwd: CWD,
        model: "m",
        onError: () => {},
      }),
      createAgent: () => {
        const permissions = new PermissionBroker();
        const agent = new Agent({
          model,
          tools: new ToolRegistry(),
          env: {} as ExecutionEnvironment,
          requestPermission: (req, options) => permissions.request(req, options),
        });
        return { agent, permissions };
      },
    });

    // The laptop works in a session: a turn is running there.
    const laptop = dial(host, false);
    await laptop.initialize();
    const id = await laptop.openSession(CWD);
    await laptop.prompt(id, "t1", "go");
    await until(() => host.get(id)?.running === true);

    // The phone lists it and swipes it: «Stop & archive», which asks first.
    const phone = dial(host, true);
    await phone.initialize();
    const listed = rows((await phone.sessionList()).sessions, clock.t).active;
    const row = listed.find((r) => r.sessionId === id);
    expect(row?.running).toBe(true);
    if (!row) throw new Error("row not listed");
    const [, archive] = swipeActions(row);
    expect(archive.label).toBe("Stop & archive");
    expect(archive.confirm).toBe(true);
    expect(archiveConfirm(row)?.message).toBe(
      "Stops its running turn, then archives it. It is open on another device.",
    );

    // The app's controller, wired as App.tsx wires it: the strict client calls.
    const reread: string[] = [];
    const actions = createDrawerRowActions({
      pin: (_c, sessionId, pinned) => phone.pinSession(sessionId, pinned),
      remove: (_c, sessionId) => phone.removeSession(sessionId),
      archive: (_c, sessionId) => phone.archiveSession(sessionId),
      unarchive: (_c, sessionId) => phone.unarchiveSession(sessionId),
      reread: (computerId) => reread.push(computerId),
      navigate: () => {},
      currentId: () => null,
      nextAfterCurrent: () => null,
    });

    // 1. Stop & archive: ONE request ends the laptop's turn and archives it.
    await actions.archive("mac", { id });
    expect(actions.state().error).toBeNull();
    expect(reread).toEqual(["mac"]);
    const afterArchive = (await laptop.sessionList()).sessions.find((s) => s.sessionId === id);
    expect(afterArchive?.archived).toBe(true);
    expect(afterArchive?.running).toBe(false);
    expect(host.get(id)).toBeUndefined();

    // 2. Unarchive, a day later: live and detached, back in the laptop's list.
    clock.t += 2 * TTL;
    await actions.unarchive("mac", { id });
    expect(actions.state().error).toBeNull();
    const afterUnarchive = (await laptop.sessionList()).sessions.find((s) => s.sessionId === id);
    expect(afterUnarchive?.archived).toBeFalsy();
    expect(afterUnarchive?.attached).toBe(0);
    // ... and the next sweep does not archive it again (its clock is the unarchive's).
    clock.t += 61_000;
    expect(host.reapExpired({ idleTtlMs: TTL })).toEqual([]);
    expect(host.get(id)).toBeDefined();
    expect(model.calls).toBe(1); // nothing re-ran

    // 3. Delete: gone for every device, and never reopened.
    await actions.confirmDelete("mac", { id });
    expect(actions.state().error).toBeNull();
    expect((await laptop.sessionList()).sessions.some((s) => s.sessionId === id)).toBe(false);
    let code: number | undefined;
    try {
      host.open({ sessionId: id, reopen: true }, { send: () => {} });
    } catch (error) {
      code = error instanceof RpcError ? error.code : undefined;
    }
    expect(code).toBe(DomainErrorCode.SessionDeleted);

    phone.close();
    laptop.close();
  });
});
