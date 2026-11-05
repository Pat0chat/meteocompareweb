import { selectedModels, biasLeadDaysForModel } from './models.js';
import { normalizeBatchedForecast, hourlySeriesHealth } from './data/forecast-normalizer.js';
import { normalizeCity, normalizeForecastPayload } from './data/contracts.js';
export { normalizeBatchedForecast, hourlySeriesHealth, sanitizeIncompleteFutureDaily } from './data/forecast-normalizer.js';
import { fetchOpenMeteoJson } from './api-budget.js';
import { normalizeUvForecast } from './uv.js';
import { getUvForecastCached } from './uv-cache.js';
import { NETWORK_ENDPOINTS } from './network-config.js';

const { forecast:FORECAST_URL, geocoding:GEOCODING_URL, archive:ARCHIVE_URL, previousRuns:PREVIOUS_RUNS_URL } = NETWORK_ENDPOINTS.openMeteo;

const HOURLY_VARS = [
  'temperature_2m','apparent_temperature','dew_point_2m','relative_humidity_2m','pressure_msl','precipitation','precipitation_probability','cloud_cover','cloud_cover_low','cloud_cover_mid','cloud_cover_high',
  'wind_speed_10m','wind_direction_10m','wind_gusts_10m','weather_code','sunshine_duration'
].join(',');
const DAILY_VARS = [
  'temperature_2m_max','temperature_2m_min','apparent_temperature_max','apparent_temperature_min','pressure_msl_mean','pressure_msl_min','pressure_msl_max','precipitation_sum','precipitation_probability_max',
  'wind_speed_10m_max','wind_gusts_10m_max','wind_direction_10m_dominant','weather_code','sunrise','sunset','sunshine_duration'
].join(',');

async function fetchJson(url, timeoutMs=30000, externalSignal=null, category='other', cacheTtlMs=0) {
  return fetchOpenMeteoJson(url,{timeoutMs,signal:externalSignal,category,cacheTtlMs,dedupe:!externalSignal});
}
function requireCity(city){const latitude=Number(city?.latitude),longitude=Number(city?.longitude);if(Number.isFinite(latitude)&&latitude>=-90&&latitude<=90&&Number.isFinite(longitude)&&longitude>=-180&&longitude<=180)return {...city,latitude,longitude};const err=new Error('INVALID_CITY');err.code='INVALID_CITY';throw err;}
function withCityCoordinates(url,city){url.searchParams.set('latitude',String(city.latitude));url.searchParams.set('longitude',String(city.longitude));return url;}


// Keep the geocoder's individual locality records: two places can have the
// same name and region while being kilometres apart. Only merge records that
// refer to effectively the same coordinates and administrative hierarchy.
function placePart(value){return String(value||'').trim().normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase().replace(/\s+/g,' ');}
function sameSearchPlace(a,b){
  if(a.id===b.id)return true;
  if(placePart(a.name)!==placePart(b.name)||placePart(a.countryCode||a.country)!==placePart(b.countryCode||b.country))return false;
  if(Math.abs(a.latitude-b.latitude)>0.0005||Math.abs(a.longitude-b.longitude)>0.0005)return false;
  return ['admin1','admin2','admin3','admin4'].every(key=>!a[key]||!b[key]||placePart(a[key])===placePart(b[key]));
}
export function normalizeGeocodingResults(results, limit=10){
  const unique=[];
  for(const r of Array.isArray(results)?results:[]){
    const c=normalizeCity({
      id:r?.id, name:r?.name, admin1:r?.admin1||'', admin2:r?.admin2||'',
      admin3:r?.admin3||'', admin4:r?.admin4||'', country:r?.country||'',
      countryCode:r?.country_code||'', postcodes:r?.postcodes,
      latitude:r?.latitude, longitude:r?.longitude, timezone:r?.timezone||null,
    });
    if(c&&!unique.some(prior=>sameSearchPlace(prior,c)))unique.push(c);
    if(unique.length>=limit)break;
  }
  return unique;
}
function citySearchBaseLocation(city){
  const seen=new Set([placePart(city?.name)]);
  const parts=[];
  // Geocoded favorites carry admin1–4. Static/older cities may instead
  // provide department and region: show these without repeating equivalents.
  for(const item of [city?.admin4,city?.admin3,city?.admin2,city?.department,city?.admin1,city?.region,city?.country]){
    const value=String(item||'').trim(),key=placePart(value);
    if(!key||seen.has(key))continue;
    parts.push(value);seen.add(key);
  }
  return parts.join(', ');
}
function citySearchCoordinates(city){
  const lat=Number(city?.latitude),lon=Number(city?.longitude);
  if(!Number.isFinite(lat)||!Number.isFinite(lon))return '';
  return `${lat.toFixed(4)}°, ${lon.toFixed(4)}°`;
}
// When the available administrative fields are still identical, show the
// coordinates rather than implying that different locations are duplicates.
export function citySearchLocationLabel(city, results=[]){
  const base=citySearchBaseLocation(city),name=placePart(city?.name);
  const ambiguous=(results||[]).some(other=>other!==city&&String(other?.id)!==String(city?.id)&&placePart(other?.name)===name&&citySearchBaseLocation(other)===base);
  if(!ambiguous)return base||citySearchCoordinates(city);
  const postcodes=Array.isArray(city?.postcodes)?city.postcodes.filter(Boolean):[];
  const postcode=postcodes.length===1&&!(results||[]).some(other=>other!==city&&placePart(other?.name)===name&&citySearchBaseLocation(other)===base&&other?.postcodes?.includes(postcodes[0]))?postcodes[0]:'';
  const identifier=postcode||citySearchCoordinates(city);
  return [base,identifier].filter(Boolean).join(' · ');
}

