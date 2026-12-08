import { buildRollup, combineRollups } from './analytics-rollups.js';
const RETENTION_DAYS=180;
const SUMMARY_TTL_MS=5*60*1000;
const DAY_SECONDS=86400;
const TABLES=['events','worker_requests','service_checks'];
const MAX_ROLLUP_BYTES=512*1024;
const utcDay=ts=>new Date(ts*1000).toISOString().slice(0,10);
const dayStart=ts=>Math.floor(ts/DAY_SECONDS)*DAY_SECONDS;
function rows(cursor){return Array.from(cursor||[]);}
function clampDays(days){return Math.max(1,Math.min(180,Math.round(Number(days)||30)));}
function num(value){return Number(value||0);}
function nullableNum(value){return value==null?null:Number(value);}
function dateKey(date){return date.toISOString().slice(0,10);}
function fillDailyWindow(input,days,endOffsetDays=0){
  const map=new Map((input||[]).map(row=>[row.day,row])),out=[];
  for(let offset=endOffsetDays+days-1;offset>=endOffsetDays;offset--){
    const d=new Date();d.setUTCHours(0,0,0,0);d.setUTCDate(d.getUTCDate()-offset);const day=dateKey(d),row=map.get(day)||{};
    out.push({day,pageviews:num(row.pageviews),visitors:num(row.visitors),events:num(row.events)});
  }
  return out;
}
function fillHourly(input,hours=24,endOffsetHours=0,now=Date.now()/1000){
  const map=new Map((input||[]).map(row=>[Number(row.hour),row])),out=[],nowHour=Math.floor(now/3600)*3600;
  for(let offset=endOffsetHours+hours-1;offset>=endOffsetHours;offset--){const hour=nowHour-offset*3600,row=map.get(hour)||{};out.push({hour,timestamp:new Date(hour*1000).toISOString(),pageviews:num(row.pageviews),visitors:num(row.visitors),events:num(row.events)});}return out;
}
function fillHourlyRange(input,start,end){
  const map=new Map((input||[]).map(row=>[Number(row.hour),row])),out=[],first=Math.floor(Number(start)/3600)*3600,last=Math.floor((Math.max(Number(start)+1,Number(end))-1)/3600)*3600;
  for(let hour=first;hour<=last;hour+=3600){const row=map.get(hour)||{};out.push({hour,timestamp:new Date(hour*1000).toISOString(),pageviews:num(row.pageviews),visitors:num(row.visitors),events:num(row.events)});}return out;
}
function fillWorkerDaily(input,days,endOffsetDays=0){
  const base=fillDailyWindow((input||[]).map(row=>({day:row.day,pageviews:row.requests,visitors:row.successful,events:row.failed})),days,endOffsetDays),source=new Map((input||[]).map(row=>[row.day,row]));
  return base.map(row=>{const raw=source.get(row.day)||{};return {day:row.day,requests:row.pageviews,successful:row.visitors,failed:row.events,edgeHits:num(raw.edgeHits),sharedHits:num(raw.sharedHits),cacheHits:num(raw.cacheHits),upstreamCalls:num(raw.upstreamCalls),eligibleRequests:num(raw.eligibleRequests),avgUpstreamMs:nullableNum(raw.avgUpstreamMs)};});
}
function fillServiceDaily(input,days,endOffsetDays=0){
  const map=new Map((input||[]).map(row=>[row.day,row])),out=[];
  for(let offset=endOffsetDays+days-1;offset>=endOffsetDays;offset--){const d=new Date();d.setUTCHours(0,0,0,0);d.setUTCDate(d.getUTCDate()-offset);const day=dateKey(d),row=map.get(day)||{},checks=num(row.checks),successful=num(row.successful);out.push({day,checks,successful,availability:checks?successful/checks*100:null,avgLatencyMs:nullableNum(row.avgLatencyMs)});}return out;
}
function serviceProbeState(row={}){const explicit=String(row.state||'').toLowerCase();if(['ok','down','unknown'].includes(explicit))return explicit;if(Boolean(row.ok))return 'ok';return row.status==null?'unknown':'down';}
function listLatestServiceChecks(sql){
  const newestTs=num(rows(sql.exec('SELECT MAX(ts) AS ts FROM service_checks'))[0]?.ts),latest=newestTs?rows(sql.exec(`SELECT service,ts,ok,status,latency_ms AS latencyMs,detail,state FROM service_checks WHERE ts=? ORDER BY service`,newestTs)):[];
  return {generatedAt:newestTs?new Date(newestTs*1000).toISOString():null,services:latest.map(row=>({name:String(row.service||''),ok:Boolean(row.ok),state:serviceProbeState(row),status:row.status==null?null:Number(row.status),latencyMs:row.latencyMs==null?null:Number(row.latencyMs),detail:row.detail==null?null:String(row.detail)}))};
}
export class AnalyticsStore{
  constructor(ctx){
    this.ctx=ctx;this.storage=ctx.storage;this.rawSql=ctx.storage.sql;
    this.metrics=null;this.lastRetentionDay=null;this.lastSealedDay=null;this.snapshot=null;this.summaryCache=new Map();this.partialCache=new Map();this.dayCache=new Map();
    // Drain every cursor before reading Cloudflare's final billing counters.
    this.sql={exec:(statement,...args)=>this.query(statement,...args)};
    this.sql.exec(`CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, day TEXT NOT NULL, name TEXT NOT NULL, path TEXT NOT NULL, visitor TEXT, referrer TEXT, utm_source TEXT, utm_medium TEXT, utm_campaign TEXT, country TEXT, device TEXT, browser TEXT, language TEXT, display_mode TEXT, app_version TEXT, props TEXT, os TEXT, navigation TEXT, theme TEXT, density TEXT);`);
    const existing=new Set(rows(this.sql.exec('PRAGMA table_info(events)')).map(row=>String(row.name||'')));
    for(const [name,type] of [['os','TEXT'],['navigation','TEXT'],['theme','TEXT'],['density','TEXT']])if(!existing.has(name))this.sql.exec(`ALTER TABLE events ADD COLUMN ${name} ${type}`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts); DROP INDEX IF EXISTS idx_events_name_ts; DROP INDEX IF EXISTS idx_events_path_ts; DROP INDEX IF EXISTS idx_events_day;`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS worker_requests(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, day TEXT NOT NULL, service TEXT NOT NULL, client TEXT NOT NULL, cache_status TEXT, ok INTEGER NOT NULL, status INTEGER, upstream_ms INTEGER, cache_age_seconds INTEGER);`);
    const workerColumns=new Set(rows(this.sql.exec('PRAGMA table_info(worker_requests)')).map(row=>String(row.name||'')));
    for(const [name,type] of [['upstream_ms','INTEGER'],['cache_age_seconds','INTEGER']])if(!workerColumns.has(name))this.sql.exec(`ALTER TABLE worker_requests ADD COLUMN ${name} ${type}`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS idx_worker_requests_ts ON worker_requests(ts); CREATE INDEX IF NOT EXISTS idx_worker_requests_service_ts ON worker_requests(service,ts);`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS service_checks(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, day TEXT NOT NULL, service TEXT NOT NULL, ok INTEGER NOT NULL, status INTEGER, latency_ms INTEGER, detail TEXT, state TEXT);`);
    const serviceColumns=new Set(rows(this.sql.exec('PRAGMA table_info(service_checks)')).map(row=>String(row.name||'')));if(!serviceColumns.has('state'))this.sql.exec(`ALTER TABLE service_checks ADD COLUMN state TEXT`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS idx_service_checks_ts ON service_checks(ts); CREATE INDEX IF NOT EXISTS idx_service_checks_service_ts ON service_checks(service,ts); DROP INDEX IF EXISTS idx_service_checks_day;`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS maintenance(key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS analytics_counts_v2(name TEXT PRIMARY KEY,n INTEGER NOT NULL,highwater INTEGER NOT NULL);`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS analytics_rollups_v2(day TEXT PRIMARY KEY,payload TEXT NOT NULL);`);
    this.measure('initialize',()=>this.initializeCounts());
  }
  query(statement,...args){return [...this.scan(statement,...args)];}
  *scan(statement,...args){
    const cursor=this.rawSql.exec(statement,...args);
    try{yield* cursor;}finally{
      const rowsRead=Number(cursor.rowsRead)||0,rowsWritten=Number(cursor.rowsWritten)||0;
      if(this.metrics){this.metrics.rowsRead+=rowsRead;this.metrics.rowsWritten+=rowsWritten;this.metrics.queries++;const key=statement.trim().slice(0,200);const entry=this.metrics.statements[key]||={rowsRead:0,rowsWritten:0,queries:0};entry.rowsRead+=rowsRead;entry.rowsWritten+=rowsWritten;entry.queries++;}
      else if(rowsRead>=1000)console.info(JSON.stringify({component:'AnalyticsStore',operation:'sql-heavy',rowsRead,rowsWritten,statement:statement.trim().slice(0,200)}));
    }
  }
  measure(operation,fn){
    const parent=this.metrics,metrics={component:'AnalyticsStore',operation,rowsRead:0,rowsWritten:0,queries:0,statements:{}};this.metrics=metrics;
    try{return fn();}finally{this.metrics=parent;console.info(JSON.stringify(metrics));}
  }
  initializeCounts(){
    // A previous application version can still write the raw tables. Detect it
    // via indexed row-id watermarks and the retention marker on a cold start.
    this.storage.transactionSync(()=>{
      const counters=new Map(this.query('SELECT name,n,highwater FROM analytics_counts_v2').map(r=>[r.name,r]));
      const seq=new Map(TABLES.map(table=>[table,num(this.query(`SELECT MAX(id) AS id FROM ${table}`)[0]?.id)]));
      const markers=new Map(this.query("SELECT key,value FROM maintenance WHERE key IN ('retention_cleanup','analytics_counts_v2_cleanup')").map(r=>[r.key,r.value]));
      const stale=TABLES.some(table=>!counters.has(table)||counters.get(table).highwater!==(seq.get(table)||0))||markers.get('retention_cleanup')!==markers.get('analytics_counts_v2_cleanup');
      if(!stale)return;
      for(const table of TABLES){const n=num(this.query(`SELECT COUNT(*) AS n FROM ${table}`)[0]?.n);this.query('INSERT INTO analytics_counts_v2(name,n,highwater) VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET n=excluded.n,highwater=excluded.highwater',table,n,seq.get(table)||0);}
      this.query('DELETE FROM analytics_rollups_v2');
      if(markers.has('retention_cleanup'))this.query("INSERT INTO maintenance(key,value) VALUES('analytics_counts_v2_cleanup',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",markers.get('retention_cleanup'));
    });
  }
  insert(table,statement,args,ts){
    this.storage.transactionSync(()=>{
      this.query(statement,...args);
      this.query(`UPDATE analytics_counts_v2 SET n=n+1,highwater=(SELECT MAX(id) FROM ${table}) WHERE name=?`,table);
      // Delayed requests can belong to yesterday. Never leave a sealed day stale.
      if(ts<dayStart(Date.now()/1000)){
        this.query('DELETE FROM analytics_rollups_v2 WHERE day=?',utcDay(ts));
        if(this.lastSealedDay===utcDay(ts))this.lastSealedDay=null;
        this.resetSnapshot();
      }
    });
  }
  resetSnapshot(){this.snapshot=null;this.summaryCache.clear();this.partialCache.clear();this.dayCache.clear();}
  maintainRetention(){
    const today=dateKey(new Date());if(this.lastRetentionDay===today)return;
    const last=this.query("SELECT value FROM maintenance WHERE key='retention_cleanup'")[0]?.value;
    if(last===today){this.lastRetentionDay=today;return;}
    this.measure('retention',()=>this.storage.transactionSync(()=>{
      const cutoff=Math.floor(Date.now()/1000)-RETENTION_DAYS*DAY_SECONDS;
      for(const [table,statement] of [['events','DELETE FROM events WHERE ts < ?'],['worker_requests','DELETE FROM worker_requests WHERE ts < ?'],['service_checks','DELETE FROM service_checks WHERE ts < ?']]){
        const n=num(this.query(`SELECT COUNT(*) AS n FROM ${table} WHERE ts < ?`,cutoff)[0]?.n);
        this.query(statement,cutoff);
        if(n)this.query(`UPDATE analytics_counts_v2 SET n=n-?,highwater=(SELECT COALESCE(MAX(id),0) FROM ${table}) WHERE name=?`,n,table);
      }
      // The boundary UTC day is only partly retained and must be recomputed.
      this.query('DELETE FROM analytics_rollups_v2 WHERE day<=?',utcDay(cutoff));
      for(const key of ['retention_cleanup','analytics_counts_v2_cleanup'])this.query('INSERT INTO maintenance(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',key,today);
    }));
    this.lastRetentionDay=today;this.resetSnapshot();
  }
  async fetch(request){
    this.maintainRetention();const url=new URL(request.url);
    if(request.method==='POST'&&url.pathname==='/event'){
      const e=await request.json();this.maintainRetention();this.insert('events',`INSERT INTO events(ts,day,name,path,visitor,referrer,utm_source,utm_medium,utm_campaign,country,device,browser,language,display_mode,app_version,props,os,navigation,theme,density) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,[e.ts,e.day,e.name,e.path,e.visitor||null,e.referrer||null,e.utm_source||null,e.utm_medium||null,e.utm_campaign||null,e.country||null,e.device||null,e.browser||null,e.language||null,e.display_mode||null,e.app_version||null,e.props||null,e.os||null,e.navigation||null,e.theme||null,e.density||null],e.ts);return Response.json({ok:true});
    }
    if(request.method==='POST'&&url.pathname==='/worker-request'){
      const e=await request.json(),client=['web','android','unknown'].includes(String(e.client))?String(e.client):'unknown',cacheStatus=['edge','shared','upstream','hit','miss','none','error'].includes(String(e.cache_status))?String(e.cache_status):'none';
      this.maintainRetention();this.insert('worker_requests',`INSERT INTO worker_requests(ts,day,service,client,cache_status,ok,status,upstream_ms,cache_age_seconds) VALUES(?,?,?,?,?,?,?,?,?)`,[e.ts,e.day,String(e.service||'unknown').slice(0,40),client,cacheStatus,e.ok?1:0,e.status!=null&&Number.isFinite(Number(e.status))?Number(e.status):null,e.upstream_ms!=null&&Number.isFinite(Number(e.upstream_ms))?Math.max(0,Math.round(Number(e.upstream_ms))):null,e.cache_age_seconds!=null&&Number.isFinite(Number(e.cache_age_seconds))?Math.max(0,Math.round(Number(e.cache_age_seconds))):null],e.ts);return Response.json({ok:true});
    }
    if(request.method==='POST'&&url.pathname==='/service-checks'){
      const body=await request.json(),checks=Array.isArray(body?.checks)?body.checks:[],minimumIntervalSeconds=Math.max(0,Math.min(3600,Number(body?.minimumIntervalSeconds)||0)),now=Math.floor(Date.now()/1000),day=new Date(now*1000).toISOString().slice(0,10);let inserted=0;
      this.maintainRetention();
      for(const item of checks.slice(0,30)){
        const service=String(item?.name||item?.service||'').trim().slice(0,80);if(!service)continue;
        if(minimumIntervalSeconds){const last=num(rows(this.sql.exec('SELECT MAX(ts) AS ts FROM service_checks WHERE service=?',service))[0]?.ts);if(last&&now-last<minimumIntervalSeconds)continue;}
        const latency=Number(item?.latencyMs),status=Number(item?.status),detail=item?.detail==null?null:String(item.detail).replace(/[\r\n]+/g,' ').slice(0,160),rawState=String(item?.state||'').toLowerCase(),state=['ok','down','unknown'].includes(rawState)?rawState:(item?.ok?'ok':item?.status==null?'unknown':'down');
        this.insert('service_checks',`INSERT INTO service_checks(ts,day,service,ok,status,latency_ms,detail,state) VALUES(?,?,?,?,?,?,?,?)`,[now,day,service,state==='ok'?1:0,item?.status!=null&&Number.isFinite(status)?status:null,item?.latencyMs!=null&&Number.isFinite(latency)?Math.max(0,Math.round(latency)):null,detail,state],now);inserted++;
      }
      if(body?.sealPreviousDay){const today=dayStart(now),yesterday=utcDay(today-DAY_SECONDS);if(this.lastSealedDay!==yesterday){this.measure('seal-previous-day',()=>this.rollup(today-DAY_SECONDS,today,today));this.lastSealedDay=yesterday;}}
      return Response.json({ok:true,inserted});
    }
    if(request.method==='GET'&&url.pathname==='/latest-service-checks'){const latest=this.measure('latest-service-checks',()=>listLatestServiceChecks(this.sql));return Response.json({generatedAt:latest.generatedAt,services:latest.services});}
    if(request.method==='GET'&&url.pathname==='/health')return Response.json(this.measure('health',()=>{
      const counts=Object.fromEntries(this.query('SELECT name,n FROM analytics_counts_v2').map(row=>[row.name,row.n]));
      return {ok:true,events:counts.events,workerRequests:counts.worker_requests,serviceChecks:counts.service_checks,retentionDays:RETENTION_DAYS};
    }));
    if(request.method==='GET'&&url.pathname==='/summary')return Response.json(this.summary(Number(url.searchParams.get('days'))||30,url.searchParams.get('compare')!=='0'));
    return new Response('Not Found',{status:404});
  }
  rawRollup(day,start,end){
    // Index range scans: one scan per source per UTC day, rather than one scan per metric.
    return buildRollup(day,
      this.scan('SELECT ts,name,path,visitor,referrer,utm_source,utm_medium,utm_campaign,country,device,browser,language,display_mode,app_version,os,navigation,theme,density FROM events WHERE ts>=? AND ts<?',start,end),
      this.scan("SELECT id,ts,client,cache_status,ok,upstream_ms,cache_age_seconds FROM worker_requests WHERE service='vigilance' AND ts>=? AND ts<?",start,end),
      this.scan('SELECT ts,service,ok,status,latency_ms,state FROM service_checks WHERE ts>=? AND ts<?',start,end));
  }
  rollup(start,end,today){
    const day=utcDay(start),whole=start===dayStart(start)&&end===start+DAY_SECONDS&&start<today;
    const key=`${start}:${end}`;
    if(this.partialCache.has(key))return this.partialCache.get(key);
    if(whole){if(this.dayCache.has(day))return this.dayCache.get(day);const row=this.query('SELECT payload FROM analytics_rollups_v2 WHERE day=?',day)[0];if(row){const value=JSON.parse(row.payload);this.rememberDay(day,value,row.payload.length);return value;}}
    const value=this.rawRollup(day,start,end);
    if(whole){const payload=JSON.stringify(value);if(new TextEncoder().encode(payload).length<=MAX_ROLLUP_BYTES){this.query('INSERT INTO analytics_rollups_v2(day,payload) VALUES(?,?) ON CONFLICT(day) DO UPDATE SET payload=excluded.payload',day,payload);this.rememberDay(day,value,payload.length);}}
    else if(this.partialCache.size<12&&new TextEncoder().encode(JSON.stringify(value)).length<=MAX_ROLLUP_BYTES)this.partialCache.set(key,value);
    return value;
  }
  rememberDay(day,value,length){if(length>64*1024)return;if(this.dayCache.size>=32)this.dayCache.delete(this.dayCache.keys().next().value);this.dayCache.set(day,value);}
  *range(start,end,today){
    for(let from=Math.max(start,today-RETENTION_DAYS*DAY_SECONDS);from<end;){const to=Math.min(end,dayStart(from)+DAY_SECONDS);yield this.rollup(from,to,today);from=to;}
  }
  summary(days,compare=true){
    days=clampDays(days);
    const clock=Date.now(),today=dayStart(clock/1000);
    if(!this.snapshot||this.snapshot.today!==today||clock-this.snapshot.clock>=SUMMARY_TTL_MS){this.resetSnapshot();this.snapshot={clock,today};}
    const key=`${days}:${compare}`;
    return this.measure(this.summaryCache.has(key)?'summary-cache-hit':'summary-cache-miss',()=>{
      if(this.summaryCache.has(key))return this.summaryCache.get(key);
      const result=this.computeSummary(days,compare,today,Math.floor(this.snapshot.clock/1000)+1);
      if(this.summaryCache.size>=12)this.summaryCache.delete(this.summaryCache.keys().next().value);
      this.summaryCache.set(key,result);return result;
    });
  }
  computeSummary(days,compare,today,until){
    const todayOnly=days===1,since=today-(days-1)*DAY_SECONDS,previousSince=today-(days*2-1)*DAY_SECONDS,previousUntil=todayOnly?Math.min(since,previousSince+(until-since)):since;
    const current=combineRollups(this.range(since,until,today)),previous=compare?combineRollups(this.range(previousSince,previousUntil,today),{details:false}):null;
    const now=until-1;
    const hourly=current.hourly;
    let hourly24,previousHourly24=[];
    if(todayOnly){hourly24=fillHourlyRange(hourly,since,until);if(compare)previousHourly24=fillHourlyRange(previous.hourly,previousSince,previousUntil);}
    else{
      hourly24=fillHourly(hourly,24,0,now);
      if(compare){
        // Previous 24 hours end at the same instant yesterday, not midnight.
        // Only the final incomplete hour needs raw events; sealed hours reuse rollups.
        const end=now-24*3600,lastHour=Math.floor(end/3600)*3600;
        const hist=Array.from(this.range(dayStart(end-24*3600),dayStart(end)+DAY_SECONDS,today)).flatMap(r=>r.hourly).filter(r=>r.hour<lastHour);
        if(end>lastHour)hist.push(...buildRollup(utcDay(lastHour),this.scan('SELECT ts,name,visitor,path FROM events WHERE ts>=? AND ts<?',lastHour,end),[],[]).hourly);
        previousHourly24=fillHourly(hist,24,24,now);
      }
    }
    const workerVigilance={...current.worker,trend:fillWorkerDaily(current.workerTrend,days),previousTrend:compare?fillWorkerDaily(previous.workerTrend,days,days):[],previous:compare?{...previous.worker,latestCacheAgeSeconds:null}:null,clients:current.clients,cache:current.cache};
    const serviceHistory={summary:current.serviceSummary,previousSummary:previous?.serviceSummary||[],daily:fillServiceDaily(current.serviceDaily,days),previousDaily:compare?fillServiceDaily(previous.serviceDaily,days,days):[],byService:current.byService};
    return {days,compare,generatedAt:new Date((until-1)*1000).toISOString(),period:{from:new Date(since*1000).toISOString(),to:new Date(until*1000).toISOString()},previousPeriod:compare?{from:new Date(previousSince*1000).toISOString(),to:new Date(previousUntil*1000).toISOString()}:null,summary:current.summary,previousSummary:previous?.summary||null,trend:fillDailyWindow(current.trend,days),previousTrend:compare?fillDailyWindow(previous.trend,days,days):[],hourly24,previousHourly24,...current.dimensions,events:current.events,...current.campaigns,workerVigilance,serviceHistory};
  }
}
