import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { AnalyticsStore } from '../../../js/server/analytics-store.js';

// Real SQLite, with a small adapter for the Cloudflare cursor/transaction API.
// Returned-row counts are test proxies, not Cloudflare's billed rowsRead.
function database(){
  const db=new DatabaseSync(':memory:'),statements=[];
  const storage={sql:{exec(sql,...params){
    const entry={sql,params,returned:0};statements.push(entry);
    if(/^(CREATE|ALTER|DROP)\b/i.test(sql.trim())){db.exec(sql);return [];}
    const stmt=db.prepare(sql);if(!stmt.columns().length){stmt.run(...params);return [];}
    const data=stmt.all(...params);entry.returned=data.length;return data;
  }},transactionSync(fn){db.exec('BEGIN');try{const result=fn();db.exec('COMMIT');return result;}catch(error){db.exec('ROLLBACK');throw error;}}};
  return {db,statements,storage};
}
const RealDate=Date;let clock=RealDate.parse('2026-12-08T08:13:20Z');
globalThis.Date=class extends RealDate{constructor(...args){super(...(args.length?args:[clock]));}static now(){return clock;}};
const ts=iso=>RealDate.parse(iso)/1000;
const day=t=>new RealDate(t*1000).toISOString().slice(0,10);
const {db,storage,statements}=database();
const base=ts('2026-12-08T00:00:00Z');
let store=new AnalyticsStore({storage});
const post=async(path,payload)=>{const response=await store.fetch(new Request(`https://analytics.internal${path}`,{method:'POST',body:JSON.stringify(payload)}));assert.equal(response.status,200);return response.json();};
const get=async path=>(await store.fetch(new Request(`https://analytics.internal${path}`))).json();
const event=(t,visitor,extras={})=>post('/event',{ts:t,day:day(t),name:'pageview',path:'/a',visitor,country:'FR',device:'mobile',browser:'chrome',...extras});
const worker=(t,extras={})=>post('/worker-request',{ts:t,day:day(t),service:'vigilance',client:'web',cache_status:'edge',ok:true,...extras});
// Include duplicate visitors, dimensions shared across days, null visitor,
// campaign counts, weighted latencies, unknown checks and cutoff-hour rows.
await event(base-86400+3600,'y',{path:'/a',utm_source:'one'});
await event(base-86400+7200,'y',{path:'/b',country:'DE',device:'desktop'});
await event(base-86400+8*3600+100,'z');
await event(base-86400+8*3600+2000,'after-cutoff');
await event(base+3600,'t',{utm_source:'one'});
await event(base+3700,'t');
await event(base+7200,'t',{path:'/b',country:'DE'});
await event(base+7300,null,{path:'/c',country:null});
await event(base+7400,'t',{name:'search'});
await worker(base-86400+3600,{cache_status:'upstream',upstream_ms:100,cache_age_seconds:10});
await worker(base+3600,{cache_status:'miss',upstream_ms:300,cache_age_seconds:20});
await worker(base+3700,{cache_status:'shared',cache_age_seconds:30});
await worker(base+3800,{cache_status:'error',ok:false});
await worker(base+3900,{service:'other'});
await post('/service-checks',{checks:[{name:'a',state:'ok',status:200,latencyMs:20},{name:'b',state:'unknown',latencyMs:1000},{name:'c',state:'down',status:500,latencyMs:80}]});
const health=await get('/health');assert.deepEqual(health,{ok:true,events:9,workerRequests:5,serviceChecks:3,retentionDays:180});
statements.length=0;assert.deepEqual(await get('/health'),health);assert.equal(statements.length,1);assert.match(statements[0].sql,/analytics_counts_v2/);
const today=await get('/summary?days=1&compare=1');
assert.deepEqual(today.summary,{pageviews:4,visitors:1,events:1,directPageviews:4,mobilePageviews:4,activeDays:1,pages:3,countries:2});
assert.equal(today.previousSummary.pageviews,3);assert.equal(today.previousSummary.visitors,2);assert.equal(today.previousHourly24.at(-1).pageviews,1);
assert.equal(today.hourly24[1].visitors,1);assert.equal(today.hourly24[2].visitors,1);assert.equal(today.workerVigilance.total,3);assert.equal(today.workerVigilance.avgUpstreamMs,300);assert.equal(today.workerVigilance.latestCacheAgeSeconds,30);
assert.equal(today.workerVigilance.cacheHits,1);assert.equal(today.workerVigilance.upstreamCalls,1);assert.equal(today.workerVigilance.eligibleRequests,2);
assert.deepEqual(today.serviceHistory.summary.map(r=>[r.service,r.checks,r.availability,r.avgLatencyMs]),[['a',1,100,20],['b',0,null,null],['c',1,0,80]]);assert.equal(today.serviceHistory.daily[0].avgLatencyMs,50);
const two=await get('/summary?days=2&compare=0');assert.equal(two.summary.visitors,4);assert.equal(two.summary.pages,3);assert.equal(two.summary.countries,2);assert.equal(two.workerVigilance.avgUpstreamMs,200);assert.equal(two.topPages.find(r=>r.label==='/a').visitors,4);assert.equal(two.campaignSources[0].value,2);assert.equal(two.previousSummary,null);assert.deepEqual(two.previousTrend,[]);assert.equal(two.workerVigilance.previous,null);assert.deepEqual(two.serviceHistory.previousDaily,[]);
statements.length=0;assert.deepEqual(await get('/summary?days=2&compare=0'),two);assert.equal(statements.length,0,'cache hit must execute no SQL');
const rolling=await get('/summary?days=2&compare=1');assert.equal(rolling.previousHourly24.at(-1).pageviews,1,'rolling comparison must exclude observations after the cutoff');
assert.equal(db.prepare('SELECT COUNT(*) AS n FROM analytics_rollups_v2').get().n>0,true);
assert.ok(!db.prepare('SELECT payload FROM analytics_rollups_v2').all().some(r=>r.payload.includes('after-cutoff')),'rollups must not persist visitor identifiers');
// A late previous-day event invalidates the historical rollup and summary.
await event(base-86400+100,'late');assert.equal((await get('/summary?days=2&compare=0')).summary.pageviews,9);
// Current-day data become visible after five minutes, not on each insertion.
const cached=await get('/summary?days=2&compare=0');await event(base+7500,'new');assert.deepEqual(await get('/summary?days=2&compare=0'),cached);clock+=300001;assert.equal((await get('/summary?days=2&compare=0')).summary.pageviews,10);
// Re-instantiation uses persistent counters and completed days, not full counts.
statements.length=0;store=new AnalyticsStore({storage});assert.ok(!statements.some(r=>/^SELECT COUNT\(\*\) AS n FROM (events|worker_requests|service_checks)$/.test(r.sql)));assert.equal((await get('/health')).events,11);
statements.length=0;await get('/summary?days=2&compare=0');assert.ok(!statements.some(r=>r.sql.includes('FROM events WHERE ts>=?')&&r.params[0]===base-86400),'sealed day is not rescanned after restart');
// Old Worker rollback writes are detected on next deployment; rebuild counters.
db.prepare('INSERT INTO events(ts,day,name,path,visitor) VALUES(?,?,?,?,?)').run(base+7600,day(base),'pageview','/a','rollback');store=new AnalyticsStore({storage});assert.equal((await get('/health')).events,12);
// Midnight/retention: advance 181 days, purge raw records, counters and rollups.
clock+=181*86400*1000;assert.deepEqual(await get('/health'),{ok:true,events:0,workerRequests:0,serviceChecks:0,retentionDays:180});assert.equal(db.prepare('SELECT COUNT(*) AS n FROM analytics_rollups_v2').get().n,0);assert.equal((await get('/summary?days=1&compare=0')).summary.pageviews,0);
// Query plans retain timestamp and service+timestamp indexes for the hot ranges.
for(const sql of ['SELECT * FROM events WHERE ts>=? AND ts<?','SELECT * FROM worker_requests WHERE service=\'vigilance\' AND ts>=? AND ts<?','SELECT * FROM service_checks WHERE ts>=? AND ts<?'])assert.match(db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(0,1).map(r=>r.detail).join(' '),/USING INDEX/);
globalThis.Date=RealDate;
console.log('SQLite analytics rollups: exact aggregation, cache, health, retention, late records, rollback and index plans OK');
