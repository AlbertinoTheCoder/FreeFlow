/** Anthropic Messages SSE helpers for Claude Code streaming. */

export function formatSse(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export interface StreamEmitter {
  write(event: string, data: unknown): void;
  ping(): void;
  end(): void;
}

export function createSseWriter(write: (chunk: string) => void, end: () => void): StreamEmitter {
  return {
    write(event, data) {
      write(formatSse(event, data));
    },
    ping() {
      write(formatSse("ping", { type: "ping" }));
    },
    end,
  };
}

/**
 * Translate an OpenAI-style chat completion (non-stream) into Anthropic SSE
 * event sequence Claude Code expects.
 */
export function emitAnthropicStreamFromCompletion(opts: {
  emitter: StreamEmitter;
  messageId: string;
  model: string;
  inputTokens: number;
  text: string;
  toolCalls: Array<{ id: string; name: string; arguments: string }>;
  stopReason: string;
  outputTokens: number;
  safeguardResults?: unknown;
}): void {
  const { emitter } = opts;
  emitter.write("message_start", {
    type: "message_start",
    message: {
      id: opts.messageId,
      type: "message",
      role: "assistant",
      model: opts.model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: opts.inputTokens, output_tokens: 0 },
    },
  });

  let index = 0;

  if (opts.text.length > 0) {
    emitter.write("content_block_start", {
      type: "content_block_start",
      index,
      content_block: { type: "text", text: "" },
    });
    // Chunk text so Claude Code sees incremental deltas (not one buffered blob).
    const chunkSize = 48;
    for (let i = 0; i < opts.text.length; i += chunkSize) {
      emitter.write("content_block_delta", {
        type: "content_block_delta",
        index,
        delta: { type: "text_delta", text: opts.text.slice(i, i + chunkSize) },
      });
    }
    emitter.write("content_block_stop", { type: "content_block_stop", index });
    index += 1;
  }

  for (const call of opts.toolCalls) {
    emitter.write("content_block_start", {
      type: "content_block_start",
      index,
      content_block: { type: "tool_use", id: call.id, name: call.name, input: {} },
    });
    emitter.write("content_block_delta", {
      type: "content_block_delta",
      index,
      delta: { type: "input_json_delta", partial_json: call.arguments },
    });
    emitter.write("content_block_stop", { type: "content_block_stop", index });
    index += 1;
  }

  const delta: Record<string, unknown> = {
    stop_reason: opts.stopReason,
    stop_sequence: null,
  };
  if (opts.safeguardResults !== undefined) {
    delta.safeguard_results = opts.safeguardResults;
  }

  emitter.write("message_delta", {
    type: "message_delta",
    delta,
    usage: { output_tokens: opts.outputTokens },
  });
  emitter.write("message_stop", { type: "message_stop" });
  emitter.end();
}

/**
 * Translate OpenAI SSE chunks into Anthropic SSE — true incremental streaming.
 */
