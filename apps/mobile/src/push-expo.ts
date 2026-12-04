import type { PushEnvironment } from "@tentacle/protocol";
import { getIosPushNotificationServiceEnvironmentAsync } from "expo-application";
import { getRandomBytes } from "expo-crypto";
import { File, Paths } from "expo-file-system";
/**
 * `expo-notifications` behind the app's push seams (docs/feat/mobile-push.md
 * slice P9, Design 7; decision 19). The ONE native import of the push path, kept
 * to wiring so `push-registration.ts` / `push-key.ts` stay pure and testable
 * (AGENTS §7).
 *
 * Two decisions are visible here:
 *
 *  - **`getDevicePushTokenAsync`, never `getExpoPushTokenAsync`.** The raw APNs
 *    token (lowercase hex, P0(d)) goes straight to the paired computer over
 *    Noise; Expo's push service is never contacted (decision 19). For the same
 *    reason `setAutoServerRegistrationEnabledAsync` is never called: importing
 *    the package installs that machinery's token LISTENER, which only acts once
 *    a registration is enabled — and it never is.
 *  - **The environment follows the SIGNATURE, never the bundle.** A token is
 *    valid only against the APNs host matching the running binary's signed
 *    `aps-environment` entitlement. Reading the bundle mode instead — what this
 *    did until `fix/mobile-push-not-registered` — declared `production` for a
 *    sandbox-signed build (a Release archive exported `method: debugging`),
 *    which APNs answers with `400 BadDeviceToken`; the relay reports that as
 *    `gone` and the daemon DELETES the registration. The mapping is the pure
 *    `pushEnvironmentOfAps` (`push-env.ts`), and a read that fails sends
 *    NOTHING: a guessed environment is the bug itself.
 */
import * as Notifications from "expo-notifications";
import { Alert } from "react-native";
import { pushEnvironmentOfAps } from "./push-env.ts";
import { ensurePushKeypair } from "./push-key.ts";
import { assemblePushFacts } from "./push-psk.ts";
import {
  PUSH_ASK_BODY,
  PUSH_ASK_CONTINUE,
  PUSH_ASK_LATER,
  PUSH_ASK_TITLE,
  type PushFacts,
  type PushPermission,
} from "./push-registration.ts";
import { PUSH_CALL_TIMEOUT_MS, type PushLog, PushTimeoutError, pushStep } from "./push-trace.ts";
import { KEYCHAIN_ACCESSIBLE, pushKeychain } from "./secure-kv.ts";

/** `expo-secure-store`'s `AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY` (the class every write carries). */
export const PUSH_KEYCHAIN_ACCESSIBLE = KEYCHAIN_ACCESSIBLE;

/**
 * This build's signed APNs environment, as a wire value — `undefined` when it
 * cannot be read at all (no native half: a simulator build of a non-Xcode
 * workflow), which the caller reports as "no facts" rather than guessing.
 */
async function signedPushEnvironment(log?: PushLog): Promise<PushEnvironment | undefined> {
  try {
    return await pushStep(
      "env",
      async () => pushEnvironmentOfAps(await getIosPushNotificationServiceEnvironmentAsync()),
      { log },
      { timeoutMs: PUSH_CALL_TIMEOUT_MS, describe: (env) => ({ value: env ?? "none" }) },
    );
  } catch (error) {
    if (error instanceof PushTimeoutError) {
      throw error;
    }
    return undefined;
  }
}

/**
 * The OS's notification permission, in this app's vocabulary. `unavailable` is
 * what a build with no push entitlement (a plain simulator build) reports:
 * shown like a denial, and never retried — nothing will change it.
 *
 * `canAskAgain: false` is NOT a third state here: iOS shows the prompt once, so
 * a denial is terminal from the app's side either way and the row's copy sends
 * the person to iOS Settings. Keeping it out of the vocabulary is what stops a
 * caller from "retrying" a prompt the OS will not show.
 */