export async function searchCities(query, language='fr', signal=null) {
  const u = new URL(GEOCODING_URL);
  u.searchParams.set('name', query);
  // Fetch a few extra candidates so genuine duplicates do not crowd out other
  // localities in the ten results displayed to the user.
  u.searchParams.set('count','20');
  u.searchParams.set('language', language || 'fr');
  u.searchParams.set('format','json');
  const data = await fetchJson(u,30000,signal,'geocoding',5*60_000);
  return normalizeGeocodingResults(data?.results);
}

function forecastUrl(city, models, forecastDays, forecastHours, includeDaily=true, includeAtmospheric=true, includeSunshine=true) {
  const u = withCityCoordinates(new URL(FORECAST_URL),city);
  u.searchParams.set('models', models.map(m=>m.apiKey).join(','));
  u.searchParams.set('hourly',HOURLY_VARS.split(',').filter(key=>(includeAtmospheric||!['dew_point_2m','relative_humidity_2m'].includes(key))&&(includeSunshine||key!=='sunshine_duration')).join(','));
  if (includeDaily) u.searchParams.set('daily',includeSunshine?DAILY_VARS:DAILY_VARS.split(',').filter(key=>key!=='sunshine_duration').join(','));
  u.searchParams.set('timezone', city.timezone || 'auto');
  u.searchParams.set('forecast_days', String(Math.max(1, forecastDays)));
  // A rolling hourly window avoids losing most of short regional models late in
  // the civil day. Daily fields stay calendar based via forecast_days.
  u.searchParams.set('forecast_hours', String(Math.max(1, forecastHours)));
  u.searchParams.set('wind_speed_unit','kmh');
  u.searchParams.set('temperature_unit','celsius');
  u.searchParams.set('precipitation_unit','mm');
  return u;
}

async function fetchUvForecast(city, forecastDays) {
  // Best-match UV is deliberately fetched separately: regional weather models
  // do not uniformly expose UV and must not be discarded for that reason.
  const url=withCityCoordinates(new URL(FORECAST_URL),city);
  url.searchParams.set('hourly','uv_index');
  url.searchParams.set('daily','uv_index_max');
  url.searchParams.set('timezone',city.timezone||'auto');
  url.searchParams.set('forecast_days',String(forecastDays));
  url.searchParams.set('forecast_hours',String(forecastDays*24));
  return normalizeUvForecast(await fetchJson(url,30000,null,'forecast'));
}

function modelRecoveryHours(model, requestedHours) {
  return Math.max(1, Math.min(requestedHours, model.recoveryRequestHours || model.horizonHours || model.maxForecastDays*24));
}

