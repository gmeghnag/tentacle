/**
 * The live-quality setting's Keychain adapter (docs/feat/live-video-hd.md).
 * Wiring only: the rules live in `live-quality-store.ts`.
 */
import * as SecureStore from "expo-secure-store";
import { createLiveQualityHolder, createLiveQualityStore } from "./live-quality-store.ts";
import { keychainKV } from "./secure-kv.ts";

/** The app's ONE live-quality copy (loaded at launch by `App.tsx`). */
export const LIVE_QUALITY = createLiveQualityHolder(
  createLiveQualityStore({
    kv: keychainKV,
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  }),
);
