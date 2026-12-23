/**
 * Who owns a session on disk (docs/feat/remote-access-u0a.md, slice U0a): three
 * pure decisions over `<uid>.state.json`, so the daemon store and the laptop
 * store cannot disagree about who may write. No I/O, no clock: the caller does
 * the read and supplies it (`SidecarRead`), so a failed read is never "absent".
 *
 * | `<uid>.state.json`        | reload  | laptop write       |
 * |--------------------------|---------|---------------------|
 * | absent                   | ignore  | allowed             |
 * | a daemon unit (v1–v5)    | load    | refused, daemon-owned |
 * | a marker `host: daemon`  | load    | refused, daemon-owned |
 * | a marker `host: laptop`  | ignore  | allowed             |
 * | unreadable, or not ours  | refuse  | refused, unreadable |
 *
 * Both predicates go through ONE classifier, so they cannot disagree: for no
 * read may both sides write, and an unknown file lets neither write.
 */
import { type SessionOwner, type StateFile, parseStateFile } from "./daemon-state-file.ts";

/** What a caller found at `<uid>.state.json`. A failed read is never "absent". */
export type SidecarRead =
  | { readonly status: "absent" }
  | { readonly status: "text"; readonly text: string }
  | { readonly status: "unreadable"; readonly reason: string };

/** A read, classified: `unknown` is any file neither side may write. */
type Found =
  | { readonly owner: "laptop"; readonly file?: undefined; readonly reason?: undefined }
  | { readonly owner: "daemon"; readonly file: StateFile; readonly reason?: undefined }
  | { readonly owner: "unknown"; readonly file?: undefined; readonly reason: string };

/** The one classification `reloadDecision` and `laptopWriteRefusal` share. */
function classify(read: SidecarRead, id: string, knownVersions?: readonly number[]): Found {
  switch (read.status) {
    case "absent":
      return { owner: "laptop" };
    case "unreadable":
      return { owner: "unknown", reason: read.reason };
    case "text": {
      const parsed = parseStateFile(read.text, id, knownVersions);
      if (!parsed.ok) {
        return { owner: "unknown", reason: parsed.reason };
      }
      return parsed.value.kind === "marker" && parsed.value.marker.host === "laptop"
        ? { owner: "laptop" }
        : { owner: "daemon", file: parsed.value };
    }
  }
}

/**
 * Who owns `id`, from what the caller read at `<uid>.state.json`
 * (docs/feat/remote-access-ra3.md design 4): the ONE classifier's owner, so a
 * read-only question cannot answer differently from the write predicates. A
 * failed read is `unknown`, never the laptop's.
 */
export function sidecarOwner(
  read: SidecarRead,
  id: string,
  /** An OLDER build's version list, for a skew test (state-v10-older-build); default this build's. */
  knownVersions?: readonly number[],
): SessionOwner | "unknown" {
  return classify(read, id, knownVersions).owner;
}

/** Who owns the session `file` describes: none is the laptop's, a unit the daemon's, a marker its host's. */
export function ownerOf(file: StateFile | null): SessionOwner {
  if (file === null) {
    return "laptop";
  }
  return file.kind === "unit" ? "daemon" : file.marker.host;
}

/**
 * Whether `read` is a session OF THE LAPTOP's: no sidecar, or a `host: "laptop"`
 * marker (docs/feat/remote-access-u0b.md design 5). The daemon must not CREATE a
 * session under such a uid: a paired device could otherwise take a local
 * session's file by guessing its id.
 */
export function laptopOwned(read: SidecarRead, id: string): boolean {
  return classify(read, id).owner === "laptop";
}

/**
 * Whether `read` is a `host: "daemon"` MARKER: the laptop handed that id over
 * (docs/feat/remote-access-u0c.md), so the files are the daemon's and only a
 * hand-over (`open{adopt}`) may take it. A create, or an open seeded with
 * history, would rebuild an EMPTY session over the uid and rewrite its log —
 * the very history the hand-over exists to keep.
 */
export function daemonMarker(read: SidecarRead, id: string): boolean {
  const found = classify(read, id);
  return found.owner === "daemon" && found.file.kind === "marker";
}

/** What a reload of `id` may do with what it found: the laptop's files are not the daemon's to load. */
export function reloadDecision(
  read: SidecarRead,
  id: string,
):
  | { readonly action: "ignore" }
  | { readonly action: "load"; readonly file: StateFile }
  | { readonly action: "refuse"; readonly reason: string } {
  const found = classify(read, id);
  switch (found.owner) {
    case "laptop":
      return { action: "ignore" };
    case "daemon":
      return { action: "load", file: found.file };
    case "unknown":
      return { action: "refuse", reason: found.reason };
  }
}

/** Why the laptop may not write `id`, or null when it may. */
export function laptopWriteRefusal(
  read: SidecarRead,
  id: string,
):
  | null
  | { readonly cause: "daemon-owned" }
  | { readonly cause: "unreadable"; readonly reason: string } {
  const found = classify(read, id);
  switch (found.owner) {
    case "laptop":
      return null;
    case "daemon":
      return { cause: "daemon-owned" };
    case "unknown":
      return { cause: "unreadable", reason: found.reason };
  }
}
