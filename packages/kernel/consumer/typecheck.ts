// A server consumer's view of the published types (no DOM lib, skipLibCheck
// off): checked with moduleResolution node16 AND bundler (tsconfig.*.json).
import {
  type AgentEvent,
  type AgentResult,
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
  ? createAnthropic({ model: "m", apiKey: process.env.KEY })
  : createOpenAICompatible({ baseURL: "http://localhost:8080/v1", model: "m" });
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
  const run = runAgent({ model, messages, tools: [tool, zt], approve: async () => true });
  for await (const event of run) {
    const e: AgentEvent = event;
    if (e.type === "text") {
      process.stdout.write(e.delta);
    }
  }
  try {
    return await run.result;
  } catch (error) {
    if (error instanceof ModelRequestError) {
      console.error(error.status);
    }
    throw error;
  }
}
