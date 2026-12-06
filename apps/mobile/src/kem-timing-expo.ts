/**
 * The ML-KEM timing probe on the device (docs/feat/pq-kem-primitive.md). DEV
 * BUILDS ONLY: `App.tsx` calls it under `__DEV__`. It is imported statically so
 * that the Release bundle resolves `@noble/post-quantum` too.
 */
import { kemDecapsulate, kemEncapsulate, kemKeygen } from "@tentacle/transport/kem";
import { getRandomBytes } from "expo-crypto";
import { type AppLog, errorShape } from "./app-log.ts";
import { kemTimingFields, measureKem, measurePq, pqTimingFields } from "./kem-timing.ts";
import { type NativePq, nativeSigner } from "./pq-cryptokit.ts";
import type { PhoneKemSelection } from "./pq-select.ts";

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

/**
 * G0-AWS (docs/feat/pq-ios-awslc.md O8): keygen + decaps + sign + verify on the
 * phone's SELECTED native backend. `App.tsx` calls it only under the bundle-time
 * `EXPO_PUBLIC_PQ_PROBE === "1"`, so a shipping Release bundle has no
 * call. The native code is the shipping build's.
 */
export function runPqProbe(
  log: AppLog,
  selection: PhoneKemSelection,
  native: NativePq | null,
): void {
  setTimeout(() => {
    if (!selection.ok) {
      log.log("error", "timing", { probe: "pq-timing", backend: "none", error: "not-native" });
      return;
    }
    const backend = selection.backend;
    if (native === null || (backend !== "aws-lc" && backend !== "cryptokit")) {
      log.log("error", "timing", { probe: "pq-timing", backend, error: "not-native" });
      return;
    }
    measurePq({
      runs: 50,
      warmup: 5,
      now: () => performance.now(),
      kem: selection.kem,
      signer: nativeSigner(native, backend),
    }).then(
      (result) => log.log("info", "timing", pqTimingFields(backend, result)),
      (error: unknown) => {
        const shape = errorShape(error);
        log.log("error", "timing", { probe: "pq-timing", backend, error: shape.error });
      },
    );
  }, START_DELAY_MS);
}
