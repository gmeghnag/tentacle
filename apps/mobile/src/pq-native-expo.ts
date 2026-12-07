/**
 * The local native module `TentaclePq` (`modules/tentacle-pq/`,
 * docs/feat/pq-ios-cryptokit.md): the ONE Expo import of the post-quantum
 * backend, kept to wiring. Every rule lives in `pq-cryptokit.ts` (the adapter)
 * and `pq-select.ts` (when it is used).
 *
 * `requireOptionalNativeModule`: iOS and Android both ship the module
 * (docs/feat/pq-native-android.md); a build without it gets null, and the
 * selector then refuses with `update-app` (there is no fallback).
 */
import { requireOptionalNativeModule } from "expo";
import type { NativePq } from "./pq-cryptokit.ts";

export const TENTACLE_PQ: NativePq | null = requireOptionalNativeModule<NativePq>("TentaclePq");
