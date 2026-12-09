/**
 * The label this browser puts in its QR (`newWebLinkCode{label}`), shown on the
 * phone's confirm sheet and in the devices list: "Chrome on macOS". It is
 * BROWSER-SUPPLIED and the phone treats it as such; no version, no device name.
 */
const BROWSERS: readonly (readonly [RegExp, string])[] = [
  [/\bEdg\//, "Edge"],
  [/\bOPR\//, "Opera"],
  [/\bFirefox\//, "Firefox"],
  [/\bChrome\//, "Chrome"],
  [/\bSafari\//, "Safari"],
];

const SYSTEMS: readonly (readonly [RegExp, string])[] = [
  [/\bAndroid\b/, "Android"],
  [/\b(iPhone|iPad)\b/, "iOS"],
  [/\bWindows\b/, "Windows"],
  [/\bMac OS X\b|\bMacintosh\b/, "macOS"],
  [/\bCrOS\b/, "ChromeOS"],
  [/\bLinux\b/, "Linux"],
];

const pick = (table: readonly (readonly [RegExp, string])[], ua: string): string | undefined =>
  table.find(([re]) => re.test(ua))?.[1];

export function browserLabel(userAgent: string): string {
  const browser = pick(BROWSERS, userAgent);
  const system = pick(SYSTEMS, userAgent);
  if (browser === undefined) {
    return system === undefined ? "A browser" : `A browser on ${system}`;
  }
  return system === undefined ? browser : `${browser} on ${system}`;
}
