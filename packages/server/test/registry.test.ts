import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const LEGACY_IDS = [
  "gemini",
  "groq",
  "openrouter",
  "nvidia",
  "sambanova",
  "cohere",
  "cloudflare",
  "ovh",
  "siliconflow",
  "zai",
  "fireworks",
  "cerebras",
  "mistral",
  "huggingface",
  "custom",
] as const;

describe("provider registry", () => {
  before(async () => {
    const {
      resetProviderRegistry,
      loadProviderRegistry,
    } = await import("@freeflow/shared");
    resetProviderRegistry();
    loadProviderRegistry({ force: true });
  });

  it("loads seed catalog with legacy provider ids", async () => {
    const {
      getProvider,
      listProviders,
      PROVIDER_DEFINITIONS,
      providerCountByTier,
    } = await import("@freeflow/shared");

    const all = listProviders({ includeRetired: true });
    assert.ok(all.length >= 80, `expected ≥80 providers, got ${all.length}`);

    for (const id of LEGACY_IDS) {
      assert.ok(getProvider(id), `missing legacy provider ${id}`);
      assert.ok(PROVIDER_DEFINITIONS[id], `PROVIDER_DEFINITIONS missing ${id}`);
    }

    const counts = providerCountByTier();
    assert.ok(counts.permanent > 0);
    assert.ok(counts.community > 0);
    assert.equal(
      counts.permanent + counts.community + counts.trial_credit + counts.paid,
      all.length,
    );
  });

  it("merges file overrides into registry", async () => {
    const {
      resetProviderRegistry,
      loadProviderRegistry,
      getProvider,
    } = await import("@freeflow/shared");

    const dir = mkdtempSync(join(tmpdir(), "ff-catalog-"));
    const overridePath = join(dir, "catalog-override.json");
    writeFileSync(
      overridePath,
      JSON.stringify({
        providers: [
          {
            id: "groq",
            freeTierNotes: "OVERRIDE_NOTE_FOR_TEST",
          },
        ],
      }),
    );

    resetProviderRegistry();
    loadProviderRegistry({ force: true, fileOverridePath: overridePath });
    const groq = getProvider("groq");
    assert.equal(groq?.freeTierNotes, "OVERRIDE_NOTE_FOR_TEST");
    assert.equal(groq?.baseUrl, "https://api.groq.com/openai/v1");

    resetProviderRegistry();
    loadProviderRegistry({ force: true });
  });

  it("freeCapableProviderIds only includes permanent|community", async () => {
    const { freeCapableProviderIds, getProvider } = await import("@freeflow/shared");
    const ids = freeCapableProviderIds();
    assert.ok(ids.includes("groq"));
    assert.ok(ids.includes("gemini"));
    assert.ok(!ids.includes("cerebras"));
    assert.ok(!ids.includes("fireworks"));
    assert.ok(!ids.includes("custom"));
    for (const id of ids) {
      const p = getProvider(id)!;
      assert.ok(p.freeTierKind === "permanent" || p.freeTierKind === "community");
    }
  });
});

describe("freeOnly vs freeTierKind", () => {
  before(() => {
    process.env.FREEFLOW_DATA_DIR = mkdtempSync(join(tmpdir(), "freeflow-freeonly-"));
  });

  it("blocks trial_credit and paid when freeOnly is on", async () => {
    const { getDb, setSetting, closeDb } = await import("../src/db/schema.js");
    closeDb();
    getDb();
    setSetting("free_only", "1");

    const { providerAllowsFreeOnly, modelPassesFreeFilter } = await import(
      "../src/router/models.js"
    );

    assert.equal(providerAllowsFreeOnly("groq"), true);
    assert.equal(providerAllowsFreeOnly("electronhub"), true);
    assert.equal(providerAllowsFreeOnly("cerebras"), false);
    assert.equal(providerAllowsFreeOnly("fireworks"), false);
    assert.equal(providerAllowsFreeOnly("mistral"), false);

    assert.equal(modelPassesFreeFilter("openrouter", "meta/llama:free", true), true);
    assert.equal(modelPassesFreeFilter("openrouter", "openai/gpt-4o", false), false);

    setSetting("free_only", "0");
    assert.equal(providerAllowsFreeOnly("cerebras"), true);
  });
});

describe("coding score + retirement heuristic", () => {
  before(() => {
    process.env.FREEFLOW_DATA_DIR = mkdtempSync(join(tmpdir(), "freeflow-retire-"));
  });

  it("scores coding models higher", async () => {
    const { computeCodingScore } = await import("../src/router/models.js");
    const codestral = computeCodingScore({
      modelId: "codestral-latest",
      contextLength: 256000,
      supportsTools: true,
    });
    const tiny = computeCodingScore({
      modelId: "tiny-chat",
      contextLength: 2048,
      supportsTools: false,
    });
    assert.ok(codestral > tiny);
    assert.ok(codestral >= 80);
  });

  it("retires models after consecutive misses", async () => {
    const { getDb, setSetting, closeDb } = await import("../src/db/schema.js");
    closeDb();
    getDb();
    setSetting("model_retire_miss_threshold", "2");

    const { upsertModel, applyModelRetirement, listStoredModels } = await import(
      "../src/router/models.js"
    );

    upsertModel({
      id: "groq/old-model",
      providerId: "groq",
      upstreamId: "old-model",
      displayName: "old-model",
      contextLength: 8000,
      supportsTools: true,
      isFree: true,
      source: "upstream",
    });
    upsertModel({
      id: "groq/still-here",
      providerId: "groq",
      upstreamId: "still-here",
      displayName: "still-here",
      contextLength: 8000,
      supportsTools: true,
      isFree: true,
      source: "upstream",
    });

    applyModelRetirement("groq", new Set(["still-here"]));
    let active = listStoredModels();
    assert.ok(active.some((m) => m.id === "groq/old-model"));

    const retiredCount = applyModelRetirement("groq", new Set(["still-here"]));
    assert.equal(retiredCount, 1);
    active = listStoredModels();
    assert.ok(!active.some((m) => m.id === "groq/old-model"));
    const all = listStoredModels({ includeRetired: true });
    assert.ok(all.find((m) => m.id === "groq/old-model")?.retiredAt);
  });
});

describe("health checker", () => {
  before(() => {
    process.env.FREEFLOW_DATA_DIR = mkdtempSync(join(tmpdir(), "freeflow-health-"));
  });

  it("records health from mocked /models probe", async () => {
    const { getDb, closeDb } = await import("../src/db/schema.js");
    closeDb();
    getDb();

    const { encryptSecret } = await import("../src/security/crypto.js");
    getDb()
      .prepare(
        `INSERT INTO provider_keys (provider_id, encrypted_key, base_url_override, enabled, updated_at)
         VALUES (?, ?, ?, 1, ?)`,
      )
      .run(
        "groq",
        encryptSecret("test-key"),
        "https://example.test/v1",
        new Date().toISOString(),
      );

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ data: [{ id: "llama-test" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;

    try {
      const { checkProviderHealth, getProviderHealth } = await import(
        "../src/services/health-checker.js"
      );
      const row = await checkProviderHealth("groq");
      assert.equal(row.healthy, true);
      assert.ok((row.latencyMs ?? 0) >= 0);
      const listed = getProviderHealth("groq");
      assert.equal(listed[0]?.healthy, true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
