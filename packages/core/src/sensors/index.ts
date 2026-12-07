/**
 * `@tentacle/core`'s sensor vocabulary (docs/feat/mobile-sensors-protocol.md,
 * slice S1): pure, React-free, no I/O and no `Date.now()` — time is always a
 * parameter, so every function here is testable in one place and shared by both
 * ends of the wire (AGENTS §7 "logic lives in pure modules").
 */
export * from "./clock.ts";
export * from "./outbox.ts";
export * from "./registry.ts";
export * from "./sample.ts";
export * from "./reader.ts";
export * from "./fold.ts";
