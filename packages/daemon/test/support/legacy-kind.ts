/**
 * Test-only: the pre-generic-ask-quick option kind of a wire option, kept so
 * the option-set tables written in that vocabulary still read as literals.
 * Production code never classifies by kind (docs/feat/generic-ask-quick.md:
 * every picker uses `quickOf`). `undefined` = a reply, unknown role or danger.
 */
import type { PermissionOption } from "@tentacle/protocol";

export type LegacyKind = "allow_once" | "allow_always" | "reject_once" | "reject_always";

export function legacyOptionKind(option: PermissionOption): LegacyKind | undefined {
  if (option.role === "deny") {
    return option.quick === true ? "reject_once" : "reject_always";
  }
  if (option.role !== "allow" || option.danger !== undefined) {
    return undefined;
  }
  return option.lasting === true ? "allow_always" : "allow_once";
}
