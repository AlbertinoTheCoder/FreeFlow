import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
process.env.FREEFLOW_DATA_DIR=mkdtempSync(join(tmpdir(),"ff-exhaust-"));
const {getDb,closeDb}=await import("../src/db/schema.js");
const {encryptSecret}=await import("../src/security/crypto.js");
const {upsertModel,modelPassesFreeFilter}=await import("../src/router/models.js");
const {dispatchCompletion}=await import("../src/router/dispatch.js");
const {createApp}=await import("../src/app.js");
const app=createApp();
for(const [id,names] of [["sambanova",["a","b"]],["custom",["c"]]] as const) {
  getDb().prepare("INSERT INTO provider_keys(provider_id, encrypted_key, enabled, updated_at,base_url_override) VALUES(?,?,1,'now',?)").run(id,encryptSecret("fake"),"https://"+id+".test/v1");
  for(const name of names) upsertModel({id:id+"/"+name,providerId:id,upstreamId:name,displayName:name,isFree:true,supportsTools:true,contextLength:8192,priority:id==="custom"?20:1});
}
const run=(stream=true)=>dispatchCompletion({requestedModel:"auto",stream,sessionId:"conversation",messages:[
  {role:"user",content:"inspect"},{role:"assistant",content:null,tool_calls:[{id:"call1",type:"function",function:{name:"mcp__test__read",arguments:"{}"}}]},
  {role:"tool",tool_call_id:"call1",content:"file contents"}],tools:[{type:"function",function:{name:"mcp__test__read",parameters:{type:"object"}}}]});
const ok=()=>new Response('data: {"choices":[{"delta":{"content":"continued"}}]}\n\ndata: [DONE]\n\n');
const payment=()=>Response.json({error:{code:"PAYMENT_METHOD_REQUIRED",balance_units:0}},{status:402});
const calls:any[]=[];
function setup(handler:(model:string)=>Response){
  calls.length=0;
  getDb().exec("DELETE FROM cooldowns;DELETE FROM sticky_sessions;DELETE FROM route_bounds");
  global.fetch=async(_,init)=>{const b=JSON.parse(String(init?.body));calls.push(b);return handler(b.model)};
}
test("402 persists for all sibling models, preserves MCP history and can be manually refreshed",async()=>{
  setup(m=>m==="c"?ok():payment());
  const r=await run();
  assert.ok(r.ok && r.stream);
  for await(const part of r.stream) assert.equal(part.choices?.[0].delta?.content,"continued");
  assert.deepEqual(calls.map(b=>b.model),["a","c"]);
  assert.deepEqual(calls[0].messages,calls[1].messages);
  assert.deepEqual(calls[0].tools,calls[1].tools);
  closeDb();
  const overview=await (await app.request("/api/overview")).json() as any;
  const status=overview.providers.find((p:any)=>p.id==="sambanova").availability;
  assert.equal(status.state,"payment");
  assert.equal(status.until,null);
  getDb().exec("DELETE FROM sticky_sessions");
  const next=await run();
  if(next.ok && next.stream) for await(const _ of next.stream){}
  assert.deepEqual(calls.map(b=>b.model),["a","c","c"]);
  const reset=await app.request("/api/providers/sambanova/refresh-status",{method:"POST"});
  assert.equal(reset.status,200);
  assert.equal(getDb().prepare("SELECT * FROM cooldowns WHERE provider_id='sambanova'").get(),undefined);
});
test("all providers exhausted gives actionable error without hammering them",async()=>{
  setup(payment);
  for(let i=0;i<2;i++){
    const r=await run(false);
    assert.ok(!r.ok && r.status===429);
    assert.match(r.error,/payment|credits/i);
    assert.match(r.error,/refresh/i);
  }
  assert.equal(calls.length,2);
});
test("explicit reset expires and a normal health check cannot lift an exhaustion block",async()=>{
  setup(()=>Response.json({error:{code:"insufficient_quota"}},{status:429,headers:{"retry-after":"7200"}}));
  const r=await run();
  assert.ok(!r.ok && r.retryAfterSeconds!>=7199);
  const {isCoolingDown}=await import("../src/router/cooldown.js");
  assert.ok(isCoolingDown("sambanova","*").cooling);
  assert.equal(isCoolingDown("sambanova","*",Date.now()+7201000).cooling,false);
});
test("SSE payment and provider outages fail over before any downstream tool output",async()=>{
  for(const fail of [()=>new Response('data: {"error":{"code":"PAYMENT_METHOD_REQUIRED"}}\n\n'),()=>new Response("unavailable",{status:503})]){
    setup(m=>m==="c"?ok():fail());
    const r=await run();
    assert.ok(r.ok && r.stream);
    for await(const _ of r.stream){}
    assert.deepEqual(calls.map(b=>b.model),["a","c"]);
  }
});
test("freeOnly rejects explicit paid flags even with a matching free alias, and unknown eligibility",()=>{
  assert.equal(modelPassesFreeFilter("openrouter","bad:free",false),false);
  assert.equal(modelPassesFreeFilter("custom","unknown",null),false);
});
test("a successful model list cannot silently clear a payment block",async()=>{
  setup(payment);
  await run(false);
  const {checkProviderHealth}=await import("../src/services/health-checker.js");
  let probes=0;
  global.fetch=async()=>{probes++;return Response.json({data:[]})};
  await checkProviderHealth("sambanova");
  assert.equal(probes,0);
  assert.ok(getDb().prepare("SELECT 1 FROM cooldowns WHERE provider_id='sambanova' AND model_key='*'").get());
});
test("daily reset headers and late SSE payment errors pause without replaying tool output",async()=>{
  setup(()=>new Response('data: {"choices":[{"delta":{"content":"already sent"}}]}\n\ndata: {"error":{"code":"PAYMENT_METHOD_REQUIRED"}}\n\n',
    {headers:{"x-ratelimit-remaining-requests-day":"0","x-ratelimit-reset-requests-day":"2h5m"}}));
  const result=await run();
  assert.ok(result.ok && result.stream);
  assert.equal((await result.stream.next()).value.choices[0].delta.content,"already sent");
  await assert.rejects(result.stream.next());
  assert.equal(calls.length,1);
  const row=getDb().prepare("SELECT until_ms FROM cooldowns WHERE provider_id='sambanova' AND model_key='*'").get() as {until_ms:number};
  assert.ok(row.until_ms-Date.now()>7498000 && row.until_ms-Date.now()<=7500000);
});
test("SambaNova pinned via Claude model map can fall back without modifying client requests",async()=>{
  setup(m=>m==="c"?ok():payment());
  const {setAnthropicModelMap}=await import("../src/router/models.js");
  setAnthropicModelMap({sonnet:"sambanova/a"});
  const result=await dispatchCompletion({requestedModel:"claude-sonnet-4-6",messages:[{role:"user",content:"continue"}],stream:true});
  assert.ok(result.ok && result.stream);
  for await (const _ of result.stream){}
  assert.deepEqual(calls.map(b=>b.model),["a","c"]);
  setAnthropicModelMap({sonnet:"auto"});
});
test("paid metadata overrides catalog seeds and free alias names",async()=>{
  const {inferIsFree}=await import("../src/router/models.js");
  assert.equal(inferIsFree("openrouter","p:free",{pricing:{prompt:"0",completion:"0.001"}}),false);
  assert.equal(inferIsFree("sambanova","gpt-oss-120b",{is_free:false}),false);
  assert.notEqual(inferIsFree("custom","unknown"),true);
});
