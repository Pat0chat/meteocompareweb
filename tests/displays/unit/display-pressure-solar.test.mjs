import assert from 'node:assert/strict';
import {renderDisplayPage,FRAME_BYTES} from '../../../js/server/display-renderer.js';
import {moonEstimate} from '../../../js/server/display-insights.js';
const d={city:{name:'Châtillon'},layout:'complete',modules:['current','daily','hourly','confidence','vigilance','uv']};
const start=Date.parse('2026-12-15T10:00:00Z'),w={today:'2026-12-15',timezone:'Europe/Paris',generatedAt:new Date(start).toISOString(),current:{temperature:8,apparent:6},days:[{sunrise:'2026-12-15T08:36',sunset:'2026-12-15T16:56',daylight:500,sunshine:3.1,uv:2},{daylight:499}],moon:moonEstimate(start),chart:Array.from({length:24},(_,i)=>({epochMs:start+i*3600000,time:new Date(start+(i+1)*3600000).toISOString().slice(0,16),temperature:7+Math.sin(i/4)*4,apparent:5+Math.sin(i/4)*3,pressure:1018-8*Math.sin(i/25*Math.PI),precip:i/2,wind:10,gust:20}))};
const page=(weather,id)=>renderDisplayPage(d,weather,null,null,id);
const variant=fn=>({...w,chart:w.chart.map(fn)});
const meteor=page(w,'temperature'),rain=page(w,'rain-wind');
const changedRain=variant(p=>({...p,precip:30-p.precip}));
assert.deepEqual(page(changedRain,'temperature'),meteor,'precipitation does not affect the meteogram');
assert.notDeepEqual(page(changedRain,'rain-wind'),rain,'rain remains on page three');
const changedPressure=variant(p=>({...p,pressure:p.pressure+10}));
assert.notDeepEqual(page(changedPressure,'temperature'),meteor,'pressure series affects meteogram');
assert.deepEqual(page(changedPressure,'rain-wind'),rain,'pressure does not affect rain page');
const missing=variant(p=>({...p,pressure:null})),constant=variant(p=>({...p,pressure:1013})),intermittent=variant((p,i)=>({...p,pressure:i%3===0?null:p.pressure}));
for(const data of [missing,constant,intermittent,{...w,chart:[]}])assert.equal(page(data,'temperature').length,FRAME_BYTES);
assert.notDeepEqual(page(missing,'temperature'),meteor);
const winter=page(w,'sun-moon');
const summer=page({...w,days:[{...w.days[0],sunrise:'2026-12-15T05:30',sunset:'2026-12-15T21:40',daylight:970},w.days[1]]},'sun-moon');
function black(frame,x,y){return !(frame[y*100+(x>>3)]&(0x80>>(x&7)));}
function ink(frame,x1,y1,x2,y2){let n=0;for(let y=y1;y<y2;y++)for(let x=x1;x<x2;x++)if(black(frame,x,y))n++;return n;}
assert.ok(ink(summer,80,141,318,282)>ink(winter,80,141,318,282)+500,'longer daylight increases black sector');
for(let y=105;y<450;y++)assert.deepEqual(winter.subarray(y*100+51,y*100+97),summer.subarray(y*100+51,y*100+97),'solar changes leave lunar panel untouched');
for(const day of [{},{sunrise:'invalid',sunset:'invalid',daylight:0},{sunrise:'2026-12-15T00:00',sunset:'2026-12-15T00:00',daylight:1440}]){
  const frame=page({...w,days:[day]},'sun-moon');assert.equal(frame.length,FRAME_BYTES);
  for(let y=0;y<480;y++){assert.ok(frame.subarray(y*100,y*100+3).every(b=>b===255));assert.ok(frame.subarray(y*100+97,y*100+100).every(b=>b===255));}
}
console.log('Pressure on page 2 only, missing and constant values, seasonal solar sector, unchanged lunar panel: OK');
