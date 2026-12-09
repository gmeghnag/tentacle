/**
 * The laptop's dial for browser grants (docs/feat/devices-web-grants.md D3/D4):
 * `tentacle devices` and `/devices` ask the project's RUNNING daemon, once, and
 * hang up. Grants live in that daemon's memory, so none is ever started here.
 */
import {
  ChannelError,
  RemoteClient,
  WEB_GRANTS_NO_DAEMON,
  type WebGrantsAnswer,
  resolveGrant,
  revokeOutcomeLine,
  webGrantErrorLine,
  webGrantLine,
  webGrantRows,
  webSocketChannelFactory,
} from "@tentacle/client";
import { PermissionBroker, denyAll } from "@tentacle/core";
import { type DaemonRecord, processAlive, readDaemonRecords } from "@tentacle/daemon";
import { DEFAULT_STALE_AFTER_MS } from "./discovery.ts";
import { bounded } from "./kept-cmd.ts";
import { PS_DAEMON_TIMEOUT_MS, type PsDial } from "./ps-cmd.ts";
import { DAEMON_TOKEN_REFUSAL, pickDaemon } from "./serve-pick.ts";
import { CLIENT_INFO } from "./version.ts";

export interface ProjectDaemonConfig {
  readonly configDir: string;
  /** The folder whose daemon is asked. */
  readonly cwd: string;
}

export interface ProjectDaemonDeps {
  readonly records?: () => readonly DaemonRecord[];
  readonly dial?: PsDial;
  readonly alive?: (pid: number) => boolean;
  /** The bound on the whole exchange (default: `ps`'s, `PS_DAEMON_TIMEOUT_MS`). */
  readonly timeoutMs?: number;
}

export type ProjectDaemonOutcome<T> =
  | { readonly kind: "none" }
  | { readonly kind: "refused"; readonly text: string }
  | { readonly kind: "ok"; readonly value: T };

export async function withProjectDaemon<T>(
  config: ProjectDaemonConfig,
  fn: (client: RemoteClient) => Promise<T>,
  deps: ProjectDaemonDeps = {},
): Promise<ProjectDaemonOutcome<T>> {
  const alive = deps.alive ?? processAlive;
  let client: RemoteClient | undefined;
  let over = false;
  try {
    const records =
      deps.records?.() ??
      readDaemonRecords(config.configDir, { alive, freshWithinMs: DEFAULT_STALE_AFTER_MS });
    const pick = pickDaemon({ records, cwd: config.cwd, alive });
    if (pick.kind === "none") return { kind: "none" };
    if (pick.kind === "refused") return { kind: "refused", text: pick.text };
    const exchange = async (): Promise<T> => {
      // No `channelFactory`: one dial, no redial. No session is opened, so the
      // broker is never asked (this is not a session runtime).
      const channel = await (deps.dial ?? webSocketChannelFactory)(pick.url)();
      if (over) {
        // The bound fired while dialling: nobody else will hang this one up.
        channel.close();
        throw new Error("dialled too late");
      }
      client = new RemoteClient(channel, new PermissionBroker(denyAll), undefined, {
        clientInfo: CLIENT_INFO,
      });
      await client.initialize();
      return fn(client);
    };
    // A daemon that takes the connection and never answers must not hang us.
    const value = await bounded(exchange(), deps.timeoutMs ?? PS_DAEMON_TIMEOUT_MS);
    return { kind: "ok", value };
  } catch (error) {
    // D7: a loopback daemon started with a token is only known by its 401.
    const unauthorized = error instanceof ChannelError && error.kind === "unauthorized";
    return {
      kind: "refused",
      text: unauthorized ? DAEMON_TOKEN_REFUSAL : webGrantErrorLine(error),
    };
  } finally {
    over = true;
    client?.close();
  }
}

/** The browsers on this project's daemon, as rows. */
export async function listProjectWebGrants(
  config: ProjectDaemonConfig,
  now: () => number,
  deps: ProjectDaemonDeps = {},
): Promise<WebGrantsAnswer> {
  const out = await withProjectDaemon(
    config,
    async (client) => webGrantRows((await client.webGrants()).grants, now()),
    deps,
  );
  return out.kind === "ok" ? { kind: "ok", rows: out.value } : out;
}

export interface DisconnectResult {
  /** `false` = nothing was disconnected for the word: a refusal or a failure. */
  readonly ok: boolean;
  /** What to say; the candidates of an ambiguous word follow on their own lines. */
  readonly text: string;
}

/**
 * Disconnect the ONE browser a grant-id prefix names, resolved against a list
 * read now, never an older one (D3).
 */
export async function disconnectProjectWebGrant(
  config: ProjectDaemonConfig,
  word: string,
  now: () => number,
  deps: ProjectDaemonDeps = {},
): Promise<DisconnectResult> {
  const out = await withProjectDaemon(
    config,
    async (client): Promise<DisconnectResult> => {
      const { grants } = await client.webGrants();
      const resolved = resolveGrant(grants, word);
      if (resolved.kind === "short") {
        return {
          ok: false,
          text: `'${word}' names no browser — give at least 4 characters of its id`,
        };
      }
      if (resolved.kind === "none") {
        return { ok: false, text: `no browser matches '${word}'` };
      }
      if (resolved.kind === "many") {
        const candidates = webGrantRows(
          grants.filter((grant) => resolved.ids.includes(grant.grantId)),
          now(),
        ).map((row) => `  ${webGrantLine(row)}`);
        return {
          ok: false,
          text: [
            `'${word}' matches more than one browser — nothing disconnected:`,
            ...candidates,
          ].join("\n"),
        };
      }
      const [row] = webGrantRows([resolved.grant], now());
      if (row === undefined) return { ok: false, text: `no browser matches '${word}'` };
      const { revoked } = await client.webRevoke(row.grantId);
      return { ok: true, text: revokeOutcomeLine(row, revoked) };
    },
    deps,
  );
  if (out.kind === "ok") return out.value;
  return {
    ok: false,
    text: out.kind === "none" ? WEB_GRANTS_NO_DAEMON : out.text,
  };
}
