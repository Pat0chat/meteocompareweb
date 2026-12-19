import assert from 'node:assert/strict';
import { validateDisplay,weatherKey,DISPLAY_DEFAULTS } from '../../../js/server/display-contracts.js';
import { renderDisplay,frameToPng,FRAME_BYTES } from '../../../js/server/display-renderer.js';
const city={name:'Saint-Rémy-de-Provence',id:'1',latitude:43.79,longitude:4.83,timezone:'Europe/Paris'};
const config=validateDisplay({name:'Salon',city});assert.deepEqual(config.modelIds,[...DISPLAY_DEFAULTS.modelIds].sort());
assert.equal(weatherKey(config),weatherKey({...config,name:'Cuisine',interval:180,layout:'simple'}));
assert.notEqual(weatherKey(config),weatherKey({...config,city:{...city,latitude:44}}));
for(const change of [{name:''},{city:{...city,latitude:null}},{city:{...city,timezone:'Bad/Zone'}},{modelIds:[]},{modelIds:'GFS'},{modelIds:['invalid']},{interval:15},{enabled:'false'},{modules:[]},{modules:['vigilance']},{modules:'current'},{layout:'hourly',modules:['current']},{layout:'simple',modules:['hourly']}])assert.throws(()=>validateDisplay({name:'test',city,...change}));
const w={generatedAt:'2026-12-15T10:00:00Z',timezone:'Europe/Paris',today:'2026-12-15',current:{temperature:-15,apparent:-20,condition:'SNOW',wind:15,humidity:85,modelCount:7,familyCount:6},days:Array.from({length:6},(_,i)=>({date:`2026-12-${15+i}`,min:-20,max:1,precip:12,confidence:75,uv:0,condition:'SNOW'})),hourly:Array.from({length:8},(_,i)=>({time:`2026-12-15T${String(i+10).padStart(2,'0')}:00`,temperature:-5,precip:1,condition:'RAIN'}))};
for(const [layout,modules] of [['complete',['current','daily','hourly','confidence','uv','vigilance']],['simple',['current','daily']],['hourly',['hourly','uv']],['complete',['hourly']],['complete',['daily']],['complete',['current']]]){const d=validateDisplay({...config,layout,modules});const a=renderDisplay(d,w,{label:'ORANGE'}),b=renderDisplay(d,w,{label:'ORANGE'});assert.equal(a.length,FRAME_BYTES);assert.deepEqual(a,b);assert.ok(a.some(x=>x!==255));assert.ok(a.some(x=>x===255));const png=await frameToPng(a);assert.deepEqual([...png.slice(0,8)],[137,80,78,71,13,10,26,10]);}
assert.equal(renderDisplay(config,{generatedAt:w.generatedAt,timezone:w.timezone,today:w.today,current:{},days:[],hourly:[]}).length,FRAME_BYTES);
await assert.rejects(frameToPng(new Uint8Array(1)));
console.log('Display configuration validation and deterministic monochrome layouts: OK');
