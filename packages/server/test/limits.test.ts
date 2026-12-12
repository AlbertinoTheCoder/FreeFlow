import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.FREEFLOW_DATA_DIR = mkdtempSync(join(tmpdir(), "ff-limits-"));
const { getDb } = await import("../src/db/schema.js");
const { encryptSecret } = await import("../src/security/crypto.js");
const { upsertModel, isFreeOnly } = await import("../src/router/models.js");
const { dispatchCompletion } = await import("../src/router/dispatch.js");
const db = getDb();
for (const provider of ["custom", "groq"]) {
  db.prepare("INSERT INTO provider_keys(provider_id, encrypted_key, enabled, updated_at, base_url_override) VALUES (?, ?, 1, 'now', ?)").run(provider,encryptSecret("fake"),"http://fake.test/v1");
}
function add(id:string, output:number|null=null, context:number|null=null, providerId="custom", tools=true) {
  upsertModel({id:providerId+"/"+id,providerId,upstreamId:id,displayName:id,isFree:true,
    supportsTools:tools,contextLength:context,maxCompletionTokens:output});
}
const messages = [
  {role:"system",content:"Keep all instructions"},
  {role:"user",content:"inspect the project"},
  {role:"assistant",content:null,tool_calls:[{id:"abc",type:"function",function:{name:"mcp__test__read",arguments:"{}"}}]},
  {role:"tool",tool_call_id:"abc",content:"contents from MCP"},
] as const;
const tools=[{type:"function",function:{name:"mcp__test__read",parameters:{type:"object",properties:{}}}}];
const run=(requestedModel:string,stream=false)=>dispatchCompletion({requestedModel,stream,
  messages:JSON.parse(JSON.stringify(messages)),tools,maxTokens:128000});
const ok=()=>Response.json({choices:[{message:{role:"assistant",content:"done"},finish_reason:"stop"}]});
const reject=(message:string)=>Response.json({error:{message}},{status:400});
const calls: Record<string,any>[]=[];
function mock(handler:(body:Record<string,any>)=>Response) {
  calls.length=0;
  global.fetch=async(_,init)=>{
    const body=JSON.parse(String(init?.body));
    calls.push(body);
    return handler(body);
  };
}
test("unknown limits never forward the Claude 128000 request",async()=>{
  add("unknown");
  mock(ok);
  assert.ok((await run("unknown")).ok);
  assert.ok(calls[0].max_tokens>0 && calls[0].max_tokens<=4096);
});
test("correct inaccurate metadata, preserve MCP payload and learn across requests",async()=>{
  add("overstated",160000,200000);
  mock(b=>b.max_tokens>8192 ? reject("too many tokens: max tokens must be less than or equal to 8192, the maximum output length for this model - received 128000.") : ok());
  assert.ok((await run("overstated")).ok);
  assert.ok((await run("overstated")).ok);
  assert.equal(calls.length,3);
  assert.deepEqual(calls.slice(1).map(b=>b.max_tokens),[8192,8192]);
  for(const b of calls){assert.deepEqual(b.messages,messages);assert.deepEqual(b.tools,tools);}
});
test("context error uses provider prompt count, never trims history",async()=>{
  add("context",12000,50000);
  mock(b=>b.max_tokens>512 ? reject("This model's maximum context length is 8192 tokens. Your messages resulted in 7680 tokens.") : ok());
  assert.ok((await run("context")).ok);
  assert.equal(calls.length,2);
  assert.ok(calls[1].max_tokens>0 && calls[1].max_tokens<=512);
  assert.deepEqual(calls[1].messages,messages);
});
test("oversized input makes no provider request", async()=>{
  add("tiny",100,50);
  mock(ok);
  const result=await run("tiny");
  assert.ok(!result.ok && result.status===400);
  assert.equal(calls.length,0);
});