async function fetchModelGroup(city, models, forecastDays, forecastHours, includeAtmospheric=true, includeSunshine=true) {
  const raw=await fetchJson(forecastUrl(city,models,forecastDays,forecastHours,true,includeAtmospheric,includeSunshine),30000,null,'forecast');
  return normalizeBatchedForecast(raw,city,models,forecastHours);
}
function isModelSelectionFailure(error){return error?.code==='OPEN_METEO_ERROR'||(error?.code==='HTTP_ERROR'&&Number(error.status)>=400&&Number(error.status)<500&&![408,429].includes(Number(error.status)));}
function modelRequestError(error){return error?.code==='HTTP_ERROR'?`HTTP_${error.status||'ERROR'}`:(error?.code||'MODEL_UNAVAILABLE');}
async function isolateRejectedModelGroup(city,models,forecastDays,forecastHours,error){
  if(models.length===1){
    // Some regional model APIs may reject an optional atmospheric variable.
    // Preserve the original weather forecast instead of silently losing that model.
    try{return {parts:[await fetchModelGroup(city,models,forecastDays,forecastHours,true,false)],errors:{}};}
    catch(sunshineError){
      if(!isModelSelectionFailure(sunshineError))throw sunshineError;
      try{return {parts:[await fetchModelGroup(city,models,forecastDays,forecastHours,false,false)],errors:{}};}
      catch(fallbackError){return {parts:[],errors:{[models[0].id]:modelRequestError(fallbackError)}};}
    }
  }
  const middle=Math.ceil(models.length/2),left=models.slice(0,middle),right=models.slice(middle);
  const [a,b]=await Promise.all([fetchModelGroupResilient(city,left,forecastDays,forecastHours),fetchModelGroupResilient(city,right,forecastDays,forecastHours)]);
  return {parts:[...a.parts,...b.parts],errors:{...a.errors,...b.errors}};
}
async function fetchModelGroupResilient(city,models,forecastDays,forecastHours){
  try{return {parts:[await fetchModelGroup(city,models,forecastDays,forecastHours)],errors:{}};}
  catch(error){if(!isModelSelectionFailure(error))throw error;return isolateRejectedModelGroup(city,models,forecastDays,forecastHours,error);}
}
function mergeForecastParts(city,models,parts,isolatedErrors={}){
  if(!parts.length){const error=new Error('NO_USABLE_MODELS');error.code='NO_USABLE_MODELS';throw error;}
  const seriesByModel={},modelMeta={},errors={...isolatedErrors};let fetchedAt=0,timezone=city.timezone||'UTC',resolvedCity=city;
  for(const part of parts){Object.assign(seriesByModel,part.seriesByModel||{});Object.assign(modelMeta,part.modelMeta||{});Object.assign(errors,part.errors||{});const stamp=Date.parse(part.fetchedAt||'');if(Number.isFinite(stamp))fetchedAt=Math.max(fetchedAt,stamp);if(part.timezone)timezone=part.timezone;if(part.city)resolvedCity=part.city;}
  const merged={city:{...resolvedCity,timezone:resolvedCity?.timezone||timezone},timezone,seriesByModel,modelMeta,errors,requestedModelIds:models.map(model=>model.id),fetchedAt:new Date(fetchedAt||Date.now()).toISOString()};
  const normalized=normalizeForecastPayload(merged,{cityId:city.id});if(!normalized){const error=new Error('NORMALIZED_FORECAST_CONTRACT_FAILED');error.code='NORMALIZED_FORECAST_CONTRACT_FAILED';throw error;}return normalized;
}

