/**
 * The pairing permission's Keychain adapter (docs/feat/app-privacy-consent.md).
 * Wiring only, like `photo-settings-expo.ts`: the rules live in
 * `pair-consent-store.ts`.
 */
import * as SecureStore from "expo-secure-store";
import { createPairConsent } from "./pair-consent-store.ts";
import { keychainKV } from "./secure-kv.ts";

/** The app's ONE copy of this phone's answer. */
export const PAIR_CONSENT = createPairConsent({
  kv: keychainKV,
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
});
