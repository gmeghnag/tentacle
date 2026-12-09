/**
 * The «Connected browsers» state (docs/feat/web-grant-pairing.md §5): asks
 * every paired computer for `device/web_grants`, revokes one, and feeds the
 * pure `browserRows`. Wiring only — the rows are `web-grants-list.ts`'s. The
 * phone stores nothing: a refresh rebuilds everything from the daemons.
 */
import {
  type DeviceWebGrantsResult,
  type DeviceWebRevokeResult,
  JsonRpcErrorCode,
} from "@tentacle/protocol";
import { useCallback, useMemo, useRef, useState } from "react";
import {
  type BrowserRow,
  type ComputerGrants,
  type RevokeState,
  browserRows,
} from "./web-grants-list.ts";

/** The two client calls this needs (a `RemoteClient` has both). */
export interface WebGrantsClient {
  webGrants(): Promise<DeviceWebGrantsResult>;
  webRevoke(grantId: string): Promise<DeviceWebRevokeResult>;
}

export interface GrantsComputer {
  readonly id: string;
  readonly name: string;
  readonly projectLabel?: string;
}

/** A row key is `<computerId>:<grantId>`; the grant id is hex, so the LAST colon splits. */
function splitKey(key: string): { computerId: string; grantId: string } {
  const at = key.lastIndexOf(":");
  return { computerId: key.slice(0, at), grantId: key.slice(at + 1) };
}

export function useWebGrants(
  computers: readonly GrantsComputer[],
  clientOf: (id: string) => WebGrantsClient | undefined,
): {
  readonly rows: readonly BrowserRow[];
  readonly refresh: () => void;
  readonly disconnect: (key: string) => void;
} {
  const [answers, setAnswers] = useState<ReadonlyMap<string, ComputerGrants>>(new Map());
  const [revokes, setRevokes] = useState<ReadonlyMap<string, RevokeState>>(new Map());
  const generation = useRef(0);

  const refresh = useCallback(() => {
    const mine = ++generation.current;
    void Promise.all(
      computers.map(async (c): Promise<[string, ComputerGrants]> => {
        const client = clientOf(c.id);
        if (client === undefined) return [c.id, { kind: "offline" }];
        try {
          const result = await client.webGrants();
          return [c.id, { kind: "ok", grants: result.grants }];
        } catch (error) {
          const code = (error as { code?: unknown } | null)?.code;
          return [c.id, { kind: code === JsonRpcErrorCode.MethodNotFound ? "old" : "offline" }];
        }
      }),
    ).then((entries) => {
      // A slower, older refresh never overwrites a newer one.
      if (mine === generation.current) setAnswers(new Map(entries));
    });
  }, [computers, clientOf]);

  const disconnect = useCallback(
    (key: string) => {
      const { computerId, grantId } = splitKey(key);
      const client = clientOf(computerId);
      const set = (state: RevokeState | undefined) =>
        setRevokes((current) => {
          const next = new Map(current);
          if (state === undefined) next.delete(key);
          else next.set(key, state);
          return next;
        });
      if (client === undefined) {
        set("failed");
        return;
      }
      set("pending");
      client.webRevoke(grantId).then(
        () => {
          // Revoked, or already gone (expired / revoked elsewhere): the
          // refresh drops the row either way.
          set(undefined);
          refresh();
        },
        () => set("failed"),
      );
    },
    [clientOf, refresh],
  );

  const rows = useMemo(
    () =>
      browserRows(
        computers.map((c) => ({ ...c, grants: answers.get(c.id) ?? { kind: "offline" } })),
        revokes,
      ),
    [computers, answers, revokes],
  );
  return { rows, refresh, disconnect };
}
