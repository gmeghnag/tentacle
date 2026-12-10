import { useSyncExternalStore } from "react";

const QUERY = "(prefers-reduced-motion: reduce)";

const subscribe = (listener: () => void): (() => void) => {
  if (typeof matchMedia === "undefined") return () => {};
  const m = matchMedia(QUERY);
  m.addEventListener("change", listener);
  return () => m.removeEventListener("change", listener);
};
const current = (): boolean => typeof matchMedia !== "undefined" && matchMedia(QUERY).matches;

/** Reduce Motion, live: toggling the system setting re-renders at once. */
export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, current, () => false);
}
