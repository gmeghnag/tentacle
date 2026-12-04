/** A notice (or a list of them) as the words it carries, for text assertions. */
import { type Notice, noticePlainText } from "@tentacle/core";

const isNotice = (v: unknown): v is Notice =>
  typeof v === "object" && v !== null && "level" in v && "text" in v;

export function plain(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(plain);
  }
  return isNotice(value) ? noticePlainText(value) : value;
}

/** The words alone (headline text), whatever the level. */
export function words(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(words);
  }
  if (isNotice(value)) {
    return value.text;
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, words(v)]));
}
