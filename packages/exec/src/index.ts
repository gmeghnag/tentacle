/**
 * `@tentacle/exec` — execution environments.
 *
 * Ships the host implementation; a container implementation (F2) will live here
 * too, behind the same `ExecutionEnvironment` contract.
 */
export * from "./host-execution.ts";
export * from "./background.ts";
export * from "./process-group.ts";
export * from "./shell.ts";
export * from "./secret-seal.ts";
export * from "./secret-file.ts";
export * from "./private-path.ts";
export * from "./win-dpapi.ts";
export * from "./win-acl.ts";
export * from "./win-proc.ts";
