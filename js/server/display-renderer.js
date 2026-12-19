import { CONDITION_INFO } from '../models.js';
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
  text(r,longDate(w.today)+` · 1 / ${DISPLAY_PAGES.length}`,390,10,386,28,18,false,'right');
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
  const current=w.current||{},day=w.days?.[0]||{},left=24,large=h>=225,split=large?414:348,right=split+24,rightW=776-right;
  const titleH=20,footH=modules.has('confidence')||modules.has('uv')?29:0;
  text(r,showCurrent?'Conditions actuelles estimées':"Aujourd’hui",left,y,split-left-12,titleH,14);
  // The hero contains independent, bounded rectangles for icon, temperature, condition and apparent temperature.
  const bodyH=large?192:h-titleH-24,top=large?y+titleH+Math.floor((h-titleH-bodyH-28)/2):y+titleH,iconSize=large?184:112;
  const iconW=large?184:122,tempX=left+iconW+6,tempW=split-tempX-12;
  r.icon(showCurrent?current.condition:day.condition,R(left,top,iconW,bodyH),iconSize);
  const reading=showCurrent?temp(current.temperature):temp(day.max),size=large?100:76;
  text(r,reading,tempX,top,tempW,Math.max(48,bodyH-24),size,true);
  text(r,showCurrent?`Ressenti ${temp(current.apparent)}`:`Min. ${temp(day.min)}`,tempX,top+bodyH-23,tempW,22,18);
  text(r,condition(showCurrent?current.condition:day.condition),left,large?top+bodyH+4:y+h-24,split-left-12,22,20,true);
  r.rect(split,y+3,1,h-7);
  text(r,showCurrent?"AUJOURD’HUI":'DÉTAILS DU JOUR',right,y,rightW,20,16,true);
  const rows=[['Min. / Max.',`${temp(day.min)} / ${temp(day.max)}`],['Précipitations',value(day.precip,'mm',1)],['Vent',value(showCurrent?current.wind:day.wind,'km/h')],['Humidité',value(showCurrent?current.humidity:day.humidity,'%')]];
  detailRows(r,right,y+24,rightW,h-28-footH,rows);
  const b=badges(w,modules);
  if(b.length){const yy=y+h-26;r.outline(right,yy,rightW,26);const models=modelLabel(w);const a=[b[0],models,...b.slice(1)].filter(Boolean).join(' · ');text(r,a,right+10,yy+2,rightW-20,22,14);}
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
      const groupW=Math.min(cw-8,100),gx=x+Math.floor((cw-groupW)/2),timeH=17,lineH=rowH-timeH-2;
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
    // Reserve fixed, non-overlapping bands; grow the hero only when other modules are absent.
    const heroH=showHourly&&showDaily?157:showHourly||showDaily?194:available-8;
    hero(r,w,modules,top,heroH,showCurrent);
    let y=top+heroH+8;
    if(showHourly&&showDaily){rule(r,y);hourly(r,w,y+2,84);y+=88;rule(r,y);daily(r,w,y+2,bottom-y-2);}
    else if(showHourly){rule(r,y);hourly(r,w,y+2,bottom-y-2,true);}
    else if(showDaily){rule(r,y);daily(r,w,y+2,bottom-y-2);}
  }else if(showHourly){
    const info=badges(w,modules),h=info.length?available-36:available;
    hourly(r,w,top,h,true);
    if(info.length){rule(r,bottom-34);text(r,info.join('  ·  '),24,bottom-30,752,25,16,false,'center');}
  }
  footer(r,w,modules,v,telemetry);return r.bytes;
}
// Secondary pages share the same 1-bit renderer, artwork and bounded text boxes.
const PAGE_TITLES={temperature:'Températures', 'rain-wind':'Pluie et vent',agreement:'Convergence des modèles',vigilance:'Vigilance Météo-France'};
const PAGE_IDS=DISPLAY_PAGES.map(p=>p.id);
function pageHeader(r,d,w,page){
  text(r,'MeteoCompare',24,10,350,28,24,true);text(r,longDate(w.today),390,10,386,28,18,false,'right');r.rect(24,46,752,2);
  text(r,PAGE_TITLES[page],24,55,520,39,32,true);text(r,d.city.name,552,60,224,28,18,false,'right');
}
function pageFooter(r,w,page,source='Open-Meteo'){
  rule(r,451);text(r,`Actualisé ${dateStamp(w.generatedAt,w.timezone)} · ${source}`,24,455,485,20,12);
  text(r,`${PAGE_IDS.indexOf(page)+1} / ${PAGE_IDS.length}  ·  Gauche / Milieu`,515,455,261,20,14,true,'right');
}
function segment(r,x0,y0,x1,y1,width=2,dotted=false){const steps=Math.max(Math.abs(x1-x0),Math.abs(y1-y0),1);for(let i=0;i<=steps;i++){if(dotted&&Math.floor(i/5)%2)continue;r.rect(Math.round(x0+(x1-x0)*i/steps),Math.round(y0+(y1-y0)*i/steps),width,width);}}
const finite=(points,key)=>points.map(p=>p[key]).filter(Number.isFinite);
function samples(w){return (w.chart||[]).slice(0,24);}
function chart(r,points,series,y,h,{min=null,max=null,unit='',bars=false}={}){
  const all=series.flatMap(s=>finite(points,s.key));
  if(!all.length){text(r,'Données indisponibles',24,y,752,h,20,false,'center');return;}
  const x=88,width=676,plotY=y+8,plotH=h-35;
  let lo=min??Math.floor(Math.min(...all)),hi=max??Math.ceil(Math.max(...all));if(hi<=lo){if(min===null)lo-=1;hi=lo+Math.max(1,hi-lo+1);}
  const start=points[0]?.epochMs,end=points.at(-1)?.epochMs,validTime=Number.isFinite(start)&&Number.isFinite(end)&&end>start;
  const tx=(p,i)=>x+Math.round(10+(width-20)*(validTime&&Number.isFinite(p.epochMs)?(p.epochMs-start)/(end-start):i/Math.max(1,points.length-1)));
  const ty=v=>plotY+Math.round((hi-Math.max(lo,Math.min(hi,v)))/(hi-lo)*(plotH-2));
  for(let i=0;i<=3;i++){const val=hi-(hi-lo)*i/3,yy=ty(val);text(r,`${num(val,hi-lo<3?1:0)}${unit}`,24,yy-9,55,18,14,false,'right');for(let j=x;j<x+width;j+=8)r.rect(j,yy,3,1);}
  r.rect(x,plotY+plotH,width,1);
  if(bars){const bw=Math.min(32,Math.max(5,Math.floor((width-20)/Math.max(1,points.length)*.62)));points.forEach((p,i)=>{const v=p[series[0].key];if(!Number.isFinite(v))return;const yy=ty(v);if(v>lo)r.rect(tx(p,i)-Math.floor(bw/2),yy,bw,Math.max(1,plotY+plotH-yy));else r.rect(tx(p,i)-3,plotY+plotH-2,6,2);});}
  else series.forEach((s,si)=>{let prev=null;points.forEach((p,i)=>{const v=p[s.key];if(!Number.isFinite(v)){prev=null;return;}const xx=tx(p,i),yy=ty(v);if(prev&&(!validTime||!Number.isFinite(p.epochMs)||!Number.isFinite(prev.t)||p.epochMs-prev.t<=3600000*1.5))segment(r,prev.x,prev.y,xx,yy,si?2:3,!!si);r.rect(xx-2,yy-2,5,5);prev={x:xx,y:yy,t:p.epochMs};});});
  const labels=[...new Set([0,Math.round((points.length-1)/3),Math.round((points.length-1)*2/3),points.length-1])];let last=-Infinity;labels.forEach(i=>{const xx=tx(points[i],i),lx=Math.max(x,Math.min(x+width-75,xx-37));if(lx<last+79)return;last=lx;text(r,timeLabel(points[i].time),lx,plotY+plotH+4,75,18,14,false,'center');});
}
function legend(r,label,x,y,dotted=false){segment(r,x,y+9,x+34,y+9,3,dotted);text(r,label,x+44,y,Math.min(225,776-x-44),19,14);}
function stat(r,label,val,x,y,w){text(r,label,x,y,w,20,16);text(r,val,x,y+22,w,43,32,true);}
function temperaturePage(r,w){const p=samples(w),t=finite(p,'temperature');stat(r,'Minimum prévu',t.length?temp(Math.min(...t)):'—',24,108,235);stat(r,'Maximum prévu',t.length?temp(Math.max(...t)):'—',279,108,235);stat(r,'Ressenti actuel',temp(w.current?.apparent),534,108,242);rule(r,183);legend(r,'Température',24,192);legend(r,'Ressenti',300,192,true);text(r,'24 h à venir',620,192,156,19,14,false,'right');chart(r,p,[{key:'temperature'},{key:'apparent'}],220,209,{unit:'°'});}
function rainWindPage(r,w){const p=samples(w),hasAmount=finite(p,'precip').length>0; text(r,hasAmount?'PRÉCIPITATIONS ATTENDUES · mm par heure · 24 h':'PROBABILITÉ DE PLUIE · 24 h',24,103,752,23,18,true);chart(r,p,[{key:hasAmount?'precip':'rainProbability'}],130,128,hasAmount?{min:0,bars:true}:{min:0,max:100,unit:'%',bars:true});rule(r,269);text(r,'VENT · km/h · 24 h',24,277,225,20,18,true);legend(r,'Vent',291,277);legend(r,'Rafales',535,277,true);chart(r,p,[{key:'wind'},{key:'gust'}],305,130,{min:0});}
function agreementPage(r,w){const p=samples(w);stat(r,'Convergence du jour',value(w.days?.[0]?.confidence,'%'),24,108,330);stat(r,'Modèles / familles',`${num(w.current?.modelCount)} / ${num(w.current?.familyCount)}`,390,108,386);rule(r,183);text(r,'ÉVOLUTION HORAIRE DE LA CONVERGENCE · 24 h',24,193,752,23,18,true);chart(r,p,[{key:'confidence'}],221,174,{min:0,max:100,unit:'%'});text(r,'L’accord des modèles ne garantit pas la fiabilité de la prévision.',24,408,752,25,16);}
const PHENOMENA={'1':'Vent violent','2':'Pluie-inondation','3':'Orages','4':'Crues','5':'Neige-verglas','6':'Canicule','7':'Grand froid','8':'Avalanches','9':'Vagues-submersion'};
const LEVELS=['','Verte','Jaune','Orange','Rouge'];
function vigilancePage(r,d,w,v){
  const enabled=d.modules.includes('vigilance'),known=enabled&&Number.isInteger(v?.level)&&v.level>=1&&v.level<=4,level=known?v.level:0;
  const label=known?`Vigilance ${LEVELS[level]}`:enabled?vigilanceLabel(v):'Désactivée';
  r.outline(24,103,752,100);if(level>=3){r.rect(24,103,8,100);r.outline(45,126,56,54);text(r,'!',45,126,56,54,40,true,'center');}else{r.outline(45,126,56,54);text(r,known?'i':'?',45,126,56,54,32,true,'center');}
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
export function renderDisplayPage(d,w,v=null,telemetry=null,page='home'){
  if(page==='home')return renderDisplay(d,w,v,telemetry);
  if(!PAGE_IDS.includes(page))throw Error('INVALID_PAGE');
  const r=new Raster();pageHeader(r,d,w,page);
  if(page==='temperature')temperaturePage(r,w);else if(page==='rain-wind')rainWindPage(r,w);else if(page==='agreement')agreementPage(r,w);else vigilancePage(r,d,w,v);
  pageFooter(r,page==='vigilance'?{...w,generatedAt:v?.checkedAt||w.generatedAt}:w,page,page==='vigilance'?'Météo-France':'Open-Meteo');return r.bytes;
}

const crcTable=Uint32Array.from({length:256},(_,i)=>{for(let j=0;j<8;j++)i=i&1?0xedb88320^(i>>>1):i>>>1;return i>>>0;});
function chunk(type,data){const out=new Uint8Array(data.length+12),dv=new DataView(out.buffer);dv.setUint32(0,data.length);out.set(new TextEncoder().encode(type),4);out.set(data,8);let crc=0xffffffff;for(let i=4;i<out.length-4;i++)crc=crcTable[(crc^out[i])&255]^(crc>>>8);dv.setUint32(out.length-4,(crc^0xffffffff)>>>0);return out;}
export async function frameToPng(frame){if(frame.byteLength!==FRAME_BYTES)throw Error('INVALID_FRAME');const raw=new Uint8Array(101*480);for(let y=0;y<480;y++)raw.set(frame.subarray(y*100,y*100+100),y*101+1);const compressed=new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());const ihdr=new Uint8Array(13),dv=new DataView(ihdr.buffer);dv.setUint32(0,800);dv.setUint32(4,480);ihdr[8]=1;const chunks=[Uint8Array.of(137,80,78,71,13,10,26,10),chunk('IHDR',ihdr),chunk('IDAT',compressed),chunk('IEND',new Uint8Array())];const out=new Uint8Array(chunks.reduce((n,c)=>n+c.length,0));let pos=0;for(const c of chunks){out.set(c,pos);pos+=c.length;}return out;}
