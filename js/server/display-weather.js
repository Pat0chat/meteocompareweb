import { fetchForecast } from '../api.js';
import { currentConditions,aggregateDay,buildTimelinePoints,cityToday,addDays } from '../domain.js';
import { uvMaxForDate } from '../uv.js';
import { resolveFrenchDepartment } from '../features/vigilance.js';
import { vigilanceDepartmentPayload } from './vigilance-shared.js';
// Keep up to eight consecutive hourly slots; never invent forecasts for missing hours.
export function displayHourlyPoints(chart){
  const start=chart[0]?.epochMs;
  return chart.filter(p=>!Number.isFinite(start)||!Number.isFinite(p.epochMs)||p.epochMs<start+8*3600000).slice(0,8);
}
export function summarizeForecast(forecast,d,now=new Date()){
  const timezone=forecast.city?.timezone||forecast.timezone||d.city.timezone, today=cityToday(timezone,now),options={forecastEngine:d.engine};
  const current=currentConditions(forecast,now,options);
  const days=Array.from({length:6},(_,i)=>{const a=aggregateDay(forecast,addDays(today,i),options);return {date:a.date,min:a.tempMin,max:a.tempMax,condition:a.condition,precip:a.precip,wind:a.wind,humidity:a.humidity,confidence:a.confidence?.overallPercent??null,uv:uvMaxForDate(forecast,a.date)};});
  const timeline=buildTimelinePoints(forecast,'HOURLY',now,{...options,hourlyHorizonHours:24});
  const point=p=>({time:p.timestamp||p.key,epochMs:p.epochMs,temperature:p.temperatureC,apparent:p.apparentTemperatureC,condition:p.condition,precip:p.precipitationMm,rainProbability:p.precipitationPercent,wind:p.windKmh,gust:p.windGustKmh,confidence:p.convergencePercent});
  const chart=timeline.slice(0,24).map(point),hourly=displayHourlyPoints(chart);
  if(!Number.isFinite(current.temperature)&&!days.some(x=>Number.isFinite(x.min)||Number.isFinite(x.max))&&!hourly.some(x=>Number.isFinite(x.temperature)))throw Error('NO_USABLE_DATA');
  return {generatedAt:now.toISOString(),fetchedAt:forecast.fetchedAt||now.toISOString(),timezone,today,current:{temperature:current.temperature,apparent:current.apparentTemperature,humidity:current.humidity,wind:current.wind,condition:current.condition,modelCount:current.modelCount,familyCount:current.familyCount},days,hourly,chart,engine:d.engine};
}
export async function collectDisplayWeather(d,previous){const f=await fetchForecast(d.city,d.modelIds,7,previous?.uvCache);return {...summarizeForecast(f,d),uvCache:{uv:f.uv,uvFetchedAt:f.uvFetchedAt,uvRequestKey:f.uvRequestKey,uvForecastDays:f.uvForecastDays}};}
export async function collectDisplayVigilance(d,env){
  if(!d.modules.includes('vigilance'))return null;
  try{const dep=await resolveFrenchDepartment(d.city);if(!dep.supported)return {label:'HORS COUVERTURE'};if(!env.VIGILANCE_CACHE||!env.METEOFRANCE_API_KEY)return {label:'NON CONFIGUREE'};const b=env.VIGILANCE_CACHE,stub=b.getByName?b.getByName('global'):b.get(b.idFromName('global'));const r=await stub.fetch('https://vigilance-cache.internal/carte');if(!r.ok)throw Error();const v=vigilanceDepartmentPayload((await r.json()).data,dep.code);const active=v.periods.filter(p=>Date.parse(p.endTime)>Date.now());if(!active.length)throw Error();const level=Math.max(...active.map(x=>x.maxColorId));return {label:['','VERTE','JAUNE','ORANGE','ROUGE'][level]||'INDISPONIBLE',level,department:dep.code,updatedAt:v.updateTime||v.productDatetime||null,checkedAt:new Date().toISOString(),periods:active.slice(0,2).map(p=>({beginTime:p.beginTime,endTime:p.endTime,maxColorId:p.maxColorId,phenomena:p.phenomena.filter(x=>x.maxColorId>=2).map(x=>({id:x.id,maxColorId:x.maxColorId,intervals:x.intervals.filter(i=>i.colorId>=2&&Date.parse(i.endTime)>Date.now()).slice(0,4)}))}))};}catch{return {label:'INDISPONIBLE'};}
}
