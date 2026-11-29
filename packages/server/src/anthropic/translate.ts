import { randomBytes } from "node:crypto";
import type {
  AnthropicContentBlock,
  AnthropicMessage,
  AnthropicMessagesRequest,
  AnthropicStopReason,
  AnthropicToolChoice,
  ChatMessage,
  ContentPart,
  ToolCall,
} from "@freeflow/shared";
import { AUTO_MODE_SAFEGUARD_TYPE } from "@freeflow/shared";

export interface ConvertedAnthropicRequest {
  messages: ChatMessage[];
  tools?: Array<{
    type: "function";
    function: { name: string; description?: string; parameters: Record<string, unknown> };
  }>;
  toolChoice?: "auto" | "none" | "required" | { type: "function"; function: { name: string } };
  parallelToolCalls?: boolean;
  hasImage: boolean;
  wantsTools: boolean;
  documentRejections: string[];
}

export interface AnthropicCompatMetadata {
  safeguards?: unknown;
  anthropicBeta?: string;
}

export function extractAnthropicCompat(
  body: Record<string, unknown>,
  headers: Record<string, string | undefined>,
): AnthropicCompatMetadata {
  const out: AnthropicCompatMetadata = {};
  if (body.safeguards !== undefined) out.safeguards = body.safeguards;
  const beta = headers["anthropic-beta"];
  if (beta) out.anthropicBeta = beta;
  return out;
}

export function requestsAutoModeReview(compat: AnthropicCompatMetadata | undefined): boolean {
  const safeguards = compat?.safeguards;
  return (
    Array.isArray(safeguards) &&
    safeguards.some(
      (entry) =>
        typeof entry === "object" &&
        entry !== null &&
        (entry as { type?: unknown }).type === AUTO_MODE_SAFEGUARD_TYPE,
    )
  );
}

/** Never invent a safety verdict — only passthrough or protocol "unsupported". */
export function safeguardResultsFor(
  compat: AnthropicCompatMetadata | undefined,
  upstream: unknown,
): unknown {
  if (upstream !== undefined) return upstream;
  if (!requestsAutoModeReview(compat)) return undefined;
  return [{ type: AUTO_MODE_SAFEGUARD_TYPE, status: { type: "unsupported" } }];
}

function flattenSystem(system: AnthropicMessagesRequest["system"]): string {
  if (!system) return "";
  if (typeof system === "string") return system;
  return system
    .map((b) => (typeof b.text === "string" ? b.text : ""))
    .filter(Boolean)
    .join("\n");
}

