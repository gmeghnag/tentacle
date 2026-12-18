import { expect, test } from "bun:test";
import * as askOptions from "../../mobile/src/ask-options.ts";
import * as blink from "../../mobile/src/step-blink.ts";
import * as rail from "../../mobile/src/step-rail.ts";
import * as think from "../../mobile/src/thinking-motion.ts";
import * as steps from "../../mobile/src/tool-steps.ts";

test("the phone pure modules load in the web bundle graph", () => {
  expect(typeof askOptions.askLayout).toBe("function");
  expect(typeof steps.stepLayout).toBe("function");
  expect(typeof steps.groupCellView).toBe("function");
  expect(typeof rail.nodeY).toBe("function");
  expect(typeof blink.runningDotLook).toBe("function");
  expect(typeof think.thinkingLabel).toBe("function");
  expect(typeof think.breatheCurve).toBe("function");
});
