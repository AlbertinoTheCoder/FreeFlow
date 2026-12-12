import { Hono } from "hono";
import { stream } from "hono/streaming";
import { z } from "zod";
import { authenticateRequest } from "../security/auth.js";
import { dispatchCompletion, logRequest } from "../router/dispatch.js";
import { generateId } from "../security/crypto.js";

const chatSchema = z
  .object({
    model: z.string().optional(),
    messages: z.array(z.record(z.string(), z.unknown())).min(1),
    stream: z.boolean().optional(),
    temperature: z.number().optional(),
    max_tokens: z.number().int().positive().optional(),
    max_completion_tokens: z.number().int().positive().optional(),
    tools: z.array(z.unknown()).optional(),
    tool_choice: z.unknown().optional(),
    parallel_tool_calls: z.boolean().optional(),
    top_p: z.number().optional(),
    stop: z.union([z.string(), z.array(z.string())]).optional(),
  })
  .passthrough();

export const chatRoutes = new Hono();

chatRoutes.post("/chat/completions", async (c) => {
  const auth = authenticateRequest(c.req.raw.headers);
  if (!auth.ok) {
    return c.json({ error: { message: auth.message, type: "invalid_request_error" } }, 401);
  }

  const started = Date.now();
  const raw = await c.req.json();
  const parsed = chatSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ error: { message: "Invalid request", type: "invalid_request_error" } }, 400);
  }
  const body = parsed.data;
  const model = body.model ?? "auto";

  const dispatched = await dispatchCompletion({
    messages: body.messages as never,
    requestedModel: model,
    stream: body.stream === true,
    temperature: body.temperature,
    maxTokens: body.max_completion_tokens ?? body.max_tokens,
    tools: body.tools,
    toolChoice: body.tool_choice,
    parallelToolCalls: body.parallel_tool_calls,
    topP: body.top_p,
    stop: body.stop,
    wantsTools: Boolean(body.tools?.length),
    sessionId: c.req.header("x-session-id") ?? undefined,
  });

  if (!dispatched.ok) {
    if (dispatched.retryAfterSeconds) c.header("retry-after", String(Math.ceil(dispatched.retryAfterSeconds)));
    logRequest({
      surface: "openai chat",
      modelRequested: model,
      modelUsed: null,
      providerId: null,
      status: "error",
      statusCode: dispatched.status,
      latencyMs: Date.now() - started,
      promptTokens: null,
      completionTokens: null,
      error: dispatched.error,
      streamed: Boolean(body.stream),
      fallbackAttempts: dispatched.attempts,
    });
    return c.json(
      { error: { message: dispatched.error, type: "api_error" } },
      dispatched.status as 429 | 503 | 502,
    );
  }

  if (body.stream && dispatched.stream) {
    c.header("Content-Type", "text/event-stream");
    c.header(
      "X-Routed-Via",
      `${dispatched.candidate.model.providerId}/${dispatched.candidate.model.upstreamId}`,
    );
    return stream(c, async (s) => {
      const id = generateId("chatcmpl");
for await (const chunk of dispatched.stream!) {
          const out = {
            id,
            object: "chat.completion.chunk",
            created: Math.floor(Date.now() / 1000),
            model: dispatched.candidate.model.upstreamId,
            choices: chunk.choices ?? [],
            usage: chunk.usage,
          };
          await s.write(`data: ${JSON.stringify(out)}\n\n`);
        }
      await s.write("data: [DONE]\n\n");
      logRequest({
        surface: "openai chat",
        modelRequested: model,
        modelUsed: dispatched.candidate.model.id,
        providerId: dispatched.candidate.model.providerId,
        status: "success",
        statusCode: 200,
        latencyMs: Date.now() - started,
        promptTokens: null,
        completionTokens: null,
        error: null,
        streamed: true,
        fallbackAttempts: dispatched.attempts,
      });
    });
  }

  c.header(
    "X-Routed-Via",
    `${dispatched.candidate.model.providerId}/${dispatched.candidate.model.upstreamId}`,
  );
  logRequest({
    surface: "openai chat",
    modelRequested: model,
    modelUsed: dispatched.candidate.model.id,
    providerId: dispatched.candidate.model.providerId,
    status: "success",
    statusCode: 200,
    latencyMs: Date.now() - started,
    promptTokens: dispatched.result.usage?.prompt_tokens ?? null,
    completionTokens: dispatched.result.usage?.completion_tokens ?? null,
    error: null,
    streamed: false,
    fallbackAttempts: dispatched.attempts,
  });

  return c.json({
    id: dispatched.result.id,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: dispatched.candidate.model.upstreamId,
    choices: dispatched.result.choices,
    usage: dispatched.result.usage,
  });
});
