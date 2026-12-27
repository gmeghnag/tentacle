/**
 * Type test, checked by the root `tsc` (docs/feat/tentacle-devkit.md S3a, R1):
 * each structural public type is assignable to the kernel type it mirrors, and
 * back, so a kernel drift is a typecheck error, never a silent public change.
 * Not a test file for `bun test` (`.test-d.ts`) and not in the published build.
 */
import type { ToolCall as KernelToolCall, Usage as KernelUsage } from "../model.ts";
import type { RetryInfo as KernelRetryInfo, RetryPolicy } from "../providers/retry.ts";
import type { KernelToolContext } from "../tool.ts";
import type { RetryInfo, RetryOptions, ToolCall, ToolContext, Usage } from "./types.ts";

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

export const toolCallSame: Same<ToolCall, KernelToolCall> = true;
export const toolCallKeys: Same<keyof ToolCall, keyof KernelToolCall> = true;
export const usageSame: Same<Usage, KernelUsage> = true;
export const usageKeys: Same<keyof Usage, keyof KernelUsage> = true;
export const retryInfoSame: Same<RetryInfo, KernelRetryInfo> = true;
export const retryInfoKeys: Same<keyof RetryInfo, keyof KernelRetryInfo> = true;
export const toolContextSame: Same<ToolContext, KernelToolContext> = true;
// RetryOptions ⊂ RetryPolicy: the public options are the policy minus its test seams.
export const retryOptionsInPolicy: RetryOptions extends RetryPolicy ? true : false = true;
export const retryOptionsKeys: Same<
  keyof RetryOptions,
  Exclude<keyof RetryPolicy, "sleep" | "random">
> = true;
