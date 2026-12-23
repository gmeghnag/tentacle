import { describe, expect, test } from "bun:test";
import {
  SPAWN_RETRY_ATTEMPTS,
  installSpawnRetry,
  isEpollSpawnFault,
  retryOnEpollFault,
} from "../test-spawn-retry.ts";

function fault(code: string): Error {
  return Object.assign(new Error(`${code}: invalid argument, epoll_ctl`), { code });
}

describe("retryOnEpollFault", () => {
  test("retries an epoll_ctl EINVAL / EBADF throw and returns the later success", () => {
    for (const code of ["EINVAL", "EBADF"]) {
      let calls = 0;
      const out = retryOnEpollFault(() => {
        calls++;
        if (calls < 3) throw fault(code);
        return "ok";
      });
      expect(out).toBe("ok");
      expect(calls).toBe(3);
    }
  });

  test("gives up after the bound and rethrows the fault", () => {
    let calls = 0;
    expect(() =>
      retryOnEpollFault(() => {
        calls++;
        throw fault("EINVAL");
      }),
    ).toThrow("epoll_ctl");
    expect(calls).toBe(SPAWN_RETRY_ATTEMPTS);
  });

  test("any other error passes through at once, not retried", () => {
    const others = [
      new Error("ENOENT: no such file, posix_spawn 'nope'"),
      Object.assign(new Error("EINVAL: invalid argument, open"), { code: "EINVAL" }),
      Object.assign(new Error("EACCES: epoll_ctl"), { code: "EACCES" }),
      "boom",
    ];
    for (const e of others) {
      let calls = 0;
      expect(() =>
        retryOnEpollFault(() => {
          calls++;
          throw e;
        }),
      ).toThrow();
      expect(calls).toBe(1);
      expect(isEpollSpawnFault(e)).toBe(false);
    }
  });

  test("a non-zero exit is a result, never retried", () => {
    let calls = 0;
    const r = retryOnEpollFault(() => {
      calls++;
      return { exitCode: 1 };
    });
    expect(r.exitCode).toBe(1);
    expect(calls).toBe(1);
  });
});

describe("installSpawnRetry", () => {
  test("wraps spawn and spawnSync of the host, and restores them", () => {
    let n = 0;
    const host = {
      spawn: () => "async",
      spawnSync: (..._a: never[]) => {
        if (++n < 2) throw fault("EBADF");
        return "sync";
      },
    };
    const original = host.spawnSync;
    const restore = installSpawnRetry(host);
    expect(host.spawnSync()).toBe("sync");
    expect(n).toBe(2);
    expect(host.spawn()).toBe("async");
    restore();
    expect(host.spawnSync).toBe(original);
  });
});
