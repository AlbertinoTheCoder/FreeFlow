import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("Groq discovery, per-attempt budgets, streaming fallback and cooldown", async () => {
  process.env.FREEFLOW_DATA_DIR = mkdtempSync(join(tmpdir(), "ff-route-"));
  const { getDb } = await import("../src/db/schema.js");
  const { encryptSecret } = await import("../src/security/crypto.js");
  const { getRoutableModels, refreshProviderModels } = await import("../src/router/models.js");
  const { dispatchCompletion } = await import("../src/router/dispatch.js");
  getDb().prepare("INSERT INTO provider_keys(provider_id, encrypted_key, enabled, updated_at) VALUES ('groq', ?, 1, 'now')").run(encryptSecret("fake"));
  const ids = ["openai/gpt-oss-120b","openai/gpt-oss-20b","whisper-large-v3-turbo","text-embedding-3","canopylabs/orpheus-v1-english","openai/gpt-oss-safeguard-20b"];
  const calls: number[] = [];
  global.fetch = async (_, init) => {
    if (!init?.body) return Response.json({data:ids.map((id,i)=>({id,context_window:i ? 500 : 131072,max_completion_tokens:i ? 480 : 65536}))});
    calls.push(JSON.parse(String(init.body)).max_tokens);
    return new Response("limited",{status:429,headers:{"retry-after":"7200"}});
  };
  await refreshProviderModels("groq");
  assert.deepEqual(getRoutableModels().map(m=>m.upstreamId).sort(),ids.slice(0,2));
  const run = () => dispatchCompletion({requestedModel:"auto",stream:true,wantsTools:true,maxTokens:100000,messages:[{role:"user",content:"hello".repeat(50)}]});
  const result = await run();
  assert.ok(!result.ok && result.status===429);
  assert.equal(getRoutableModels()[0].maxCompletionTokens,65536);
  assert.ok(calls[0]>7000 && calls[0]<8000);
  assert.ok(calls[1]>0 && calls[1]<480);
  const retry = await run();
  assert.ok(!retry.ok && retry.status===429 && retry.retryAfterSeconds!>3600);
  assert.equal(calls.length,2);

  getDb().exec("DELETE FROM cooldowns");
  const { createApp } = await import("../src/app.js");
  const { getGatewayKey } = await import("../src/security/auth.js");
  const app = createApp();
  for (const [status,type] of [[400,"invalid_request_error"], [401,"authentication_error"], [429,"rate_limit_error"]] as const) {
    getDb().exec("DELETE FROM cooldowns");
    global.fetch = async () => new Response("rejected",{ status, headers:{"retry-after":"61"} });
    const res = await app.request("/v1/messages", {
      method:"POST", headers:{"x-api-key":getGatewayKey(),"content-type":"application/json"},
      body:JSON.stringify({model:"claude-sonnet-4-6",stream:status!==401,messages:[{role:"user",content:"hello"}]})
    });
    assert.equal(res.status,status);
    assert.equal((await res.json() as {error:{type:string}}).error.type,type);
    if(status===429) assert.equal(res.headers.get("retry-after"),"61");
  }
});