export async function fetchForecast(city, enabledModelIds, requestedDays=7, previousForecast=null) {
  city=requireCity(city);city=normalizeCity(city);if(!city){const err=new Error('INVALID_CITY');err.code='INVALID_CITY';throw err;}
  const models = selectedModels(enabledModelIds);
  if (!models.length) { const err=new Error('NO_MODELS_ENABLED'); err.code='NO_MODELS_ENABLED'; throw err; }
  const maxDays = Math.max(1, Math.min(Math.max(...models.map(m=>m.maxForecastDays)), requestedDays));
  const requestHours=maxDays*24;
  let normalized;
  try{normalized=await fetchModelGroup(city,models,maxDays,requestHours);}
  catch(error){
    if(!isModelSelectionFailure(error))throw error;
    // Sunshine is not yet exposed by every regional provider. Retrying the
    // *whole* batch without this optional variable avoids splitting dozens
    // of healthy models into individual API calls (and preserves old data).
    try{normalized=await fetchModelGroup(city,models,maxDays,requestHours,true,false);}
    catch(withoutSunshineError){
      if(!isModelSelectionFailure(withoutSunshineError))throw withoutSunshineError;
      const fallback=await isolateRejectedModelGroup(city,models,maxDays,requestHours,withoutSunshineError);
      normalized=mergeForecastParts(city,models,fallback.parts,fallback.errors);
    }
  }

  // Multi-model payloads can occasionally contain a severely truncated series
  // for an otherwise available model. Detect this generically for every model
  // using temperature + precipitation + wind, then retry only the suspicious
  // cohort in one smaller request. Missing regional models are *not* retried:
  // they are normally outside their geographic domain.
  const suspicious=models.filter(m=>normalized.seriesByModel[m.id]&&normalized.modelMeta[m.id]?.hourlyHealth?.degraded);
  if(suspicious.length){
    const recoveryHours=Math.max(...suspicious.map(m=>modelRecoveryHours(m,requestHours)));
    const recoveryDays=Math.max(1,Math.min(requestedDays,Math.max(...suspicious.map(m=>m.maxForecastDays)),Math.ceil(recoveryHours/24)));
    try{
      const recovery=await fetchModelGroup(city,suspicious,recoveryDays,recoveryHours);
      for(const model of suspicious){
        const id=model.id,beforeMeta=normalized.modelMeta[id],afterMeta=recovery.modelMeta[id],before=beforeMeta?.hourlyHealth,after=afterMeta?.hourlyHealth;
        if(beforeMeta)beforeMeta.recoveryAttempted=true;
        if(recovery.seriesByModel[id]&&after&&(!before||after.score>before.score)){
          const replacement=recovery.seriesByModel[id],current=normalized.seriesByModel[id];
          normalized.seriesByModel[id]={...replacement,daily:replacement?.daily?.dates?.length?replacement.daily:current.daily};
          normalized.modelMeta[id]={...afterMeta,recoveryAttempted:true,recoveredFromBatch:true,healthBefore:before||null};
        }
      }
    }catch{
      for(const model of suspicious)if(normalized.modelMeta[model.id])normalized.modelMeta[model.id].recoveryAttempted=true;
      // Recovery is best-effort; keep the usable portion of the original batch.
    }
  }
  for(const model of models){
    const meta=normalized.modelMeta[model.id];if(!meta)continue;
    const health=hourlySeriesHealth(normalized.seriesByModel[model.id],model,requestHours);meta.hourlyHealth=health;
    if(health.degraded)meta.dataWarning='PARTIAL_HOURLY_SERIES';else delete meta.dataWarning;
  }
  // Request UV only after a usable weather forecast exists. Cache it separately
  // from the model refresh cadence, including across reloads via the persisted forecast.
  const uvEntry=await getUvForecastCached(city,maxDays,previousForecast,fetchUvForecast);
  // Defense in depth: keep the independently cached UV metadata isolated from
  // the weather result, even if a cache implementation supplies extra fields.
  if(uvEntry)Object.assign(normalized,{uv:uvEntry.uv,uvFetchedAt:uvEntry.uvFetchedAt,
    uvRequestKey:uvEntry.uvRequestKey,uvForecastDays:uvEntry.uvForecastDays});
  return normalized;
}

export async function fetchClimateNormals(city, startDate, endDate) {
  city=requireCity(city);
  const u = withCityCoordinates(new URL(ARCHIVE_URL),city);
  u.searchParams.set('start_date',startDate); u.searchParams.set('end_date',endDate);
  u.searchParams.set('daily','temperature_2m_max,temperature_2m_min'); u.searchParams.set('timezone',city.timezone||'auto');
  u.searchParams.set('models','era5'); u.searchParams.set('temperature_unit','celsius');
  return fetchJson(u,45000,null,'archive');
}

