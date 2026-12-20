import { DEFAULT_MODEL_IDS, WEATHER_MODELS } from '../models.js';
import { FORECAST_ENGINES, DEFAULT_FORECAST_ENGINE } from '../forecast-engines.js';
import { normalizeCity } from '../data/contracts.js';
export const DISPLAY_PAGES=Object.freeze([{id:'home',label:'Synthèse'},{id:'temperature',label:'Météogramme'},{id:'rain-wind',label:'Pluie et vent'},{id:'agreement',label:'Convergence'},{id:'vigilance',label:'Vigilance'},{id:'sun-moon',label:'Soleil et Lune'}]);
// The v1 firmware contract must never change order or size.
export const LEGACY_DISPLAY_PAGES=Object.freeze(DISPLAY_PAGES.slice(0,5));
export const DEFAULT_PAGES=Object.freeze(DISPLAY_PAGES.map(p=>p.id));
export const displayPages=d=>d.pages??[...DEFAULT_PAGES];
export const DISPLAY_MODULES=['current','hourly','daily','confidence','vigilance','uv'];
export const DISPLAY_DEFAULTS={modelIds:DEFAULT_MODEL_IDS,engine:DEFAULT_FORECAST_ENGINE,interval:30,layout:'complete',modules:['current','hourly','daily','confidence','vigilance'],enabled:true,pages:DEFAULT_PAGES};
export const DISPLAY_META={models:WEATHER_MODELS.map(({id,name})=>({id,name})),engines:FORECAST_ENGINES,defaults:DISPLAY_DEFAULTS,pages:DISPLAY_PAGES};
export function validateDisplay(input){
  const name=typeof input?.name==='string'?input.name.trim():''; if(!name||name.length>80)throw Error('INVALID_NAME');
  const c=input.city; if(!c||typeof c.latitude!=='number'||typeof c.longitude!=='number'||typeof c.name!=='string'||!c.name.trim())throw Error('INVALID_CITY');
  const city=normalizeCity({id:String(c.id||'').slice(0,100),name:c.name.trim().slice(0,100),latitude:c.latitude,longitude:c.longitude,timezone:c.timezone, ...Object.fromEntries(['admin1','admin2','admin3','admin4','country','countryCode','departmentCode'].map(k=>[k,String(c[k]||'').slice(0,100)])),postcodes:Array.isArray(c.postcodes)?c.postcodes.filter(x=>typeof x==='string').slice(0,12).map(x=>x.slice(0,16)):[]});
  if(!city||!city.timezone)throw Error('INVALID_CITY');
  if(input.modelIds!=null&&!Array.isArray(input.modelIds)||input.modules!=null&&!Array.isArray(input.modules)||input.enabled!=null&&typeof input.enabled!=='boolean')throw Error('INVALID_SETTINGS');
  const modelIds=[...new Set(input.modelIds??DISPLAY_DEFAULTS.modelIds)];if(!modelIds.length||modelIds.length>10||!modelIds.every(id=>WEATHER_MODELS.some(m=>m.id===id)))throw Error('INVALID_MODELS');modelIds.sort();
  const pages=input.pages??DEFAULT_PAGES;
  if(!Array.isArray(pages)||!pages.length||pages.length>DISPLAY_PAGES.length||new Set(pages).size!==pages.length||!pages.every(id=>DEFAULT_PAGES.includes(id)))throw Error('INVALID_PAGES');
  const engine=input.engine??DISPLAY_DEFAULTS.engine,interval=input.interval??30,layout=input.layout??'complete',modules=[...new Set(input.modules??DISPLAY_DEFAULTS.modules)];
  if(!FORECAST_ENGINES.includes(engine)||![30,60,120,180,360].includes(interval)||!['complete','simple','hourly'].includes(layout)||!modules.length||!modules.every(x=>DISPLAY_MODULES.includes(x))||!modules.some(x=>['current','daily','hourly'].includes(x)))throw Error('INVALID_SETTINGS');
  if(layout==='simple'&&!modules.includes('current')&&!modules.includes('daily')||layout==='hourly'&&!modules.includes('hourly'))throw Error('INVALID_LAYOUT_MODULES');
  return {name,city,modelIds,engine,interval,layout,modules,pages:[...pages],enabled:input.enabled!==false};
}
export function weatherKey(d){return JSON.stringify([d.city.latitude,d.city.longitude,d.city.timezone,[...d.modelIds].sort(),d.engine]);}
export const publicDisplay=({tokenHash,...d})=>({...d,pages:displayPages(d)});
