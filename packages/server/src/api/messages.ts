import { Hono } from "hono";
import { stream } from "hono/streaming";
import { z } from "zod";
import type { AnthropicMessageResponse } from "@freeflow/shared";
import { authenticateRequest } from "../security/auth.js";
import {
  convertAnthropicRequest,
  estimateMessagesTokens,
  extractAnthropicCompat,
  mapStopReason,
  newMessageId,
  safeguardResultsFor,
  toAnthropicContent,
} from "../anthropic/translate.js";
import { createSseWriter, pipeOpenAiStreamToAnthropic } from "../anthropic/sse.js";
import { dispatchCompletion, logRequest } from "../router/dispatch.js";
import { getRoutableModels, resolveAnthropicModel } from "../router/models.js";

const contentBlockSchema = z.object({ type: z.string() }).passthrough();

const messagesSchema = z
  .object({
    model: z.string().optional(),
    max_tokens: z.number().int().optional(),
    messages: z
      .array(
        z
          .object({
            role: z.enum(["user", "assistant", "system"]),
            content: z.union([z.string(), z.array(contentBlockSchema)]),
          })
          .passthrough(),
      )
      .min(1),
    system: z.union([z.string(), z.array(contentBlockSchema)]).optional(),
    temperature: z.number().optional(),
    top_p: z.number().optional(),
    top_k: z.number().int().nullable().optional(),
    stream: z.boolean().optional(),
    stop_sequences: z.array(z.string()).optional(),
    tools: z
      .array(
        z
          .object({
            name: z.string().min(1),
            description: z.string().optional(),
            input_schema: z.record(z.string(), z.unknown()).optional(),
          })
          .passthrough(),
      )
      .optional(),
    tool_choice: z
      .object({
        type: z.enum(["auto", "any", "tool", "none"]),
        name: z.string().optional(),
        disable_parallel_tool_use: z.boolean().optional(),
      })
      .passthrough()
      .optional(),
    thinking: z
      .object({
        type: z.string().optional(),
        budget_tokens: z.number().int().optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
    safeguards: z.unknown().optional(),
  })
  .passthrough();

function anthropicError(status: number, type: string, message: string) {
  return Response.json({ type: "error", error: { type, message } }, { status });
}

export const messagesRoutes = new Hono();

messagesRoutes.post("/messages", async (c) => {
  const auth = authenticateRequest(c.req.raw.headers);
  if (!auth.ok) return anthropicError(401, "authentication_error", auth.message);

  const started = Date.now();
  let body: z.infer<typeof messagesSchema>;
  try {
    const raw = await c.req.json();
    const parsed = messagesSchema.safeParse(raw);
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((e) => (e.path.length ? `${e.path.join(".")}: ${e.message}` : e.message))
        .slice(0, 5)
        .join(", ");
      return anthropicError(400, "invalid_request_error", `Invalid request: ${detail}`);
    }
    body = parsed.data;
  } catch {
    return anthropicError(400, "invalid_request_error", "Invalid JSON body");
  }

  const requestedModel = body.model ?? "claude-sonnet-4-6";
  const converted = convertAnthropicRequest(body);
  if (converted.documentRejections.length > 0) {
    return anthropicError(400, "invalid_request_error", converted.documentRejections.join("; "));
  }

  const resolved = resolveAnthropicModel(requestedModel);
  const routeModel = resolved.target === "auto" ? "auto" : resolved.target;
  const maxTokens =
    body.max_tokens != null && body.max_tokens > 0 ? body.max_tokens : 1024;
  const inputEstimate = estimateMessagesTokens(body.messages, body.system, body.tools);
  const sessionId =
    c.req.header("x-claude-code-session-id") ?? c.req.header("x-session-id") ?? undefined;

  const compat = extractAnthropicCompat(
    body as unknown as Record<string, unknown>,
    {
      "anthropic-beta": c.req.header("anthropic-beta") ?? undefined,
    },
  );

  // Collect tool_use ids already present as tool_result in the conversation —
  // used to avoid duplicate tool execution on retries.
  const executedToolCallIds = new Set<string>();
  for (const m of body.messages) {
    if (typeof m.content === "string") continue;
    for (const b of m.content) {
      if (b.type === "tool_result" && b.tool_use_id) {
        executedToolCallIds.add(String(b.tool_use_id));
      }
    }
  }

  const dispatchReq = {
    messages: converted.messages,
    requestedModel: routeModel,
    stream: body.stream === true,
    temperature: body.temperature,
    maxTokens,
    tools: converted.tools,
    toolChoice: converted.toolChoice,
    parallelToolCalls: converted.parallelToolCalls,
    topP: body.top_p,
    stop: body.stop_sequences,
    wantsTools: converted.wantsTools,
    sessionId,
    executedToolCallIds,
  };

  if (body.stream) {
    const dispatched = await dispatchCompletion(dispatchReq);
    if (!dispatched.ok || !dispatched.stream) {
      if (dispatched.ok === false && dispatched.retryAfterSeconds) {
        c.header("retry-after", String(Math.ceil(dispatched.retryAfterSeconds)));
      }
      const status = dispatched.ok === false ? dispatched.status : 503;
      const message = dispatched.ok === false ? dispatched.error : "Streaming unavailable";
      logRequest({
        surface: "anthropic messages",
        modelRequested: requestedModel,
        modelUsed: null,
        providerId: null,
        status: "error",
        statusCode: status,
        latencyMs: Date.now() - started,
        promptTokens: inputEstimate,
        completionTokens: null,
        error: message,
        streamed: true,
        fallbackAttempts: dispatched.ok === false ? dispatched.attempts : 0,
        sessionId,
      });
      return anthropicError(
        status === 429 ? 429 : status,
        status === 429 ? "rate_limit_error" : "overloaded_error",
        message,
      );
    }

    const messageId = newMessageId();
    const safeguard = safeguardResultsFor(compat, undefined);
    c.header("Content-Type", "text/event-stream");
    c.header("Cache-Control", "no-cache");
    c.header("Connection", "keep-alive");
    c.header(
      "X-Routed-Via",
      `${dispatched.candidate.model.providerId}/${dispatched.candidate.model.upstreamId}`,
    );

    return stream(c, async (s) => {
      const emitter = createSseWriter(
        (chunk) => {
          void s.write(chunk);
        },
        () => {
          /* hono stream closes itself */
        },
      );

      // Keepalive ping early so Claude Code idle timeout doesn't fire during TTFT
      emitter.ping();

      try {
        const piped = await pipeOpenAiStreamToAnthropic({
          upstream: dispatched.stream!,
          emitter,
          messageId,
          model: requestedModel,
          inputTokens: inputEstimate,
          safeguardResults: safeguard,
        });

        logRequest({
          surface: "anthropic messages",
          modelRequested: requestedModel,
          modelUsed: dispatched.candidate.model.id,
          providerId: dispatched.candidate.model.providerId,
          status: "success",
          statusCode: 200,
          latencyMs: Date.now() - started,
          promptTokens: piped.usage?.prompt_tokens ?? inputEstimate,
          completionTokens:
            piped.usage?.completion_tokens ??
            Math.ceil(
              (piped.text.length +
                piped.toolCalls.reduce((n, t) => n + t.arguments.length, 0)) /
                4,
            ),
          error: null,
          streamed: true,
          fallbackAttempts: dispatched.attempts,
          sessionId,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        emitter.write("error", {
          type: "error",
          error: { type: "api_error", message: msg.slice(0, 300) },
        });
        logRequest({
          surface: "anthropic messages",
          modelRequested: requestedModel,
          modelUsed: dispatched.candidate.model.id,
          providerId: dispatched.candidate.model.providerId,
          status: "error",
          statusCode: 502,
          latencyMs: Date.now() - started,
          promptTokens: inputEstimate,
          completionTokens: null,
          error: msg,
          streamed: true,
          fallbackAttempts: dispatched.attempts,
          sessionId,
        });
      }
    });
  }

  // Non-streaming
  const dispatched = await dispatchCompletion(dispatchReq);
  if (!dispatched.ok) {
    if (dispatched.retryAfterSeconds) {
      c.header("retry-after", String(Math.ceil(dispatched.retryAfterSeconds)));
    }
    logRequest({
      surface: "anthropic messages",
      modelRequested: requestedModel,
      modelUsed: null,
      providerId: null,
      status: "error",
      statusCode: dispatched.status,
      latencyMs: Date.now() - started,
      promptTokens: inputEstimate,
      completionTokens: null,
      error: dispatched.error,
      streamed: false,
      fallbackAttempts: dispatched.attempts,
      sessionId,
    });
    return anthropicError(
      dispatched.status === 429 ? 429 : dispatched.status,
      dispatched.status === 429 ? "rate_limit_error" : "overloaded_error",
      dispatched.error,
    );
  }

  const choice = dispatched.result.choices[0];
  const msg = choice?.message;
  const toolCalls = msg?.tool_calls ?? [];
  const content = toAnthropicContent(msg);
  const promptTokens = dispatched.result.usage?.prompt_tokens ?? inputEstimate;
  const completionTokens =
    dispatched.result.usage?.completion_tokens ??
    Math.ceil(
      (typeof msg?.content === "string" ? msg.content.length : 0) / 4 +
        toolCalls.reduce((n, t) => n + t.function.arguments.length, 0) / 4,
    );

  const response: AnthropicMessageResponse = {
    id: newMessageId(),
    type: "message",
    role: "assistant",
    model: requestedModel,
    content,
    stop_reason: mapStopReason(choice?.finish_reason, toolCalls.length > 0),
    stop_sequence: null,
    usage: { input_tokens: promptTokens, output_tokens: completionTokens },
    ...(() => {
      const sr = safeguardResultsFor(compat, dispatched.result.safeguard_results);
      return sr === undefined ? {} : { safeguard_results: sr };
    })(),
  };

  c.header(
    "X-Routed-Via",
    `${dispatched.candidate.model.providerId}/${dispatched.candidate.model.upstreamId}`,
  );

  logRequest({
    surface: "anthropic messages",
    modelRequested: requestedModel,
    modelUsed: dispatched.candidate.model.id,
    providerId: dispatched.candidate.model.providerId,
    status: "success",
    statusCode: 200,
    latencyMs: Date.now() - started,
    promptTokens,
    completionTokens,
    error: null,
    streamed: false,
    fallbackAttempts: dispatched.attempts,
    sessionId,
  });

  return c.json(response);
});

messagesRoutes.post("/messages/count_tokens", async (c) => {
  const auth = authenticateRequest(c.req.raw.headers);
  if (!auth.ok) return anthropicError(401, "authentication_error", auth.message);

  try {
    const raw = await c.req.json();
    const parsed = messagesSchema.safeParse(raw);
    if (!parsed.success) {
      return anthropicError(400, "invalid_request_error", "Invalid request for count_tokens");
    }
    const inputTokens = estimateMessagesTokens(
      parsed.data.messages,
      parsed.data.system,
      parsed.data.tools,
    );
    return c.json({ input_tokens: inputTokens });
  } catch {
    return anthropicError(400, "invalid_request_error", "Invalid JSON body");
  }
});

/** Anthropic-shaped model list when anthropic-version header is present. */
export function anthropicModelsResponse() {
  const models = getRoutableModels();
  const data = [
    {
      id: "claude-opus-4-6",
      type: "model",
      display_name: "Claude Opus (routed via FreeFlow)",
      created_at: "2026-01-01T00:00:00Z",
    },
    {
      id: "claude-sonnet-4-6",
      type: "model",
      display_name: "Claude Sonnet (routed via FreeFlow)",
      created_at: "2026-01-01T00:00:00Z",
    },
    {
      id: "claude-haiku-4-5",
      type: "model",
      display_name: "Claude Haiku (routed via FreeFlow)",
      created_at: "2026-01-01T00:00:00Z",
    },
    ...models.map((m) => ({
      id: m.id,
      type: "model" as const,
      display_name: m.displayName,
      created_at: "2026-01-01T00:00:00Z",
    })),
  ];
  return { data, has_more: false };
}
