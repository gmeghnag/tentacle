/**
 * Split, never shim (docs/eval/web-client.md U2; docs/feat/web-app-chat.md §10):
 * the page's bundle may not reach React Native, Expo, Bun or Node. A phone
 * module the page needs that trips this is SPLIT in `apps/mobile/src` (the pure
 * half out, the phone importing it back) — never aliased to a stub.
 */
import type { Plugin } from "vite";

const FORBIDDEN =
  /^(react-native(\/|-|$)|expo(\/|-|$)|@expo\/|bun:|node:|(fs|path|os|crypto|child_process|net|tls)(\/|$))/;

export function isForbiddenImport(id: string): boolean {
  return FORBIDDEN.test(id);
}

/** Fails the Vite build at the first forbidden specifier, naming its importer. */
export function forbidNative(): Plugin {
  return {
    name: "tentacle-forbid-native",
    enforce: "pre",
    resolveId(source, importer) {
      if (isForbiddenImport(source)) {
        this.error(`forbidden in the browser bundle: "${source}" (imported by ${importer ?? "?"})`);
      }
      return null;
    },
  };
}
