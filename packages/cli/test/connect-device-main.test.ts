/**
 * `tentacle attach` through `main` (docs/eval/session-verbs.md D1): the routing,
 * the stores and the device dial as wired, and the pairing words `connect` used
 * to carry (D2). The key store is a test seam (a file store, as on Linux): the
 * real Keychain is never touched.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeBase64Url, formatPairingPayload } from "@tentacle/protocol";
import { defaultKeyStores } from "../src/connect-keys.ts";
import { createRecord, listRecordNames } from "../src/connect-store.ts";
import { type CliIO, main } from "../src/main.ts";

let configDir = "";
let before: string | undefined;
beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), "connect-main-"));
  before = process.env.TENTACLE_CONFIG_DIR;
  process.env.TENTACLE_CONFIG_DIR = configDir;
});
afterEach(() => {
  if (before === undefined) {
    // Computed: an env var is removed, not set to "undefined".
    const key = "TENTACLE_CONFIG_DIR";
    delete process.env[key];
  } else {
    process.env.TENTACLE_CONFIG_DIR = before;
  }
  rmSync(configDir, { recursive: true, force: true });
});

async function run(args: string[], io: CliIO = {}) {
  let text = "";
  const code = await main(["bun", "tentacle", ...args], {
    out: (t) => {
      text += t;
    },
    err: (t) => {
      text += t;
    },
    terminal: { stdin: false, stdout: false },
    connectKeys: (dir) => defaultKeyStores(dir, "linux"),
    ...io,
  });
  return { code, text };
}

const keyFiles = (): string[] => {
  const dir = join(configDir, "connect", "keys");
  return existsSync(dir) ? readdirSync(dir) : [];
};

async function addRecord(name: string, id = "ab".repeat(16)) {
  const record = createRecord(
    configDir,
    {
      id,
      computer: "workstation",
      computerKey: encodeBase64Url(new Uint8Array(32).fill(7)),
      computerPqId: encodeBase64Url(new Uint8Array(32).fill(8)),
      deviceId: "0123456789abcdef",
      addresses: ["ws://127.0.0.1:1/e2e"],
      keyStore: "file",
    },
    name,
  );
  await defaultKeyStores(configDir, "linux").file.put(record.id, new Uint8Array(64).fill(3));
  return record;
}

const LINE = formatPairingPayload({
  v: 3,
  key: new Uint8Array(32).fill(7),
  pqId: new Uint8Array(32).fill(8),
  computer: "Work Station",
  code: "ABCDEFGHJK",
  addresses: ["ws://127.0.0.1:1/e2e"],
});

describe("`connect` is a hidden alias, one minor release (D1, D2)", () => {
  test("it says so, then runs `attach`: the record is dialled, not refused", async () => {
    await addRecord("app");
    const { code, text } = await run(["connect", "app"]);
    expect(text).toContain("`tentacle connect` is now `tentacle attach`");
    // Red before green: before the alias, this was `[error]` + exit 2.
    expect(code).toBe(1);
    expect(text).toContain("app: no address answered — is `tentacle daemon` running there?");
  });

  test("`connect --pair <line>` carries the line to `pair` (its positional now)", async () => {
    let reads = 0;
    const { code, text } = await run(["connect", "--pair", "-"], {
      readStdin: async () => {
        reads++;
        return `${LINE}\n`;
      },
    });
    expect(text).toContain("`tentacle connect` is now `tentacle attach`");
    // Ran as `pair -`: the line was read and its (closed) address dialled —
    // not the host-side code of `pair` with no line, and not a refused verb.
    expect(reads).toBe(1);
    expect(text).toContain("can't pair");
    expect(code).toBe(1);
    expect(listRecordNames(configDir)).toEqual([]);
  });

  test("`connect --forget <name>` follows to `pair --forget`", async () => {
    await addRecord("app");
    const { code, text } = await run(["connect", "--forget", "app"]);
    expect(text).toContain("`tentacle connect` is now `tentacle attach`");
    expect(code).toBe(0);
    expect(text).toContain("tentacle devices revoke 0123456789abcdef");
    expect(listRecordNames(configDir)).toEqual([]);
  });
});

describe("attach through main", () => {
  test("no target = this folder's daemon; with none running, say how to start one", async () => {
    const { code, text } = await run(["attach"]);
    expect(code).toBe(1);
    expect(text).toContain("no daemon runs for this folder");
    expect(text).toContain("tentacle daemon");
  });

  test("a name with a token flag is refused, one line, nothing dialled", async () => {
    await addRecord("app");
    const { code, text } = await run(["attach", "app", "--token", "t"]);
    expect(code).toBe(2);
    expect(text).toContain("--token does not apply to a paired computer");
  });

  test("a ws(s):// target is still the token path", async () => {
    const { code, text } = await run(["attach", "ws://127.0.0.1:1", "--token", "t"]);
    expect(code).toBe(1);
    expect(text).toContain("Error · Couldn't attach\n");
    expect(text).not.toContain("paired");
  });

  test("a known name dials its record's address, with the device hint", async () => {
    await addRecord("app");
    const { code, text } = await run(["attach", "app"]);
    expect(code).toBe(1);
    expect(text).toContain("app: no address answered — is `tentacle daemon` running there?");
  });

  test("a missing key says to pair again (F2)", async () => {
    const record = await addRecord("app");
    await defaultKeyStores(configDir, "linux").file.remove(record.id);
    const { code, text } = await run(["attach", "app"]);
    expect(code).toBe(1);
    expect(text).toContain("key for 'app' unavailable (file) — pair again");
  });

  test("`pair -` reads the line from stdin", async () => {
    let reads = 0;
    const { code, text } = await run(["pair", "-"], {
      readStdin: async () => {
        reads++;
        return `${LINE}\n`;
      },
    });
    expect(reads).toBe(1);
    expect(code).toBe(1);
    // The line parsed and its (closed) address was dialled; nothing is left over.
    expect(text).toContain("can't pair");
    expect(keyFiles()).toEqual([]);
    expect(listRecordNames(configDir)).toEqual([]);
  });

  test("`pair --forget` removes the record and key, and names the revoke command", async () => {
    await addRecord("app");
    const { code, text } = await run(["pair", "--forget", "app"]);
    expect(code).toBe(0);
    expect(text).toContain("tentacle devices revoke 0123456789abcdef");
    expect(listRecordNames(configDir)).toEqual([]);
    expect(keyFiles()).toEqual([]);
  });

  test("`pair --forget` takes no pairing line", async () => {
    await addRecord("app");
    const { code, text } = await run(["pair", "--forget", "app", LINE]);
    expect(code).toBe(2);
    expect(text).toContain("--forget takes no pairing line");
    expect(listRecordNames(configDir)).toEqual(["app"]);
  });
});
