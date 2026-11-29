import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  convertAnthropicRequest,
  mapStopReason,
  safeguardResultsFor,
  requestsAutoModeReview,
  estimateMessagesTokens,
  classifyClaudeFamily,
  toAnthropicContent,
} from "../src/anthropic/translate.js";
import { AUTO_MODE_SAFEGUARD_TYPE } from "@freeflow/shared";

describe("Anthropic → OpenAI translation", () => {
  it("converts system + user text", () => {
    const converted = convertAnthropicRequest({
      max_tokens: 100,
      system: "You are helpful.",
      messages: [{ role: "user", content: "Hello" }],
    });
    assert.equal(converted.messages[0]?.role, "system");
    assert.equal(converted.messages[1]?.role, "user");
    assert.equal(converted.messages[1]?.content, "Hello");
  });

  it("splits tool_result into OpenAI tool messages", () => {
    const converted = convertAnthropicRequest({
      max_tokens: 100,
      messages: [
        {
          role: "assistant",
          content: [
            { type: "tool_use", id: "toolu_1", name: "Read", input: { path: "a.ts" } },
          ],
        },
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "toolu_1", content: "file contents" },
            { type: "text", text: "continue" },
          ],
        },
      ],
    });
    assert.equal(converted.messages[0]?.role, "assistant");
    assert.ok(converted.messages[0]?.tool_calls?.length === 1);
    assert.equal(converted.messages[1]?.role, "tool");
    assert.equal(converted.messages[1]?.tool_call_id, "toolu_1");
    assert.equal(converted.messages[2]?.role, "user");
    assert.equal(converted.messages[2]?.content, "continue");
  });

  it("maps Anthropic tools to OpenAI functions", () => {
    const converted = convertAnthropicRequest({
      max_tokens: 100,
      messages: [{ role: "user", content: "edit" }],
      tools: [
        {
          name: "Bash",
          description: "Run a shell command",
          input_schema: { type: "object", properties: { command: { type: "string" } } },
        },
      ],
      tool_choice: { type: "auto", disable_parallel_tool_use: true },
    });
    assert.equal(converted.tools?.[0]?.function.name, "Bash");
    assert.equal(converted.toolChoice, "auto");
    assert.equal(converted.parallelToolCalls, false);
    assert.equal(converted.wantsTools, true);
  });

  it("rejects binary documents instead of silently dropping them", () => {
    const converted = convertAnthropicRequest({
      max_tokens: 100,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "document",
              source: { type: "base64", media_type: "application/pdf", data: "AAAA" },
            },
          ],
        },
      ],
    });
    assert.ok(converted.documentRejections.length > 0);
  });
});

describe("response helpers", () => {
  it("maps stop reasons for tool use", () => {
    assert.equal(mapStopReason("tool_calls", true), "tool_use");
    assert.equal(mapStopReason("length", false), "max_tokens");
    assert.equal(mapStopReason("stop", false), "end_turn");
  });

  it("never invents safeguard verdicts", () => {
    const asked = {
      safeguards: [{ type: AUTO_MODE_SAFEGUARD_TYPE }],
    };
    assert.equal(requestsAutoModeReview(asked), true);
    const result = safeguardResultsFor(asked, undefined);
    assert.deepEqual(result, [
      { type: AUTO_MODE_SAFEGUARD_TYPE, status: { type: "unsupported" } },
    ]);
    assert.equal(safeguardResultsFor({}, undefined), undefined);
  });

  it("classifies Claude family aliases", () => {
    assert.equal(classifyClaudeFamily("claude-sonnet-4-6"), "sonnet");
    assert.equal(classifyClaudeFamily("claude-opus-4-6"), "opus");
    assert.equal(classifyClaudeFamily("claude-haiku-4-5"), "haiku");
    assert.equal(classifyClaudeFamily("groq/llama"), null);
  });

  it("estimates tokens without inventing provider quotas", () => {
    const n = estimateMessagesTokens([{ role: "user", content: "abcd".repeat(100) }]);
    assert.ok(n > 50);
  });

  it("renders tool_use blocks for Claude Code", () => {
    const blocks = toAnthropicContent({
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "toolu_abc",
          type: "function",
          function: { name: "Read", arguments: '{"file_path":"x.ts"}' },
        },
      ],
    });
    assert.equal(blocks[0]?.type, "tool_use");
    assert.equal(blocks[0]?.name, "Read");
    assert.deepEqual(blocks[0]?.input, { file_path: "x.ts" });
  });
});
