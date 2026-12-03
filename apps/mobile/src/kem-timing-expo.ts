/**
 * The ML-KEM timing probe on the device (docs/feat/pq-kem-primitive.md). DEV
 * BUILDS ONLY: `App.tsx` calls it under `__DEV__`. It is imported statically so
 * that the Release bundle resolves `@noble/post-quantum` too.
 */
import { kemDecapsulate, kemEncapsulate, kemKeygen } from "@tentacle/transport/kem";
import { getRandomBytes } from "expo-crypto";
import { type AppLog, errorShape } from "./app-log.ts";
import { kemTimingFields, measureKem } from "./kem-timing.ts";

/** Long enough for the first screens to be up: the measurement blocks the JS thread. */
const START_DELAY_MS = 3000;

export function runKemTiming(log: AppLog): void {
  setTimeout(() => {
    try {
      const result = measureKem({
        runs: 50,
        warmup: 5,
        now: () => performance.now(),
        seed: (length) => getRandomBytes(length),
        keygen: kemKeygen,
        encapsulate: kemEncapsulate,
        decapsulate: kemDecapsulate,
      });
      log.log("info", "timing", kemTimingFields(result));
    } catch (error) {
      const shape = errorShape(error);
      log.log("error", "timing", { probe: "kem-timing", error: shape.error });
    }
  }, START_DELAY_MS);
}
