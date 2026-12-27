/**
 * The public `runAgent` (docs/feat/tentacle-devkit.md «Design — S3a» 4): the
 * kernel's round loop (`loop.ts`, the loop tentacle runs) and round executor
 * (`executor.ts`, the executor tentacle runs) as one call.
 *
 * EAGER: the run starts at once and drives the loop into an unbounded FIFO
 * the iterator reads, so `result` settles whether or not anyone iterates (a
 * lazy start hung `await run.result` forever — the S2a review's finding 4).
 * The iterator's `return()` (a `break`) aborts the run's own controller,
 * linked to the caller's `signal`: the loop answers it as any cancel, and
 * `result` resolves `cancelled`. Iterated once. An error rejects `result`
 * (pre-handled) and is re-thrown to the iterating consumer.
 */
import {
  type ExecutorEvent,
  authorizeAll,
  kernelToolRound,
  parseCallArguments,
} from "../executor.ts";
import { runLoop } from "../loop.ts";
import type { KernelMessage, ToolCall as KernelToolCall } from "../model.ts";
import { type KernelToolResult, toolDefinition } from "../tool.ts";
import { DevkitUsageError } from "./errors.ts";
import { InlineImages } from "./images.ts";
import { toKernelMessage, toPublicMessage } from "./messages.ts";
import { kernelToolOf, modelOf } from "./registry.ts";
import { samplingOf, withSampling } from "./sampling.ts";
import { stopOf } from "./stop.ts";
import type {
  AgentEvent,
  AgentResult,
  AgentRun,
  Approve,
  RunOptions,
  StopReason,
  Usage,
} from "./types.ts";

/** The result a denied call is answered with when `approve` gives no reason. */
const DENIED_NOTE = "The user denied this tool call.";

/** Run one agent turn: model rounds until the model stops calling tools, the round cap, or a cancel. */
export function runAgent(options: RunOptions): AgentRun {
  // Misuse is refused HERE, synchronously, before anything is sent.
  const { provider: base, kind } = modelOf(options.model);
  // The run's sampling wins over the model's (each request carries it); a
  // field the model's API does not accept is refused here, before anything is sent.
  const provider = withSampling(base, samplingOf(options, kind, "runAgent"));
  const tools = (options.tools ?? []).map(kernelToolOf);
  const settled = deferred<AgentResult>();
  settled.promise.catch(() => undefined);
  const queue = new RunQueue<AgentEvent>();
  const controller = new AbortController();
  const caller = options.signal;
  const onAbort = (): void => controller.abort(caller?.reason);
  if (caller?.aborted) {
    onAbort();
  } else {
    caller?.addEventListener("abort", onAbort, { once: true });
  }

  const drive = async (): Promise<void> => {
    const images = new InlineImages();
    const messages: KernelMessage[] = [];
    if (options.system !== undefined) {
      messages.push({ role: "system", content: options.system });
    }
    const fromOption = messages.length;
    for (const message of options.messages) {
      messages.push(await toKernelMessage(message, images));
    }
    let stop: StopReason = "end_turn";
    let usage: Usage = { promptTokens: 0, completionTokens: 0 };
    const signal = controller.signal;
    const authorize =
      options.approve === undefined ? authorizeAll : approveAuthorizer(options.approve);
    for await (const event of runLoop<KernelMessage, ExecutorEvent<KernelToolResult>>({
      model: provider,
      messages,
      signal,
      ...(options.maxRounds !== undefined ? { maxRounds: options.maxRounds } : {}),
      tools: tools.map(toolDefinition),
      attachments: images,
      hooks: { runTools: kernelToolRound(tools, messages, signal, authorize) },
    })) {
      switch (event.type) {
        case "text":
        case "reasoning":
          queue.push({ type: event.type, delta: event.delta });
          break;
        case "usage": {
          const round = publicUsage(event.usage);
          usage = addUsage(usage, round);
          queue.push({ type: "usage", usage: round });
          break;
        }
        case "tool_start":
          queue.push({
            type: "tool_start",
            call: { id: event.id, name: event.name, arguments: event.arguments },
          });
          break;
        case "tool_result":
          queue.push({
            type: "tool_result",
            callId: event.id,
            content: event.result.content,
            isError: event.result.isError === true,
          });
          break;
        case "turn_end":
          stop = stopOf(event.reason);
          queue.push({ type: "turn_end", stop });
          break;
        // commits, phases, notes, notices: not part of the devkit's event stream.
      }
    }
    settled.resolve({
      // The `system` option's message is dropped: pass it again with these.
      messages: messages.slice(fromOption).map((m) => toPublicMessage(m, images)),
      stop,
      usage,
    });
    queue.close();
  };
  void drive()
    .catch((error: unknown) => {
      settled.reject(error);
      queue.fail(error);
    })
    .finally(() => caller?.removeEventListener("abort", onAbort));

  let iterated = false;
  return {
    result: settled.promise,
    [Symbol.asyncIterator](): AsyncIterator<AgentEvent> {
      if (iterated) {
        throw new DevkitUsageError("a run is iterated once: read run.result for its outcome");
      }
      iterated = true;
      return {
        next: () => queue.next(),
        return: async () => {
          // A `break` (or an early return) cancels the run; `result` says `cancelled`.
          controller.abort();
          queue.close();
          return { done: true, value: undefined };
        },
      };
    },
  };
}

