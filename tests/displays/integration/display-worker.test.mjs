import assert from 'node:assert/strict';
import worker,{DisplayStore} from '../../../worker.js';
import { resetApiUsage } from '../../../js/api-budget.js';
import { inflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { HEADER_BYTES,MANIFEST_BYTES,decodeRle } from '../../../js/server/display-sync.js';
class MemoryStorage{constructor(){this.map=new Map();}async get(k){return structuredClone(this.map.get(k));}async put(k,v){if(typeof k==='string')this.map.set(k,structuredClone(v));else for(const [a,b] of Object.entries(k))this.map.set(a,structuredClone(b));}async list({prefix}){return new Map([...this.map].filter(([k])=>k.startsWith(prefix)).map(([k,v])=>[k,structuredClone(v)]));}async delete(k){for(const x of Array.isArray(k)?k:[k])this.map.delete(x);}}
const storage=new MemoryStorage(),env={ADMIN_PASSWORD:'display-test',ADMIN_SESSION_SECRET:'test-session-secret-012345678901234567890123456789',ANALYTICS:{},ASSETS:{fetch:async()=>new Response('asset')}},store=new DisplayStore({storage},env);
env.DISPLAYS={getByName:()=>({fetch:(request,init)=>store.fetch(typeof request==='string'?new Request(request,init):request)})};
const city={id:'1234',name:'Châtillon',latitude:48.8,longitude:2.3,timezone:'Europe/Paris',countryCode:'FR',country:'France',admin1:'Île-de-France',admin2:'Hauts-de-Seine',postcodes:['92320']};
const modelIds=['GFS','ICON_EU'],config={name:'Salon',city,modelIds,engine:'MULTI_CONSENSUS',interval:30,layout:'complete',modules:['current','daily','hourly','confidence','uv','vigilance'],enabled:true};
let calls=0,broken=false;const originalFetch=globalThis.fetch;
const now=new Date(),format=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Paris',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}),times=Array.from({length:168},(_,i)=>format.format(new Date(Math.floor(now.getTime()/3600000)*3600000+i*3600000)).replace(' ','T')),dates=[...new Set(times.map(t=>t.slice(0,10)))].slice(0,7);
function rawForecast(models){const raw={latitude:city.latitude,longitude:city.longitude,timezone:city.timezone,hourly:{time:times},daily:{time:dates}};for(const [i,m] of models.entries()){const key=models.length>1?'_'+m:'';const add=(axis,fields,length)=>{for(const [k,v] of Object.entries(fields))raw[axis][k+key]=Array.from({length},(_,j)=>typeof v==='function'?v(j):v);};add('hourly',{temperature_2m:j=>7+i+Math.sin(j/8)*3,apparent_temperature:5+i,dew_point_2m:3,relative_humidity_2m:78,pressure_msl:1012,precipitation:0.6,precipitation_probability:40,cloud_cover:50,cloud_cover_low:40,cloud_cover_mid:20,cloud_cover_high:10,wind_speed_10m:14,wind_direction_10m:180,wind_gusts_10m:20,weather_code:2,sunshine_duration:1200},times.length);add('daily',{temperature_2m_min:3+i,temperature_2m_max:10+i,apparent_temperature_min:2,apparent_temperature_max:8,pressure_msl_mean:1012,pressure_msl_min:1008,pressure_msl_max:1015,precipitation_sum:2.4,precipitation_probability_max:60,wind_speed_10m_max:18,wind_gusts_10m_max:24,wind_direction_10m_dominant:180,weather_code:2,sunrise:j=>dates[j]+'T08:30',sunset:j=>dates[j]+'T17:00',sunshine_duration:10800},dates.length);}return raw;}
globalThis.fetch=async (input,init)=>{assert.notEqual(init?.cache,'default','Cloudflare Workers rejects explicit cache: default');const url=new URL(String(input));calls++;if(broken)return new Response('unavailable',{status:503});if(url.hostname.includes('geocoding'))return Response.json({results:[{...city,id:1234,country_code:'FR'}]});if(url.searchParams.get('hourly')==='uv_index')return Response.json({hourly:{time:times,uv_index:times.map(()=>1)},daily:{time:dates,uv_index_max:dates.map(()=>2)}});assert.ok(url.hostname.includes('open-meteo'));return Response.json(rawForecast(url.searchParams.get('models').split(',')));};
const base='https://meteocompare.app',admin='/_mcx/admin/displays',device='/_mcx/display';
const req=(path,method='GET',data=null,headers={})=>worker.fetch(new Request(base+path,{method,headers:{...(data==null?{}:{'content-type':'application/json'}),...headers},...(data==null?{}:{body:JSON.stringify(data)})}),env,{});
try{
  assert.equal((await req(admin)).status,401);
  const login=await req('/_mcx/admin/login','POST',{password:env.ADMIN_PASSWORD});assert.equal(login.status,200);const cookie=login.headers.get('set-cookie').split(';')[0],auth={cookie};
  const invalid=await req(admin,'POST',{...config,city:{...city,latitude:200}},auth);assert.equal(invalid.status,400);
  assert.equal((await req(admin,'POST',config,{...auth,origin:'https://evil.example'})).status,403);
  const results=await (await req(admin+'/search?q=chatillon','GET',null,auth)).json();assert.equal(results.cities[0].name,city.name);
  const create=await req(admin,'POST',config,auth);assert.equal(create.status,201);const {display,token}=await create.json(),id=display.id;assert.equal(token.length,64);assert.ok(!('tokenHash'in display));const bearer={authorization:'Bearer '+token};
  assert.equal((await req(device+'/'+id+'/frame.bin','GET',null,bearer)).status,503);
  const bundlePath=device+'/'+id+'/bundle.bin';assert.equal((await req(bundlePath,'GET',null,bearer)).status,503);assert.equal((await req(bundlePath)).status,401);
  assert.equal((await req(device+'/'+id+'/config')).status,401);
  const refresh=await req(admin+'/'+id+'/refresh','POST',{},auth);const refreshed=await refresh.json();assert.equal(refresh.status,200,JSON.stringify(refreshed));assert.equal(refreshed.ok,true);
  const firstCalls=calls;const weather=await (await req(device+'/'+id+'/weather','GET',null,bearer)).json();assert.ok(Number.isFinite(weather.current.temperature));assert.ok(weather.hourly.length>=6);assert.deepEqual(weather.hourly,weather.chart.slice(0,8));for(let i=1;i<weather.hourly.length;i++)assert.equal(weather.hourly[i].epochMs-weather.hourly[i-1].epochMs,3600000);assert.ok(weather.days.length===6);assert.equal(weather.vigilance.label,'NON CONFIGUREE');
  const binary=await req(device+'/'+id+'/frame.bin','GET',null,bearer);assert.equal(binary.status,200);assert.equal(binary.headers.get('content-length'),'48000');const bytes=Buffer.from(await binary.arrayBuffer());assert.equal(bytes.length,48000);const etag=binary.headers.get('etag');
  assert.equal((await req(device+'/'+id+'/frame.bin','GET',null,{...bearer,'if-none-match':etag})).status,304);assert.equal(calls,firstCalls,'device requests must never call providers');
  const png=Buffer.from(await (await req(admin+'/'+id+'/preview','GET',null,auth)).arrayBuffer());assert.equal(png.readUInt32BE(16),800);assert.equal(png.readUInt32BE(20),480);assert.equal(png[24],1);
  const idat=[];for(let i=8;i<png.length;){const n=png.readUInt32BE(i);if(png.toString('ascii',i+4,i+8)==='IDAT')idat.push(png.subarray(i+8,i+8+n));i+=12+n;}const scan=inflateSync(Buffer.concat(idat));for(let y=0;y<480;y++){assert.equal(scan[y*101],0);assert.deepEqual(scan.subarray(y*101+1,y*101+101),bytes.subarray(y*100,y*100+100));}
  if(process.env.MCX_PREVIEW_PATH)await writeFile(process.env.MCX_PREVIEW_PATH,png);
  assert.ok(weather.chart.length>=20);assert.ok(weather.chart.some(x=>Number.isFinite(x.wind)&&Number.isFinite(x.precip)&&Number.isFinite(x.apparent)));
  const pageIds=['home','temperature','rain-wind','agreement','vigilance'];
  const deviceConfig=await (await req(device+'/'+id+'/config','GET',null,bearer)).json();assert.deepEqual(deviceConfig.pages.map(p=>p.id),pageIds);
  const pageTags=new Set();
  for(const page of pageIds){
    const path=device+'/'+id+'/frame.bin?page='+page,answer=await req(path,'GET',null,bearer);assert.equal(answer.status,200);const frame=Buffer.from(await answer.arrayBuffer());assert.equal(frame.length,48000);const tag=answer.headers.get('etag');pageTags.add(tag);
    assert.equal((await req(path,'GET',null,{...bearer,'if-none-match':tag})).status,304);assert.equal((await req(path)).status,401);
    const pic=Buffer.from(await (await req(admin+'/'+id+'/preview?page='+page,'GET',null,auth)).arrayBuffer());const chunks=[];for(let i=8;i<pic.length;){const n=pic.readUInt32BE(i);if(pic.toString('ascii',i+4,i+8)==='IDAT')chunks.push(pic.subarray(i+8,i+8+n));i+=12+n;}const decoded=inflateSync(Buffer.concat(chunks));for(let y=0;y<480;y++)assert.deepEqual(decoded.subarray(y*101+1,y*101+101),frame.subarray(y*100,y*100+100));
  }
  const bundleResponse=await req(bundlePath,'GET',null,bearer);assert.equal(bundleResponse.status,200);assert.equal(bundleResponse.headers.get('x-mcx-bundle-version'),'1');assert.equal(bundleResponse.headers.get('content-length'),'240160');assert.equal(bundleResponse.headers.get('x-mcx-weather-at'),weather.generatedAt);assert.equal(bundleResponse.headers.get('x-mcx-weather-error'),'0');
  const bundle=Buffer.from(await bundleResponse.arrayBuffer()),manifest=bundle.subarray(0,160),bundleTag=bundleResponse.headers.get('etag');
  assert.equal(bundle.length,240160);assert.equal(bundleTag,'"'+createHash('sha256').update(manifest).digest('hex')+'"');
  for(const [i,page] of pageIds.entries()){
    const data=bundle.subarray(160+i*48000,160+(i+1)*48000),expected=manifest.subarray(i*32,(i+1)*32);
    assert.deepEqual(createHash('sha256').update(data).digest(),expected);
    const pageResponse=await req(device+'/'+id+'/frame.bin?page='+page,'GET',null,bearer);assert.deepEqual(data,Buffer.from(await pageResponse.arrayBuffer()));
  }
  const notModified=await req(bundlePath,'GET',null,{...bearer,'if-none-match':bundleTag});assert.equal(notModified.status,304);assert.equal(notModified.headers.get('x-mcx-weather-at'),weather.generatedAt);assert.equal((await notModified.arrayBuffer()).byteLength,0);assert.equal(calls,firstCalls,'bundle must not query weather providers');
  const syncPath=device+'/'+id+'/sync.bin';
  assert.equal((await req(syncPath)).status,401);
  assert.deepEqual(deviceConfig.selectedPages,[...pageIds,'sun-moon']);
  assert.equal(weather.schema,2);assert.ok(weather.moon);assert.ok(weather.events.length);assert.equal(weather.days[0].daylight,510);assert.ok(weather.days[0].models.length>0);assert.ok(weather.chart.some(x=>Number.isFinite(x.modelMin)&&Number.isFinite(x.modelMax)&&Number.isFinite(x.pressure)));
  const full=await req(syncPath,'GET',null,bearer);assert.equal(full.status,200);assert.equal(full.headers.get('x-mcx-bundle-version'),'2');
  const packet=Buffer.from(await full.arrayBuffer()),mtag=full.headers.get('etag'),m=packet.subarray(4,4+MANIFEST_BYTES);
  assert.equal(packet.toString('ascii',0,4),'MCX2');assert.equal(m[0],6);assert.equal(mtag,'"'+createHash('sha256').update(m).digest('hex')+'"');
  let off=HEADER_BYTES;const inventory=[];
  for(let i=0;i<6;i++){
    const slotId=m[1+i*33],digest=m.subarray(2+i*33,34+i*33),desc=4+MANIFEST_BYTES+5*i,n=packet.readUInt32BE(desc+1),codec=packet[desc];
    assert.equal(slotId,i);assert.ok(codec===1||codec===2);const payload=packet.subarray(off,off+n);off+=n;
    const frame=codec===2?decodeRle(payload):payload;assert.equal(frame.length,48000);assert.deepEqual(createHash('sha256').update(frame).digest(),digest);
    inventory.push(slotId+':'+digest.toString('hex'));
  }
  assert.equal(off,packet.length);assert.ok(packet.length<6*48000);
  const completeHave=inventory.join(',');
  const cached=await req(syncPath,'GET',null,{...bearer,'x-mcx-have':completeHave,'if-none-match':mtag});assert.equal(cached.status,304);
  const one=await req(syncPath,'GET',null,{...bearer,'x-mcx-have':inventory.slice(0,5).join(','),'if-none-match':mtag});assert.equal(one.status,200);
  const oneBytes=Buffer.from(await one.arrayBuffer());for(let i=0;i<5;i++)assert.equal(oneBytes[4+MANIFEST_BYTES+i*5],0);assert.ok(oneBytes[4+MANIFEST_BYTES+25]>0);
  assert.equal((await req(syncPath,'GET',null,{...bearer,'x-mcx-have':'broken'})).status,400);
  assert.equal((await req(admin+'/'+id,'PUT',{...config,pages:[]},auth)).status,400);
  const ordered=['sun-moon','home'];
  assert.equal((await req(admin+'/'+id,'PUT',{...config,pages:ordered},auth)).status,200);
  const reorder=await req(syncPath,'GET',null,{...bearer,'x-mcx-have':completeHave,'if-none-match':mtag});assert.equal(reorder.status,200);
  const re=Buffer.from(await reorder.arrayBuffer());assert.equal(re.length,HEADER_BYTES);assert.deepEqual([re[4],re[5],re[38]],[2,5,0]);
  assert.equal((await req(admin+'/'+id,'PUT',config,auth)).status,200);
  assert.equal(calls,firstCalls,'differential synchronization and page order do not collect weather');
  // Simulate one missing or mismatched page: no partial snapshot may be served.
  const savedPage=await storage.get('page:'+id+':temperature');await storage.delete('page:'+id+':temperature');assert.equal((await req(bundlePath,'GET',null,bearer)).status,503);assert.equal((await req(syncPath,'GET',null,bearer)).status,503);await storage.put('page:'+id+':temperature',{...savedPage,etag:'"'+ '0'.repeat(64)+'"'});assert.equal((await req(bundlePath,'GET',null,bearer)).status,503);await storage.put('page:'+id+':temperature',savedPage);
  assert.equal(pageTags.size,5);assert.equal((await req(device+'/'+id+'/frame.bin?page=bad','GET',null,bearer)).status,400);assert.equal(calls,firstCalls,'navigation cannot query weather providers');
  const second=await (await req(admin,'POST',{...config,name:'Cuisine'},auth)).json();assert.equal((await req(admin+'/'+second.display.id+'/refresh','POST',{},auth)).status,200);assert.equal(calls,firstCalls,'shared cache must reuse a fresh identical forecast');const secondWeather=(await storage.get('frame:'+second.display.id)).weather;assert.deepEqual(secondWeather.hourly,secondWeather.chart.slice(0,8),'legacy cache must be converted without a weather request');
  const hb=await req(device+'/'+id+'/heartbeat','POST',{batteryMv:3910,rssi:-61,firmware:'1.0.0',result:'displayed'},bearer);assert.equal(hb.status,200);
  const listed=await (await req(admin,'GET',null,auth)).json();assert.equal(listed.displays.find(x=>x.id===id).telemetry.batteryMv,3910);assert.ok(!JSON.stringify(listed).includes(token));assert.ok(!JSON.stringify(listed).includes('tokenHash'));
  // Simulate overdue weather and upstream outage; the previous valid frame must remain.
  const state=await storage.get('state:'+id);await storage.put('state:'+id,{...state,lastAttempt:Date.now()-3600000});for(const [k,w] of await storage.list({prefix:'weather:'}))await storage.put(k,{...w,generatedAt:new Date(Date.now()-7200000).toISOString()});broken=true;
  const fail=await req(admin+'/'+id+'/refresh','POST',{},auth);assert.equal(fail.status,502);assert.equal((await req(device+'/'+id+'/frame.bin','GET',null,bearer)).headers.get('etag'),etag);const staleBundle=await req(bundlePath,'GET',null,{...bearer,'if-none-match':bundleTag});assert.equal(staleBundle.status,304);assert.equal(staleBundle.headers.get('etag'),bundleTag);assert.equal(staleBundle.headers.get('x-mcx-weather-error'),'1');broken=false;
  const rotated=await (await req(admin+'/'+id+'/rotate','POST',{},auth)).json();assert.equal((await req(device+'/'+id+'/config','GET',null,bearer)).status,401);const newBearer={authorization:'Bearer '+rotated.token};assert.equal((await req(device+'/'+id+'/config','GET',null,newBearer)).status,200);
  assert.equal((await req(admin+'/'+id,'PUT',{...config,enabled:false,interval:60},auth)).status,200);const disabled=await req(device+'/'+id+'/frame.bin','GET',null,newBearer);assert.equal(disabled.status,409);assert.equal(disabled.headers.get('x-mcx-refresh-minutes'),'60');assert.equal((await req(bundlePath,'GET',null,newBearer)).status,409);assert.equal((await req(syncPath,'GET',null,newBearer)).status,409);
  assert.equal((await req(admin+'/'+id,'PUT',{...config,city:{...city,id:'999',name:'Paris',latitude:48.85}},auth)).status,200);assert.equal((await req(device+'/'+id+'/frame.bin','GET',null,newBearer)).status,503,'no old locality frame after reconfiguration');assert.equal((await req(bundlePath,'GET',null,newBearer)).status,503);for(const page of pageIds)assert.equal((await req(device+'/'+id+'/frame.bin?page='+page,'GET',null,newBearer)).status,503);
  const cron=await store.fetch(new Request('https://displays.internal/tick',{method:'POST'}));assert.equal(cron.status,200);assert.equal((await req(device+'/'+id+'/frame.bin','GET',null,newBearer)).status,200);const updatedBundle=await req(bundlePath,'GET',null,{...newBearer,'if-none-match':bundleTag});assert.equal(updatedBundle.status,200);assert.notEqual(updatedBundle.headers.get('etag'),bundleTag);
  assert.equal((await req(admin+'/'+id,'DELETE',null,auth)).status,200);assert.equal((await req(device+'/'+id+'/config','GET',null,newBearer)).status,401);
  assert.equal((await req(admin+'/'+second.display.id,'DELETE',null,auth)).status,200);assert.equal((await storage.list({prefix:'weather:'})).size,0);assert.equal((await storage.list({prefix:'page:'})).size,0);
  console.log('Display Worker authentication, CRUD, collection, shared cache, ETag, exact PNG, offline bundle, telemetry, stale recovery, rotation, CRON: OK');
}finally{globalThis.fetch=originalFetch;resetApiUsage();}
