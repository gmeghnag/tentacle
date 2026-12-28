// A server consumer's view of the published types (no DOM lib, skipLibCheck
// off): checked with moduleResolution node16 AND bundler (tsconfig.*.json).
import {
  type AgentEvent,
  type AgentResult,
  ContextWindowFullError,
  type Message,
  ModelRequestError,
  createAnthropic,
  createOpenAICompatible,
  defineTool,
  runAgent,
} from "@tentacle-so/devkit";
import { zodTool } from "@tentacle-so/devkit/zod";
import { z } from "zod";

const model = process.env.KEY
  ? createAnthropic({ model: "m", apiKey: process.env.KEY, contextWindow: 200_000 })
  : createOpenAICompatible({
      baseURL: "http://localhost:8080/v1",
      model: "m",
      contextWindow: 32_768,
    });
const tool = defineTool<{ id: string }>({
  name: "get_order",
  description: "Look up an order",
  parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  run: async ({ id }) => ({ content: `order ${id}`, isError: false }),
});
const zt = zodTool({
  name: "add",
  description: "Add",
  schema: z.object({ qty: z.number() }),
  run: async ({ qty }) => String(qty + 1),
});
const messages: Message[] = [
  { role: "user", content: [{ type: "image", data: new Uint8Array([1]), mimeType: "image/png" }] },
];

export async function main(): Promise<AgentResult> {
  const run = runAgent({
    model,
    messages,
    tools: [tool, zt],
    approve: async () => true,
    compact: "auto",
  });
  for await (const event of run) {
    const e: AgentEvent = event;
    if (e.type === "text") {
      process.stdout.write(e.delta);
    } else if (e.type === "compaction") {
      console.error(e.before, e.after, e.usage.promptTokens);
    }
  }
  try {
    return await run.result;
  } catch (error) {
    if (error instanceof ModelRequestError) {
      console.error(error.status);
    }
    if (error instanceof ContextWindowFullError) {
      console.error(error.stage, error.used, error.window, error.usage?.promptTokens);
    }
    throw error;
  }
}
