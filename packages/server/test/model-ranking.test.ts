import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { ModelInfo } from "@freeflow/shared";

process.env.FREEFLOW_DATA_DIR=mkdtempSync(join(tmpdir(),"ff-ranking-"));
const { rankModels, quality, logRouteObservation, automaticPriority, repetitionProbe }=await import("../src/router/rank.js");
const { getDb, setSetting }=await import("../src/db/schema.js");
const { setCooldown }=await import("../src/router/cooldown.js");
const model=(id:string, codingScore:number, supportsTools:boolean):ModelInfo=>({
 id,providerId:"groq",upstreamId:id,displayName:id,priority:100,enabled:true,isFree:true,
 contextLength:32768,maxCompletionTokens:8192,supportsTools,codingScore
} as ModelInfo);

test("coding and tools beat a small latency advantage; unknown facts stay unknown",()=>{
 const strong=model("openai/gpt-oss-120b",90,true), quick=model("fast",40,false);
 const q=quality(strong,undefined,true,false);
 assert.equal(q.benchmark?.percent,62.4);
 assert.equal(q.quota,null);
 assert.equal(quality(quick,undefined,true,false).benchmark,null);
 assert.ok(q.score>quality(quick,{ok:8,fail:0,tool:0,repeat:0,latency:50,at:Date.now()},true,false).score);
});

test("cooldowns and recent faults demote and recover without rewriting manual priority",()=>{
 const a=model("route-a",95,true), b=model("route-b",70,true);
 const eligible=new Set([a.id,b.id]);
 assert.equal(rankModels([b,a],eligible)[0].id,a.id);
 setCooldown("groq","route-a",Date.now()+60_000,"payment");
 assert.equal(rankModels([a,b],eligible)[0].id,b.id);
 getDb().prepare("UPDATE cooldowns SET until_ms=0").run();
 assert.equal(rankModels([b,a],eligible)[0].id,a.id);
 assert.equal(a.priority,100);
});

test("an observed quota is attributed and expires; repeated prose is detected without saving text",()=>{
 const a=model("route-quota",80,true);
 logRouteObservation({model:a,baseUrl:"https://api.groq.com/openai/v1"},"ok",300,true,false,{
  source:"response_headers",capturedAt:new Date().toISOString(),remainingRequests:0,resetRequests:"20s"
 });
 const ranked=rankModels([a],new Set([a.id]))[0];
 assert.equal(ranked.ranking.quota?.requests,0);
 assert.equal(ranked.ranking.quota?.source,"response_headers");
 const p=repetitionProbe();
 for(let i=0;i<4;i++)p.add("This is an excessively repetitive and unnecessary explanation sentence. ");
 assert.equal(p.repeated(),true);
 assert.equal(automaticPriority(),true);
 setSetting("automatic_priority","0");
 assert.equal(automaticPriority(),false);
});

test("ranking preference and manual order survive reopen, while freeOnly stays on",async()=>{
 const { createApp }=await import("../src/app.js");
 const { closeDb }=await import("../src/db/schema.js");
 const { upsertModel }=await import("../src/router/models.js");
 setSetting("automatic_priority","1");
 setSetting("free_only","1");
 const a=model("manual-a",30,false),b=model("manual-b",92,true);
 upsertModel(a);upsertModel(b);
 const api=createApp();
 const root="http://127.0.0.1/api";
 const write=(path:string,method:string,body:unknown)=>api.request(root+path,{method,headers:{"content-type":"application/json"},body:JSON.stringify(body)});
 assert.equal((await write("/models/priority","PUT",{orderedIds:[a.id,b.id]})).status,409);
 assert.equal((await write("/config","PUT",{automaticPriority:false})).status,200);
 assert.equal((await write("/models/priority","PUT",{orderedIds:[a.id,b.id]})).status,200);
 closeDb();
 const after=await api.request(root+"/overview").then(r=>r.json());
 assert.equal(after.config.freeOnly,true);
 assert.equal(after.config.automaticPriority,false);
 assert.equal(after.models.findIndex((m:ModelInfo)=>m.id===a.id)<after.models.findIndex((m:ModelInfo)=>m.id===b.id),true);
 assert.equal((await write("/config","PUT",{automaticPriority:true})).status,200);
 const sorted=await api.request(root+"/overview").then(r=>r.json());
 assert.equal(sorted.config.automaticPriority,true);
 assert.equal(sorted.models.findIndex((m:ModelInfo)=>m.id===b.id)<sorted.models.findIndex((m:ModelInfo)=>m.id===a.id),true);
});
