/**
 * `@tentacle-so/devkit` — tentacle's agent core as an embeddable TypeScript
 * library (docs/feat/tentacle-devkit.md S3). The PUBLIC façade: one call
 * (`runAgent`), two model factories, `defineTool`, the error classes, and the
 * structural types. Nothing else: the loop, the executor and their hooks are
 * `./internal` (workspace-only, never published — decision 4). Pinned by
 * `test/api-report.test.ts` (the export allowlist, the `.d.ts` closure
 * allowlist and the `api/devkit.api.d.ts` snapshot).
 */
export {
  ImageVerifyUnavailableError,
  ModelConnectionError,
  ModelRequestError,
  ModelServerError,
  ModelStreamCutError,
  ToolCallLeakError,
} from "./errors.ts";
export { ContextWindowFullError, DevkitUsageError } from "./devkit/errors.ts";
export {
  type AnthropicOptions,
  type OpenAICompatibleOptions,
  createAnthropic,
  createOpenAICompatible,
} from "./devkit/model.ts";
export { defineTool } from "./devkit/tool.ts";
export { runAgent } from "./devkit/run.ts";
export type {
  AgentEvent,
  AgentResult,
  AgentRun,
  Approve,
  ContentPart,
  JsonSchema,
  Message,
  Model,
  Reasoning,
  RetryInfo,
  RetryOptions,
  RunOptions,
  StopReason,
  Tool,
  ToolCall,
  ToolContext,
  ToolOutput,
  ToolSpec,
  ToolValidation,
  Usage,
} from "./devkit/types.ts";
