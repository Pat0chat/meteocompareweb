import { CONDITION_INFO } from '../models.js';
import { weatherEvents } from './display-insights.js';
import { DISPLAY_PAGES } from './display-contracts.js';
import { GLYPHS, ICONS } from './display-artwork.js';

export const WIDTH = 800, HEIGHT = 480, FRAME_BYTES = WIDTH * HEIGHT / 8;
const ROW_BYTES = WIDTH / 8;
const MARGIN = 24, CONTENT_WIDTH = WIDTH - 2 * MARGIN;
const ARTWORK_CACHE = new WeakMap();
const ICON_CACHE = new Map();
const regSizes = [24,20,18,16,14,12];
const boldSizes = [100,88,76,64,40,32,28,24,20,18,16,14];
const R = (x,y,w,h) => ({x,y,w,h});
const num = (n,d=0) => Number.isFinite(n) ? n.toFixed(d).replace('.',',').replace('-','−') : '—';
const temp = n => Number.isFinite(n) ? `${num(n)}°` : '—';
const value = (n,unit,d=0) => Number.isFinite(n) ? `${num(n,d)} ${unit}` : '—';
const condition = c => CONDITION_INFO[c]?.label || 'Indéterminé';
const timeLabel = t => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(String(t)) ? String(t).slice(11,16).replace(':00',' h').replace(':',' h ') : '—';
const weekday = date => { const t = new Date(`${date}T12:00:00Z`); return Number.isFinite(+t) ? new Intl.DateTimeFormat('fr-FR',{weekday:'short',timeZone:'UTC'}).format(t) : '—'; };
const longDate = date => { const t = new Date(`${date}T12:00:00Z`); if (!Number.isFinite(+t)) return '—'; const s = new Intl.DateTimeFormat('fr-FR',{weekday:'long',day:'numeric',month:'long',timeZone:'UTC'}).format(t);return s[0].toUpperCase()+s.slice(1); };
const dateStamp = (date,zone) => {if(!date)return '—';const t=new Date(date);if(!Number.isFinite(+t))return '—';return new Intl.DateTimeFormat('fr-FR',{hour:'2-digit',minute:'2-digit',hourCycle:'h23',day:'2-digit',month:'2-digit',timeZone:zone||'UTC'}).format(t);};
function glyphFor(font,c) { return font.glyphs[c] || font.glyphs[c.normalize('NFD').replace(/\p{M}/gu,'')] || font.glyphs['?']; }
function measure(text,font) {
  let advance=0,left=0,right=0,top=0,bottom=0;
  const glyphs=[];
  for(const c of String(text).normalize('NFC')){
    const g=glyphFor(font,c);if(!g)continue;
    const x=Math.round(advance/16);glyphs.push([x,g]);
    if(g[3]&&g[4]){left=Math.min(left,x+g[1]);right=Math.max(right,x+g[1]+g[3]);top=Math.min(top,g[2]);bottom=Math.max(bottom,g[2]+g[4]);}
    advance+=g[0];
  }
  return {glyphs,left,right:Math.max(right,Math.round(advance/16)),top,bottom,width:Math.max(right,Math.round(advance/16))-left,height:bottom-top};
}
function fitText(text,box,size,bold,minSize=12) {
  const sizes=(bold?boldSizes:regSizes).filter(n=>n<=size&&n>=minSize);
  const candidates=sizes.length?sizes:[bold?14:12];
  let font,m;
  for(const n of candidates){font=GLYPHS[(bold?'bold':'regular')+n];m=measure(text,font);if(m.width<=box.w&&m.height<=box.h)return m;}
  // Elide only after reducing the size. The final mask is clipped to the reserved rectangle.
  const chars=Array.from(String(text));
  while(chars.length){chars.pop();m=measure(chars.join('')+'…',font);if(m.width<=box.w&&m.height<=box.h)return m;}
  return measure('…',font);
}
class Raster {
  constructor(){this.bytes=new Uint8Array(FRAME_BYTES);this.bytes.fill(255);}
  rect(x,y,w,h,black=true){
    x=Math.round(x);y=Math.round(y);w=Math.round(w);h=Math.round(h);
    if(w<=0||h<=0)return;
    for(let j=Math.max(0,y);j<Math.min(HEIGHT,y+h);j++){
      let i=Math.max(0,x),end=Math.min(WIDTH,x+w);
      if(end<=i)continue;
      for(;i<end&&(i&7);i++)this.pixel(i,j,black);
      const stop=end&~7;
      if(stop>i){this.bytes.fill(black?0:255,j*ROW_BYTES+(i>>3),j*ROW_BYTES+(stop>>3));i=stop;}
      for(;i<end;i++)this.pixel(i,j,black);
    }
  }
  pixel(x,y,black=true){if(x<0||y<0||x>=WIDTH||y>=HEIGHT)return;const i=y*ROW_BYTES+(x>>3),b=128>>(x&7);if(black)this.bytes[i]&=~b;else this.bytes[i]|=b;}
  mask(data,x,y,w,h,clip,black=true){
    const stride=Math.ceil(w/8),left=Math.max(0,clip.x-x),right=Math.min(w,clip.x+clip.w-x),top=Math.max(0,clip.y-y),bottom=Math.min(h,clip.y+clip.h-y);
    for(let j=top;j<bottom;j++){let run=-1;for(let i=left;i<=right;i++){
      const ink=i<right&&(data.charCodeAt(j*stride+(i>>3))&(128>>(i&7)));
      if(ink&&run<0)run=i;
      if(!ink&&run>=0){this.rect(x+run,y+j,i-run,1,black);run=-1;}
    }}
  }
  text(text,box,{size=16,bold=false,align='left',black=true,minSize=12}={}){
    if(!String(text??'').trim()||box.w<=0||box.h<=0)return;
    const m=fitText(String(text),box,size,bold,minSize);
    const x=box.x-m.left+Math.max(0,Math.round((box.w-m.width)*(align==='right'?1:align==='center'?.5:0)));
    const y=box.y-m.top+Math.max(0,Math.round((box.h-m.height)/2));
    for(const [offset,g] of m.glyphs){if(!g[3]||!g[4])continue;let data=ARTWORK_CACHE.get(g);if(data===undefined){data=atob(g[5]);ARTWORK_CACHE.set(g,data);}this.mask(data,x+offset+g[1],y+g[2],g[3],g[4],box,black);}
  }
  icon(c,box,preferred=112){
    const size=[184,144,112,64,52,44,36].find(s=>s<=preferred&&s<=box.w&&s<=box.h);if(!size)return;
    const art=Object.hasOwn(ICONS[size],c)?ICONS[size][c]:ICONS[size].UNKNOWN;let data=ICON_CACHE.get(art);if(data===undefined){data=atob(art);ICON_CACHE.set(art,data);}
    this.mask(data,Math.floor(box.x+(box.w-size)/2),Math.floor(box.y+(box.h-size)/2),size,size,box);
  }
  outline(x,y,w,h){this.rect(x+3,y,w-6,1);this.rect(x+3,y+h-1,w-6,1);this.rect(x,y+3,1,h-6);this.rect(x+w-1,y+3,1,h-6);this.rect(x+1,y+1,2,2);this.rect(x+w-3,y+1,2,2);this.rect(x+1,y+h-3,2,2);this.rect(x+w-3,y+h-3,2,2);}
}
const text=(r,s,x,y,w,h,size=16,bold=false,align='left')=>r.text(s,R(x,y,w,h),{size,bold,align});
const rule=(r,y)=>r.rect(MARGIN,y,CONTENT_WIDTH,1);
function header(r,d,w){
  text(r,'MeteoCompare',24,10,350,28,24,true);
  text(r,longDate(w.today),390,10,386,28,18,false,'right');
  r.rect(24,46,752,2);
  text(r,d.city.name,24,55,752,34,32,true);
}
function modelLabel(w){const n=w.current?.modelCount;return Number.isFinite(n)&&n>0?`${n} modèle${n===1?'':'s'}`:'';}
function badges(w,modules){const day=w.days?.[0]||{},items=[];if(modules.has('confidence'))items.push(`Convergence : ${value(day.confidence,'%')}`);if(modules.has('uv'))items.push(`UV max : ${num(day.uv,1)}`);return items;}
function detailRows(r,x,y,width,height,rows){
  const rowH=Math.floor(height/rows.length);
  rows.forEach(([label,val],i)=>{const yy=y+i*rowH;const labelW=Math.floor(width*.50);text(r,label,x,yy,labelW-8,rowH,18);text(r,val,x+labelW,yy,width-labelW,rowH,20,true,'right');});
}
function hero(r,w,modules,y,h,showCurrent){
  const current=w.current||{},day=w.days?.[0]||{},large=h>=200,split=390;
  text(r,showCurrent?'CONDITIONS ACTUELLES ESTIMÉES':"AUJOURD’HUI",24,y,350,18,14,true);
  const iconH=h-47,icon=large?144:112;
  r.icon(showCurrent?current.condition:day.condition,R(24,y+19,138,iconH),icon);
  // Reserve clear space below the heading and above the feels-like value.
  // Compact 130 px hero: 64 px type, bounded to y+27..y+h-47.
  const tempY=y+27,tempH=h-74,tempSize=large?88:h>=170?76:64;
  text(r,showCurrent?temp(current.temperature):temp(day.max),166,tempY,210,tempH,tempSize,true);
  text(r,showCurrent?`Ressenti ${temp(current.apparent)}`:`Min. ${temp(day.min)}`,166,y+h-41,210,17,18);
  text(r,condition(showCurrent?current.condition:day.condition),24,y+h-19,350,19,18,true);
  r.rect(split,y+3,1,h-6);
  const values=[
    ['Min. / Max.',`${temp(day.min)} / ${temp(day.max)}`],
    ['Précipitations',value(day.precip,'mm',1)],
    ['Vent',value(showCurrent?current.wind:day.wind,'km/h')],
    ['Humidité',value(showCurrent?current.humidity:day.humidity,'%')]
  ];
  const b=badges(w,modules),gridH=h-(b.length?25:0);
  values.forEach(([label,val],i)=>{const xx=408+(i%2)*184,yy=y+Math.floor(i/2)*Math.floor(gridH/2);text(r,label,xx,yy,174,17,14);text(r,val,xx,yy+18,174,Math.floor(gridH/2)-19,24,true);});
  if(b.length){r.rect(408,y+h-23,368,1);text(r,b.join(' · '),408,y+h-22,368,22,14);}
}
function eventBand(r,d,w,v,y){
  const official=d.modules.includes('vigilance')&&v?.level>=3;
  const events=weatherEvents(w);
  r.rect(24,y,752,32,!!official);
  if(!official){r.outline(24,y,752,32);r.rect(24,y,5,32);}
  const label=official?`VIGILANCE ${vigilanceLabel(v).toUpperCase()}`:'À RETENIR';
  r.text(label,R(36,y+3,official?183:101,26),{size:14,bold:true,black:!official});
  const x=official?225:145,width=776-x-12,prefix=official?'Prévisions : ':'';
  if(events.length>1){r.text(prefix+events[0].text,R(x,y+2,width,14),{size:14,black:!official});r.text(events[1].text+(events.length>2?'  + '+(events.length-2)+' autre(s)':'') ,R(x,y+16,width,14),{size:14,black:!official});}
  else r.text(prefix+(events[0]?.text||''),R(x,y+3,width,26),{size:16,minSize:14,black:!official});
}
function hourly(r,w,y,h,wide=false){
  const points=(w.hourly||[]).slice(0,wide?8:6);
  text(r,'PROCHAINES HEURES',24,y+4,752,20,16,true);
  if(!points.length){text(r,'Prévisions horaires indisponibles',24,y+30,752,Math.max(20,h-36),18);return;}
  const lines=wide&&h>=270?2:1,columns=Math.ceil(points.length/lines),cw=Math.floor(CONTENT_WIDTH/columns),rowH=Math.floor((h-27)/lines);
  points.forEach((p,i)=>{
    const row=Math.floor(i/columns),col=i%columns,x=24+col*cw,yy=y+27+row*rowH;
    if(rowH<85){
      // Compact dashboard: the hour is above a single icon/value line.
      const groupW=Math.min(cw-8,100),gx=x+Math.floor((cw-groupW)/2),timeH=14,lineH=rowH-timeH-2;
      text(r,timeLabel(p.time),x+4,yy,cw-8,timeH,16,false,'center');
      r.icon(p.condition,R(gx,yy+timeH,36,lineH),36);
      text(r,temp(p.temperature),gx+39,yy+timeH,groupW-39,lineH,24,true,'center');
      return;
    }
    const big=rowH>=115,showRain=rowH>=104,icon=big?64:36;
    const timeH=big?24:17,tempH=big?28:23,rainH=showRain?18:0,iconH=Math.max(36,rowH-timeH-tempH-rainH-3);
    text(r,timeLabel(p.time),x+4,yy,cw-8,timeH,big?18:16,false,'center');
    r.icon(p.condition,R(x+4,yy+timeH,cw-8,iconH),icon);
    text(r,temp(p.temperature),x+4,yy+timeH+iconH,cw-8,tempH,big?28:24,true,'center');
    if(showRain&&Number.isFinite(p.precip))text(r,value(p.precip,'mm',1),x+4,yy+timeH+iconH+tempH,cw-8,rainH,14,false,'center');
  });
}
function daily(r,w,y,h){
  const days=(w.days||[]).slice(1,6),cw=Math.floor(CONTENT_WIDTH/Math.max(1,days.length||5)),large=h>=130;
  if(!days.length){text(r,'Prévisions à cinq jours indisponibles',24,y+4,752,h-8,18);return;}
  const labelH=large?26:21,tempH=large?31:25,rainH=large?18:0,iconH=h-labelH-tempH-rainH-9;
  days.forEach((day,i)=>{
    const x=24+i*cw,yy=y+4,wd=weekday(day.date),label=wd==='—'?wd:wd[0].toUpperCase()+wd.slice(1);
    text(r,label,x+4,yy,cw-8,labelH,large?18:16,true,'center');
    r.icon(day.condition,R(x+4,yy+labelH,cw-8,iconH),large?64:44);
    text(r,`${temp(day.min)} / ${temp(day.max)}`,x+4,yy+labelH+iconH,cw-8,tempH,large?24:20,true,'center');
    if(rainH&&Number.isFinite(day.precip))text(r,value(day.precip,'mm',1),x+4,yy+labelH+iconH+tempH,cw-8,rainH,14,false,'center');
  });
}
function vigilanceLabel(v){const labels={'VERTE':'verte','JAUNE':'jaune','ORANGE':'orange','ROUGE':'rouge','NON CONFIGUREE':'non configurée','HORS COUVERTURE':'hors couverture','INDISPONIBLE':'indisponible'};return labels[v?.label]||'indisponible';}
function footer(r,w,modules,v,telemetry){
  rule(r,451);
  text(r,`Actualisé ${dateStamp(w.generatedAt,w.timezone)} · Open-Meteo`,24,455,350,20,12);
  const model=modelLabel(w),battery=Number.isInteger(telemetry?.batteryMv)&&telemetry.batteryMv>=2500&&telemetry.batteryMv<=5000?`Batterie ~${Math.max(0,Math.min(100,Math.round((telemetry.batteryMv-3300)/9)))} %`:'';
  if(modules.has('vigilance'))text(r,`Vigilance : ${vigilanceLabel(v)}`,380,455,238,20,12,v?.level>=3,'center');
  text(r,battery||model,626,455,150,20,12,false,'right');
}
export function renderDisplay(d,w,v=null,telemetry=null){
  const r=new Raster(),modules=new Set(d.modules),showCurrent=d.layout!=='hourly'&&modules.has('current'),showDaily=d.layout!=='hourly'&&modules.has('daily'),showHourly=d.layout!=='simple'&&modules.has('hourly');
  header(r,d,w);
  const top=94,bottom=448,available=bottom-top;
  const hasHero=showCurrent||showDaily;
  if(hasHero){
    const heroH=showHourly&&showDaily?130:showHourly||showDaily?182:available-41;
    hero(r,w,modules,top,heroH,showCurrent);
    let y=top+heroH+4;
    eventBand(r,d,w,v,y);y+=36;
    if(showHourly&&showDaily){rule(r,y);hourly(r,w,y+2,79);y+=83;rule(r,y);daily(r,w,y+2,bottom-y-2);}
    else if(showHourly){rule(r,y);hourly(r,w,y+2,bottom-y-2,true);}
    else if(showDaily){rule(r,y);daily(r,w,y+2,bottom-y-2);}
  }else if(showHourly){
    eventBand(r,d,w,v,top);const info=badges(w,modules),h=available-38-(info.length?30:0);
    hourly(r,w,top+38,h,true);
    if(info.length){rule(r,bottom-29);text(r,info.join('  ·  '),24,bottom-25,752,22,16,false,'center');}
  }
  footer(r,w,modules,v,telemetry);return r.bytes;
}
// Secondary pages share the same 1-bit renderer, artwork and bounded text boxes.
const PAGE_TITLES={temperature:'Météogramme', 'rain-wind':'Pluie et vent',agreement:'Comparaison des modèles',vigilance:'Vigilance Météo-France','sun-moon':'Soleil et Lune'};
const PAGE_IDS=DISPLAY_PAGES.map(p=>p.id);
function pageHeader(r,d,w,page){
  text(r,'MeteoCompare',24,10,350,28,24,true);text(r,longDate(w.today),390,10,386,28,18,false,'right');r.rect(24,46,752,2);
  text(r,PAGE_TITLES[page],24,55,520,39,32,true);text(r,d.city.name,552,60,224,28,18,false,'right');
}
function pageFooter(r,w,page,source='Open-Meteo'){
  rule(r,451);text(r,`Actualisé ${dateStamp(w.generatedAt,w.timezone)} · ${source}`,24,455,485,20,12);
  text(r,'Blancs : navigation · Vert : suivi',515,455,261,20,14,true,'right');
}
function segment(r,x0,y0,x1,y1,width=2,dotted=false){const steps=Math.max(Math.abs(x1-x0),Math.abs(y1-y0),1);for(let i=0;i<=steps;i++){if(dotted&&Math.floor(i/5)%2)continue;r.rect(Math.round(x0+(x1-x0)*i/steps),Math.round(y0+(y1-y0)*i/steps),width,width);}}
const finite=(points,key)=>points.map(p=>p[key]).filter(Number.isFinite);
function samples(w){return (w.chart||[]).slice(0,24);}
function chart(r,points,series,y,h,{min=null,max=null,unit='',bars=false,band=false,showTimes=true,tickCount=null}={}){
  const all=series.flatMap(s=>finite(points,s.key));if(band&&all.length)all.push(...finite(points,'modelMin'),...finite(points,'modelMax'));
  if(!all.length){text(r,'Données indisponibles',24,y,752,h,20,false,'center');return;}
  const x=88,width=676,plotY=y+8,plotH=h-(showTimes?35:13);
  let lo=min??Math.floor(Math.min(...all)),hi=max??Math.ceil(Math.max(...all));if(hi<=lo){if(min===null)lo-=1;hi=lo+Math.max(1,hi-lo+1);}
  const start=points[0]?.epochMs,end=points.at(-1)?.epochMs,validTime=Number.isFinite(start)&&Number.isFinite(end)&&end>start;
  const tx=(p,i)=>x+Math.round(10+(width-20)*(validTime&&Number.isFinite(p.epochMs)?(p.epochMs-start)/(end-start):i/Math.max(1,points.length-1)));
  const ty=v=>plotY+Math.round((hi-Math.max(lo,Math.min(hi,v)))/(hi-lo)*(plotH-2));
  const ticks=tickCount??(plotH<65?1:plotH<105?2:3);for(let i=0;i<=ticks;i++){const val=hi-(hi-lo)*i/ticks,yy=ty(val);text(r,`${num(val,hi-lo<3?1:0)}${unit}`,24,yy-9,55,18,14,false,'right');for(let j=x;j<x+width;j+=8)r.rect(j,yy,3,1);}
  if(band){for(let i=1;i<points.length;i++){const a=points[i-1],b=points[i];if(![a.modelMin,a.modelMax,b.modelMin,b.modelMax].every(Number.isFinite)||validTime&&b.epochMs-a.epochMs>5400000)continue;const xa=tx(a,i-1),xb=tx(b,i);for(let xx=xa;xx<=xb;xx++){const k=(xx-xa)/Math.max(1,xb-xa),top=ty(a.modelMax+(b.modelMax-a.modelMax)*k),bottom=ty(a.modelMin+(b.modelMin-a.modelMin)*k);for(let yy=top;yy<=bottom;yy++)if((xx+yy)%5===0)r.pixel(xx,yy);}}}
  r.rect(x,plotY+plotH,width,1);
  if(bars){const bw=Math.min(32,Math.max(5,Math.floor((width-20)/Math.max(1,points.length)*.62)));points.forEach((p,i)=>{const v=p[series[0].key];if(!Number.isFinite(v))return;const yy=ty(v);if(v>lo)r.rect(tx(p,i)-Math.floor(bw/2),yy,bw,Math.max(1,plotY+plotH-yy));else r.rect(tx(p,i)-3,plotY+plotH-2,6,2);});}
  else series.forEach((s,si)=>{let prev=null;points.forEach((p,i)=>{const v=p[s.key];if(!Number.isFinite(v)){prev=null;return;}const xx=tx(p,i),yy=ty(v);if(prev&&(!validTime||!Number.isFinite(p.epochMs)||!Number.isFinite(prev.t)||p.epochMs-prev.t<=3600000*1.5))segment(r,prev.x,prev.y,xx,yy,si?2:3,!!si);r.rect(xx-2,yy-2,5,5);prev={x:xx,y:yy,t:p.epochMs};});});
  if(!showTimes)return;
  const labels=[...new Set([0,Math.round((points.length-1)/3),Math.round((points.length-1)*2/3),points.length-1])];let last=-Infinity;labels.forEach(i=>{const xx=tx(points[i],i),lx=Math.max(x,Math.min(x+width-75,xx-37));if(lx<last+79)return;last=lx;text(r,timeLabel(points[i].time),lx,plotY+plotH+4,75,18,14,false,'center');});
}
function legend(r,label,x,y,dotted=false){segment(r,x,y+9,x+34,y+9,3,dotted);text(r,label,x+44,y,Math.min(225,776-x-44),19,14);}
function stat(r,label,val,x,y,w){text(r,label,x,y,w,20,16);text(r,val,x,y+22,w,43,32,true);}
function temperaturePage(r,w){
  const p=samples(w),t=finite(p,'temperature'),pressure=finite(p,'pressure');
  stat(r,'Mini / Maxi · 24 h',t.length?`${temp(Math.min(...t))} / ${temp(Math.max(...t))}`:'—',24,104,235);
  stat(r,'Ressenti actuel',temp(w.current?.apparent),279,104,235);
  stat(r,'Pression prévue',pressure.length?value(pressure[0],'hPa'):'—',534,104,242);
  rule(r,177);legend(r,'Température',24,185);legend(r,'Ressenti',258,185,true);
  text(r,'Hachures : plage des modèles',492,185,284,19,14,false,'right');
  chart(r,p,[{key:'temperature'},{key:'apparent'}],213,109,{unit:'°',band:true,showTimes:false});
  rule(r,326);
  text(r,'PRESSION ATMOSPHÉRIQUE · hPa',24,331,425,20,16,true);
  if(pressure.length){
    const first=p[0]?.pressure,last=p.at(-1)?.pressure,delta=Number.isFinite(first)&&Number.isFinite(last)&&p.length>1?Math.round(last-first):null;
    const trend=delta===null?'':`Variation : ${delta>0?'+':''}${num(delta)} hPa`;
    text(r,trend,454,331,322,20,14,false,'right');
    // Keep at least 8 hPa of vertical range; align ticks to whole hPa.
    const bottom=Math.floor((Math.min(...pressure)-1)/2)*2,top=Math.ceil((Math.max(...pressure)+1)/2)*2;
    const step=Math.max(4,Math.ceil((top-bottom)/2)),mid=(bottom+top)/2;
    const lo=Math.floor(mid)-step,hi=Math.floor(mid)+step;
    chart(r,p,[{key:'pressure'}],357,91,{min:lo,max:hi,tickCount:2});
  }else text(r,'Pression indisponible',24,357,752,82,20,false,'center');
}
const sumComplete=(p,key)=>p.length===24&&p.every((x,i)=>Number.isFinite(x[key])&&(i===0||x.epochMs-p[i-1].epochMs===3600000))?p.reduce((s,x)=>s+x[key],0):null;
function rainWindPage(r,w){
  const p=samples(w),amount=finite(p,'precip'),gust=finite(p,'gust'),prob=finite(p,'rainProbability');
  stat(r,'Cumul prévu · 24 h',value(sumComplete(p,'precip'),'mm',1),24,103,238);
  stat(r,'Probabilité max.',prob.length?value(Math.max(...prob),'%'):'—',279,103,235);
  stat(r,'Rafale maximale',gust.length?value(Math.max(...gust),'km/h'):'—',534,103,242);
  rule(r,176);
  text(r,amount.length?'PRÉCIPITATIONS · mm/h':'PROBABILITÉ DE PRÉCIPITATIONS · %',24,181,752,20,16,true);
  chart(r,p,[{key:amount.length?'precip':'rainProbability'}],204,99,amount.length?{min:0,bars:true}:{min:0,max:100,unit:'%',bars:true});
  rule(r,306);legend(r,'Vent moyen',24,310);legend(r,'Rafales',260,310,true);
  const direction=p.find(x=>Number.isFinite(x.windDirection))?.windDirection,compass=['N','NE','E','SE','S','SO','O','NO'];
  text(r,Number.isFinite(direction)?`Direction prévue : ${compass[Math.round(direction/45)%8]}`:'Direction : —',512,310,264,19,14,false,'right');
  chart(r,p,[{key:'wind'},{key:'gust'}],334,112,{min:0,unit:''});
}
function agreementPage(r,w){
  const p=samples(w),confidence=w.days?.[0]?.confidence,models=(w.days?.[0]?.models||[]).slice(0,10);
  stat(r,'Convergence du jour',value(confidence,'%'),24,102,320);
  stat(r,'Modèles / familles',`${num(w.current?.modelCount)} / ${num(w.current?.familyCount)}`,432,102,344);
  if(Number.isFinite(confidence)){r.outline(24,166,320,8);r.rect(27,169,Math.round(314*Math.max(0,Math.min(100,confidence))/100),2);}
  rule(r,183);text(r,'ACCORD HORAIRE · 24 h',24,191,752,20,16,true);
  chart(r,p,[{key:'confidence'}],216,100,{min:0,max:100,unit:'%'});
  rule(r,315);text(r,'MAXIMA DU JOUR PAR MODÈLE',24,321,752,20,16,true);
  if(!models.length){text(r,'Comparaison des modèles indisponible',24,344,752,86,18);return;}
  const lo=Math.min(...models.map(m=>m.max)),hi=Math.max(...models.map(m=>m.max));
  const cols=2,rows=Math.ceil(models.length/cols),rowH=Math.min(25,Math.floor(92/rows));
  models.forEach((m,i)=>{const col=Math.floor(i/rows),j=i%rows,x=24+col*384,y=346+j*rowH;const barX=x+132;
    text(r,m.id,x,y,126,rowH,14,true);r.outline(barX,y+Math.floor((rowH-8)/2),148,8);r.rect(barX+2,y+Math.floor((rowH-8)/2)+2,Math.round(144*(hi===lo?.5:(m.max-lo)/(hi-lo))),4);text(r,temp(m.max),x+285,y,72,rowH,16,true,'right');});
  // No probability interpretation: range is a model spread, agreement is not reliability.
  text(r,'Maxima relatifs · convergence ≠ fiabilité',24,436,752,13,12);
}
const PHENOMENA={'1':'Vent violent','2':'Pluie-inondation','3':'Orages','4':'Crues','5':'Neige-verglas','6':'Canicule','7':'Grand froid','8':'Avalanches','9':'Vagues-submersion'};
const LEVELS=['','Verte','Jaune','Orange','Rouge'];
function vigilancePage(r,d,w,v){
  const enabled=d.modules.includes('vigilance'),known=enabled&&Number.isInteger(v?.level)&&v.level>=1&&v.level<=4,level=known?v.level:0;
  const label=known?`Vigilance ${LEVELS[level]}`:enabled?vigilanceLabel(v):'Désactivée';
  r.outline(24,103,752,100);r.rect(24,103,92,100,level>=3);r.outline(45,126,56,54);r.text(level>=3?'!':known?'i':'?',R(45,126,56,54),{size:40,bold:true,align:'center',black:level<3});
  text(r,label,120,112,636,47,40,true);text(r,v?.department&&known?`Département ${v.department} · niveau ${level}/4`:enabled?'Source officielle : Météo-France':'Module désactivé dans l’administration',120,163,636,24,18);
  if(!known){text(r,'Aucun niveau officiel disponible',24,221,752,36,24,true);text(r,'Consultez vigilance.meteofrance.fr pour les informations officielles.',24,270,752,30,18);return;}
  text(r,level===1?'Pas de vigilance particulière sur les périodes disponibles.':'PHÉNOMÈNES ET PÉRIODES DE VIGILANCE',24,216,752,25,18,true);
  const rows=[];for(const p of v.periods||[]){for(const f of p.phenomena||[]){for(const i of f.intervals||[])rows.push({name:PHENOMENA[f.id]||'Autre phénomène',level:i.colorId,from:i.beginTime,to:i.endTime,approx:i.timingApproximate});}}
  rows.sort((a,b)=>b.level-a.level||Date.parse(a.from)-Date.parse(b.from));
  const shown=rows.slice(0,4);shown.forEach((a,i)=>{const yy=248+i*37;rule(r,yy);text(r,a.name,24,yy+3,268,30,18,true);text(r,LEVELS[a.level]||'—',295,yy+3,95,30,16,true);text(r,`${a.approx?'~ ':''}${dateStamp(a.from,w.timezone)} – ${dateStamp(a.to,w.timezone)}`,400,yy+3,376,30,14,false,'right');});
  if(level>1&&!rows.length)text(r,'Détail des phénomènes indisponible.',24,252,752,38,18);
  if(rows.length>shown.length)text(r,`+ ${rows.length-shown.length} période(s) · consulter le bulletin officiel`,24,399,752,19,14);
  text(r,`Bulletin : ${dateStamp(v.updatedAt||v.checkedAt,w.timezone)} · vigilance.meteofrance.fr`,24,426,752,19,14);
}
const duration=m=>Number.isFinite(m)&&m>=0?`${Math.floor(m/60)} h ${String(Math.round(m%60)).padStart(2,'0')}`:'—';
function moonDisc(r,cx,cy,radius,fraction){
  if(!Number.isFinite(fraction))return;
  const cosine=Math.cos(2*Math.PI*fraction),waxing=fraction<.5;
  for(let dy=-radius;dy<=radius;dy++){const half=Math.sqrt(Math.max(0,radius*radius-dy*dy));for(let dx=-Math.floor(half);dx<=Math.floor(half);dx++){
    const dark=waxing?dx<cosine*half:dx>-cosine*half;
    if(dark||Math.abs(dx*dx+dy*dy-radius*radius)<radius*2.5)r.pixel(cx+dx,cy+dy);
  }}
}
// Local civil-time dial, not a solar altitude/azimuth simulation.
// The top represents noon, the bottom midnight; the dark sector is daylight.
const clockMinute=t=>{
  const m=/^\d{4}-\d{2}-\d{2}T(\d{2}):(\d{2})/.exec(String(t));
  if(!m||+m[1]>23||+m[2]>59)return null;
  return +m[1]*60+ +m[2];
};
const clockAngle=m=>(m-720)*Math.PI/720;
function polarOval(cx,cy,rx,ry,m){
  const a=clockAngle(m);return [cx+rx*Math.sin(a),cy-ry*Math.cos(a)];
}
function solarDial(r,day){
  const rise=clockMinute(day.sunrise),set=clockMinute(day.sunset),minutes=day.daylight;
  const valid=rise!==null&&set!==null&&rise!==set&&Number.isFinite(minutes)&&minutes>0&&minutes<1440;
  if(!valid){
    r.icon('CLEAR',R(174,142,52,52),52);
    text(r,'Durée du jour',24,207,350,24,16,false,'center');
    text(r,duration(minutes),24,232,350,43,32,true,'center');
    text(r,'Horaires solaires indisponibles',24,281,350,24,14,false,'center');
    return;
  }
  const cx=199,cy=211,rx=119,ry=70;
  const inDay=m=>rise<set?m>=rise&&m<=set:m>=rise||m<=set;
  // Rasterize the actual illuminated part of the 24-hour dial. The night is
  // a dotted fine outline, visually distinct on a 1-bit e-paper screen.
  for(let dy=-ry;dy<=ry;dy++)for(let dx=-rx;dx<=rx;dx++){
    const q=(dx/rx)**2+(dy/ry)**2;
    if(q>1)continue;
    const m=(Math.atan2(dx/rx,-dy/ry)*720/Math.PI+2160)%1440;
    if(inDay(m)){
      if((dx/(rx-10))**2+(dy/(ry-10))**2>=1)r.pixel(cx+dx,cy+dy);
    }else if((dx/(rx-2))**2+(dy/(ry-2))**2>=1&&Math.floor(m/16)%2===0)r.pixel(cx+dx,cy+dy);
  }
  // Twenty-four hour marks; cardinal marks are a little longer.
  for(let h=0;h<24;h++){
    const major=h%6===0,a=polarOval(cx,cy,rx+4,ry+4,h*60),b=polarOval(cx,cy,rx+(major?11:8),ry+(major?11:8),h*60);
    segment(r,...a,...b,major?2:1);
  }
  text(r,'12 h',172,112,54,17,14,false,'center');
  text(r,'6 h',24,201,43,19,14,false,'right');
  text(r,'18 h',337,201,37,19,14);
  text(r,'0 h',172,296,54,15,14,false,'center');
  // Solid rising/setting markers with white cores.
  for(const m of [rise,set]){
    const [x,y]=polarOval(cx,cy,rx-5,ry-5,m);
    for(let yy=-5;yy<=5;yy++)for(let xx=-5;xx<=5;xx++)if(xx*xx+yy*yy<=25)r.pixel(Math.round(x)+xx,Math.round(y)+yy,xx*xx+yy*yy>6);
  }
  // Sun symbol and dominant daylight duration remain inside the ring.
  r.icon('CLEAR',R(177,154,44,44),44);
  text(r,duration(minutes),91,197,216,40,40,true,'center');
  text(r,'Durée du jour',91,239,216,22,16,false,'center');
  text(r,'Jour',24,286,50,18,14);r.rect(65,293,20,5);
  text(r,'Nuit',315,286,59,18,14,false,'right');r.rect(319,295,4,1);r.rect(327,295,4,1);
}
function sunMoonPage(r,w){
  const day=w.days?.[0]||{},tomorrow=w.days?.[1]||{},moon=w.moon;
  text(r,'LE SOLEIL',24,105,360,25,20,true);text(r,'LA LUNE',428,105,348,25,20,true);
  r.rect(402,105,1,326);
  solarDial(r,day);
  // Large sunrise/sunset times, separated from the dial and secondary values.
  text(r,'Lever',24,313,165,18,14);text(r,timeLabel(day.sunrise),24,333,165,34,32,true);
  text(r,'Coucher',214,313,160,18,14,false,'right');text(r,timeLabel(day.sunset),214,333,160,34,32,true,'right');
  r.rect(24,373,350,1);
  text(r,'Ensoleillement prévu',24,379,214,21,16);text(r,Number.isFinite(day.sunshine)?(day.sunshineEstimated?'~ ':'')+duration(Math.round(day.sunshine*60)):'—',244,379,130,21,18,true,'right');
  const change=Number.isFinite(tomorrow.daylight)&&Number.isFinite(day.daylight)?tomorrow.daylight-day.daylight:null;
  text(r,'Variation demain',24,403,214,20,16);text(r,Number.isFinite(change)?`${change>0?'+':''}${change} min`:'—',244,403,130,20,18,true,'right');
  text(r,'UV maximal',24,427,214,20,16);text(r,num(day.uv,1),244,427,130,20,18,true,'right');
  if(moon){moonDisc(r,603,211,74,moon.fraction);text(r,moon.phase,428,293,348,36,28,true,'center');text(r,`Éclairage estimé : ${moon.illumination} %`,428,337,348,24,18,false,'center');text(r,`Âge : ~ ${num(moon.ageDays,1)} jours`,428,369,348,24,18,false,'center');text(r,'Phase calculée · cycle moyen',428,408,348,24,14,false,'center');}
  else text(r,'Phase lunaire indisponible',428,150,348,220,20,false,'center');
}
export function renderDisplayPage(d,w,v=null,telemetry=null,page='home'){
  if(page==='home')return renderDisplay(d,w,v,telemetry);
  if(!PAGE_IDS.includes(page))throw Error('INVALID_PAGE');
  const r=new Raster();pageHeader(r,d,w,page);
  if(page==='temperature')temperaturePage(r,w);else if(page==='rain-wind')rainWindPage(r,w);else if(page==='agreement')agreementPage(r,w);else if(page==='sun-moon')sunMoonPage(r,w);else vigilancePage(r,d,w,v);
  pageFooter(r,page==='vigilance'?{...w,generatedAt:v?.checkedAt||w.generatedAt}:w,page,page==='vigilance'?'Météo-France':page==='sun-moon'?'Open-Meteo · Lune estimée':'Open-Meteo');return r.bytes;
}