/** `approve` as the executor's authorizer: true runs, false / `{ deny }` answers an error, a throw fails the run. */
function approveAuthorizer(approve: Approve) {
  return async (call: KernelToolCall) => {
    const answer = await approve({ id: call.id, name: call.name, arguments: call.arguments });
    if (answer === true) {
      return authorizeAll(call);
    }
    let note: string;
    if (answer === false) {
      note = DENIED_NOTE;
    } else if (typeof answer === "object" && answer !== null && typeof answer.deny === "string") {
      note = answer.deny;
    } else {
      // Fail-closed AND loud: an answer that is neither is a bug, never a run.
      throw new DevkitUsageError("approve must resolve to true, false or { deny: string }");
    }
    return {
      kind: "done" as const,
      result: { content: note, isError: true as const },
      input: parseCallArguments(call.arguments),
    };
  };
}

function publicUsage(usage: Usage): Usage {
  return {
    promptTokens: usage.promptTokens,
    completionTokens: usage.completionTokens,
    ...(usage.cachedPromptTokens !== undefined
      ? { cachedPromptTokens: usage.cachedPromptTokens }
      : {}),
  };
}

function addUsage(a: Usage, b: Usage): Usage {
  const cached =
    a.cachedPromptTokens === undefined && b.cachedPromptTokens === undefined
      ? undefined
      : (a.cachedPromptTokens ?? 0) + (b.cachedPromptTokens ?? 0);
  return {
    promptTokens: a.promptTokens + b.promptTokens,
    completionTokens: a.completionTokens + b.completionTokens,
    ...(cached !== undefined ? { cachedPromptTokens: cached } : {}),
  };
}

/** `Promise.withResolvers` without it (ES2024; missing on Node 20). */
function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
} {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** An unbounded FIFO between the eager run and its one reader; it can end, or fail. */
class RunQueue<T> {
  private readonly items: T[] = [];
  private readonly waiters: ((step: IteratorResult<T>) => void)[] = [];
  private readonly failers: ((error: unknown) => void)[] = [];
  private closed = false;
  private failure: { readonly error: unknown } | undefined;

  push(item: T): void {
    if (this.closed) {
      return;
    }
    const waiter = this.waiters.shift();
    this.failers.shift();
    if (waiter) {
      waiter({ done: false, value: item });
    } else {
      this.items.push(item);
    }
  }

  close(): void {
    this.closed = true;
    this.failers.length = 0;
    for (const waiter of this.waiters.splice(0)) {
      waiter({ done: true, value: undefined });
    }
  }

  fail(error: unknown): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.waiters.length = 0;
    const failers = this.failers.splice(0);
    if (failers.length === 0) {
      // Nobody is waiting: the next read throws it (once).
      this.failure = { error };
    }
    for (const failer of failers) {
      failer(error);
    }
  }

  next(): Promise<IteratorResult<T>> {
    if (this.items.length > 0) {
      return Promise.resolve({ done: false, value: this.items.shift() as T });
    }
    if (this.failure !== undefined) {
      const { error } = this.failure;
      this.failure = undefined; // thrown once; then the iterator is done
      return Promise.reject(error);
    }
    if (this.closed) {
      return Promise.resolve({ done: true, value: undefined });
    }
    return new Promise((resolve, reject) => {
      this.waiters.push(resolve);
      this.failers.push(reject);
    });
  }
}
