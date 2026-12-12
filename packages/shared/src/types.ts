/** Shared types for FreeFlow gateway and dashboard. */

/** Provider ids are stringly-typed so new free providers can be added without churn. */
export type ProviderId = string;

export type FreeTierKind = "permanent" | "community" | "trial_credit" | "paid";

export type ToolCallingSupport = "yes" | "partial" | "unknown" | "no";

export type ProviderModality = "chat" | "vision" | "embeddings" | "audio" | "image";

export interface RateLimitDefaults {
  rpm?: number;
  rpd?: number;
  tpm?: number;
  tpd?: number;
}

export interface ProviderDefinition {
  id: ProviderId;
  name: string;
  /** OpenAI-compatible base URL (no trailing slash). May include {ACCOUNT_ID}. */
  baseUrl: string;
  /** Auth header style. */
  authHeader: "bearer" | "x-api-key" | "none";
  docsUrl: string;
  keyUrl: string;
  /** When true, only models matching freeModelFilter are used if freeOnly is on. */
  supportsFreeOnly: boolean;
  /** Honest free-tier classification — freeOnly allows permanent | community only. */
  freeTierKind: FreeTierKind;
  /** Notes shown in dashboard — never claim false free tiers. */
  freeTierNotes: string;
  /** Extra request headers (static). */
  extraHeaders?: Record<string, string>;
  /** Discover models via GET /models when true. */
  supportsModelList: boolean;
  /** If set, only include model ids matching this regex when freeOnly. */
  freeModelFilter?: string;
  /** Allow connecting with no API key (anonymous free sandboxes). */
  allowsAnonymous?: boolean;
  /** Cloudflare-style: user must supply account id to build the base URL. */
  requiresAccountId?: boolean;
  /** Seed models when /models is empty or unsupported (verified catalog snapshots). */
  seedModels?: Array<{
    id: string;
    displayName?: string;
    isFree?: boolean;
    contextLength?: number;
    supportsTools?: boolean;
    supportsVision?: boolean;
  }>;
  modalities?: ProviderModality[];
  /** ISO date when FreeFlow last verified docs/ToS for this entry. */
  verifiedAt?: string;
  retired?: boolean;
  /** Lower = preferred for agentic coding routing (1–100). */
  codingPriority?: number;
  defaultRateLimits?: RateLimitDefaults;
  toolCalling?: ToolCallingSupport;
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
  maxCompletionTokens?: number | null;
  supportsTools: boolean | null;
  supportsVision: boolean | null;
  supportsStreaming: boolean;
  isFree: boolean | null;
  priority: number;
  enabled: boolean;
  codingScore: number | null;
  freeTierKind: FreeTierKind | null;
  rateLimits: RateLimitDefaults | null;
  retiredAt: string | null;
  lastSeenAt: string | null;
  source: "seed" | "upstream" | "catalog" | null;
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
