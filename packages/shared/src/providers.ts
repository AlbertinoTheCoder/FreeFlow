import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FreeTierKind, ProviderDefinition, ProviderId } from "./types.js";

/** Free-tier kinds allowed when gateway freeOnly is enabled. */
export const FREE_ONLY_TIER_KINDS: readonly FreeTierKind[] = ["permanent", "community"];

export function isFreeOnlyTierKind(kind: FreeTierKind | null | undefined): boolean {
  return kind === "permanent" || kind === "community";
}

interface CatalogFile {
  version?: number;
  updatedAt?: string;
  providers: ProviderDefinition[];
}

let registryMap: Map<string, ProviderDefinition> | null = null;
let definitionsView: Record<string, ProviderDefinition> | null = null;

function catalogCandidates(): string[] {
  const here = dirname(fileURLToPath(import.meta.url));
  const fromEnv = process.env.FREEFLOW_CATALOG_PATH?.trim();
  return [
    ...(fromEnv ? [fromEnv] : []),
    join(here, "catalog", "providers.json"), // dist/catalog after build copy
    join(here, "..", "catalog", "providers.json"), // packages/shared/catalog from src or dist
    join(here, "..", "..", "catalog", "providers.json"),
  ];
}

function loadSeedCatalog(): ProviderDefinition[] {
  for (const path of catalogCandidates()) {
    if (!existsSync(path)) continue;
    const raw = readFileSync(path, "utf8");
    const parsed = JSON.parse(raw) as CatalogFile;
    if (!Array.isArray(parsed.providers)) {
      throw new Error(`Invalid provider catalog at ${path}: missing providers[]`);
    }
    return parsed.providers.map(normalizeProvider);
  }
  throw new Error(
    "FreeFlow provider catalog not found. Expected packages/shared/catalog/providers.json",
  );
}

function normalizeProvider(raw: ProviderDefinition): ProviderDefinition {
  const freeTierKind: FreeTierKind = raw.freeTierKind ?? (raw.supportsFreeOnly ? "permanent" : "paid");
  return {
    ...raw,
    baseUrl: (raw.baseUrl || "").replace(/\/$/, ""),
    freeTierKind,
    supportsFreeOnly:
      raw.supportsFreeOnly ?? (freeTierKind === "permanent" || freeTierKind === "community"),
    modalities: raw.modalities ?? ["chat"],
    toolCalling: raw.toolCalling ?? "unknown",
    retired: Boolean(raw.retired),
  };
}

function mergeProvider(
  base: ProviderDefinition,
  overlay: Partial<ProviderDefinition>,
): ProviderDefinition {
  return normalizeProvider({
    ...base,
    ...overlay,
    id: base.id,
    extraHeaders: { ...(base.extraHeaders ?? {}), ...(overlay.extraHeaders ?? {}) },
    seedModels: overlay.seedModels ?? base.seedModels,
    defaultRateLimits: overlay.defaultRateLimits
      ? { ...(base.defaultRateLimits ?? {}), ...overlay.defaultRateLimits }
      : base.defaultRateLimits,
  });
}

/** Load seed + optional overrides. Safe to call repeatedly; pass force to rebuild. */
export function loadProviderRegistry(opts?: {
  force?: boolean;
  sqliteOverrides?: Partial<ProviderDefinition>[];
  fileOverridePath?: string | null;
}): Map<string, ProviderDefinition> {
  if (registryMap && !opts?.force) return registryMap;

  const map = new Map<string, ProviderDefinition>();
  for (const p of loadSeedCatalog()) {
    map.set(p.id, p);
  }

  if (opts?.fileOverridePath && existsSync(opts.fileOverridePath)) {
    try {
      const raw = JSON.parse(readFileSync(opts.fileOverridePath, "utf8")) as CatalogFile | ProviderDefinition[];
      const list = Array.isArray(raw) ? raw : raw.providers ?? [];
      for (const item of list) {
        const id = (item as ProviderDefinition).id;
        if (!id) continue;
        const existing = map.get(id);
        map.set(id, existing ? mergeProvider(existing, item) : normalizeProvider(item as ProviderDefinition));
      }
    } catch {
      // Ignore corrupt local override — keep seed.
    }
  }

  if (opts?.sqliteOverrides?.length) {
    for (const item of opts.sqliteOverrides) {
      if (!item?.id) continue;
      const existing = map.get(item.id);
      map.set(
        item.id,
        existing ? mergeProvider(existing, item) : normalizeProvider(item as ProviderDefinition),
      );
    }
  }

  registryMap = map;
  definitionsView = null;
  return map;
}

