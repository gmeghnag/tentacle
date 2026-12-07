/**
 * The owner's case (docs/feat/model-providers-s2.md, owner 07/12): a daemon
 * started with a profile whose models live INSIDE the profile lists that
 * profile's effective models — the catalogue and the picker's groups come from
 * the loaded config with the profile applied, never the base file.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG_FILENAME, loadConfig, modelCatalogue } from "@tentacle/config";
import { modelGroups } from "@tentacle/daemon";

let dir: string;
let configDir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "harness-profile-picker-"));
  configDir = join(dir, "cfg");
  await mkdir(configDir, { recursive: true });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function load(content: unknown, profile: string) {
  await writeFile(join(configDir, CONFIG_FILENAME), JSON.stringify(content), "utf8");
  return loadConfig({
    env: { HOME: dir, TENTACLE_NO_SKILLS: "1" },
    configDir,
    cwd: "/launch",
    scaffold: false,
    profile,
  });
}

const groupsOf = (catalogue: ReturnType<typeof modelCatalogue>) =>
  modelGroups({
    providers: catalogue.providers,
    local: catalogue.local,
    start: catalogue.start,
    entries: catalogue.entries,
    discovered: [],
  });

describe("the picker lists the session's effective models (profile applied)", () => {
  test("old shape: profiles.<p>.models join the base entries, the profile's start wins", async () => {
    const config = await load(
      {
        model: { baseURL: "http://127.0.0.1:11434/v1", model: "base-main" },
        models: { basefast: { model: "base-fast" } },
        profiles: {
          work: {
            model: { model: "work-main" },
            models: { wfast: { model: "work-fast" }, wbig: { model: "work-big" } },
          },
        },
      },
      "work",
    );
    const catalogue = modelCatalogue(config);
    expect(catalogue.start.model).toBe("work-main");
    // A profile's `models` merge over the base's (profile semantics, unchanged).
    expect(catalogue.entries.map((entry) => entry.name)).toEqual(["basefast", "wbig", "wfast"]);
    const [only, ...rest] = groupsOf(catalogue);
    expect(rest).toEqual([]);
    expect(only?.provider).toBe("models");
    expect(only?.hint).toContain("tentacle config migrate");
    expect(only?.models.map((row) => row.alias ?? row.id)).toEqual(
      expect.arrayContaining(["work-main", "wbig", "wfast"]),
    );
    expect(JSON.stringify(only)).not.toContain("base-main");
  });

  test("new shape: profiles.<p>.model picks the profile's alias; groups per provider", async () => {
    const config = await load(
      {
        providers: {
          home: {
            baseURL: "http://127.0.0.1:11434/v1",
            models: { qwen: { id: "qwen3:8b" }, coder: { id: "qwen3-coder" } },
          },
        },
        model: "qwen",
        profiles: { work: { model: "coder" } },
      },
      "work",
    );
    const catalogue = modelCatalogue(config);
    expect(catalogue.start).toMatchObject({ model: "qwen3-coder", entry: "coder" });
    const groups = groupsOf(catalogue);
    expect(groups.map((group) => group.provider)).toEqual(["home"]);
    expect(groups[0]?.models.map((row) => row.alias)).toEqual(["qwen", "coder"]);
  });
});
