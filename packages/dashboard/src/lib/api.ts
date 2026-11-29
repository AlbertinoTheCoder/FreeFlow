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

export interface Overview {
  providers: Array<{
    id: string;
    name: string;
    configured: boolean;
    enabled: boolean;
    supportsFreeOnly: boolean;
    freeTierNotes: string;
    keyUrl: string;
    docsUrl?: string;
    allowsAnonymous?: boolean;
    requiresAccountId?: boolean;
  }>;
  models: Array<{
    id: string;
    providerId: string;
    upstreamId: string;
    displayName: string;
    priority: number;
    enabled: boolean;
    isFree: boolean | null;
  }>;
  recentRequests: Array<Record<string, unknown>>;
  tokenUsageDaily: Array<Record<string, unknown>>;
  cooldowns: Array<Record<string, unknown>>;
  config: { host: string | null; port: number; freeOnly: boolean; maxFallbackAttempts?: number };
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
