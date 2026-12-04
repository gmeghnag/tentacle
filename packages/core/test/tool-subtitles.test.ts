import { describe, expect, test } from "bun:test";
import { argsLine, scheduleSubtitle } from "../src/tool-subtitles.ts";

describe("scheduleSubtitle", () => {
  test("every / daily / at × workflow / prompt", () => {
    expect(scheduleSubtitle("schedule_create", '{"workflow":"w","every":"10m"}')).toBe(
      "every 10m · workflow w",
    );
    expect(scheduleSubtitle("schedule_create", '{"prompt":"say hi","daily":"07:30"}')).toBe(
      "daily 07:30 · prompt say hi",
    );
    expect(scheduleSubtitle("schedule_create", '{"workflow":"w","at":"2026-12-02T08:00"}')).toBe(
      "at 2026-12-02T08:00 · workflow w",
    );
  });

  test("key order does not matter; inputs are left out; prompt is one line", () => {
    const a = scheduleSubtitle("schedule_create", '{"daily":"07:30","workflow":"w"}');
    const b = scheduleSubtitle("schedule_create", '{"workflow":"w","daily":"07:30"}');
    expect(a).toBe("daily 07:30 · workflow w");
    expect(b).toBe(a);
    expect(
      scheduleSubtitle(
        "schedule_create",
        '{"workflow":"w","daily":"07:30","inputs":[{"name":"x","value":"y"}]}',
      ),
    ).toBe(a);
    expect(scheduleSubtitle("schedule_create", '{"prompt":"a\\nb","every":"1h"}')).toBe(
      "every 1h · prompt a b",
    );
  });

  test("control: list, delete with and without id", () => {
    expect(scheduleSubtitle("schedule_control", '{"action":"list"}')).toBe("list");
    expect(scheduleSubtitle("schedule_control", '{"action":"delete","id":"sc-3"}')).toBe(
      "delete sc-3",
    );
    expect(scheduleSubtitle("schedule_control", '{"action":"delete"}')).toBe("delete");
  });

  test("garbage → null, never a throw", () => {
    for (const raw of ['{"workflow":"x"', "[]", "7", "", '{"daily":"07:30"}', '{"workflow":"w"}']) {
      expect(scheduleSubtitle("schedule_create", raw)).toBeNull();
    }
    expect(scheduleSubtitle("schedule_control", "{}")).toBeNull();
    expect(scheduleSubtitle("other", '{"action":"list"}')).toBeNull();
  });
});

describe("argsLine", () => {
  test("never raw JSON", () => {
    expect(argsLine("not json")).toBe("not json");
    expect(argsLine('{"width":3,"height":4}')).toBe("3 × 4");
    expect(argsLine('{"url":"https://a.b/c"}')).toBe("https://a.b/c");
    expect(argsLine('{"path":"/x/y/z.png"}')).toBe("z.png");
    expect(argsLine('{"a":"b","c":true,"d":false,"e":{"f":1}}')).toBe("a b · c · e …");
    expect(argsLine("{}")).toBe("");
  });
});