const crcTable=Uint32Array.from({length:256},(_,i)=>{for(let j=0;j<8;j++)i=i&1?0xedb88320^(i>>>1):i>>>1;return i>>>0;});
function chunk(type,data){const out=new Uint8Array(data.length+12),dv=new DataView(out.buffer);dv.setUint32(0,data.length);out.set(new TextEncoder().encode(type),4);out.set(data,8);let crc=0xffffffff;for(let i=4;i<out.length-4;i++)crc=crcTable[(crc^out[i])&255]^(crc>>>8);dv.setUint32(out.length-4,(crc^0xffffffff)>>>0);return out;}
export async function frameToPng(frame){if(frame.byteLength!==FRAME_BYTES)throw Error('INVALID_FRAME');const raw=new Uint8Array(101*480);for(let y=0;y<480;y++)raw.set(frame.subarray(y*100,y*100+100),y*101+1);const compressed=new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());const ihdr=new Uint8Array(13),dv=new DataView(ihdr.buffer);dv.setUint32(0,800);dv.setUint32(4,480);ihdr[8]=1;const chunks=[Uint8Array.of(137,80,78,71,13,10,26,10),chunk('IHDR',ihdr),chunk('IDAT',compressed),chunk('IEND',new Uint8Array())];const out=new Uint8Array(chunks.reduce((n,c)=>n+c.length,0));let pos=0;for(const c of chunks){out.set(c,pos);pos+=c.length;}return out;}
