import { type StreamEvent, type TraceSink, emitSpan } from "@tentacle/core";

/**
 * Times ONE model round for the latency trace (docs/feat/desktop-latency-trace.md):
 * `model:ttft` = stream start → first text/reasoning/tool_call event, and
 * `model:decode` = that event → the end of the stream. With no sink it reads no
 * clock at all. `finish` is idempotent (the success path and the catch both call it).
 */
export class ModelRoundTrace {
  private readonly start: number;
  private first: number | undefined;
  private done = false;

  constructor(
    private readonly sink: TraceSink | undefined,
    private readonly now: () => number,
  ) {
    this.start = sink === undefined ? 0 : now();
  }

  see(event: StreamEvent): void {
    if (this.sink === undefined || this.first !== undefined) return;
    if (event.type === "text" || event.type === "reasoning" || event.type === "tool_call") {
      this.first = this.now();
      emitSpan(this.sink, {
        phase: "model:ttft",
        ms: Math.max(0, this.first - this.start),
        ok: true,
      });
    }
  }

  finish(ok: boolean): void {
    if (this.sink === undefined || this.done) return;
    this.done = true;
    const end = this.now();
    if (this.first === undefined) {
      // No content ever arrived: the whole wait is the (failed or empty) first byte.
      emitSpan(this.sink, { phase: "model:ttft", ms: Math.max(0, end - this.start), ok });
      return;
    }
    emitSpan(this.sink, { phase: "model:decode", ms: Math.max(0, end - this.first), ok });
  }
}
