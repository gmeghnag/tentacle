/**
 * The local native module `TentaclePq` (`modules/tentacle-pq/`,
 * docs/feat/pq-ios-cryptokit.md): the ONE Expo import of the post-quantum
 * backend, kept to wiring. Every rule lives in `pq-cryptokit.ts` (the adapter)
 * and `pq-select.ts` (when it is used).
 *
 * `requireOptionalNativeModule`: on Android (the module is iOS-only) or a build
 * without it, `TENTACLE_PQ` is null and the selector picks noble (O2).
 */
import { requireOptionalNativeModule } from "expo";
import type { NativePq } from "./pq-cryptokit.ts";

export const TENTACLE_PQ: NativePq | null = requireOptionalNativeModule<NativePq>("TentaclePq");
