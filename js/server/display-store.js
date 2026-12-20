import { DISPLAY_META,DISPLAY_PAGES,LEGACY_DISPLAY_PAGES,displayPages,validateDisplay,weatherKey,publicDisplay } from './display-contracts.js';
import { searchCities,citySearchLocationLabel } from '../api.js';
import { collectDisplayWeather,collectDisplayVigilance,displayHourlyPoints } from './display-weather.js';
import { renderDisplayPage,frameToPng,FRAME_BYTES } from './display-renderer.js';
import { makeManifest,parseHave,shaTag,makeSyncBody } from './display-sync.js';
const HOUR=3600000,MINUTE=60000,MAX_DISPLAYS=10;
const headers={'cache-control':'private, no-store, no-transform','x-content-type-options':'nosniff','referrer-policy':'no-referrer'};
const json=(data,status=200,extra={})=>new Response(JSON.stringify(data),{status,headers:{...headers,'content-type':'application/json; charset=utf-8',...extra}});
const fail=(error,status=400)=>json({error},status);
const hex=bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
const hash=async s=>hex(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s)));
const token=()=>hex(crypto.getRandomValues(new Uint8Array(32)));
const same=(a,b)=>{if(typeof a!=='string'||typeof b!=='string'||a.length!==b.length)return false;let n=0;for(let i=0;i<a.length;i++)n|=a.charCodeAt(i)^b.charCodeAt(i);return n===0;};
async function body(request){const reader=request.body?.getReader();if(!reader)throw Error('INVALID_BODY');const chunks=[];let total=0;try{for(;;){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>16384){await reader.cancel();throw Error('BODY_TOO_LARGE');}chunks.push(value);}return JSON.parse(await new Blob(chunks).text());}finally{reader.releaseLock();}}
const configKey=id=>`display:${id}`,frameKey=id=>`frame:${id}`,stateKey=id=>`state:${id}`,telemetryKey=id=>`telemetry:${id}`;
const pageKey=(id,page)=>page==='home'?frameKey(id):`page:${id}:${page}`;
const pageKeys=id=>DISPLAY_PAGES.map(p=>pageKey(id,p.id));
export class DisplayStore{
  constructor(ctx,env){this.storage=ctx.storage;this.env=env;this.queue=Promise.resolve();}
  // Serialize mutations and collections; device reads only touch cached data.
  serial(fn){const run=this.queue.then(fn,fn);this.queue=run.catch(()=>{});return run;}
  async all(){return [...(await this.storage.list({prefix:'display:'})).values()];}
  async describe(d){const state=await this.storage.get(stateKey(d.id)),telemetry=await this.storage.get(telemetryKey(d.id));return {...publicDisplay(d),state:state||{},telemetry:telemetry||{}};}
  async cleanup(){const active=new Set(await Promise.all((await this.all()).map(async d=>`weather:${await hash(weatherKey(d))}`)));for(const k of (await this.storage.list({prefix:'weather:'})).keys())if(!active.has(k))await this.storage.delete(k);}
  async reserve(){const day=new Date().toISOString().slice(0,10),b=await this.storage.get('budget')||{};const count=b.day===day?b.count:0;if(count>=300)throw Error('DISPLAY_DAILY_COLLECTION_LIMIT');await this.storage.put('budget',{day,count:count+1});}
  async refresh(d,{force=false}={}){
    const now=Date.now(),state=await this.storage.get(stateKey(d.id))||{};
    if(!d.enabled)return {skipped:'DISABLED'};
    if(!force&&state.lastAttempt&&now-state.lastAttempt<d.interval*MINUTE-5000)return {skipped:'NOT_DUE'};
    if(force&&state.lastAttempt&&now-state.lastAttempt<MINUTE)return {skipped:'RETRY_AFTER_1_MINUTE'};
    await this.storage.put(stateKey(d.id),{...state,lastAttempt:now});
    try{
      const key=`weather:${await hash(weatherKey(d))}`;let w=await this.storage.get(key);
      if(!w||w.schema!==2||!Array.isArray(w.chart)||now-Date.parse(w.generatedAt)>=HOUR||(force&&now-Date.parse(w.generatedAt)>=5*MINUTE)){
        await this.reserve();w=await collectDisplayWeather(d,w);await this.storage.put(key,w);
      }
      // Keep consecutive hourly slots even when reusing an existing v2 weather collection.
      w={...w,hourly:displayHourlyPoints(w.chart)};
      const vigilance=await collectDisplayVigilance(d,this.env),telemetry=await this.storage.get(telemetryKey(d.id));
      const {uvCache,...weather}=w,entries={},etags={};
      for(const {id:page} of DISPLAY_PAGES){
        const frame=renderDisplayPage(d,w,vigilance,telemetry,page),etag=`"${hex(await crypto.subtle.digest('SHA-256',frame))}"`;
        const k=pageKey(d.id,page),old=await this.storage.get(k),png=old?.etag===etag?old.png:(await frameToPng(frame)).buffer;
        entries[k]={frame:frame.buffer,png,etag,...(page==='home'?{weather:{...weather,vigilance}}:{})};etags[page]=etag;
      }
      entries[stateKey(d.id)]={lastAttempt:now,lastSuccess:Date.now(),weatherAt:w.generatedAt,etag:etags.home,pageEtags:etags,error:null};
      await this.storage.put(entries);
      return {ok:true};
    }catch(error){const code=String(error?.code||error?.message||'REFRESH_FAILED').slice(0,150);await this.storage.put(stateKey(d.id),{...state,lastAttempt:now,error:code});return {ok:false,error:code};}
  }
  async tick(){const results=[];for(const d of await this.all())results.push({id:d.id,...await this.refresh(d)});return json({results});}
  async fetch(request){
    const url=new URL(request.url),path=url.pathname,method=request.method;
    try{
      if(path==='/tick'&&method==='POST')return await this.serial(()=>this.tick());
      if(path==='/admin/meta'&&method==='GET')return json(DISPLAY_META);
      if(path==='/admin/search'&&method==='GET'){const q=(url.searchParams.get('q')||'').trim();if(q.length<2||q.length>100)return fail('INVALID_QUERY');const cities=await searchCities(q);return json({cities:cities.map(c=>({...c,label:citySearchLocationLabel(c,cities)}))});}
      if(path==='/admin'&&method==='GET')return json({displays:await Promise.all((await this.all()).map(d=>this.describe(d)))});
      if(path==='/admin'&&method==='POST')return await this.serial(async()=>{if((await this.all()).length>=MAX_DISPLAYS)return fail('DISPLAY_LIMIT',409);const config=validateDisplay(await body(request)),id=crypto.randomUUID(),secret=token(),d={...config,id,tokenHash:await hash(secret),createdAt:new Date().toISOString()};await this.storage.put(configKey(id),d);return json({display:publicDisplay(d),token:secret},201);});
      const match=path.match(/^\/(admin|device)\/([a-f0-9-]{36})(?:\/([a-z.]+))?$/);if(!match)return fail('NOT_FOUND',404);
      const [,role,id,action='']=match;
      const page=url.searchParams.get('page')||'home';if(!DISPLAY_PAGES.some(p=>p.id===page))return fail('INVALID_PAGE',400);
      if(role==='admin'){
        if(method==='GET'&&action==='preview'){if(!await this.storage.get(configKey(id)))return fail('NOT_FOUND',404);const f=await this.storage.get(pageKey(id,page));return f?new Response(f.png,{headers:{...headers,'content-type':'image/png',etag:f.etag}}):fail('NO_FRAME',404);}
        return await this.serial(async()=>{const d=await this.storage.get(configKey(id));if(!d)return fail('NOT_FOUND',404);
          if(method==='PUT'&&!action){const next={...d,...validateDisplay(await body(request))};const changed=weatherKey(next)!==weatherKey(d)||next.layout!==d.layout||JSON.stringify(next.modules)!==JSON.stringify(d.modules)||next.city.name!==d.city.name;await this.storage.put(configKey(id),next);if(changed){await this.storage.delete([...pageKeys(id),stateKey(id)]);await this.cleanup();}return json({display:await this.describe(next)});}
          if(method==='DELETE'&&!action){await this.storage.delete([configKey(id),...pageKeys(id),stateKey(id),telemetryKey(id)]);await this.cleanup();return json({ok:true});}
          if(method==='POST'&&action==='rotate'){const secret=token();await this.storage.put(configKey(id),{...d,tokenHash:await hash(secret)});return json({token:secret});}
          if(method==='POST'&&action==='refresh'){const result=await this.refresh(d,{force:true});return json({...result,display:await this.describe(d)},result.ok===false?502:200);}
          return fail('METHOD_NOT_ALLOWED',405);
        });
      }
      const auth=request.headers.get('authorization')||'';if(!/^Bearer [a-f0-9]{64}$/.test(auth))return fail('UNAUTHORIZED',401);
      const d=await this.storage.get(configKey(id));if(!d||!same(d.tokenHash,await hash(auth.slice(7))))return fail('UNAUTHORIZED',401);
      // Offline snapshot: five SHA-256 digests in canonical page order, then five frames.
      // The digest of the manifest is the snapshot ETag. No large Durable Object value
      // is stored; check every frame against the published state to avoid mixed generations.
      if(method==='GET'&&action==='bundle.bin'){
        const h={...headers,'x-mcx-refresh-minutes':String(d.interval)};
        if(!d.enabled)return json({error:'DISPLAY_DISABLED'},409,h);
        const state=await this.storage.get(stateKey(id))||{},tags=LEGACY_DISPLAY_PAGES.map(p=>state.pageEtags?.[p.id]);
        if(!tags.every(t=>typeof t==='string'&&/^"[a-f0-9]{64}"$/.test(t)))return json({error:'NO_FRAME'},503,h);
        const manifest=Uint8Array.from(tags.flatMap(t=>t.slice(1,-1).match(/../g).map(b=>parseInt(b,16))));
        const etag=`"${hex(await crypto.subtle.digest('SHA-256',manifest))}"`;
        const responseHeaders={...h,etag,'content-type':'application/octet-stream','x-mcx-bundle-version':'1','x-mcx-weather-at':state.weatherAt||'','x-mcx-weather-error':state.error?'1':'0'};
        if(request.headers.get('if-none-match')===etag)return new Response(null,{status:304,headers:responseHeaders});
        const bundle=new Uint8Array(manifest.length+FRAME_BYTES*LEGACY_DISPLAY_PAGES.length);bundle.set(manifest);
        for(const [i,p] of LEGACY_DISPLAY_PAGES.entries()){
          const entry=await this.storage.get(pageKey(id,p.id));
          if(entry?.etag!==tags[i]||entry.frame?.byteLength!==FRAME_BYTES)return json({error:'NO_FRAME'},503,h);
          bundle.set(new Uint8Array(entry.frame),manifest.length+i*FRAME_BYTES);
        }
        return new Response(bundle,{headers:{...responseHeaders,'content-length':String(bundle.byteLength)}});
      }
      if(method==='GET'&&action==='sync.bin'){
        const h={...headers,'x-mcx-refresh-minutes':String(d.interval)};
        if(!d.enabled)return json({error:'DISPLAY_DISABLED'},409,h);
        const state=await this.storage.get(stateKey(id))||{},pages=displayPages(d),have=parseHave(request.headers.get('x-mcx-have'));
        const frames=[];
        for(const page of pages){
          const f=await this.storage.get(pageKey(id,page));
          if(!f||f.etag!==state.pageEtags?.[page]||f.frame?.byteLength!==FRAME_BYTES)return json({error:'NO_FRAME'},503,h);
          frames.push(new Uint8Array(f.frame));
        }
        const manifest=makeManifest(pages,state.pageEtags),etag=await shaTag(manifest);
        const responseHeaders={...h,etag,'content-type':'application/octet-stream','x-mcx-bundle-version':'2','x-mcx-weather-at':state.weatherAt||'','x-mcx-weather-error':state.error?'1':'0'};
        // Only a client advertising every frame can claim an unchanged ordered manifest.
        if(request.headers.get('if-none-match')===etag&&pages.every(page=>have.get(DISPLAY_PAGES.findIndex(p=>p.id===page))===state.pageEtags[page]))return new Response(null,{status:304,headers:responseHeaders});
        const bytes=makeSyncBody(manifest,frames,have);
        return new Response(bytes,{headers:{...responseHeaders,'content-length':String(bytes.length)}});
      }
      const f=await this.storage.get(pageKey(id,['frame.bin','image.png'].includes(action)?page:'home')),state=await this.storage.get(stateKey(id))||{};
      const intervalHeaders={'x-mcx-refresh-minutes':String(d.interval)};
      if(method==='GET'&&action==='config')return json({id,enabled:d.enabled,intervalMinutes:d.interval,width:800,height:480,frameBytes:FRAME_BYTES,pages:LEGACY_DISPLAY_PAGES,selectedPages:displayPages(d),syncVersion:2,etag:f?.etag||null,weatherAt:state.weatherAt||null,error:state.error||null},200,intervalHeaders);
      if(method==='POST'&&action==='heartbeat'){const data=await body(request),mv=data.batteryMv,rssi=data.rssi;await this.storage.put(telemetryKey(id),{lastSeen:new Date().toISOString(),batteryMv:Number.isInteger(mv)&&mv>=2500&&mv<=5000?mv:null,rssi:Number.isInteger(rssi)&&rssi>=-120&&rssi<=0?rssi:null,firmware:String(data.firmware||'').slice(0,30),receivedBytes:Number.isInteger(data.receivedBytes)&&data.receivedBytes>=0&&data.receivedBytes<=289000?data.receivedBytes:null,changedPages:Number.isInteger(data.changedPages)&&data.changedPages>=0&&data.changedPages<=6?data.changedPages:null,cachePages:Number.isInteger(data.cachePages)&&data.cachePages>=0&&data.cachePages<=6?data.cachePages:null,page:DISPLAY_PAGES.some(p=>p.id===data.page)?data.page:null,result:['displayed','unchanged','disabled','no-frame','error'].includes(data.result)?data.result:'unknown'});return json({ok:true},200,intervalHeaders);}
      if(method==='GET'&&['weather','image.png','frame.bin'].includes(action)){
        if(!d.enabled)return json({error:'DISPLAY_DISABLED'},409,intervalHeaders);if(!f)return json({error:'NO_FRAME'},503,intervalHeaders);
        if(action==='weather')return json({...f.weather,stale:Date.now()-Date.parse(f.weather.generatedAt)>2*HOUR,lastError:state.error||null},200,intervalHeaders);
        const h={...headers,...intervalHeaders,etag:f.etag,'content-type':action==='image.png'?'image/png':'application/octet-stream'};
        if(request.headers.get('if-none-match')===f.etag)return new Response(null,{status:304,headers:h});
        const bytes=action==='image.png'?f.png:f.frame;return new Response(bytes,{headers:{...h,'content-length':String(bytes.byteLength)}});
      }
      return fail('METHOD_NOT_ALLOWED',405);
    }catch(error){return fail(String(error?.code||error?.message||'DISPLAY_ERROR').slice(0,150),path==='/admin/search'?502:400);}
  }
}