function previousRunSeries(hourly,base,model,single,leadDay=1){
  const lead=`${base}_previous_day${leadDay}`,keys=[];
  for(const key of [model.apiKey,...model.aliases])keys.push(`${lead}_${key}`,`${base}_${key}_previous_day${leadDay}`);
  if(single)keys.push(lead);
  for(const key of keys)if(Array.isArray(hourly?.[key]))return hourly[key];
  return null;
}
function previousRunHealth(raw,model,single){
  const h=raw?.hourly||{},expected=Array.isArray(h.time)?h.time.filter(x=>typeof x==='string'&&x).length:0,count=a=>Array.isArray(a)?a.filter(Number.isFinite).length:0;
  // Recovery detects partial transport/model payloads from the universally expected D+1 series.
  // Higher lead days may legitimately be unavailable for a model/archive period and are handled
  // as calibration-coverage gaps instead of repeatedly retrying the whole request.
  const counts={temperature:count(previousRunSeries(h,'temperature_2m',model,single,1)),precipitation:count(previousRunSeries(h,'precipitation',model,single,1)),wind:count(previousRunSeries(h,'wind_speed_10m',model,single,1))};
  const values=Object.values(counts),criticalMin=Math.min(...values),minimum=expected?Math.min(expected,Math.max(8,Math.floor(expected*.55))):0;
  return {expected,minimum,counts,criticalMin,degraded:expected>0&&criticalMin<minimum,hasAny:values.some(Boolean)};
}
function previousRunsUrl(city,models,startDate,endDate){
  const u = withCityCoordinates(new URL(PREVIOUS_RUNS_URL),city);
  u.searchParams.set('models',models.map(m=>m.apiKey).join(','));
  const leadDays=[...new Set(models.flatMap(biasLeadDaysForModel))].sort((a,b)=>a-b);
  const variables=leadDays.flatMap(day=>['temperature_2m','precipitation','wind_speed_10m'].map(base=>`${base}_previous_day${day}`));
  u.searchParams.set('hourly',variables.join(','));
  u.searchParams.set('timezone',city.timezone||'auto'); u.searchParams.set('start_date',startDate); u.searchParams.set('end_date',endDate);
  u.searchParams.set('wind_speed_unit','kmh'); u.searchParams.set('temperature_unit','celsius'); u.searchParams.set('precipitation_unit','mm');
  return u;
}
function mergePreviousRunModel(target,recovery,model,recoverySingle){
  const th=target.hourly||{},rh=recovery.hourly||{},targetTimes=Array.isArray(th.time)?th.time:[],recoveryTimes=Array.isArray(rh.time)?rh.time:[],index=new Map(recoveryTimes.map((x,i)=>[x,i]));
  for(const leadDay of biasLeadDaysForModel(model))for(const base of ['temperature_2m','precipitation','wind_speed_10m']){
    const src=previousRunSeries(rh,base,model,recoverySingle,leadDay);if(!src)continue;
    const aligned=targetTimes.map(ts=>{const i=index.get(ts);return i==null?null:(src[i]??null);});
    th[`${base}_previous_day${leadDay}_${model.apiKey}`]=aligned;
  }
  target.hourly=th;return target;
}

export async function fetchPreviousRuns(city, models, startDate, endDate) {
  city=requireCity(city);
  const raw=await fetchJson(previousRunsUrl(city,models,startDate,endDate),45000,null,'previous-runs'),single=models.length===1;
  const suspicious=models.filter(m=>{const h=previousRunHealth(raw,m,single);return h.hasAny&&h.degraded;});
  if(!suspicious.length)return raw;
  try{
    const recovery=await fetchJson(previousRunsUrl(city,suspicious,startDate,endDate),45000,null,'previous-runs'),recoverySingle=suspicious.length===1;
    for(const model of suspicious){
      const before=previousRunHealth(raw,model,single),after=previousRunHealth(recovery,model,recoverySingle);
      if(after.criticalMin>before.criticalMin)mergePreviousRunModel(raw,recovery,model,recoverySingle);
    }
  }catch{/* Historical recovery is best-effort; incomplete civil days are rejected downstream. */}
  return raw;
}

export async function fetchBiasArchive(city, startDate, endDate) {
  city=requireCity(city);
  const u = withCityCoordinates(new URL(ARCHIVE_URL),city);
  u.searchParams.set('start_date',startDate); u.searchParams.set('end_date',endDate);
  u.searchParams.set('daily','temperature_2m_max,precipitation_sum,wind_speed_10m_max');
  // Use one stable reanalysis reference for local forecast skill. The archive API's
  // default may otherwise switch to recent IFS data, which is not independent of ECMWF forecasts.
  u.searchParams.set('models','era5');
  u.searchParams.set('timezone',city.timezone||'auto'); u.searchParams.set('temperature_unit','celsius'); u.searchParams.set('wind_speed_unit','kmh'); u.searchParams.set('precipitation_unit','mm');
  return fetchJson(u,45000,null,'archive');
}