export function pushPermissionOf(status: {
  readonly status: string;
  readonly canAskAgain?: boolean;
}): PushPermission {
  if (status.status === "granted") {
    return "granted";
  }
  return status.status === "undetermined" ? "undetermined" : "denied";
}

/** The OS permission now, without prompting. */
export async function readPermission(): Promise<PushPermission> {
  try {
    return pushPermissionOf(await Notifications.getPermissionsAsync());
  } catch {
    // A build where the module is missing (a simulator without the native half).
    return "unavailable";
  }
}

/** Ask the OS once (a prompt iOS shows at most once per install anyway). */
export async function requestPermission(): Promise<PushPermission> {
  try {
    return pushPermissionOf(await Notifications.requestPermissionsAsync());
  } catch {
    return "unavailable";
  }
}

/**
 * "This install already ran its automatic ask": a file in the DOCUMENT
 * directory, which iOS keeps across an upgrade and deletes on uninstall. Never
 * the Keychain (it survives a reinstall) and never the cache (iOS purges it).
 * Only its existence is read.
 */
export const PUSH_ASKED_FILE = "tentacle-push-asked";

export async function readAskedThisInstall(): Promise<boolean> {
  try {
    return new File(Paths.document, PUSH_ASKED_FILE).exists;
  } catch {
    // Unreadable counts as asked: no nagging, and Settings still offers the ask.
    return true;
  }
}

export async function markAskedThisInstall(): Promise<void> {
  new File(Paths.document, PUSH_ASKED_FILE).write("v1");
}

/** The explainer before the OS sheet; `true` = Continue. */
export function explainPushAsk(): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      PUSH_ASK_TITLE,
      PUSH_ASK_BODY,
      [
        { text: PUSH_ASK_LATER, style: "cancel", onPress: () => resolve(false) },
        { text: PUSH_ASK_CONTINUE, onPress: () => resolve(true) },
      ],
      { cancelable: false },
    );
  });
}

/**
 * What this phone registers with ONE computer (`computerKey`: its pinned public
 * key): the push key, the APNs token and that computer's secret — or `undefined`
 * when this build cannot produce a token (no entitlement, a simulator without
 * push support), which the runner shows as "nothing sent", never as an error.
 *
 * The token is RE-READ on every call on purpose: iOS rotates it (F11), and the
 * registration fingerprint is what turns a rotation into a re-register.
 */
export async function readPushFacts(
  computerKey: string,
  log?: PushLog,
): Promise<PushFacts | undefined> {
  const keychain = {
    store: pushKeychain,
    random: (length: number) => getRandomBytes(length),
    keychainAccessible: PUSH_KEYCHAIN_ACCESSIBLE,
  };
  const keypair = await ensurePushKeypair(keychain);
  // BEFORE the token: an environment this build cannot state is a registration
  // that could only ever be refused, so nothing is sent (and no token read).
  const env = await signedPushEnvironment(log);
  if (env === undefined) {
    return undefined;
  }
  let token: string;
  try {
    const devicePushToken = await pushStep(
      "token",
      () => Notifications.getDevicePushTokenAsync(),
      { log },
      // Yes or no, never the token itself.
      { timeoutMs: PUSH_CALL_TIMEOUT_MS, describe: () => ({ hasToken: true }) },
    );
    // `data` is the raw token: iOS's own `NotificationsAppDelegateSubscriber`
    // hex-encodes the bytes before handing them over (P0(d)).
    token = String(devicePushToken.data).toLowerCase();
  } catch (error) {
    // A call that never settled is a FAILURE the row shows, not "no token".
    if (error instanceof PushTimeoutError) {
      throw error;
    }
    return undefined;
  }
  if (!/^[0-9a-f]{64,200}$/.test(token)) {
    // A token shape the wire refuses: report "no token" rather than send a
    // registration the daemon answers with `InvalidParams` (F26).
    return undefined;
  }
  // Last, so a secret is only made when there is something to send — and saved
  // before it is returned: the extension can read it before the computer uses it.
  return assemblePushFacts({ token, env, key: keypair.publicKey }, computerKey, keychain);
}
