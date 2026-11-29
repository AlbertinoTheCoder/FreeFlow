import type { ProviderDefinition } from "./types.js";

/**
 * Provider registry — base URLs and free-tier notes verified against
 * public docs (checked 2026-11). Limits are NOT hardcoded as quotas; the
 * gateway reads remaining capacity from response headers / live APIs.
 *
 * GitHub Models was retired 2026-07-30 — intentionally omitted.
 * Cohere trial keys are non-production per Cohere terms — still usable for personal local routing.
 */
export const PROVIDER_DEFINITIONS: Record<string, ProviderDefinition> = {
  gemini: {
    id: "gemini",
    name: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    authHeader: "bearer",
    docsUrl: "https://ai.google.dev/gemini-api/docs/openai",
    keyUrl: "https://aistudio.google.com/apikey",
    supportsFreeOnly: true,
    freeTierNotes:
      "Free tier per project/model (RPM/TPM/RPD). Exact limits are in Google AI Studio.",
    supportsModelList: true,
  },
  groq: {
    id: "groq",
    name: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    authHeader: "bearer",
    docsUrl: "https://console.groq.com/docs/openai",
    keyUrl: "https://console.groq.com/keys",
    supportsFreeOnly: true,
    freeTierNotes:
      "Free plan per organization and model (RPM/RPD/TPM/TPD). Console Limits page is authoritative.",
    supportsModelList: true,
  },
  openrouter: {
    id: "openrouter",
    name: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    authHeader: "bearer",
    docsUrl: "https://openrouter.ai/docs/guides/features/compatibility",
    keyUrl: "https://openrouter.ai/keys",
    supportsFreeOnly: true,
    freeTierNotes:
      "Use :free variants (or openrouter/free). Free variants: 20 RPM; 50 RPD (1000 RPD after $10 credits purchased all-time).",
    freeModelFilter: "(:free$|^openrouter/free$)",
    extraHeaders: {
      "HTTP-Referer": "http://localhost:8787",
      "X-Title": "FreeFlow",
    },
    supportsModelList: true,
  },
  nvidia: {
    id: "nvidia",
    name: "NVIDIA NIM",
    baseUrl: "https://integrate.api.nvidia.com/v1",
    authHeader: "bearer",
    docsUrl: "https://docs.api.nvidia.com/nim/",
    keyUrl: "https://build.nvidia.com/",
    supportsFreeOnly: true,
    freeTierNotes:
      "Free hosted endpoints for prototyping (~40 RPM typical). Check each model page for Free Endpoint / EOL.",
    supportsModelList: true,
  },
  sambanova: {
    id: "sambanova",
    name: "SambaNova",
    baseUrl: "https://api.sambanova.ai/v1",
    authHeader: "bearer",
    docsUrl: "https://docs.sambanova.ai/docs/en/features/openai-compatibility",
    keyUrl: "https://cloud.sambanova.ai/",
    supportsFreeOnly: true,
    freeTierNotes:
      "Free tier while no payment method is linked (per-model RPM/RPD/TPD). Preview/evaluation models only.",
    supportsModelList: true,
    seedModels: [
      { id: "gpt-oss-120b", isFree: true },
      { id: "gemma-4-31B-it", isFree: true },
    ],
  },
  cohere: {
    id: "cohere",
    name: "Cohere",
    baseUrl: "https://api.cohere.ai/compatibility/v1",
    authHeader: "bearer",
    docsUrl: "https://docs.cohere.com/docs/compatibility-api",
    keyUrl: "https://dashboard.cohere.com/api-keys",
    supportsFreeOnly: true,
    freeTierNotes:
      "Trial keys are free (≈20 chat RPM, 1000 calls/month shared) for evaluation — not for production/commercial use per Cohere terms.",
    supportsModelList: true,
    seedModels: [
      { id: "command-a-03-2025", isFree: true },
      { id: "command-r-plus", isFree: true },
      { id: "command-r", isFree: true },
      { id: "command-r7b", isFree: true },
    ],
  },
  cloudflare: {
    id: "cloudflare",
    name: "Cloudflare Workers AI",
    baseUrl: "https://api.cloudflare.com/client/v4/accounts/{ACCOUNT_ID}/ai/v1",
    authHeader: "bearer",
    docsUrl: "https://developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility/",
    keyUrl: "https://dash.cloudflare.com/profile/api-tokens",
    supportsFreeOnly: true,
    requiresAccountId: true,
    freeTierNotes:
      "10,000 Neurons/day free on Workers Free/Paid. Some frontier models require paid billing — FreeFlow cannot detect that per-model; prefer smaller open models.",
    supportsModelList: true,
    seedModels: [
      { id: "@cf/meta/llama-3.1-8b-instruct", isFree: true },
      { id: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", isFree: true },
      { id: "@cf/qwen/qwen2.5-coder-32b-instruct", isFree: true },
    ],
  },
  ovh: {
    id: "ovh",
    name: "OVHcloud AI Endpoints",
    baseUrl: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1",
    authHeader: "none",
    docsUrl: "https://docs.ovhcloud.com/en/guides/public-cloud/ai-machine-learning/ai-endpoints-getting-started",
    keyUrl: "https://www.ovhcloud.com/en/public-cloud/ai-endpoints/",
    supportsFreeOnly: true,
    allowsAnonymous: true,
    freeTierNotes:
      "Anonymous: 2 req/min per IP per model (no key). API keys need a Public Cloud project with a payment method and are metered — leave key empty for free anonymous mode.",
    supportsModelList: true,
    seedModels: [
      { id: "gpt-oss-120b", isFree: true },
      { id: "gpt-oss-20b", isFree: true },
      { id: "Meta-Llama-3_3-70B-Instruct", isFree: true },
      { id: "mistral@latest", isFree: true },
      { id: "qwen@latest", isFree: true },
    ],
  },
  siliconflow: {
    id: "siliconflow",
    name: "SiliconFlow",
    baseUrl: "https://api.siliconflow.com/v1",
    authHeader: "bearer",
    docsUrl: "https://docs.siliconflow.com/",
    keyUrl: "https://cloud.siliconflow.com/account/ak",
    supportsFreeOnly: true,
    freeTierNotes:
      "Documents a free model list (e.g. Qwen2-7B, GLM-4-9B, Mistral-7B). freeOnly keeps only models matching the free filter; paid SiliconFlow models are excluded.",
    freeModelFilter:
      "(?i)(Qwen2-7B-Instruct|Qwen2-1\\.5B-Instruct|Qwen1\\.5-7B-Chat|glm-4-9b-chat|chatglm3-6b|internlm2_5-7b-chat|Mistral-7B-Instruct-v0\\.2)",
    supportsModelList: true,
    seedModels: [
      { id: "Qwen/Qwen2-7B-Instruct", isFree: true },
      { id: "Qwen/Qwen2-1.5B-Instruct", isFree: true },
      { id: "THUDM/glm-4-9b-chat", isFree: true },
      { id: "mistralai/Mistral-7B-Instruct-v0.2", isFree: true },
    ],
  },
  zai: {
    id: "zai",
    name: "Z.AI (GLM)",
    baseUrl: "https://api.z.ai/api/paas/v4",
    authHeader: "bearer",
    docsUrl: "https://docs.z.ai/guides/overview/quick-start",
    keyUrl: "https://z.ai/",
    supportsFreeOnly: true,
    freeTierNotes:
      "Flash models are listed at $0 on Z.AI pricing (e.g. GLM-*-Flash). freeOnly keeps *flash* model ids only — do not enable paid GLM tiers here.",
    freeModelFilter: "(?i)flash",
    supportsModelList: true,
    seedModels: [
      { id: "glm-4.5-flash", isFree: true },
      { id: "glm-4.6v-flash", isFree: true },
      { id: "glm-4.7-flash", isFree: true },
    ],
  },
  fireworks: {
    id: "fireworks",
    name: "Fireworks AI",
    baseUrl: "https://api.fireworks.ai/inference/v1",
    authHeader: "bearer",
    docsUrl: "https://docs.fireworks.ai/",
    keyUrl: "https://fireworks.ai/account/api-keys",
    supportsFreeOnly: false,
    freeTierNotes:
      "Typically a small starter credit then prepaid. Disabled by freeOnly by default to avoid surprise spend after credit exhaustion.",
    supportsModelList: true,
  },
  cerebras: {
    id: "cerebras",
    name: "Cerebras",
    baseUrl: "https://api.cerebras.ai/v1",
    authHeader: "bearer",
    docsUrl: "https://inference-docs.cerebras.ai/resources/openai",
    keyUrl: "https://cloud.cerebras.ai/",
    supportsFreeOnly: false,
    freeTierNotes:
      "No permanent free tier. New accounts may get a one-time $5 trial credit (payment method required).",
    supportsModelList: true,
  },
  mistral: {
    id: "mistral",
    name: "Mistral",
    baseUrl: "https://api.mistral.ai/v1",
    authHeader: "bearer",
    docsUrl: "https://docs.mistral.ai/resources/migration-guides",
    keyUrl: "https://console.mistral.ai/api-keys/",
    supportsFreeOnly: false,
    freeTierNotes:
      "Free mode has limited/evaluation API access; full API usually needs billing. Disabled by freeOnly by default.",
    supportsModelList: true,
  },
  huggingface: {
    id: "huggingface",
    name: "Hugging Face",
    baseUrl: "https://router.huggingface.co/v1",
    authHeader: "bearer",
    docsUrl: "https://huggingface.co/docs/inference-providers",
    keyUrl: "https://huggingface.co/settings/tokens",
    supportsFreeOnly: false,
    freeTierNotes:
      "Inference Providers is pay-as-you-go; PRO/Team may include credits. Disabled by freeOnly by default.",
    supportsModelList: true,
  },
  custom: {
    id: "custom",
    name: "Custom OpenAI-compatible",
    baseUrl: "",
    authHeader: "bearer",
    docsUrl: "",
    keyUrl: "",
    supportsFreeOnly: true,
    freeTierNotes:
      "Point at any local or remote OpenAI-compatible endpoint (Ollama, LM Studio, vLLM, llama.cpp, etc.).",
    supportsModelList: true,
  },
};

/** Providers shown as free-capable in the Add Key UI (sorted). */
export function freeCapableProviderIds(): string[] {
  return Object.values(PROVIDER_DEFINITIONS)
    .filter((p) => p.supportsFreeOnly && p.id !== "custom")
    .map((p) => p.id);
}

export const DEFAULT_GATEWAY_CONFIG = {
  host: "127.0.0.1",
  port: 8787,
  freeOnly: true,
  maxFallbackAttempts: 16,
  requestTimeoutMs: 120_000,
  cooldownDefaultSeconds: 60,
} as const;
