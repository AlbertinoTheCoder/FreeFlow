import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  emitAnthropicStreamFromCompletion,
  pipeOpenAiStreamToAnthropic,
  createSseWriter,
  formatSse,
} from "../src/anthropic/sse.js";

describe("Anthropic SSE", () => {
  it("formats event frames", () => {
    const frame = formatSse("ping", { type: "ping" });
    assert.match(frame, /^event: ping\n/);
    assert.match(frame, /data: \{"type":"ping"\}\n\n$/);
  });

  it("emits full Claude Code event sequence for text + tools", () => {
    const events: Array<{ event: string; data: unknown }> = [];
    const emitter = createSseWriter(
      (chunk) => {
        const event = chunk.match(/^event: (.+)\n/)?.[1] ?? "";
        const data = JSON.parse(chunk.match(/data: (.+)\n\n/)?.[1] ?? "{}");
        events.push({ event, data });
      },
      () => undefined,
    );

    emitAnthropicStreamFromCompletion({
      emitter,
      messageId: "msg_test",
      model: "claude-sonnet-4-6",
      inputTokens: 10,
      text: "I will read the file.",
      toolCalls: [
        {
          id: "toolu_1",
          name: "Read",
          arguments: '{"file_path":"README.md"}',
        },
      ],
      stopReason: "tool_use",
      outputTokens: 20,
      safeguardResults: [{ type: "dangerous_tool_use", status: { type: "unsupported" } }],
    });

    const names = events.map((e) => e.event);
    assert.equal(names[0], "message_start");
    assert.ok(names.includes("content_block_start"));
    assert.ok(names.includes("content_block_delta"));
    assert.ok(names.includes("content_block_stop"));
    assert.equal(names.at(-2), "message_delta");
    assert.equal(names.at(-1), "message_stop");

    const delta = events.find((e) => e.event === "message_delta")?.data as {
      delta: { stop_reason: string; safeguard_results?: unknown };
    };
    assert.equal(delta.delta.stop_reason, "tool_use");
    assert.ok(delta.delta.safeguard_results);
  });

  it("pipes OpenAI stream chunks into Anthropic SSE", async () => {
    async function* upstream() {
      yield { choices: [{ delta: { content: "Hi" } }] };
      yield {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_1",
                  function: { name: "Bash", arguments: '{"command":"ls"}' },
                },
              ],
            },
          },
        ],
      };
      yield { choices: [{ delta: {}, finish_reason: "tool_calls" }], usage: { completion_tokens: 5 } };
    }

    const events: string[] = [];
    const emitter = createSseWriter((chunk) => {
      events.push(chunk.match(/^event: (.+)\n/)?.[1] ?? "");
    }, () => undefined);

    const result = await pipeOpenAiStreamToAnthropic({
      upstream: upstream(),
      emitter,
      messageId: "msg_x",
      model: "claude-sonnet-4-6",
      inputTokens: 3,
    });

    assert.equal(result.text, "Hi");
    assert.equal(result.toolCalls[0]?.name, "Bash");
    assert.ok(events.includes("message_start"));
    assert.ok(events.includes("message_stop"));
  });
});
