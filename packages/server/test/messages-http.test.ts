import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("POST /v1/messages HTTP", () => {
  let app: { fetch: typeof fetch };
  let key: string;

  before(async () => {
    process.env.FREEFLOW_DATA_DIR = mkdtempSync(join(tmpdir(), "freeflow-http-"));
    const { getDb } = await import("../src/db/schema.js");
    getDb();
    const { createApp } = await import("../src/app.js");
    const { getGatewayKey } = await import("../src/security/auth.js");
    app = createApp();
    key = getGatewayKey();
  });

  it("rejects missing auth with Anthropic error shape", async () => {
    const res = await app.fetch(
      new Request("http://127.0.0.1/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "anthropic-version": "2023-06-01" },
        body: JSON.stringify({
          model: "claude-sonnet-4-6",
          max_tokens: 16,
          messages: [{ role: "user", content: "hi" }],
        }),
      }),
    );
    assert.equal(res.status, 401);
    const json = (await res.json()) as { type: string; error: { type: string } };
    assert.equal(json.type, "error");
    assert.equal(json.error.type, "authentication_error");
  });

  it("counts tokens without calling providers", async () => {
    const res = await app.fetch(
      new Request("http://127.0.0.1/v1/messages/count_tokens", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": key,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: "claude-sonnet-4-6",
          messages: [{ role: "user", content: "hello world ".repeat(50) }],
        }),
      }),
    );
    assert.equal(res.status, 200);
    const json = (await res.json()) as { input_tokens: number };
    assert.ok(json.input_tokens > 10);
  });

  it("returns Anthropic model list when anthropic-version is set", async () => {
    const res = await app.fetch(
      new Request("http://127.0.0.1/v1/models", {
        headers: {
          "x-api-key": key,
          "anthropic-version": "2023-06-01",
        },
      }),
    );
    assert.equal(res.status, 200);
    const json = (await res.json()) as { data: Array<{ id: string; type: string }> };
    assert.ok(json.data.some((m) => m.id.includes("claude-sonnet")));
    assert.equal(json.data[0]?.type, "model");
  });

  it("answers HEAD /api/hello for Claude Code warmup", async () => {
    const res = await app.fetch(new Request("http://127.0.0.1/api/hello", { method: "HEAD" }));
    assert.equal(res.status, 204);
  });

  it("exposes Claude Code admin endpoints", async () => {
    const status = await app.fetch(new Request("http://127.0.0.1/api/claude"));
    assert.equal(status.status, 200);
    const body = (await status.json()) as { gatewayOrigin: string };
    assert.match(body.gatewayOrigin, /^http:\/\/127\.0\.0\.1:\d+/);

    const dry = await app.fetch(
      new Request("http://127.0.0.1/api/claude/setup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ dryRun: true }),
      }),
    );
    assert.equal(dry.status, 200);
    const setup = (await dry.json()) as {
      dryRun: boolean;
      env: { ANTHROPIC_BASE_URL: string; CLAUDE_CODE_AUTO_MODE_SERVER: string };
    };
    assert.equal(setup.dryRun, true);
    assert.equal(setup.env.CLAUDE_CODE_AUTO_MODE_SERVER, "0");
    assert.ok(setup.env.ANTHROPIC_BASE_URL);
  });

  it("returns overloaded when no providers configured (honest failure)", async () => {
    const res = await app.fetch(
      new Request("http://127.0.0.1/v1/messages", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${key}`,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: "claude-sonnet-4-6",
          max_tokens: 16,
          messages: [{ role: "user", content: "hi" }],
          tools: [
            {
              name: "Read",
              description: "Read a file",
              input_schema: {
                type: "object",
                properties: { file_path: { type: "string" } },
              },
            },
          ],
        }),
      }),
    );
    // No keys → no routable models. Must not fake a completion.
    assert.ok([503, 429].includes(res.status));
    const json = (await res.json()) as { type: string; error: { message: string } };
    assert.equal(json.type, "error");
    assert.match(json.error.message, /No routable models|provider/i);
  });
});