function flattenToolResult(content: unknown): string {
  if (content == null) return "";
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return JSON.stringify(content);
  return content
    .map((block) => {
      if (typeof block === "string") return block;
      if (block && typeof block === "object" && typeof (block as AnthropicContentBlock).text === "string") {
        return (block as AnthropicContentBlock).text!;
      }
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

function imageBlockToUrl(block: AnthropicContentBlock): string | null {
  const src = block.source;
  if (!src || typeof src !== "object") return null;
  if (src.type === "base64" && src.media_type && src.data) {
    return `data:${src.media_type};base64,${src.data}`;
  }
  if (src.type === "url" && typeof src.url === "string") return src.url;
  return null;
}

function convertToolChoice(
  choice: AnthropicToolChoice | undefined,
): ConvertedAnthropicRequest["toolChoice"] {
  if (!choice) return undefined;
  switch (choice.type) {
    case "auto":
      return "auto";
    case "none":
      return "none";
    case "any":
      return "required";
    case "tool":
      return choice.name
        ? { type: "function", function: { name: choice.name } }
        : "required";
    default:
      return undefined;
  }
}

export function convertAnthropicRequest(input: AnthropicMessagesRequest): ConvertedAnthropicRequest {
  const messages: ChatMessage[] = [];
  const documentRejections: string[] = [];
  let hasImage = false;

  const system = flattenSystem(input.system);
  if (system) messages.push({ role: "system", content: system });

  for (const message of input.messages) {
    if (message.role === "system") {
      const sysText =
        typeof message.content === "string"
          ? message.content
          : message.content
              .map((b) => (typeof b.text === "string" ? b.text : ""))
              .filter(Boolean)
              .join("\n");
      if (sysText) messages.push({ role: "system", content: sysText });
      continue;
    }

    if (typeof message.content === "string") {
      messages.push({ role: message.role, content: message.content });
      continue;
    }

    const textParts: string[] = [];
    const imageBlocks: ContentPart[] = [];
    const toolCalls: ToolCall[] = [];
    const toolResults: ChatMessage[] = [];

    for (const block of message.content) {
      const type = block.type;
      if (type === "text") {
        if (typeof block.text === "string" && block.text.length > 0) textParts.push(block.text);
      } else if (type === "image") {
        const url = imageBlockToUrl(block);
        if (url) {
          imageBlocks.push({ type: "image_url", image_url: { url } });
          hasImage = true;
        }
      } else if (type === "tool_use") {
        toolCalls.push({
          id: String(block.id ?? ""),
          type: "function",
          function: {
            name: String(block.name ?? ""),
            arguments: JSON.stringify(block.input ?? {}),
          },
        });
      } else if (type === "tool_result") {
        toolResults.push({
          role: "tool",
          tool_call_id: String(block.tool_use_id ?? ""),
          content: flattenToolResult(block.content),
        });
      } else if (type === "document") {
        const src = block.source;
        if (src?.type === "text" && typeof (src as { data?: string }).data === "string") {
          textParts.push((src as { data: string }).data);
        } else if (typeof block.text === "string") {
          textParts.push(block.text);
        } else {
          documentRejections.push(
            "Binary document blocks (base64/url) are not supported by FreeFlow providers — send extracted text.",
          );
        }
      }
      // thinking / unknown blocks intentionally dropped on the way in
    }

    const text = textParts.join("\n");

    if (message.role === "assistant") {
      messages.push({
        role: "assistant",
        content: text.length > 0 ? text : null,
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      });
    } else {
      messages.push(...toolResults);
      if (imageBlocks.length > 0) {
        const blocks: ContentPart[] = [];
        if (text.length > 0) blocks.push({ type: "text", text });
        blocks.push(...imageBlocks);
        messages.push({ role: "user", content: blocks });
      } else if (text.length > 0) {
        messages.push({ role: "user", content: text });
      }
    }
  }

  const tools = input.tools?.map((t) => ({
    type: "function" as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: (t.input_schema ?? { type: "object", properties: {} }) as Record<string, unknown>,
    },
  }));

  return {
    messages,
    tools,
    toolChoice: convertToolChoice(input.tool_choice),
    parallelToolCalls: input.tool_choice?.disable_parallel_tool_use ? false : undefined,
    hasImage,
    wantsTools: (tools?.length ?? 0) > 0,
    documentRejections,
  };
}

export function mapStopReason(
  finishReason: string | null | undefined,
  hadToolCalls: boolean,
): AnthropicStopReason {
  if (hadToolCalls || finishReason === "tool_calls") return "tool_use";
  if (finishReason === "length") return "max_tokens";
  return "end_turn";
}

function parseToolInput(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

export function toAnthropicContent(message: ChatMessage | undefined): AnthropicContentBlock[] {
  const blocks: AnthropicContentBlock[] = [];
  const text =
    typeof message?.content === "string"
      ? message.content
      : Array.isArray(message?.content)
        ? message.content
            .map((b) => (typeof b.text === "string" ? b.text : ""))
            .filter(Boolean)
            .join("")
        : "";
  if (text.length > 0) blocks.push({ type: "text", text });
  for (const call of message?.tool_calls ?? []) {
    blocks.push({
      type: "tool_use",
      id: call.id,
      name: call.function.name,
      input: parseToolInput(call.function.arguments),
    });
  }
  return blocks;
}

export function newMessageId(): string {
  return `msg_${randomBytes(12).toString("hex")}`;
}

export function newToolUseId(): string {
  return `toolu_${randomBytes(8).toString("hex")}`;
}

/** Rough token estimate for count_tokens when no tokenizer is available. */
export function estimateTokensFromText(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

export function estimateMessagesTokens(
  messages: AnthropicMessage[],
  system?: AnthropicMessagesRequest["system"],
  tools?: AnthropicMessagesRequest["tools"],
): number {
  let chars = 0;
  const sys = flattenSystem(system);
  chars += sys.length;
  for (const m of messages) {
    if (typeof m.content === "string") chars += m.content.length;
    else {
      for (const b of m.content) {
        if (typeof b.text === "string") chars += b.text.length;
        if (b.type === "tool_use") chars += JSON.stringify(b.input ?? {}).length + 32;
        if (b.type === "tool_result") chars += flattenToolResult(b.content).length;
      }
    }
  }
  if (tools) chars += JSON.stringify(tools).length;
  return estimateTokensFromText("x".repeat(Math.max(0, chars)));
}

export function classifyClaudeFamily(modelId: string | undefined): "opus" | "sonnet" | "haiku" | "default" | null {
  if (!modelId) return "default";
  const lower = modelId.toLowerCase();
  if (lower === "auto" || lower.startsWith("auto:")) return "default";
  if (!lower.includes("claude") && !lower.startsWith("anthropic.")) return null;
  if (lower.includes("opus")) return "opus";
  if (lower.includes("haiku")) return "haiku";
  if (lower.includes("sonnet")) return "sonnet";
  return "default";
}
