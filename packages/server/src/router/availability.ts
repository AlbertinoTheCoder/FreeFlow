import { listActiveCooldowns, setCooldown } from "./cooldown.js";
import { getDb } from "../db/schema.js";
import type { ProviderHttpError } from "../providers/openai-compat.js";

const manual = 8640000000000000;
const labels = {
  payment: "Payment method required",
  credits: "Free credits exhausted",
  limited: "Rate limited",
  outage: "Temporarily unavailable",
  auth: "Check API key",
  partial: "Some models unavailable",
  available: "Available",
  disabled: "Disabled",
  filtered: "No eligible models",
  unknown: "Not checked",
};
type State = keyof typeof labels;

export function resetSeconds(value: string | null, now=Date.now()): number | undefined {
  if (!value) return;
  const raw=value.trim().toLowerCase();
  let seconds:number;
  if (/^\d+(\.\d+)?$/.test(raw)) {
    const n=Number(raw);
    seconds=n>1e12 ? (n-now)/1000 : n>1e9 ? n-now/1000 : n;
  } else if (/^(?:\d+(?:\.\d+)?(?:ms|s|m|h|d))+$/.test(raw)) {
    const units:Record<string,number>={ms:0.001,s:1,m:60,h:3600,d:86400};
    seconds=Array.from(raw.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h|d)/g))
      .reduce((n,m)=>n+Number(m[1])*units[m[2]],0);
  } else seconds=(Date.parse(value)-now)/1000;
  if (Number.isFinite(seconds) && seconds>0 && seconds<1e10) return Math.ceil(seconds);
}

export function quotaReset(headers: Headers) {
  const values = ["requests-day","tokens-day","requests","tokens"].flatMap(unit=>{
    const remaining=headers.get("x-ratelimit-remaining-"+unit);
    if (remaining===null || Number(remaining)>0) return [];
    return [resetSeconds(headers.get("x-ratelimit-reset-"+unit)) ?? 0];
  });
  return Math.max(0,...values,resetSeconds(headers.get("x-ratelimit-reset")) ?? 0,
    resetSeconds(headers.get("ratelimit-reset")) ?? 0) || undefined;
}

export function exhaustion(err:ProviderHttpError) {
  const body=err.body.slice(0,4096);
  const payment=/payment[_ -]method[_ -]required|payment[_ -]required|billing[_ -](?:not[_ -]active|required)|payment method is required/i.test(body);
  const credits=/insufficient[_ -](?:funds|credits?|quota|balance)|(?:free[_ -])?(?:credits?|balance|allowance)[_ -](?:is[_ -])?(?:exhausted|depleted|insufficient)|out of credits|billing_hard_limit_reached|exceeded your current quota|payment_limit_exceeded/i.test(body);
  if (err.status!==402 && !payment && !credits) return;
  let reset=err.retryAfterSeconds;
  try {
    const json=JSON.parse(body);
    const detail=json.error ?? json;
    reset ||= resetSeconds(String(detail.reset_at ?? detail.reset_time ?? detail.retry_after ?? json.reset_at ?? ""));
  } catch { /* No machine-readable reset. */ }
  const state=payment || !credits ? "payment" : "credits";
  return {state, until:reset && Number.isFinite(reset) && reset>0 ? Date.now()+Math.ceil(reset)*1000 : manual};
}

export function pauseForExhaustion(provider:string,err:ProviderHttpError) {
  const block=exhaustion(err);
  if (!block) return;
  setCooldown(provider,"*",block.until,block.state);
  return block;
}

export function clearProviderPause(provider:string) {
  getDb().prepare("DELETE FROM cooldowns WHERE provider_id=?").run(provider);
}

export function providerStatus(id:string, enabled:boolean, healthy:boolean|null, eligible:string[],
  cooldowns:ReturnType<typeof listActiveCooldowns>) {
  const rows=cooldowns.filter(r=>r.provider_id===id);
  const all=rows.find(r=>r.model_key==="*");
  const paused=rows.filter(r=>eligible.includes(r.model_key));
  const first=all ?? paused.sort((a,b)=>a.until_ms-b.until_ms)[0];
  const reason=first?.reason;
  const state:State=!enabled ? "disabled" :
    !all && !eligible.length ? "filtered" :
    !all && paused.length && paused.length<eligible.length ? "partial" :
    reason==="payment" || reason==="credits" ? reason :
    reason==="HTTP 429" ? "limited" :
    reason==="HTTP 401" || reason==="HTTP 403" ? "auth" :
    first || healthy===false ? "outage" : healthy===true ? "available" : "unknown";
  return {state,label:labels[state],paused:!!first,until:first && first.until_ms<manual ? first.until_ms : null};
}