export async function pipeOpenAiStreamToAnthropic(opts: {
  upstream: AsyncIterable<OpenAiStreamChunk>;
  emitter: StreamEmitter;
  messageId: string;
  model: string;
  inputTokens: number;
  onCommit?: () => void;
  safeguardResults?: unknown;
}): Promise<{
  text: string;
  toolCalls: Array<{ id: string; name: string; arguments: string }>;
  finishReason: string | null;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}> {
  const { emitter } = opts;
  let messageStarted = false;
  let textBlockOpen = false;
  let textBlockIndex = -1;
  let nextIndex = 0;
  let text = "";
  let finishReason: string | null = null;
  let usage: { prompt_tokens?: number; completion_tokens?: number } | undefined;
  const toolAcc = new Map<number, { id?: string; name: string; args: string }>();

  const ensureStart = () => {
    if (messageStarted) return;
    opts.onCommit?.();
    emitter.write("message_start", {
      type: "message_start",
      message: {
        id: opts.messageId,
        type: "message",
        role: "assistant",
        model: opts.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: opts.inputTokens, output_tokens: 0 },
      },
    });
    messageStarted = true;
  };

  const emitText = (chunk: string) => {
    ensureStart();
    if (!textBlockOpen) {
      textBlockIndex = nextIndex++;
      emitter.write("content_block_start", {
        type: "content_block_start",
        index: textBlockIndex,
        content_block: { type: "text", text: "" },
      });
      textBlockOpen = true;
    }
    emitter.write("content_block_delta", {
      type: "content_block_delta",
      index: textBlockIndex,
      delta: { type: "text_delta", text: chunk },
    });
    text += chunk;
  };

  for await (const chunk of opts.upstream) {
    if (chunk.usage) usage = chunk.usage;
    const choice = chunk.choices?.[0];
    if (!choice) continue;
    if (choice.finish_reason) finishReason = choice.finish_reason;

    for (const tc of choice.delta?.tool_calls ?? []) {
      const idx = typeof tc.index === "number" ? tc.index : 0;
      if (!toolAcc.has(idx)) toolAcc.set(idx, { id: undefined, name: "", args: "" });
      const acc = toolAcc.get(idx)!;
      if (tc.id && !acc.id) acc.id = tc.id;
      if (tc.function?.name) {
        const joined = acc.name + tc.function.name;
        // Avoid duplicating full name repeats from some relays
        acc.name = acc.name && joined.startsWith(acc.name + acc.name) ? acc.name : joined;
      }
      if (tc.function?.arguments) acc.args += tc.function.arguments;
    }

    const deltaText = typeof choice.delta?.content === "string" ? choice.delta.content : "";
    if (deltaText) emitText(deltaText);
  }

  if (textBlockOpen) {
    emitter.write("content_block_stop", { type: "content_block_stop", index: textBlockIndex });
  }

  const toolCalls: Array<{ id: string; name: string; arguments: string }> = [];
  let synthetic = 0;
  for (const [, acc] of [...toolAcc.entries()].sort((a, b) => a[0] - b[0])) {
    if (!acc.name) continue;
    ensureStart();
    const id = acc.id && acc.id.length > 0 ? acc.id : `toolu_synth_${++synthetic}`;
    const args = acc.args || "{}";
    const index = nextIndex++;
    emitter.write("content_block_start", {
      type: "content_block_start",
      index,
      content_block: { type: "tool_use", id, name: acc.name, input: {} },
    });
    emitter.write("content_block_delta", {
      type: "content_block_delta",
      index,
      delta: { type: "input_json_delta", partial_json: args },
    });
    emitter.write("content_block_stop", { type: "content_block_stop", index });
    toolCalls.push({ id, name: acc.name, arguments: args });
  }

  if (!messageStarted) {
    // Empty completion — still emit a valid sequence
    ensureStart();
  }

  const stopReason =
    toolCalls.length > 0 || finishReason === "tool_calls"
      ? "tool_use"
      : finishReason === "length"
        ? "max_tokens"
        : "end_turn";

  const outputTokens =
    usage?.completion_tokens ?? Math.max(1, Math.ceil((text.length + toolCalls.reduce((n, c) => n + c.arguments.length, 0)) / 4));

  const delta: Record<string, unknown> = {
    stop_reason: stopReason,
    stop_sequence: null,
  };
  if (opts.safeguardResults !== undefined) {
    delta.safeguard_results = opts.safeguardResults;
  }

  emitter.write("message_delta", {
    type: "message_delta",
    delta,
    usage: { output_tokens: outputTokens },
  });
  emitter.write("message_stop", { type: "message_stop" });
  emitter.end();

  return { text, toolCalls, finishReason, usage };
}

export interface OpenAiStreamChunk {
  choices?: Array<{
    delta?: {
      content?: string | null;
      tool_calls?: Array<{
        index?: number;
        id?: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
    finish_reason?: string | null;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { message?: string };
}
