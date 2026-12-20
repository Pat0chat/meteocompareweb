import assert from 'node:assert/strict';
import { renderDisplay,frameToPng,FRAME_BYTES,WIDTH,HEIGHT } from '../../../js/server/display-renderer.js';
import { validateDisplay,DISPLAY_MODULES } from '../../../js/server/display-contracts.js';
const city={id:'123456',name:'Saint-Rémy-en-Bouzemont-Saint-Genest-et-Isson',latitude:48.6,longitude:4.7,timezone:'Europe/Paris'};
const w={today:'2026-12-15',timezone:'Europe/Paris',generatedAt:'2026-12-15T09:30:00Z',current:{temperature:-28,apparent:-36,humidity:100,wind:117,condition:'FREEZING_RAIN',modelCount:10,familyCount:8},days:Array.from({length:6},(_,i)=>({date:`2026-12-${15+i}`,min:-34,max:-19,condition:['SNOW','THUNDERSTORM','OVERCAST','CLEAR','FOG','RAIN'][i],precip:112.4,wind:110,humidity:99,uv:12.3,confidence:100})),hourly:Array.from({length:8},(_,i)=>({time:`2026-12-15T${String(i+10).padStart(2,'0')}:00`,temperature:-28,precip:21.3,condition:'SNOW_SHOWERS'}))};
const row=(f,y)=>f.subarray(y*WIDTH/8,(y+1)*WIDTH/8);
const white=(f,y)=>row(f,y).every(b=>b===255);
const ink=(f,x,y,width,height)=>{for(let j=y;j<y+height;j++)for(let i=x;i<x+width;i++)if(!(f[j*100+(i>>3)]&(128>>(i&7))))return true;return false;};
let count=0;
for(const layout of ['complete','simple','hourly'])for(let bits=1;bits<1<<DISPLAY_MODULES.length;bits++){
  const modules=DISPLAY_MODULES.filter((_,i)=>bits&(1<<i));let d;try{d=validateDisplay({name:'Test',city,layout,modules});}catch{continue;}
  const f=renderDisplay(d,w,{label:'ORANGE',level:3},{batteryMv:4083});
  assert.equal(f.length,FRAME_BYTES);assert.ok(ink(f,24,55,752,34),'city is visible');
  for(const y of [0,48,49,50,51,52,53,54,89,90,91,92,93,449,450,452,453,454,475,476,477,478,479])assert.ok(white(f,y),`${layout}/${modules}: reserved blank row ${y}`);
  for(let y=0;y<HEIGHT;y++){assert.deepEqual([...row(f,y).subarray(0,3)],[255,255,255]);assert.deepEqual([...row(f,y).subarray(97,100)],[255,255,255]);}
  // Current/day hero: reserve blank space above and below the dominant value.
  const hasCurrent=layout!=='hourly'&&modules.includes('current'),hasDaily=layout!=='hourly'&&modules.includes('daily'),hasHourly=layout!=='simple'&&modules.includes('hourly');
  if(hasCurrent||hasDaily){
    const heroH=hasDaily&&hasHourly?130:hasHourly||hasDaily?182:313;
    assert.ok(!ink(f,166,112,210,9),'heading and temperature must have nine blank rows');
    assert.ok(ink(f,166,121,210,heroH-74),'main temperature is visible');
    assert.ok(!ink(f,166,94+heroH-47,210,6),'main temperature and feels-like must have six blank rows');
    assert.ok(!ink(f,166,94+heroH-24,210,5),'feels-like and condition must have five blank rows');
  }
  if(layout==='complete'&&modules.includes('current')&&modules.includes('daily')&&modules.includes('hourly')){
    // These are the reserved gaps around the two forecast bands. No icon or text may cross them.
    for(const y of [260,261,262,263,345,346,348,448])assert.ok(white(f,y),`complete: row ${y} must separate bands`);
    assert.ok(ink(f,24,375,752,39),'daily weather pictograms must be visible');
  }
  count++;
}
const d=validateDisplay({name:'Test',city});
for(const temperature of [8,42,-5,-28,0,null]){
  const frame=renderDisplay(d,{...w,current:{...w.current,temperature}});
  assert.ok(!ink(frame,166,112,210,9));
  assert.ok(ink(frame,166,121,210,56),'value or missing-data dash must remain visible');
  assert.ok(!ink(frame,166,177,210,6));
  assert.ok(!ink(frame,166,200,210,5));
}
const withBattery=renderDisplay(d,w,{label:'ORANGE',level:3},{batteryMv:4083}),withoutBattery=renderDisplay(d,w,{label:'ORANGE',level:3});
assert.deepEqual(withBattery.subarray(0,451*100),withoutBattery.subarray(0,451*100),'battery affects only footer');
assert.notDeepEqual(withBattery,withoutBattery);
const missing=renderDisplay(d,{...w,current:{},days:[],hourly:[]});assert.equal(missing.length,FRAME_BYTES);
const png=await frameToPng(withBattery);assert.equal(new DataView(png.buffer).getUint32(16),800);assert.equal(new DataView(png.buffer).getUint32(20),480);assert.equal(png[24],1);
console.log(`Modern e-paper renderer: ${count} valid layout/module combinations, margins, separation, icons, missing data and battery footer OK`);
