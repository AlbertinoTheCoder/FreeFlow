/** Anthropic Messages API wire types used by Claude Code. */

export type AnthropicRole = "user" | "assistant" | "system";

export type AnthropicStopReason =
  | "end_turn"
  | "max_tokens"
  | "stop_sequence"
  | "tool_use"
  | null;

export interface AnthropicContentBlock {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: string | AnthropicContentBlock[];
  source?: {
    type: string;
    media_type?: string;
    data?: string;
    url?: string;
  };
  thinking?: string;
  signature?: string;
  thought_signature?: string;
  cache_control?: unknown;
  [key: string]: unknown;
}

export interface AnthropicMessage {
  role: AnthropicRole;
  content: string | AnthropicContentBlock[];
}

export interface AnthropicTool {
  name: string;
  description?: string;
  input_schema?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface AnthropicToolChoice {
  type: "auto" | "any" | "tool" | "none";
  name?: string;
  disable_parallel_tool_use?: boolean;
  [key: string]: unknown;
}

export interface AnthropicMessagesRequest {
  model?: string;
  max_tokens?: number;
  messages: AnthropicMessage[];
  system?: string | AnthropicContentBlock[];
  temperature?: number;
  top_p?: number;
  top_k?: number | null;
  stream?: boolean;
  stop_sequences?: string[];
  tools?: AnthropicTool[];
  tool_choice?: AnthropicToolChoice;
  thinking?: { type?: string; budget_tokens?: number; [key: string]: unknown } | null;
  safeguards?: unknown;
  [key: string]: unknown;
}

export interface AnthropicUsage {
  input_tokens: number;
  output_tokens: number;
}

export interface AnthropicMessageResponse {
  id: string;
  type: "message";
  role: "assistant";
  model: string;
  content: AnthropicContentBlock[];
  stop_reason: AnthropicStopReason;
  stop_sequence: string | null;
  usage: AnthropicUsage;
  safeguard_results?: unknown;
}

export type ClaudeFamily = "default" | "opus" | "sonnet" | "haiku";

export interface AnthropicModelMap {
  default: string;
  opus: string;
  sonnet: string;
  haiku: string;
}

export const DEFAULT_ANTHROPIC_MODEL_MAP: AnthropicModelMap = {
  default: "auto",
  opus: "auto",
  sonnet: "auto",
  haiku: "auto",
};

export const AUTO_MODE_SAFEGUARD_TYPE = "dangerous_tool_use";
