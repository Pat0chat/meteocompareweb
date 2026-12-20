// Explanations use the forecast already collected by MeteoCompare, not observations.
// They deliberately describe expected/possible events, never issue official alerts.
const finite=Number.isFinite;
const hour=t=>typeof t==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(t)?t.slice(11,16).replace(':00',' h').replace(':',' h '):'';
export function weatherEvents(w){
  const points=(w.chart||[]).slice(0,24),events=[];
  const peak=(key)=>points.filter(p=>finite(p[key])).sort((a,b)=>b[key]-a[key])[0];
  const wet=points.find(p=>(finite(p.precip)&&p.precip>=.2)||(finite(p.rainProbability)&&p.rainProbability>=60));
  if(wet){const kind=String(wet.condition||'').includes('SNOW')?'Neige':wet.condition==='FREEZING_RAIN'?'Pluie verglaçante':'Précipitations';
    events.push({kind:'precip',text:`${kind} possibles${hour(wet.time)?' vers '+hour(wet.time):''}.`});}
  const gust=peak('gust');if(gust&&gust.gust>=40)events.push({kind:'wind',text:`Rafales prévues jusqu’à ${Math.round(gust.gust)} km/h${hour(gust.time)?' vers '+hour(gust.time):''}.`});
  const cold=points.filter(p=>finite(p.temperature)).sort((a,b)=>a.temperature-b.temperature)[0];if(cold&&cold.temperature<=0)events.push({kind:'cold',text:`Risque de gel (min. prévu ${Math.round(cold.temperature)}°).`});
  const warm=peak('temperature');if(warm&&warm.temperature>=30)events.push({kind:'heat',text:`Chaleur prévue jusqu’à ${Math.round(warm.temperature)}°.`});
  if(!events.length){
    const first=points.slice(0,6),covered=first.length===6&&first.every((p,i)=>finite(p.precip)&&finite(p.rainProbability)&&(i===0||p.epochMs-first[i-1].epochMs===3600000));
    if(covered)events.push({kind:'calm',text:'Pas de précipitations significatives prévues sur les 6 prochains créneaux.'});
    else if(points.some(p=>finite(p.temperature)||finite(p.precip)||finite(p.gust)))events.push({kind:'overview',text:'Consultez le détail horaire pour les prochaines évolutions.'});
    else events.push({kind:'missing',text:'Données horaires insuffisantes pour une synthèse.'});
  }
  return events;
}
// Mean lunation approximation: not an astronomical ephemeris. Reference new
// moon 2000-01-06 18:15 UTC (NASA RP 1349); mean synodic period 29.530588 d
// https://eclipse.gsfc.nasa.gov/phase/phasecat.html
const SYNODIC=29.530588,REFERENCE=Date.parse('2000-01-06T18:15:00Z');
const phases=['Nouvelle lune','Premier croissant','Premier quartier','Gibbeuse croissante','Pleine lune','Gibbeuse décroissante','Dernier quartier','Dernier croissant'];
export function moonEstimate(epoch){
  if(!finite(epoch))return null;
  const fraction=(((epoch-REFERENCE)/86400000/SYNODIC)%1+1)%1;
  return {fraction,ageDays:fraction*SYNODIC,illumination:Math.round((1-Math.cos(2*Math.PI*fraction))*50),phase:phases[Math.round(fraction*8)%8],waxing:fraction<.5};
}