export function resetProviderRegistry(): void {
  registryMap = null;
  definitionsView = null;
}

export function getRegistry(): Map<string, ProviderDefinition> {
  return loadProviderRegistry();
}

export function getProvider(id: ProviderId): ProviderDefinition | undefined {
  return getRegistry().get(id);
}

export function listProviders(opts?: { includeRetired?: boolean }): ProviderDefinition[] {
  const all = [...getRegistry().values()];
  if (opts?.includeRetired) return all.sort((a, b) => a.name.localeCompare(b.name));
  return all.filter((p) => !p.retired).sort((a, b) => a.name.localeCompare(b.name));
}

/** Lazy Record view over the registry — same shape as the old hard-coded map. */
export const PROVIDER_DEFINITIONS: Record<string, ProviderDefinition> = new Proxy(
  {},
  {
    get(_target, prop: string | symbol) {
      if (typeof prop !== "string") return undefined;
      if (prop === "then") return undefined; // avoid thenable traps
      return getRegistry().get(prop);
    },
    has(_target, prop: string | symbol) {
      return typeof prop === "string" && getRegistry().has(prop);
    },
    ownKeys() {
      return [...getRegistry().keys()];
    },
    getOwnPropertyDescriptor(_target, prop: string | symbol) {
      if (typeof prop !== "string") return undefined;
      const value = getRegistry().get(prop);
      if (!value) return undefined;
      return { configurable: true, enumerable: true, writable: false, value };
    },
  },
);

/** Materialize a plain object snapshot (tests / serialization). */
export function providerDefinitionsSnapshot(): Record<string, ProviderDefinition> {
  if (definitionsView) return definitionsView;
  definitionsView = Object.fromEntries(getRegistry());
  return definitionsView;
}

/** Providers shown as free-capable in the Add Key UI (sorted). */
export function freeCapableProviderIds(): string[] {
  return listProviders()
    .filter(
      (p) =>
        p.supportsFreeOnly &&
        p.id !== "custom" &&
        !p.retired &&
        isFreeOnlyTierKind(p.freeTierKind),
    )
    .map((p) => p.id);
}

export function providerCountByTier(): Record<FreeTierKind, number> {
  const counts: Record<FreeTierKind, number> = {
    permanent: 0,
    community: 0,
    trial_credit: 0,
    paid: 0,
  };
  for (const p of listProviders({ includeRetired: true })) {
    counts[p.freeTierKind] += 1;
  }
  return counts;
}

export const DEFAULT_GATEWAY_CONFIG = {
  host: "127.0.0.1",
  port: 8787,
  freeOnly: true,
  maxFallbackAttempts: 16,
  requestTimeoutMs: 120_000,
  cooldownDefaultSeconds: 60,
} as const;

/** Optional model metadata hints merged during discovery. */
export interface ModelHint {
  providerId?: string;
  modelId: string;
  contextLength?: number;
  supportsTools?: boolean;
  supportsVision?: boolean;
  codingScore?: number;
  rpm?: number;
  rpd?: number;
  tpm?: number;
  tpd?: number;
}

let modelHints: ModelHint[] | null = null;

export function loadModelHints(force = false): ModelHint[] {
  if (modelHints && !force) return modelHints;
  const here = dirname(fileURLToPath(import.meta.url));
  const catalogFile = process.env.FREEFLOW_CATALOG_PATH?.trim();
  const candidates = [
    ...(catalogFile ? [join(dirname(catalogFile), "models-hints.json")] : []),
    join(here, "catalog", "models-hints.json"),
    join(here, "..", "catalog", "models-hints.json"),
  ];
  for (const path of candidates) {
    if (!existsSync(path)) continue;
    try {
      const parsed = JSON.parse(readFileSync(path, "utf8")) as { hints?: ModelHint[] } | ModelHint[];
      modelHints = Array.isArray(parsed) ? parsed : parsed.hints ?? [];
      return modelHints;
    } catch {
      continue;
    }
  }
  modelHints = [];
  return modelHints;
}

export function findModelHint(providerId: string, modelId: string): ModelHint | undefined {
  const hints = loadModelHints();
  return hints.find(
    (h) =>
      h.modelId === modelId &&
      (h.providerId == null || h.providerId === providerId || h.providerId === "*"),
  );
}