test("provider-specific metadata accepts integer strings and takes restrictive limits", async()=>{
  const {metadata}=await import("../src/router/limits.js");
  assert.deepEqual(metadata({context_length:"128000",max_tokens:NaN,top_provider:{context_length:8192,max_completion_tokens:"512"}}),{context:8192,output:512});
  assert.deepEqual(metadata({outputTokenLimit:0,max_output_tokens:-5,max_model_len:"unknown"}),{context:undefined,output:undefined});
});
test("use the completion parameter required by the endpoint", async()=>{
  add("reasoner",4096,24000);
  mock(b=>b.max_tokens ? reject("Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.") : ok());
  assert.ok((await run("reasoner")).ok);
  assert.equal(calls[1].max_completion_tokens,4096);
  assert.ok(!("max_tokens" in calls[1]));
});
test("streamed validation errors are corrected before yielding; learned bounds are scoped to endpoint",async()=>{
  add("same",12000,50000);
  mock(b=>b.max_tokens>1024 ? new Response('data: {"error":{"code":400,"message":"max_tokens must be <= 1024"}}\n\n') :
    new Response('data: {"choices":[{"index":0,"delta":{"content":"fixed"}}]}\n\ndata: [DONE]\n\n'));
  const r=await run("same",true);
  assert.ok(r.ok && r.stream);
  for await (const chunk of r.stream) assert.equal(chunk.choices?.[0].delta?.content,"fixed");
  assert.deepEqual(calls.map(b=>b.max_tokens),[12000,1024]);
  db.exec("UPDATE provider_keys SET base_url_override='http://second.test/v1' WHERE provider_id='custom'");
  mock(ok);
  assert.ok((await run("same")).ok);
  assert.equal(calls[0].max_tokens,12000);
});
test("unknown tool capabilities from Ollama use show and the active runner context",async()=>{
  db.exec("UPDATE provider_keys SET base_url_override='http://127.0.0.1:11434/v1' WHERE provider_id='custom'");
  add("coder:tiny");
  let cap=0;
  global.fetch=async (url,init)=>{
    if(String(url).endsWith("/api/show"))return Response.json({capabilities:["completion","tools"],model_info:{"llama.context_length":32768}});
    if(String(url).endsWith("/api/ps"))return Response.json({models:[{name:"coder:tiny",context_length:2048}]});
    cap=JSON.parse(String(init?.body)).max_tokens;return ok();
  };
  assert.ok((await run("coder:tiny")).ok);
  assert.ok(cap>0 && cap<2048);
  db.exec("UPDATE provider_keys SET base_url_override='http://fake.test/v1' WHERE provider_id='custom'");
});
test("do not replay unrelated validation errors or retry unboundedly",async()=>{
  add("invalid");
  mock(()=>reject("invalid messages[0].role"));
  assert.equal((await run("invalid")).ok,false);
  assert.equal(calls.length,1);
  mock(()=>reject("max_tokens is too large"));
  assert.equal((await run("invalid")).ok,false);
  assert.equal(calls.length,2);
});
test("recognize common token limit formats without mistaking requested tokens for a cap", async()=>{
  const {classifyFailure}=await import("../src/router/limits.js");
  for(const s of ["max_tokens must be in [1, 8192]", "max_tokens must be less than 8193", "max_tokens value 128000 exceeds the maximum allowed value of 8192", "max_tokens is too large: 128000. This model supports at most 8192 completion tokens"]) {
    assert.deepEqual(classifyFailure(s,128000,500),{kind:"output",output:8192},s);
  }
  assert.equal(classifyFailure("Rate limit exceeded, TPM 8192",128000,500).kind,"quota");
});
test("unknown context cannot receive an arbitrarily large MCP conversation",async()=>{
  add("unbounded");
  mock(ok);
  const r=await dispatchCompletion({requestedModel:"unbounded",messages:[{role:"user",content:"abc ".repeat(60000)}],maxTokens:128000,tools});
  assert.ok(!r.ok && r.status===400);
  assert.equal(calls.length,0);
});
test("quota rejection honors Retry-After across custom models",async()=>{
  add("sibling");
  mock(()=>new Response("rate limit",{status:429,headers:{"retry-after":"90"}}));
  const first=await run("sibling");
  assert.ok(!first.ok && first.status===429);
  const second=await run("unknown");
  assert.ok(!second.ok && second.status===429 && second.retryAfterSeconds!>85);
  assert.equal(calls.length,1);
  db.exec("DELETE FROM cooldowns");
});
test("tools, context and stream errors route to another free provider before output",async()=>{
  db.exec("UPDATE models SET enabled=0");
  add("no-tools",512,8000,"custom",false);
  add("short",512,20);
  add("unsupported",4096,8000);
  add("valid",512,8000,"groq");
  db.exec("UPDATE models SET priority=5 WHERE provider_id='custom'");
  mock(b=>b.model==="unsupported" ? reject("This model does not support tool calling") :
    new Response('data: {"choices":[{"index":0,"delta":{"content":"yes"}}]}\n\ndata: [DONE]\n\n'));
  const r=await run("auto",true);
  assert.ok(r.ok && r.stream);
  assert.equal((await r.stream.next()).value.choices[0].delta.content,"yes");
  await r.stream.return(undefined);
  assert.deepEqual(calls.map(b=>b.model),["unsupported","valid"]);
  assert.deepEqual(calls[1].messages,messages);
  assert.deepEqual(calls[1].tools,tools);
  assert.ok(isFreeOnly());
});
