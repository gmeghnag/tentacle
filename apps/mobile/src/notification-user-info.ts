/**
 * docs/fix/mobile-push-envelope-from-trigger.md: where a notification's
 * `userInfo` really is, per trigger type — a pure mapping, no expo and no React,
 * so the rule is tested without a device.
 *
 * For a REMOTE push expo does NOT put our `userInfo` in `content.data`: for a
 * `UNPushNotificationTrigger` the serializer sets `content.data` to
 * `userInfo["body"]` (which we never send) and hands the whole `userInfo` to JS
 * as `trigger.payload`, `aps` included
 * (`expo-notifications/ios/ExpoNotifications/Notifications/NotificationRecords.swift`,
 * pinned 58.1.9). The JS mapper only rewrites `content` (`mapNotificationResponse.ts`),
 * so `trigger.payload` is what arrives. A LOCAL notification is the other way
 * round: its `content.data` IS the payload we scheduled.
 *
 * Everything here is untrusted, exactly as before: the envelope is opened and
 * authenticated by `notification-action.ts`, and the hints only route/display.
 */

/** A plain object: not null, not an array, not a primitive. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `source` without APNs' own `aps` key (never the caller's object). */
function withoutAps(source: Record<string, unknown>): Record<string, unknown> {
  const userInfo: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (key !== "aps") {
      userInfo[key] = value;
    }
  }
  return userInfo;
}

/**
 * Our `userInfo` from an expo notification request (untrusted, as before).
 *
 * - a remote push (`trigger.type === "push"`) → `trigger.payload` without `aps`.
 *   `content.data` is NOT a fallback: it is expo's `userInfo["body"]`, never ours,
 *   so a push without a payload has no envelope and says so.
 * - anything else (a local notification, no trigger at all) → `content.data`.
 * - a source that is not a plain object → `{}` (nothing to read, never a throw).
 */
export function userInfoOf(request: unknown): Record<string, unknown> {
  if (!isPlainObject(request)) {
    return {};
  }
  const trigger = request.trigger;
  if (isPlainObject(trigger) && trigger.type === "push") {
    return isPlainObject(trigger.payload) ? withoutAps(trigger.payload) : {};
  }
  const content = request.content;
  return isPlainObject(content) && isPlainObject(content.data) ? { ...content.data } : {};
}
