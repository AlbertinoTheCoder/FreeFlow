import { getProvider, type ModelInfo, type RateLimitSnapshot } from "@freeflow/shared";
import { getDb, getSetting } from "../db/schema.js";
import { resetSeconds } from "./availability.js";
import { listActiveCooldowns } from "./cooldown.js";
import { learned, scopeFor, smallest } from "./limits.js";

const historyLifetime=3*86400000;
const source="https://deploymentsafety.openai.com/gpt-oss/full-evaluations";
const verified:Record<string,number>={"gpt-oss-120b":62.4,"gpt-oss-20b":60.7};

interface Evidence {
  ok:number; fail:number; tool:number; repeat:number; latency:number; at:number;
  quota?:{requests:number|null;tokens:number|null;source:string;until:number};
}
type Route={model:ModelInfo;baseUrl:string};

export function automaticPriority():boolean { return getSetting("automatic_priority")!=="0"; }

export function repetitionProbe() {
  let tail="", detected=false;
  const seen=new Map<string,number>();
  return {
    add(chunk:string) {
      if(detected||!chunk)return;
      const parts=(tail+chunk.slice(0,4096)).split(/[.!?]\s+|\n+/);
      tail=(parts.pop()??"").slice(-500);
      for(const sentence of parts){
        const normalized=sentence.trim().toLowerCase().replace(/\s+/g," ");
        if(normalized.length<45||normalized.length>400||!(/^[a-z][a-z ,'-]+$/i).test(normalized))continue;
        const count=(seen.get(normalized)??0)+1;
        if(seen.size<32||seen.has(normalized))seen.set(normalized,count);
        if(count>=3){detected=true;break;}
      }
    },
    repeated:()=>detected,
  };
}

let lastPrune=0;
export function logRouteObservation(route:Route, result:"ok"|"fail"|"quota", latency:number,
 tool=false, repeat=false, snapshot?:RateLimitSnapshot|null) {
  // Ranking evidence is optional. It must never break a completion.
  try {
    const db=getDb(), now=Date.now(), scope=scopeFor(route);
    const row=db.prepare("SELECT evidence FROM model_route_quality WHERE scope=? AND updated_ms>?")
      .get(scope,now-historyLifetime) as {evidence:string}|undefined;
    const e:Evidence=row? JSON.parse(row.evidence):{ok:0,fail:0,tool:0,repeat:0,latency:0,at:0};
    if(result!=="quota"){
      if(e.ok+e.fail>=40){e.ok*=0.9;e.fail*=0.9;e.tool*=0.9;e.repeat*=0.9;}
      if(result==="ok"){
        e.latency=e.ok?Math.round(e.latency*0.8+latency*0.2):Math.round(latency);
        e.ok++; if(tool)e.tool++; if(repeat)e.repeat++;
      }else e.fail++;
      e.at=now;
    }
    const observation=(v:unknown)=>typeof v==="number"&&Number.isFinite(v)&&v>=0?v:null;
    if(snapshot&&snapshot.source!=="unknown"){
      const requests=observation(snapshot.remainingRequests),tokens=observation(snapshot.remainingTokens);
      if(requests!==null||tokens!==null){
        const reset=[snapshot.resetRequests,snapshot.resetTokens].map(v=>resetSeconds(v??null,now)).filter((v):v is number=>v!==undefined);
        e.quota={requests,tokens,source:snapshot.source,until:now+1000*Math.min(600,...(reset.length?reset:[60]))};
      }
    }
    db.prepare("INSERT OR REPLACE INTO model_route_quality(scope,evidence,updated_ms) VALUES(?,?,?)").run(scope,JSON.stringify(e),now);
    if(now-lastPrune>3600000){lastPrune=now;db.prepare("DELETE FROM model_route_quality WHERE updated_ms<?").run(now-historyLifetime);}
  }catch { /* SQLite observation failures cannot change request results. */ }
}

export function quality(m:ModelInfo,e:Evidence|undefined,eligible:boolean,paused:false|string,
 bounds:{noTools?:boolean;noChat?:boolean;context?:number;output?:number}={}){
  const reasons:string[]=[];
  const coding=m.codingScore;
  let score=18+(coding==null?0:coding*.39);
  reasons.push(coding==null?"Coding profile unknown":"Catalog coding estimate "+coding+"/100 (not a benchmark)");
  const supports=!bounds.noTools&&m.supportsTools===true;
  if(supports)score+=17;
  else if(bounds.noTools||m.supportsTools===false)score-=9;
  reasons.push(supports?"Tool calling declared":bounds.noTools?"Recent tool incompatibility":m.supportsTools===false?"No tool support":"Tool support unknown");
  const ctx=smallest(m.contextLength,bounds.context),out=smallest(m.maxCompletionTokens,bounds.output);
  if(ctx){score+=Math.min(11,Math.max(1,Math.log2(ctx/2048+1)*1.8));reasons.push("Context "+ctx.toLocaleString("en-US")+" tokens");}
  if(out){score+=Math.min(6,Math.max(1,Math.log2(out/256+1)));reasons.push("Output limit "+out.toLocaleString("en-US")+" tokens");}
  const canonical=m.upstreamId.toLowerCase().replace(/^openai\//,"");
  const percent=Object.hasOwn(verified,canonical)?verified[canonical]:undefined;
  const benchmark=percent==null?null:{name:"SWE-bench Verified",percent,source,condition:"OpenAI model card, high reasoning; not a provider-specific run"};
  if(benchmark)score+=benchmark.percent*.12;
  const recent=e&&e.at>Date.now()-historyLifetime?e:undefined;
  if(recent&&(recent.ok+recent.fail)>0){
    const success=(recent.ok+2)/(recent.ok+recent.fail+3);
    score+=Math.min(7,recent.ok*1.4)-Math.min(31,(1-success)*35* Math.min(1,(recent.ok+recent.fail)/4));
    if(recent.ok){
      score+=Math.max(0,4-Math.log2(Math.max(100,recent.latency)/100));
      reasons.push("Recent successful response average "+recent.latency+" ms");
    }
    if(recent.tool>0){score+=Math.min(6,recent.tool*2);reasons.push("Tool calls observed through this route");}
    if(recent.repeat>0){score-=Math.min(9,recent.repeat*3);reasons.push("Repeated long prose observed; not an instruction-following benchmark");}
    reasons.push(Math.round(recent.ok)+" successful / "+Math.round(recent.fail)+" transient failures (recent, weighted)");
  }else reasons.push("No recent local observations");
  const quota=e?.quota&&e.quota.until>Date.now()?e.quota:null;
  if(quota&&(quota.requests===0||quota.tokens===0)){score-=14;reasons.push("Provider reported a depleted request or token window");}
  if(paused)reasons.push("Paused: "+paused);
  if(bounds.noChat)reasons.push("Recent chat incompatibility");
  if(!eligible)reasons.push("Not eligible under current configuration");
  const available=eligible&&!paused&&!bounds.noChat;
  return {score:Math.max(0,Math.min(100,Math.round(score))),available,reasons,benchmark,quota};
}

export function rankModels(models:ModelInfo[], eligible:Set<string>) {
  const db=getDb();
  const keys=new Map((db.prepare("SELECT provider_id,base_url_override FROM provider_keys").all() as Array<{provider_id:string;base_url_override:string|null}>).map(r=>[r.provider_id,r.base_url_override]));
  const cooldowns=new Map(listActiveCooldowns().map(r=>[r.provider_id+"\0"+r.model_key,r.reason??"temporarily unavailable"]));
  const evidence=new Map((db.prepare("SELECT scope,evidence FROM model_route_quality WHERE updated_ms>?").all(Date.now()-historyLifetime) as Array<{scope:string;evidence:string}>).map(r=>[r.scope,JSON.parse(r.evidence) as Evidence]));
  return models.map(m=>{
    const route={model:m,baseUrl:keys.get(m.providerId)||getProvider(m.providerId)?.baseUrl||""};
    const scope=scopeFor(route);
    const paused=cooldowns.get(m.providerId+"\0*") ?? cooldowns.get(m.providerId+"\0"+m.upstreamId) ?? false;
    return {...m,ranking:quality(m,evidence.get(scope),eligible.has(m.id),paused,learned(scope))};
  }).sort((a,b)=>Number(b.ranking.available)-Number(a.ranking.available)||b.ranking.score-a.ranking.score||a.priority-b.priority||a.id.localeCompare(b.id));
}
