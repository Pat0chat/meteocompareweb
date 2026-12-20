import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {renderDisplayPage,FRAME_BYTES} from '../../../js/server/display-renderer.js';
import {DISPLAY_PAGES} from '../../../js/server/display-contracts.js';
const d={city:{name:'Saint-Rémy-en-Bouzemont-Saint-Genest-et-Isson'},layout:'complete',modules:['current','daily','hourly','confidence','vigilance']};
const w={today:'2026-12-15',timezone:'Europe/Paris',generatedAt:'2026-12-15T10:00:00Z',current:{temperature:-15,apparent:-20,modelCount:7,familyCount:6},days:[{confidence:82}],chart:Array.from({length:24},(_,i)=>({epochMs:Date.parse('2026-12-15T10:00:00Z')+i*3600000,time:new Date(Date.parse('2026-12-15T11:00:00Z')+i*3600000).toISOString().slice(0,16),temperature:-20+i,apparent:i%4===0?null:-25+i,precip:i/3,wind:100+i,gust:125+i,confidence:100-i}))};
const v={label:'ROUGE',level:4,department:'51',checkedAt:w.generatedAt,periods:[{phenomena:[{id:'5',intervals:Array.from({length:6},()=>({colorId:4,beginTime:w.generatedAt,endTime:'2026-12-16T00:00:00Z'}))}]}]};
for(const {id} of DISPLAY_PAGES.slice(1))for(const data of [w,{...w,chart:[]},{...w,chart:[w.chart[0]]}])for(const alert of [v,null,{label:'NON CONFIGUREE'}]){
  const f=renderDisplayPage(d,data,alert,null,id);assert.equal(f.length,FRAME_BYTES);assert.deepEqual(f,renderDisplayPage(d,data,alert,null,id));
  for(let y=0;y<480;y++){assert.ok(f.subarray(y*100,y*100+3).every(b=>b===255));assert.ok(f.subarray(y*100+97,y*100+100).every(b=>b===255));}
}
assert.throws(()=>renderDisplayPage(d,w,v,null,'unknown'));
assert.notDeepEqual(renderDisplayPage(d,w,v,null,'vigilance'),renderDisplayPage(d,w,null,null,'vigilance'));
const firmware=await readFile(new URL('../../../firmware/reterminal-e1001/src/main.cpp',import.meta.url),'utf8');const ids=firmware.match(/PAGES\[\]=\{([^}]+)\}/)[1].match(/"[^"]+"/g).map(JSON.parse);assert.deepEqual(ids,DISPLAY_PAGES.map(p=>p.id));
assert.match(firmware,/page!=displayedPage\|\|tag!=previousETag/);assert.match(firmware,/drawFrame\(\);[^}]*displayedPage=page/);assert.match(firmware,/ESP_EXT1_WAKEUP_ANY_LOW/);
const offline=firmware.slice(firmware.indexOf('if(!forced&&!mcx::syncDue('),firmware.indexOf('// The next scheduled sync'));
assert.match(offline,/showSelectedPage\(\)/);assert.match(offline,/sleepNow\(\);return/);assert.doesNotMatch(offline,/connectNetwork|downloadBundle|heartbeat\(|syncDeadline\s*=/);
const local=firmware.slice(firmware.indexOf('static void showMonitor()'),firmware.indexOf('static void finishWithError'));
assert.match(local,/renderMonitor/);assert.match(local,/verifiedPageCount/);assert.match(local,/showCachedPage/);assert.doesNotMatch(local,/connectNetwork|downloadBundle|heartbeat\(|LittleFS\.remove|FILE_WRITE/);
assert.match(firmware,/KEY_LEFT=5,KEY_NEXT=4,KEY_MONITOR=3/);
assert.match(firmware,/writeToStream\(&sink\)/);
assert.match(firmware,/validateCache\(STAGE_PATH,staged\)\|\|!LittleFS.rename\(STAGE_PATH,CACHE_PATH\)/);assert.doesNotMatch(firmware,/LittleFS.remove\(CACHE_PATH\)/);
assert.match(firmware,/readSnapshot\(CACHE_PATH,active\)/);assert.match(firmware,/readSnapshot\(LEGACY_PATH,active,true\)/);assert.match(firmware,/file.read\(frame,FRAME_BYTES\)==FRAME_BYTES&&verifyBytes/);assert.match(firmware,/if\(!loadFrame\(active,i\)\)continue/);
console.log('Display secondary pages: missing data, extreme data, deterministic frames, margins and firmware/server page contract OK');
