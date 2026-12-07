import { describe, expect, test } from "bun:test";
import { warning } from "@tentacle/core";
/** `/model`'s pure rules (docs/feat/model-switch.md T5). */
import { info } from "@tentacle/core";
import { DomainErrorCode, JsonRpcErrorCode } from "../../protocol/src/jsonrpc.ts";
import {
  MODEL_USAGE,
  modelSwitchFailedNotice,
  parseModelArg,
  switchedNotice,
  viewModel,
} from "../src/model-switch.ts";
import { words } from "./support/notice-plain.ts";
import { plain } from "./support/notice-plain.ts";

const coded = (code: number, message: string) => Object.assign(new Error(message), { code });

describe("parseModelArg", () => {
  test("nothing lists; a word selects; default is the start model", () => {
    expect(parseModelArg("/model")).toEqual({ list: true });
    expect(parseModelArg("  /model   ")).toEqual({ list: true });
    expect(parseModelArg("/model haiku")).toEqual({ name: "haiku" });
    expect(parseModelArg("/model   qwen-local ")).toEqual({ name: "qwen-local" });
    expect(parseModelArg("/model default")).toEqual({ name: null });
  });

  test("two words are the usage", () => {
    expect(parseModelArg("/model haiku now")).toEqual({ usage: MODEL_USAGE });
    expect(plain(MODEL_USAGE)).toContain("/model <name|id>");
    expect(plain(MODEL_USAGE)).toContain("/model default");
  });
});

describe("switchedNotice", () => {
  const next = { active: "haiku", model: "haiku-id", contextWindow: 22_000 };

  test("old → new, for this session", () => {
    expect(words(switchedNotice("main-id", next))).toBe(
      "Model: main-id → haiku-id (for this session)",
    );
    expect(words(switchedNotice("main-id", next, 22_000))).not.toContain("/compact");
    expect(words(switchedNotice("main-id", next, null))).not.toContain("/compact");
  });

  test("a context past the new window says to compact first", () => {
    expect(plain(switchedNotice("main-id", next, 50_000))).toContain(
      "context ~50k exceeds haiku-id's window 22k: /compact first",
    );
  });
});

describe("modelSwitchFailedNotice", () => {
  test("a running turn or compaction says when to retry", () => {
    expect(words(modelSwitchFailedNotice(coded(DomainErrorCode.TurnInProgress, "x")))).toBe(
      "Model not switched",
    );
    expect(modelSwitchFailedNotice(coded(DomainErrorCode.CompactInProgress, "x"))).toEqual(
      warning("Model not switched", "a compaction is running — switch the model after it ends"),
    );
  });

  test("everything else shows the daemon's own words, on one line", () => {
    for (const code of [
      JsonRpcErrorCode.MethodNotFound,
      JsonRpcErrorCode.InvalidParams,
      JsonRpcErrorCode.InvalidRequest,
    ]) {
      expect(words(modelSwitchFailedNotice(coded(code, "no\nsuch thing")))).toBe(
        "Model not switched",
      );
    }
    expect(modelSwitchFailedNotice("plain")).toEqual(warning("Model not switched", "plain"));
  });
});

describe("viewModel", () => {
  const startup = { label: "main-id", contextWindow: 111_000 };
  const session = {};
  const switched = { session, label: "haiku-id", contextWindow: 22_000 };

  test("the switched figures while the view is on that session", () => {
    expect(viewModel(startup, switched, session)).toEqual({
      label: "haiku-id",
      contextWindow: 22_000,
    });
  });

  test("another session, none, or no switch: the startup ones", () => {
    expect(viewModel(startup, switched, {})).toEqual(startup);
    expect(viewModel(startup, switched, null)).toEqual(startup);
    expect(viewModel(startup, null, session)).toEqual(startup);
  });
});
