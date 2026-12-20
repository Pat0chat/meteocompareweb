// Render the actual production 1-bit frame using illustrative, fixed weather data.
import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { renderDisplay, frameToPng } from '../js/server/display-renderer.js';
const out=process.argv[2]||'/tmp/meteocompare-displays';
await mkdir(out,{recursive:true});
const d={city:{name:'Châtillon'},layout:'complete',modules:['current','daily','hourly','confidence','uv','vigilance']};
const w={today:'2026-12-15',timezone:'Europe/Paris',generatedAt:'2026-12-15T09:30:00Z',current:{temperature:8,apparent:6,condition:'PARTLY_CLOUDY',humidity:78,wind:15,modelCount:7,familyCount:6},days:[
  {date:'2026-12-15',min:4,max:11,condition:'PARTLY_CLOUDY',precip:.8,wind:15,humidity:78,confidence:85,uv:2},
  ...[['2026-12-16',3,9,'OVERCAST',0],['2026-12-17',5,11,'RAIN',2.4],['2026-12-18',4,10,'CLEAR',0],['2026-12-19',2,8,'MAINLY_CLEAR',0],['2026-12-20',3,9,'RAIN_SHOWERS',1.8]].map(([date,min,max,condition,precip])=>({date,min,max,condition,precip}))],hourly:[
  ...[['2026-12-15T11:00',8,'PARTLY_CLOUDY',0],['2026-12-15T12:00',9,'MAINLY_CLEAR',0],['2026-12-15T13:00',10,'OVERCAST',0],['2026-12-15T14:00',9,'RAIN',.4],['2026-12-15T15:00',7,'RAIN_SHOWERS',.4],['2026-12-15T16:00',5,'OVERCAST',0],['2026-12-15T17:00',4,'FOG',0],['2026-12-15T18:00',6,'PARTLY_CLOUDY',0]].map(([time,temperature,condition,precip])=>({time,temperature,condition,precip}))]};
const {moonEstimate}=await import('../js/server/display-insights.js');
w.days[0]={...w.days[0],sunrise:'2026-12-15T08:36',sunset:'2026-12-15T16:56',daylight:500,sunshine:3.1,models:[{id:'AROME',max:10},{id:'ICON_EU',max:11},{id:'ECMWF_IFS',max:9},{id:'GFS',max:12},{id:'ARPEGE',max:10}]};w.days[1].daylight=499;w.moon=moonEstimate(Date.parse('2026-12-15T11:00:00Z'));
w.chart=Array.from({length:24},(_,i)=>{const epochMs=Date.parse('2026-12-15T10:00:00Z')+i*3600000,temperature=7+4*Math.sin((i+2)/24*2*Math.PI);return {epochMs,time:new Date(epochMs+3600000).toISOString().slice(0,16),temperature,apparent:temperature-2.5,modelMin:temperature-2-Math.sin(i/4),modelMax:temperature+2+Math.cos(i/4),precip:i>=7&&i<=12?Math.max(.1,2.1-Math.abs(i-9)*.55):0,rainProbability:i>=7&&i<=12?80:10,wind:12+Math.sin(i/5)*6,gust:24+Math.sin(i/5)*20,windDirection:225,pressure:1018-8*Math.sin(i/25*Math.PI),confidence:Math.round(77+12*Math.cos(i/5)),condition:i>=7&&i<=12?'RAIN':i===1?'MAINLY_CLEAR':i>3&&i<7?'OVERCAST':'PARTLY_CLOUDY'};});
w.hourly=w.chart.slice(0,8);
const variants={complete:d,simple:{...d,layout:'simple'},hourly:{...d,layout:'hourly'},'current-only':{...d,modules:['current','confidence','uv','vigilance']},'daily-only':{...d,modules:['daily','confidence','uv']},'current-hourly':{...d,modules:['current','hourly','confidence']},'daily-hourly':{...d,modules:['daily','hourly','confidence']}};
for(const [name,config] of Object.entries(variants))await writeFile(join(out,name+'.png'),await frameToPng(renderDisplay(config,w,{label:'JAUNE',level:2},{batteryMv:4083})));
const extreme={...w,current:{...w.current,temperature:-28,apparent:-36,condition:'FREEZING_RAIN',wind:117,humidity:100},days:w.days.map(p=>({...p,min:-34,max:-19,precip:112.4,condition:'THUNDERSTORM'})),hourly:w.hourly.map(p=>({...p,temperature:-28,condition:'SNOW_SHOWERS'}))};
await writeFile(join(out,'extreme.png'),await frameToPng(renderDisplay({...d,city:{name:'Saint-Rémy-en-Bouzemont-Saint-Genest-et-Isson'}},extreme,{label:'ORANGE',level:3})));
console.log(`Wrote ${Object.keys(variants).length+1} example frames to ${out}`);
// Secondary pages: deterministic sample series, not live forecasts or an actual alert.
const {renderDisplayPage}=await import('../js/server/display-renderer.js');
const exampleAlert={label:'ORANGE',level:3,department:'92',updatedAt:'2026-12-15T09:00:00Z',checkedAt:'2026-12-15T09:30:00Z',periods:[{phenomena:[{id:'1',maxColorId:3,intervals:[{colorId:3,beginTime:'2026-12-15T15:00:00Z',endTime:'2026-12-16T04:00:00Z'}]},{id:'2',maxColorId:2,intervals:[{colorId:2,beginTime:'2026-12-15T17:00:00Z',endTime:'2026-12-16T02:00:00Z'}]}]}]};
for(const page of ['home','temperature','rain-wind','agreement','vigilance','sun-moon'])await writeFile(join(out,'page-'+page+'.png'),await frameToPng(renderDisplayPage(d,w,exampleAlert,{batteryMv:4083},page)));
