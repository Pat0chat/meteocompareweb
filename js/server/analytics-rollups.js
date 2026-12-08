// A UTC day's aggregates. Visitor hashes are used only in transient sets and
// never written into the rollup. Distinct day/visitor counts are additive
// across UTC days; hourly uniques are computed separately, not summed.
const DIMENSIONS={topPages:['path',12],referrers:['referrer',12],countries:['country',12],devices:['device',8],browsers:['browser',10],operatingSystems:['os',10],languages:['language',10],displayModes:['display_mode',8],appVersions:['app_version',10],navigationModes:['navigation',8],themes:['theme',8],densities:['density',8]};
const CAMPAIGNS={campaignSources:'utm_source',campaignMediums:'utm_medium',campaigns:'utm_campaign'};
const WKEYS=['total','successful','failed','edgeHits','sharedHits','cacheHits','upstreamCalls','eligibleRequests','upstreamSum','upstreamCount'];
const SKEYS=['checks','successful','latencySum','latencyCount'];
const zero=keys=>Object.fromEntries(keys.map(key=>[key,0]));
const workerZero=()=>({...zero(WKEYS),latest:null});
const serviceZero=()=>({...zero(SKEYS),maxLatencyMs:null,lastFailureTs:null});
const audienceZero=()=>({pageviews:0,visitors:0,events:0,directPageviews:0,mobilePageviews:0});
const audienceBucket=()=>({pageviews:0,events:0,unique:new Set()});
const get=(map,key,create)=>{if(!map.has(key))map.set(key,create());return map.get(key);};
const add=(target,source,keys)=>{for(const key of keys)target[key]+=source[key]||0;return target;};
const max=(a,b)=>a==null?b:b==null?a:Math.max(a,b);
const avg=(sum,count)=>count?sum/count:null;
function countLabel(map,label,visitor){const item=get(map,label,()=>({value:0,unique:new Set()}));item.value++;if(visitor!=null)item.unique.add(visitor);}
function countPlain(map,label){map.set(label,(map.get(label)||0)+1);}
function audienceAdd(bucket,row){if(row.name==='pageview'){bucket.pageviews++;if(row.visitor!=null)bucket.unique.add(row.visitor);}else bucket.events++;}
function finishAudience(bucket){return {pageviews:bucket.pageviews,visitors:bucket.unique.size,events:bucket.events};}
function finishLabels(map){return [...map].map(([label,item])=>({label,value:item.value,visitors:item.unique.size}));}
function plainLabels(map){return [...map].map(([label,value])=>({label,value}));}
function mergeLabels(map,items){for(const item of items||[]){const result=get(map,item.label,()=>({label:item.label,value:0,...('visitors'in item?{visitors:0}:{})}));result.value+=item.value;if('visitors'in item)result.visitors+=item.visitors;}}
// Stable tie ordering follows SQLite's usual binary GROUP BY + descending count.
const labelOrder=(a,b)=>a.label===b.label?0:a.label>b.label?-1:1;
const ranked=(map,limit=Infinity)=>[...map.values()].sort((a,b)=>b.value-a.value||labelOrder(a,b)).slice(0,limit);
function addWorker(w,row){const cache=row.cache_status;w.total++;w.successful+=Number(row.ok===1);w.failed+=Number(row.ok===0);w.edgeHits+=Number(['edge','hit'].includes(cache));w.sharedHits+=Number(cache==='shared');w.cacheHits+=Number(['edge','shared','hit'].includes(cache));w.upstreamCalls+=Number(['upstream','miss'].includes(cache));w.eligibleRequests+=Number(['edge','shared','upstream','hit','miss'].includes(cache));if(row.upstream_ms!=null){w.upstreamSum+=row.upstream_ms;w.upstreamCount++;}if(row.cache_age_seconds!=null&&(!w.latest||row.ts>w.latest.ts||row.ts===w.latest.ts&&row.id>w.latest.id))w.latest={ts:row.ts,id:row.id,age:row.cache_age_seconds};}
function mergeWorker(target,w){add(target,w,WKEYS);if(w.latest&&(!target.latest||w.latest.ts>target.latest.ts||w.latest.ts===target.latest.ts&&w.latest.id>target.latest.id))target.latest=w.latest;return target;}
function workerPublic(w){const {upstreamSum,upstreamCount,latest,...rest}=w;return {...rest,avgUpstreamMs:avg(upstreamSum,upstreamCount),latestCacheAgeSeconds:latest?.age??null};}
function addService(s,row){const state=row.state??(row.ok===1?'ok':row.status==null?'unknown':'down');if(state==='unknown')return;s.checks++;if(state==='ok')s.successful++;if(row.latency_ms!=null){s.latencySum+=row.latency_ms;s.latencyCount++;s.maxLatencyMs=max(s.maxLatencyMs,row.latency_ms);}if(state==='down')s.lastFailureTs=max(s.lastFailureTs,row.ts);}
function mergeService(target,s){add(target,s,SKEYS);target.maxLatencyMs=max(target.maxLatencyMs,s.maxLatencyMs);target.lastFailureTs=max(target.lastFailureTs,s.lastFailureTs);return target;}
function servicePublic(s){return {checks:s.checks,successful:s.successful,availability:s.checks?s.successful/s.checks*100:null,avgLatencyMs:avg(s.latencySum,s.latencyCount),maxLatencyMs:s.maxLatencyMs,lastFailureTs:s.lastFailureTs};}
function serviceDaily(s){const {checks,successful,availability,avgLatencyMs}=servicePublic(s);return {checks,successful,availability,avgLatencyMs};}
export function buildRollup(day,events,workers,services){
  const audience=audienceBucket(),hourly=new Map(),dimensions=Object.fromEntries(Object.keys(DIMENSIONS).map(key=>[key,new Map()])),campaigns=Object.fromEntries(Object.keys(CAMPAIGNS).map(key=>[key,new Map()])),interactions=new Map(),countries=new Set();let directPageviews=0,mobilePageviews=0;
  for(const row of events){audienceAdd(audience,row);audienceAdd(get(hourly,Math.floor(row.ts/3600)*3600,audienceBucket),row);if(row.name==='pageview'){if(row.referrer==null)directPageviews++;if(row.device==='mobile')mobilePageviews++;if(row.country!=null)countries.add(row.country);for(const [key,[column]] of Object.entries(DIMENSIONS))countLabel(dimensions[key],row[column]??'—',row.visitor);for(const [key,column] of Object.entries(CAMPAIGNS))if(row[column]!=null)countPlain(campaigns[key],row[column]);}else countLabel(interactions,row.name,row.visitor);}
  const worker=workerZero(),clients=new Map(),cache=new Map();for(const row of workers){addWorker(worker,row);countPlain(clients,row.client);countPlain(cache,row.cache_status==='hit'?'edge':row.cache_status==='miss'?'upstream':row.cache_status??'none');}
  const serviceMap=new Map();for(const row of services)addService(get(serviceMap,row.service,serviceZero),row);
  return {day,audience:{...finishAudience(audience),directPageviews,mobilePageviews},hourly:[...hourly].map(([hour,bucket])=>({hour,...finishAudience(bucket)})),dimensions:Object.fromEntries(Object.entries(dimensions).map(([key,map])=>[key,finishLabels(map)])),campaigns:Object.fromEntries(Object.entries(campaigns).map(([key,map])=>[key,plainLabels(map)])),interactions:finishLabels(interactions),countries:[...countries],worker,clients:plainLabels(clients),cache:plainLabels(cache),services:[...serviceMap].map(([service,stats])=>({service,...stats}))};
}
export function combineRollups(rollups,{details=true}={}){
  const summary={...audienceZero(),activeDays:0,pages:0,countries:0},paths=new Set(),countries=new Set(),trend=[],hourly=[],worker=workerZero(),workerTrend=[],clients=new Map(),cache=new Map(),dimensions=Object.fromEntries(Object.keys(DIMENSIONS).map(key=>[key,new Map()])),campaigns=Object.fromEntries(Object.keys(CAMPAIGNS).map(key=>[key,new Map()])),interactions=new Map(),services=new Map(),daily=[],byService=new Map();
  for(const r of rollups){const {day,audience}=r;hourly.push(...r.hourly);add(summary,audience,Object.keys(audienceZero()));if(audience.pageviews)summary.activeDays++;for(const item of r.dimensions.topPages)paths.add(item.label);for(const country of r.countries)countries.add(country);trend.push({day,pageviews:audience.pageviews,visitors:audience.visitors,events:audience.events});mergeWorker(worker,r.worker);const {total,latestCacheAgeSeconds,...workerDay}=workerPublic(r.worker);workerTrend.push({day,requests:total,...workerDay});const serviceDay=serviceZero();for(const {service,...stats} of r.services){mergeService(get(services,service,serviceZero),stats);mergeService(serviceDay,stats);if(details)get(byService,service,()=>[]).push({day,...serviceDaily(stats)});}daily.push({day,...serviceDaily(serviceDay)});if(details){for(const key of Object.keys(DIMENSIONS))mergeLabels(dimensions[key],r.dimensions[key]);for(const key of Object.keys(CAMPAIGNS))mergeLabels(campaigns[key],r.campaigns[key]);mergeLabels(interactions,r.interactions);mergeLabels(clients,r.clients);mergeLabels(cache,r.cache);}}
  summary.pages=paths.size;summary.countries=countries.size;
  return {summary,trend,hourly,worker:workerPublic(worker),workerTrend,clients:ranked(clients),cache:ranked(cache),dimensions:Object.fromEntries(Object.entries(DIMENSIONS).map(([key,[,limit]])=>[key,ranked(dimensions[key],limit)])),campaigns:Object.fromEntries(Object.keys(CAMPAIGNS).map(key=>[key,ranked(campaigns[key],10)])),events:ranked(interactions,100),serviceSummary:[...services].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([service,stats])=>({service,...servicePublic(stats)})),serviceDaily:daily,byService:[...byService].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([service,daily])=>({service,daily}))};
}
