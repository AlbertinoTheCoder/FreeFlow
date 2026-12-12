export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || res.statusText);
  }
  return res.json() as Promise<T>;
}

export type FreeTierKind = "permanent" | "community" | "trial_credit" | "paid";

export interface Overview {
  providers: Array<{
    id: string;
    name: string;
    configured: boolean;
    availability: {
      state: "disabled" | "filtered" | "auth" | "payment" | "credits" | "limited" | "partial" | "outage" | "available" | "unknown";
      label: string;
      paused: boolean;
      until: number | null;
    };
    enabled: boolean;
    supportsFreeOnly: boolean;
    freeTierKind?: FreeTierKind;
    freeTierNotes: string;
    keyUrl: string;
    docsUrl?: string;
    allowsAnonymous?: boolean;
    requiresAccountId?: boolean;
    codingPriority?: number | null;
    toolCalling?: string;
    defaultRateLimits?: { rpm?: number; rpd?: number; tpm?: number; tpd?: number } | null;
    healthy?: boolean | null;
    lastLatencyMs?: number | null;
    lastError?: string | null;
    lastCheckedAt?: string | null;
  }>;
  models: Array<{
    id: string;
    providerId: string;
    upstreamId: string;
    displayName: string;
    priority: number;
    enabled: boolean;
    isFree: boolean | null;
    contextLength?: number | null;
    supportsTools?: boolean | null;
    supportsVision?: boolean | null;
    codingScore?: number | null;
    ranking?: {
      score:number; available:boolean; reasons:string[];
      benchmark:{name:string;percent:number;source:string;condition:string}|null;
      quota:{requests:number|null;tokens:number|null;source:string;until:number}|null;
    };
    freeTierKind?: FreeTierKind | null;
    rateLimits?: { rpm?: number; rpd?: number; tpm?: number; tpd?: number } | null;
    retiredAt?: string | null;
    lastSeenAt?: string | null;
    source?: string | null;
  }>;
  recentRequests: Array<Record<string, unknown>>;
  tokenUsageDaily: Array<Record<string, unknown>>;
  cooldowns: Array<Record<string, unknown>>;
  config: { host: string | null; port: number; freeOnly: boolean; maxFallbackAttempts?: number; automaticPriority?: boolean };
  catalog?: {
    counts: Record<FreeTierKind, number>;
    total: number;
    lastSyncAt: string | null;
  };
  anthropicMap: Record<string, string>;
  gatewayKeyPreview: string;
  claude: {
    settingsPath: string;
    settingsExist: boolean;
    configuredForFreeFlow: boolean;
    baseUrl: string | null;
    autoModeServer: string | null;
    backupExists: boolean;
    gatewayOrigin: string;
  };
  agents?: {
    catalog: Array<{
      id: string;
      name: string;
      protocol: string;
      verified: boolean;
      notes: string;
      installHint: string;
      docsUrl: string;
    }>;
    detection: Record<
      string,
      { installed: boolean; path: string | null; configured: boolean }
    >;
    gatewayOrigin: string;
    openaiBase: string;
    freeOnly: boolean;
  };
  security?: {
    secretStorage: string;
    bindHost: string;
    telemetry: boolean;
  };
}

export const RETIRED_PROVIDERS = [
  {
    id: "github-models",
    name: "GitHub Models",
    status: "retired",
    note: "Retired by GitHub on 2026-07-30. Not available in FreeFlow.",
  },
] as const;

export function tierBadgeLabel(kind?: FreeTierKind | null): string {
  switch (kind) {
    case "permanent":
      return "permanent";
    case "community":
      return "community";
    case "trial_credit":
      return "trial";
    case "paid":
      return "paid";
    default:
      return "unknown";
  }
}
