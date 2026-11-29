import type { ProviderDefinition } from "./types.js";

/**
 * Provider registry — base URLs and free-tier notes verified against
 * public docs (Nov 2026). Limits are NOT hardcoded as quotas; the
 * gateway reads remaining capacity from response headers / live APIs.
 *
 * GitHub Models was retired 2026-07-30 — intentionally omitted.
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
      "Free tier per project/model (RPM/TPM/RPD). Exact limits are shown in Google AI Studio; FreeFlow never invents them.",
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
      "Free plan per organization and model (RPM/RPD/TPM/TPD). Console Limits page is authoritative; headers expose remaining.",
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
      "Use :free model variants (or openrouter/free). Free variants: 20 RPM; 50 RPD (1000 RPD after $10 credits purchased). freeOnly keeps only zero-priced / :free models.",
    freeModelFilter: "(:free$|^openrouter/free$)",
    extraHeaders: {
      "HTTP-Referer": "http://localhost:8787",
      "X-Title": "FreeFlow",
    },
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
      "No permanent free tier. New accounts may get a one-time $5 trial credit (payment method required). Disabled by default when freeOnly is on.",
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
      "Free mode has limited/evaluation API access; full API usually needs billing activation. Confirm Limits in Admin Panel. Disabled by default when freeOnly is on.",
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
      "Inference Providers is pay-as-you-go; PRO/Team may include monthly credits. Disabled by default when freeOnly is on to avoid surprise charges.",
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
      "Free hosted endpoints for prototyping (~40 RPM typical). Check each model page for Free Endpoint / EOL. Not for production per NVIDIA trial terms.",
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
    freeTierNotes: "Point at any local or remote OpenAI-compatible endpoint (Ollama, LM Studio, vLLM, etc.).",
    supportsModelList: true,
  },
};

export const DEFAULT_GATEWAY_CONFIG = {
  host: "127.0.0.1",
  port: 8787,
  freeOnly: true,
  maxFallbackAttempts: 8,
  requestTimeoutMs: 120_000,
  cooldownDefaultSeconds: 60,
} as const;
