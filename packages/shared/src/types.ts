/** Shared types for FreeFlow gateway and dashboard. */

export type ProviderId =
  | "gemini"
  | "groq"
  | "openrouter"
  | "cerebras"
  | "mistral"
  | "huggingface"
  | "nvidia"
  | "custom";

export interface ProviderDefinition {
  id: ProviderId;
  name: string;
  /** OpenAI-compatible base URL (no trailing slash). */
  baseUrl: string;
  /** Auth header style. */
  authHeader: "bearer" | "x-api-key";
  docsUrl: string;
  keyUrl: string;
  /** When true, only models matching freeModelFilter are used if freeOnly is on. */
  supportsFreeOnly: boolean;
  /** Notes shown in dashboard — never claim false free tiers. */
  freeTierNotes: string;
  /** Extra request headers (static). */
  extraHeaders?: Record<string, string>;
  /** Discover models via GET /models when true. */
  supportsModelList: boolean;
  /** If set, only include model ids matching this regex when freeOnly. */
  freeModelFilter?: string;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool" | "developer" | "function";
  content: string | ContentPart[] | null;
  name?: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

export interface ContentPart {
  type: string;
  text?: string;
  image_url?: { url: string; detail?: string };
  [key: string]: unknown;
}

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface ChatCompletionRequest {
  model: string;
  messages: ChatMessage[];
  stream?: boolean;
  temperature?: number;
  max_tokens?: number;
  max_completion_tokens?: number;
  tools?: unknown[];
  tool_choice?: unknown;
  response_format?: unknown;
  top_p?: number;
  stop?: string | string[];
  presence_penalty?: number;
  frequency_penalty?: number;
  user?: string;
  [key: string]: unknown;
}

export interface UsageInfo {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export interface RateLimitSnapshot {
  limitRequests?: number;
  remainingRequests?: number;
  limitTokens?: number;
  remainingTokens?: number;
  resetRequests?: string;
  resetTokens?: string;
  retryAfterSeconds?: number;
  /** Source of these numbers — never invent. */
  source: "response_headers" | "provider_api" | "unknown";
  capturedAt: string;
}

export interface ProviderStatus {
  providerId: ProviderId;
  configured: boolean;
  healthy: boolean;
  cooldownUntil: string | null;
  lastError: string | null;
  lastLatencyMs: number | null;
  lastCheckedAt: string | null;
  rateLimit: RateLimitSnapshot | null;
}

export interface ModelInfo {
  id: string;
  providerId: ProviderId;
  /** Upstream model id sent to the provider. */
  upstreamId: string;
  displayName: string;
  contextLength: number | null;
  supportsTools: boolean | null;
  supportsStreaming: boolean;
  isFree: boolean | null;
  priority: number;
  enabled: boolean;
}

export interface RequestLogEntry {
  id: string;
  createdAt: string;
  modelRequested: string;
  modelUsed: string | null;
  providerId: ProviderId | null;
  statusCode: number;
  latencyMs: number;
  promptTokens: number | null;
  completionTokens: number | null;
  error: string | null;
  streamed: boolean;
  fallbackAttempts: number;
}

export interface GatewayConfig {
  host: string;
  port: number;
  freeOnly: boolean;
  maxFallbackAttempts: number;
  requestTimeoutMs: number;
  cooldownDefaultSeconds: number;
}

export interface DashboardOverview {
  providers: ProviderStatus[];
  models: ModelInfo[];
  recentRequests: RequestLogEntry[];
  tokenUsageDaily: { date: string; promptTokens: number; completionTokens: number }[];
  config: GatewayConfig;
  gatewayKeyConfigured: boolean;
}
