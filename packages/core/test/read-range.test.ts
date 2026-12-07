import { describe, expect, test } from "bun:test";
import { servedReadRange } from "../src/read-range.ts";

const PATH = "src/routes/auth.ts";

function row(
  input: Record<string, unknown>,
  output: string | undefined,
  extra: { name?: string; status?: string; spill?: { head: string } } = {},
) {
  return {
    name: "fs_read",
    status: "ok",
    args: JSON.stringify(input),
    ...(output === undefined ? {} : { output }),
    ...extra,
  };
}

const served = (path: string, a: number, b: number, n: number) =>
  `[${path} lines ${a}-${b} of ${n}]\nbody`;

const expected = (
  path: string,
  a: number,
  b: number,
  n: number,
  headerLine: number | null = 0,
) => ({
  path,
  label: `lines ${a}–${b} of ${n}`,
  headerLine,
});

describe("servedReadRange", () => {
  test("offset + limit, offset only, limit only", () => {
    const out = served(PATH, 40, 120, 310);
    const want = expected(PATH, 40, 120, 310);
    expect(servedReadRange(row({ path: PATH, offset: 40, limit: 81 }, out))).toEqual(want);
    expect(servedReadRange(row({ path: PATH, offset: 40 }, out))).toEqual(want);
    expect(servedReadRange(row({ path: PATH, limit: 81 }, out))).toEqual(want);
  });

  test("a path suffix is dropped, with and without an end", () => {
    const want = expected(PATH, 300, 310, 310);
    const out = served(PATH, 300, 310, 310);
    expect(servedReadRange(row({ path: `${PATH}:300:400` }, out))).toEqual(want);
    expect(servedReadRange(row({ path: `${PATH}:300` }, out))).toEqual(want);
  });

  test("with offset, a suffix-looking path is the path itself", () => {
    const path = "logs/at:12:30";
    expect(servedReadRange(row({ path, offset: 1 }, served(path, 1, 5, 5)))).toEqual(
      expected(path, 1, 5, 5),
    );
    // The stripped form is not what the tool writes here.
    expect(servedReadRange(row({ path, offset: 1 }, served("logs/at", 1, 5, 5)))).toBeNull();
  });

  test("a single line still says A–B", () => {
    expect(
      servedReadRange(row({ path: PATH, offset: 7, limit: 1 }, served(PATH, 7, 7, 9))),
    ).toEqual(expected(PATH, 7, 7, 9));
  });

  test("a whole-file read has no range, even when its text looks like a header", () => {
    expect(servedReadRange(row({ path: PATH }, served(PATH, 1, 2, 3)))).toBeNull();
    expect(servedReadRange(row({ path: PATH }, "plain content"))).toBeNull();
  });

  test("error, denied, running, queued and other tools have none", () => {
    const input = { path: PATH, offset: 40 };
    const out = served(PATH, 40, 120, 310);
    for (const status of ["error", "denied", "running", "queued"]) {
      expect(servedReadRange(row(input, out, { status }))).toBeNull();
    }
    expect(servedReadRange(row(input, out, { name: "fs_write" }))).toBeNull();
    expect(servedReadRange(row(input, undefined))).toBeNull();
  });

  test("unreadable args", () => {
    const out = served(PATH, 1, 2, 3);
    for (const args of ["not json", "null", "[]", '{"path":3,"offset":1}', '{"offset":1}']) {
      expect(servedReadRange({ name: "fs_read", status: "ok", args, output: out })).toBeNull();
    }
  });

  test("an empty slice (offset past the end) has none", () => {
    expect(
      servedReadRange(row({ path: PATH, offset: 500 }, served(PATH, 500, 499, 310))),
    ).toBeNull();
  });

  test("a spilled read takes the range from spill.head, not the banner", () => {
    const spill = { head: served(PATH, 1, 900, 2000) };
    const banner = "[large fs_read output: full output saved to x]\npreview";
    // The header is not in `output` (the banner): nothing to strip there.
    expect(servedReadRange(row({ path: PATH, offset: 1 }, banner, { spill }))).toEqual(
      expected(PATH, 1, 900, 2000, null),
    );
  });

  test("a cut head, pruned or unrelated text has none", () => {
    const input = { path: PATH, offset: 1 };
    expect(
      servedReadRange(row(input, "banner", { spill: { head: `[${PATH} lines 1-9` } })),
    ).toBeNull();
    for (const out of [
      "",
      "[pruned]",
      `[${PATH} lines 1-9 of 10] trailing`,
      `x [${PATH} lines 1-9 of 10]`,
      `\n[${PATH} lines 1-9 of 10]`,
    ]) {
      expect(servedReadRange(row(input, out))).toBeNull();
    }
  });

  test("a hook that rewrote the input: the served range when the path matches", () => {
    const note = '[hook] input modified by hook h; ran with: {"path":"x"}\n';
    const out = note + served(PATH, 10, 20, 30);
    // The note is line 0, so the header is line 1.
    const want = expected(PATH, 10, 20, 30, 1);
    // The stored args are the model's own: they may not ask for a range.
    expect(servedReadRange(row({ path: PATH }, out))).toEqual(want);
    expect(servedReadRange(row({ path: `${PATH}:1:5` }, out))).toEqual(want);
    // A spilled one: the note is the head's first line; the header is not in `output`.
    expect(servedReadRange(row({ path: PATH }, "banner", { spill: { head: out } }))).toEqual(
      expected(PATH, 10, 20, 30, null),
    );
  });

  test("a hook that redirected to another file: none", () => {
    const out = `[hook] input modified by hook h; ran with: {}\n${served("other.ts", 1, 2, 3)}`;
    expect(servedReadRange(row({ path: PATH, offset: 1 }, out))).toBeNull();
  });

  test("a header naming another file: none", () => {
    expect(servedReadRange(row({ path: PATH, offset: 1 }, served("other.ts", 1, 2, 3)))).toBeNull();
  });

  test("spaces, brackets, regex characters and a Windows drive match literally", () => {
    for (const path of ["my dir/a [1] (x)+.ts", "C:\\Users\\a b\\f.ts", "a.*?$^|{2}.ts"]) {
      expect(servedReadRange(row({ path, offset: 2 }, served(path, 2, 3, 4)))).toEqual(
        expected(path, 2, 3, 4),
      );
    }
    expect(servedReadRange(row({ path: "C:\\f.ts:2:3" }, served("C:\\f.ts", 2, 3, 4)))).toEqual(
      expected("C:\\f.ts", 2, 3, 4),
    );
    // A regex metacharacter never matches something else.
    expect(servedReadRange(row({ path: "a.ts", offset: 1 }, served("abts", 1, 2, 3)))).toBeNull();
  });
});
