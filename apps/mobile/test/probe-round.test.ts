/**
 * The Computers screen's probe round (docs/fix/mobile-probe-dead-project.md): a
 * dead project's probe must not hold the others' rows in `checking`. Every
 * probe here is a promise the test settles by hand: no clock, no sleep.
 */
import { describe, expect, test } from "bun:test";
import type { ComputerEntry } from "../src/computer-store.ts";
import { type SectionInputs, probeRound, probeRows, withObservation } from "../src/probe-round.ts";
import {
  type ProjectObservation,
  type ProjectRecordLike,
  projectSections,
} from "../src/project-rows.ts";

const paired = (id: string): ComputerEntry => ({
  id,
  state: "paired",
  computer: {
    id,
    name: "mac",
    computerKey: "key",
    addresses: ["ws://127.0.0.1:1/e2e"],
    deviceName: "iPhone",
    pairedAt: 1,
  },
});

const record = (id: string): ProjectRecordLike => ({ id, name: "mac", computerId: "mac-1" });

const answered: ProjectObservation = {
  probe: { ok: true, entries: [] },
  diagnosis: "ok",
  absent: false,
};

const failed: ProjectObservation = {
  probe: { ok: false, error: new Error("no address opened") },
  diagnosis: "unreachable",
  absent: false,
};

/** A probe per id, settled by hand. */
function handProbes() {
  const resolvers = new Map<string, (observation: ProjectObservation) => void>();
  return {
    observe: (entry: ComputerEntry) =>
      new Promise<ProjectObservation>((resolve) => {
        resolvers.set(entry.id, resolve);
      }),
    asked: () => [...resolvers.keys()],
    settle: (id: string, observation: ProjectObservation) => resolvers.get(id)?.(observation),
  };
}

/** Let every pending microtask run. */
async function flush(): Promise<void> {
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve();
  }
}

describe("probeRound", () => {
  test("T4: each probe lands as it settles, while a hanging one is still pending", async () => {
    const probes = handProbes();
    const landed: string[] = [];
    let done = false;
    const round = probeRound(["a", "b", "c"].map(paired), probes.observe, (id) => {
      landed.push(id);
    }).then((observations) => {
      done = true;
      return observations;
    });
    // All asked at once: A's hang delays no dial.
    expect(probes.asked()).toEqual(["a", "b", "c"]);
    probes.settle("c", answered);
    await flush();
    expect(landed).toEqual(["c"]);
    probes.settle("b", answered);
    await flush();
    expect(landed).toEqual(["c", "b"]);
    expect(done).toBe(false);
    probes.settle("a", failed);
    // The result stays parallel to the entries, whatever order they landed in.
    expect(await round).toEqual([failed, answered, answered]);
    expect(landed).toEqual(["c", "b", "a"]);
  });

  test("a broken entry is never dialled and lands at once, even beside a hanging one (F7)", async () => {
    const probes = handProbes();
    const landed: [string, ProjectObservation][] = [];
    void probeRound(
      [paired("a"), { id: "x", state: "broken", name: "x" }],
      probes.observe,
      (id, observation) => {
        landed.push([id, observation]);
      },
    );
    await flush();
    expect(probes.asked()).toEqual(["a"]);
    expect(landed).toEqual([["x", answered]]);
  });

  test("an empty list resolves with no landing (F7)", async () => {
    let landings = 0;
    const observations = await probeRound([], handProbes().observe, () => {
      landings += 1;
    });
    expect(observations).toEqual([]);
    expect(landings).toBe(0);
  });

  test("T5: the section is honest at every landing (F8)", async () => {
    const records = ["a", "b", "c"].map(record);
    const probes = handProbes();
    let inputs: SectionInputs | undefined;
    const round = probeRound(["a", "b", "c"].map(paired), probes.observe, (id, observation) => {
      inputs = withObservation(inputs, records, id, observation);
    });
    const section = () => {
      const [only] = projectSections(records, inputs?.observations ?? []);
      return { state: only?.state, rows: only?.rows.map((row) => row.state) };
    };
    expect(section()).toEqual({ state: "checking", rows: ["checking", "checking", "checking"] });
    probes.settle("b", answered);
    probes.settle("c", answered);
    await flush();
    expect(section()).toEqual({ state: "online", rows: ["checking", "new", "new"] });
    probes.settle("a", failed);
    await round;
    // A sibling answered, so the failed one is a stopped project.
    expect(section()).toEqual({ state: "online", rows: ["stopped", "new", "new"] });
  });
});

describe("withObservation (F6)", () => {
  test("T6: observations are carried by id onto this read's records", () => {
    const previous: SectionInputs = {
      records: [record("a"), record("b")],
      observations: [failed, answered],
    };
    // A was removed, C is new and is the one that landed.
    const next = withObservation(previous, [record("b"), record("c")], "c", failed);
    expect(next.records.map((entry) => entry.id)).toEqual(["b", "c"]);
    expect(next.observations).toEqual([answered, failed]);
  });

  test("a record never seen before is a hole until its probe lands", () => {
    const records = [record("a"), record("b")];
    const first = withObservation(undefined, records, "b", answered);
    expect(first.observations).toEqual([undefined, answered]);
    const grown = withObservation(first, [...records, record("c")], "a", failed);
    expect(grown.observations).toEqual([failed, answered, undefined]);
  });

  test("a landed row is replaced, and the others keep their previous verdict across a reprobe", () => {
    const records = [record("a"), record("b")];
    const previous: SectionInputs = { records, observations: [failed, answered] };
    expect(withObservation(previous, records, "a", answered).observations).toEqual([
      answered,
      answered,
    ]);
  });
});

describe("probeRows (the drawer's round, row by row)", () => {
  test("T4: a hanging project holds back only its own row", async () => {
    const hang = Promise.withResolvers<ProjectObservation>();
    const delivered: string[] = [];
    const round = probeRows(
      [paired("a"), paired("b"), paired("c")],
      (entry) => (entry.id === "a" ? hang.promise : Promise.resolve(answered)),
      (row) => delivered.push(`${row.id}=${row.state}`),
    );
    for (let i = 0; i < 5; i++) {
      await Promise.resolve();
    }
    expect([...delivered].sort()).toEqual(["b=ok", "c=ok"]);
    hang.resolve(failed);
    const all = await round;
    expect(all.map((r) => `${r.id}=${r.state}`)).toEqual(["a=unreachable", "b=ok", "c=ok"]);
    expect(delivered).toHaveLength(3);
  });

  test("a broken entry is a row at once and is never dialled", async () => {
    const dialled: string[] = [];
    const broken: ComputerEntry = { id: "x", state: "broken", name: "x" };
    const rows = await probeRows([broken], (entry) => {
      dialled.push(entry.id);
      return Promise.resolve(answered);
    });
    expect(dialled).toEqual([]);
    expect(rows[0]?.id).toBe("x");
  });
});

describe("pq-identity O8: a `repair` entry is never dialled", () => {
  test("probeRound / probeRows never observe it, and its row is the Re-pair banner (mutation: observe non-broken → red)", async () => {
    const entry = paired("old");
    const repair: ComputerEntry =
      entry.state === "paired" ? { id: "old", state: "repair", computer: entry.computer } : entry;
    let observed = 0;
    const observe = async () => {
      observed += 1;
      return answered;
    };
    await probeRound([repair], observe);
    const rows = await probeRows([repair], observe);
    expect(observed).toBe(0);
    expect(rows[0]?.state).toBe("repair");
    expect(rows[0]?.action).toBe("pair-again");
  });
});
