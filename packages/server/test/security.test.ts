import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("security", () => {
  before(() => {
    process.env.FREEFLOW_DATA_DIR = mkdtempSync(join(tmpdir(), "freeflow-test-"));
  });

  it("encrypts and decrypts secrets without leaking plaintext format", async () => {
    const { encryptSecret, decryptSecret, redactSecrets } = await import(
      "../src/security/crypto.js"
    );
    const secret = "sk-test-super-secret-key-value";
    const enc = encryptSecret(secret);
    assert.notEqual(enc, secret);
    assert.match(enc, /^v1:/);
    assert.equal(decryptSecret(enc), secret);
    assert.match(redactSecrets(`Bearer ${secret}`), /REDACTED/);
    assert.doesNotMatch(redactSecrets(`Bearer freeflow-abc123xyz`), /freeflow-abc123xyz/);
  });

  it("authenticates gateway key via x-api-key and Bearer", async () => {
    const { getDb } = await import("../src/db/schema.js");
    getDb();
    const { getGatewayKey, authenticateRequest } = await import("../src/security/auth.js");
    const key = getGatewayKey();
    assert.ok(key.startsWith("freeflow-"));

    const okBearer = authenticateRequest(
      new Headers({ authorization: `Bearer ${key}` }),
    );
    assert.equal(okBearer.ok, true);

    const okX = authenticateRequest(new Headers({ "x-api-key": key }));
    assert.equal(okX.ok, true);

    const bad = authenticateRequest(new Headers({ authorization: "Bearer wrong" }));
    assert.equal(bad.ok, false);
  });

  it("binds default host to localhost", async () => {
    const { DEFAULT_GATEWAY_CONFIG } = await import("@freeflow/shared");
    assert.equal(DEFAULT_GATEWAY_CONFIG.host, "127.0.0.1");
    assert.equal(DEFAULT_GATEWAY_CONFIG.freeOnly, true);
  });
});
