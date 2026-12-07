# tentacle-pq

The iPhone's post-quantum primitives on **CryptoKit** (iOS 26+):
ML-KEM-768 for the E2E channel and ML-DSA-65 (Secure Enclave where possible, else
software) for P5. Design: `docs/feat/pq-ios-cryptokit.md`.

- `ios/PqCore/PqCore.swift` — every rule (sizes, the FIPS 203 encapsulation-key
  check, the one-shot decapsulation-key table, ML-DSA). Foundation + CryptoKit
  only; `bun run test:swift` runs it on macOS against the NIST ACVP tables and the
  cross-check fixtures (`apps/mobile/native-tests/PushCoreTests`).
- `ios/TentaclePqModule.swift` — the Expo bridge only (base64 strings, one
  `cryptoKit` constant).
- JS side: `src/pq-native-expo.ts` binds it (`requireOptionalNativeModule`),
  `src/pq-cryptokit.ts` adapts it to the transport's `PqKem`, `src/pq-select.ts`
  decides when it is used (iOS ≥ 26 AND `cryptoKit === true`; noble otherwise).

The pod's floor is iOS 18 (the app's): the CryptoKit calls are `@available(iOS
26.0, *)`-guarded. The decapsulation key never crosses the bridge; only `ek` and
an opaque handle do.
