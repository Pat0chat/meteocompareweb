import { WEATHER_MODELS, REFRESH_INTERVALS, getModel, selectedModels, consensusGroupFor, biasLeadDaysForModel } from './models.js';
import { MANUAL_REFRESH_COOLDOWN_MS, forecastFreshForInterval, forecastCurrentForDisplay, forecastRecentlyUpdated, forecastRefreshVerified, shouldApplyHydratedForecast } from './core/app-state.js';
import { loadSettings, saveSettings, loadCities, saveCities, loadForecast, loadForecastAsync, saveForecast, deleteForecast, deleteCityData, recordEvolutionSnapshot, loadEvolution, loadNormals, saveNormals, loadBias, saveBias, loadMarine, saveMarine, createLocalBackup, restoreLocalBackup, clearAllData, clearPwaRuntime, inspectLocalData, verifyLocalDataIntegrity, DATA_SCHEMA_VERSION, getStorageIssues, clearStorageIssues } from './storage.js';
import { searchCities, citySearchLocationLabel, fetchForecast, fetchClimateNormals, fetchPreviousRuns, fetchBiasArchive } from './api.js';
import { fromWmoCode, conditionInfo, cityToday, addDays, dayConfidence, currentConditions, hourlyConfidenceBand, aggregateDay, buildScenarios, buildDailyScenarios, aggregateNormals, windArrow, dateLabel, relativeAge, dailyCondition, hourlyCondition, dailyCloudCoverMean, buildTimelinePoints, selectRegularTimelinePoints, activeTodayHourlyPoints, roundedHourLocal, localTimestampValue, zonedTimestampEpochs, zonedLocalTimestampEpoch, zonedTimestampEpoch } from './domain.js';
import { makeI18n, languageCode, ensureLanguage } from './i18n.js';
import { analyticsStatus, trackPageView, trackAnalyticsEvent, setAnalyticsOptOut } from './analytics.js';
import { ErrorCenter, classifyError, storageIssueDescriptor, ERROR_ACTIONS } from './errors.js';
import { APP_VERSION } from './version.js';
import { apiUsageSnapshot } from './api-budget.js';
import { fetchJsonResource } from './network.js';
import { NETWORK_ENDPOINTS, NETWORK_TIMEOUTS_MS } from './network-config.js';
import { ApplicationKernel } from './core/application-kernel.js';
import { weatherIcons } from './ui/weather-icons.js';
import { isNightAt, localNowTimestamp, formatLocalClock, withClockPreference } from './ui/solar.js';
import { chartScale, chartTickIndices, svgLinePath } from './ui/chart-utils.js';
import { convertUnitValue, unitSymbol, unitDigits, convertChartMetric, convertChartMetricDelta, chartMetricUnitFor, chartMetricDigitsFor } from './units.js';
import { escapeHtml as esc, escapeAttribute as attr } from './ui/html.js';
import { seoCityBySlug, matchSeoCity, cityPublicPath, slugifyCityName } from './seo-cities.mjs';
import { FORECAST_ENGINES } from './forecast-engines.js';
import { isWetPrecipitation } from './consensus.js';
import { uvMaxForDate, uvLevel } from './uv.js';
import { temperatureHeatColor, groupRainTimelineEvents, svgPathFromPoints, graphicNiceAxis, graphicNiceRange, graphicBoundedRange, graphicAxisDigits, graphicReadableTicks } from './ui/timeline-utils.js';
import { fetchVigilanceForCity, isVigilanceSupportedCity, vigilanceMaxLevel, activeVigilancePhenomena, VIGILANCE_LEVELS, VIGILANCE_PHENOMENA } from './features/vigilance.js';
import { fetchUserMessages, loadCachedUserMessages, visibleUserMessages, dismissUserMessage, userMessagesVisibilityKey } from './user-messages.js';

const APP_ROOT_URL=new URL('../',import.meta.url);
const SCENARIO_DISPLAY_LIMIT=3;
const FORECAST_ENGINE_UI = Object.freeze({
  MULTI_CONSENSUS: Object.freeze({ key: 'Multi', modeClass: 'multi', symbol: 'Σ' }),
  CALIBRATION: Object.freeze({ key: 'Calibration', modeClass: 'calibration', symbol: '◎' }),
  SCENARIOS: Object.freeze({ key: 'Scenarios', modeClass: 'scenarios', symbol: '⑂' }),
  ADAPTIVE: Object.freeze({ key: 'Adaptive', modeClass: 'adaptive', symbol: '⇄' }),
});
function forecastEngineUi(engine){return FORECAST_ENGINE_UI[engine]||FORECAST_ENGINE_UI.MULTI_CONSENSUS;}
function appAssetUrl(path=''){return new URL(String(path).replace(/^\/+/,''),APP_ROOT_URL).href;}

const persistedCities=loadCities();
let routingCities=[...persistedCities];
const initialRoute=parseRoute();
const initialSeed=initialRoute?.citySeed||null;
const initialSeedAlreadyStored=initialSeed&&persistedCities.some(city=>String(city.id)===String(initialSeed.id)||(slugifyCityName(city.name)===slugifyCityName(initialSeed.name)&&Math.abs(Number(city.latitude)-Number(initialSeed.latitude))<0.001&&Math.abs(Number(city.longitude)-Number(initialSeed.longitude))<0.001));
const initialCities=initialSeed&&!initialSeedAlreadyStored
  ? [...persistedCities,{...initialSeed,seoTransient:true}]
  : persistedCities;
routingCities=[...initialCities];
const runtime=new ApplicationKernel({
  settings:loadSettings(),cities:initialCities,route:initialRoute,online:navigator.onLine,
  featureLoaders:{
    bias:()=>import('./features/bias.js'),evolution:()=>import('./features/evolution.js'),
    comparison:()=>import('./features/comparison.js'),marine:()=>import('./features/marine.js'),radar:()=>import('./features/radar.js'),
  },
  analysisLoaders:{bias:loadBias,evolution:loadEvolution,normals:loadNormals,marine:loadMarine},
});
const state=runtime.state;
function analyticsRouteSnapshot(route=state.route){
  if(route?.name!=='city')return route;
  return {...route,view:{...(route.view||{}),tab:state.settings.detailTab,mode:state.settings.detailViewMode,metric:state.settings.confidenceMetric,horizon:state.settings.chartHorizon,timeline:state.settings.timelineMode,timelineLayout:state.settings.timelineLayout,compareModels:[...(state.compareModelIds||[])]}};
}
function trackCurrentPageView(route=state.route){return trackPageView(analyticsRouteSnapshot(route));}
function favoriteCities(){return state.cities.filter(city=>city?.seoTransient!==true);}
function persistFavoriteCities(){routingCities=[...state.cities];saveCities(favoriteCities());}
function marineOptionAvailable(city){
  return city?.marineEnabled===true || city?.marineAvailable===true || state.marine?.[city?.id]?.coastal===true;
}
function marineTitleMarkup(city){
  return `<span class="home-city-title-line"><span>${esc(city.name)}</span>${city.marineEnabled?`<span class="home-city-marine-icon" title="${attr(i18n().t('marineEnabled'))}" aria-label="${attr(i18n().t('marineEnabled'))}">🌊</span>`:''}</span>`;
}
function promoteRouteCity(){
  if(state.route.name!=='city')return null;const city=state.cities.find(row=>row.id===state.route.id);if(!city)return null;
  if(city.seoTransient){delete city.seoTransient;persistFavoriteCities();}
  return city;
}
const marineCapabilityChecks=new Set();
const MARINE_CAPABILITY_FALSE_TTL_MS=30*24*3600_000;
const MARINE_CAPABILITY_UNKNOWN_TTL_MS=30*60_000;
function marineCapabilityNeedsCheck(city,force=false){
  if(force)return true;
  if(!city||city.marineEnabled||city.marineAvailable===true)return false;
  const checkedAt=Number(city.marineCapabilityCheckedAt),age=Number.isFinite(checkedAt)?Date.now()-checkedAt:Infinity;
  if(city.marineAvailable===false)return !(age>=0&&age<MARINE_CAPABILITY_FALSE_TTL_MS);
  return !(age>=0&&age<MARINE_CAPABILITY_UNKNOWN_TTL_MS);
}
async function checkMarineCapability(cityId,{force=false}={}){
  const city=state.cities.find(c=>c.id===cityId);if(!city||!state.online||marineCapabilityChecks.has(cityId))return;
  if(city.marineEnabled){if(city.marineAvailable!==true){city.marineAvailable=true;city.marineCapabilityCheckedAt=Date.now();persistFavoriteCities();}return;}
  if(!marineCapabilityNeedsCheck(city,force))return;
  const checkedAt=Number(city.marineCapabilityCheckedAt);
  const cached=ensureMarineLoaded(cityId);
  if(cached&&cached.coastal===true){
    if(city.marineAvailable!==true){city.marineAvailable=true;city.marineCapabilityCheckedAt=Date.now();persistFavoriteCities();if(state.route.name==='home')render();}
    return;
  }
  marineCapabilityChecks.add(cityId);
  try{
    const marine=await loadFeature('marine'),result=await marine.probeMarineAvailability(city);
    if(!state.cities.some(c=>c.id===cityId))return;
    const previous=city.marineAvailable;city.marineCapabilityCheckedAt=Date.now();
    if(typeof result.available==='boolean')city.marineAvailable=result.available;
    else if(previous===false&&!Number.isFinite(checkedAt))city.marineAvailable=null;
    persistFavoriteCities();
    if(state.route.name==='home'&&city.marineAvailable!==previous)render();
  }catch{
    if(!Number.isFinite(checkedAt)){city.marineCapabilityCheckedAt=Date.now();persistFavoriteCities();}
  }finally{marineCapabilityChecks.delete(cityId);}
}
state.errorCenter=new ErrorCenter();
await ensureLanguage(state.settings.language);
applyRouteViewState(state.route);
// Keep startup light: only hydrate a cache synchronously when the initial route actually needs it.
// All other Forecast payloads are loaded from IndexedDB in the background, while analysis
// payloads (bias / evolution / normals) are loaded lazily when their city is opened.
const eagerForecastIds = new Set(
  state.route.name==='city'||state.route.name==='bias' ? [state.route.id] :
  state.route.name==='compare' ? (state.route.ids||[]) : []
);
state.cities.forEach(c => {
  if(!eagerForecastIds.has(c.id))return;
  const f=loadForecast(c.id); if(f) state.forecasts[c.id]=f;
});

const app = document.querySelector('#app');
let searchTimer = null;
let searchAbort = null;
let searchSeq = 0;
let autoRefreshTimer = null;
let lastViewTimeKey = null;
let stickyResizeObserver = null;
let stickyTopbarHeight = null;
let evolutionTrackResizeObserver = null;
let evolutionResizeFrame = 0;
const pendingEvolutionWidths = new Map();
let chartHoverFrame = 0;
let pendingChartPointerEvent = null;
let graphicTooltipFrame = 0;
const graphicTooltipState = { target: null, pinned: false };
const graphicTooltipContentCache = new Map();
let graphicRulerFrame = 0;
let pendingGraphicRulerEvent = null;
const graphicRulerContextCache = new WeakMap();
let graphicDeferredRenderKey = null;
let graphicDeferredRenderReady = false;
let graphicDeferredRenderFrame = 0;
let graphicDeferredRenderFrame2 = 0;
let graphicDeferredRenderToken = 0;
const evolutionTrackDataCache = new WeakMap();
let dueRefreshRunning = false;
let renderQueued = false;
let renderFrame = 0;
let lastFocusedBeforeModal = null;
let i18nCacheKey = null;
let i18nCache = null;
let documentMetaSignature = null;
let deferredInstallPrompt = null;
const vigilanceByCity=new Map();
const vigilanceLoading=new Set();
let userMessages=loadCachedUserMessages();
let userMessagesRefreshPromise=null;
let userMessagesCheckedAt=0;
let userMessagesTimer=null;
let lastUserMessagesVisibilityKey=userMessagesVisibilityKey(userMessages);
const USER_MESSAGES_REFRESH_MS=5*60_000;
const SYSTEM_MONITOR_TTL_MS=60_000;
const systemMonitorWorker={state:'idle',checkedAt:0,latencyMs:null,data:null,error:null};
let systemMonitorProbe=null;
let pwaInstalled = Boolean(window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true);
const PWA_CLEAR_RELOAD_GUARD = 'meteocompare.skip-pwa-registration-after-clear.v1';
let pwaPostClearCleanup=Promise.resolve();
function consumePwaClearReloadGuard(){try{const skip=sessionStorage.getItem(PWA_CLEAR_RELOAD_GUARD)==='1';if(skip)sessionStorage.removeItem(PWA_CLEAR_RELOAD_GUARD);return skip;}catch{return false;}}
function armPwaClearReloadGuard(){try{sessionStorage.setItem(PWA_CLEAR_RELOAD_GUARD,'1');}catch{}}
const {numberFormatters,dateTimeFormatters,displayNames,forecastViews:forecastViewCache,seriesIndexes:seriesIndexCache,chartHoverData:chartHoverDataCache,routeScrollPositions}=runtime.cache;
const localConsensusProfileCache=new WeakMap();
let pendingScrollDirective = null;
let interactionScrollContext = null;
let historyScrollTimer = 0;
const HISTORY_SCROLL_SAVE_DELAY_MS = 450;
const ROUTE_SCROLL_CACHE_LIMIT = 64;
let routeTransitionToken = 0;
let localScrollStabilizationToken = 0;
const supportsHistoryRouting = typeof history?.pushState === 'function' && typeof history?.replaceState === 'function';
const BIAS_MIN_SAMPLES=14;
const BIAS_REFERENCE_ID='ERA5',BIAS_REFERENCE_LAG_DAYS=6;
const {weather:cityRefreshTokens,bias:biasRefreshTokens,normals:normalsRefreshTokens}=runtime.operations;
const featureRegistry=runtime.features,lazyFeatures=featureRegistry.modules,analysisStore=runtime.analysis;
function loadFeature(name){return featureRegistry.load(name);}
function warmCityFeatures(){void loadFeature('bias');void loadFeature('evolution');}


for(const issue of getStorageIssues())state.errorCenter.report(`storage:${issue.code}`,storageIssueDescriptor(issue));

function ensureBiasLoaded(cityId){return analysisStore.get('bias',cityId);}
function ensureEvolutionLoaded(cityId){return analysisStore.get('evolution',cityId);}
function ensureNormalsLoaded(cityId){return analysisStore.get('normals',cityId);}
function ensureMarineLoaded(cityId){return analysisStore.get('marine',cityId);}
function ensureCityAnalysisLoaded(cityId){ensureEvolutionLoaded(cityId);ensureBiasLoaded(cityId);ensureNormalsLoaded(cityId);const city=state.cities.find(c=>c.id===cityId);if(city?.marineEnabled)ensureMarineLoaded(cityId);}

async function registerPwaServiceWorker(){
  try{
    const registrations=await navigator.serviceWorker.getRegistrations?.()||[],rootPath=new URL(APP_ROOT_URL).pathname.replace(/\/?$/,'/'),legacyPrefix=`${rootPath}meteo/`;
    await Promise.all(registrations.filter(registration=>{try{return new URL(registration.scope).pathname.startsWith(legacyPrefix);}catch{return false;}}).map(registration=>registration.unregister()));
  }catch(err){console.warn('Legacy service worker cleanup:',err);}
  try{
    const rootPath=new URL(APP_ROOT_URL).pathname.replace(/\/?$/,'/');
    await navigator.serviceWorker.register(appAssetUrl('sw.js'),{scope:rootPath,updateViaCache:'none'});
    scheduleIdle(()=>void warmOptionalPwaShell());
  }
  catch(err){console.warn('Service worker:',err);}
}
async function warmOptionalPwaShell(){
  try{
    const registration=await navigator.serviceWorker.ready,worker=registration?.active||navigator.serviceWorker.controller;
    worker?.postMessage?.({type:'WARM_OPTIONAL_SHELL'});
  }catch{}
}
function schedulePwaServiceWorkerRegistration(){
  const register=()=>scheduleIdle(()=>void registerPwaServiceWorker());
  if(document.readyState==='complete')register();else window.addEventListener('load',register,{once:true});
}

init();

function init() {
  applyTheme();
  const skipPwaRegistration=consumePwaClearReloadGuard();
  if(skipPwaRegistration)pwaPostClearCleanup=clearPwaRuntime();
  if (!skipPwaRegistration && 'serviceWorker' in navigator) schedulePwaServiceWorkerRegistration();
  window.addEventListener('beforeinstallprompt',event=>{event.preventDefault();deferredInstallPrompt=event;if(state.route.name==='about')render();else refreshInstallNav();});
  window.addEventListener('appinstalled',()=>{deferredInstallPrompt=null;pwaInstalled=true;void trackAnalyticsEvent('PWA Installed',state.route);toast(i18n().t('pwaInstallSuccess'),{type:'success',title:i18n().t('installNav')});if(state.route.name==='about')render();else refreshInstallNav();});
  app.addEventListener('click', handleAppClick);
  app.addEventListener('input', handleAppInput);
  app.addEventListener('toggle', handleDetailsToggle, true);
  app.addEventListener('pointermove', handleChartPointerMoveScheduled, {passive:true});
  app.addEventListener('pointermove', handleGraphicRulerPointerMoveScheduled, {passive:true});
  app.addEventListener('pointerdown', handleChartPointerMove, {passive:true});
  app.addEventListener('pointerout', handleChartPointerOut, {passive:true});
  app.addEventListener('pointerout', handleGraphicRulerPointerOut, {passive:true});
  app.addEventListener('pointerover', handleGraphicTooltipPointerOver, {passive:true});
  app.addEventListener('pointerout', handleGraphicTooltipPointerOut, {passive:true});
  app.addEventListener('focusin', handleGraphicTooltipFocusIn);
  app.addEventListener('focusout', handleGraphicTooltipFocusOut);
  app.addEventListener('scroll', handleGraphicTooltipScroll, true);
  app.addEventListener('pointerover', handleSystemMonitorIntent, {passive:true});
  app.addEventListener('focusin', handleSystemMonitorIntent);
  window.addEventListener('resize', handleGraphicTooltipViewportChange, {passive:true});
  document.addEventListener?.('keydown', handleGlobalKeydown);
  document.addEventListener?.('visibilitychange',()=>{if(document.visibilityState==='visible'){startAutoRefreshTimer();void refreshUserMessages().finally(()=>scheduleUserMessagesTimer());refreshDueCities();}else{stopAutoRefreshTimer();stopUserMessagesTimer();}});
  if(supportsHistoryRouting){
    try{history.scrollRestoration='manual';replaceCurrentHistoryEntry();}catch{}
    window.addEventListener('popstate',event=>handleHistoryNavigation(event));
    window.addEventListener('scroll',scheduleHistoryScrollSnapshot,{passive:true});
  }else{
    window.addEventListener('hashchange',()=>{state.route=parseRoute();applyRouteViewState(state.route);state.modal=null;cancelCitySearch();const saved=routeScrollPositions.get(routeKey(state.route));render({scroll:{type:'absolute',y:state.route.name==='bias'?0:(Number.isFinite(saved)?saved:0)}});void trackCurrentPageView(state.route);onRouteSettled();});
  }
  window.addEventListener('online',()=>{state.online=true;render();void refreshUserMessages({force:true}).finally(()=>scheduleUserMessagesTimer());void probeSystemHealth(true);toast(i18n().t('connectionRestored'),{id:'network-status',type:'success',title:i18n().t('connectionStatus')});refreshDueCities();});
  window.addEventListener('offline',()=>{state.online=false;Object.assign(systemMonitorWorker,{state:'idle',checkedAt:Date.now(),latencyMs:null,data:null,error:null});render();toast(i18n().t('connectionLost'),{id:'network-status',type:'warning',title:i18n().t('connectionStatus'),duration:6500});});
  window.addEventListener('meteocompare:analytics-runtime',()=>refreshSystemMonitorDom());
  window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change',()=>{if(state.settings.theme==='SYSTEM')applyTheme();});
  render({scroll:{type:'absolute',y:0}});
  scheduleInitialUserMessagesRefresh();
  void trackCurrentPageView(state.route);
  hydrateForecastStorage().finally(()=>{onRouteSettled();refreshDueCities();});
  lastViewTimeKey=viewTimeKey();
  startAutoRefreshTimer();
}
function stopAutoRefreshTimer(){if(autoRefreshTimer){clearInterval(autoRefreshTimer);autoRefreshTimer=null;}}
function startAutoRefreshTimer(){
  stopAutoRefreshTimer();if(document.visibilityState==='hidden')return;
  autoRefreshTimer=setInterval(()=>{if(!routeShowsWeatherActivity())return;const nextKey=viewTimeKey();if(lastViewTimeKey!==null&&nextKey!==lastViewTimeKey)render();lastViewTimeKey=nextKey;refreshDueCities();},60_000);
}
function viewTimeCities(){
  if(state.route.name==='city'||state.route.name==='bias')return state.cities.filter(city=>city.id===state.route.id);
  if(state.route.name==='compare'){const ids=new Set(state.route.ids||[]);return state.cities.filter(city=>ids.has(city.id));}
  return favoriteCities();
}
function viewTimeKey(){const keys=viewTimeCities().map(city=>roundedHourLocal(city.timezone||state.forecasts[city.id]?.city?.timezone||'UTC'));return keys.join('|')||new Date().toISOString().slice(0,13);}
function yieldToMainThread(){
  return new Promise(resolve=>{
    if(globalThis.scheduler?.yield)void globalThis.scheduler.yield().then(resolve,resolve);
    else setTimeout(resolve,0);
  });
}
async function hydrateForecastStorage(){
  let changed=false,index=0;const cities=[...state.cities],workers=Math.min(3,cities.length);
  // Large forecast records are structured-cloned out of IndexedDB. Hydrate a few
  // at a time and yield between records so a large watchlist cannot monopolize
  // the main thread immediately after first paint.
  const tasks=Array.from({length:workers},async()=>{
    while(index<cities.length){
      const city=cities[index++];
      if(state.forecasts[city.id]){await yieldToMainThread();continue;}
      const f=await loadForecastAsync(city.id),stillFavorite=state.cities.some(c=>c.id===city.id);
      if(!stillFavorite){if(f)deleteCityData(city.id);}
      else if(shouldApplyHydratedForecast(state.forecasts[city.id],f)){state.forecasts[city.id]=f;changed=true;}
      await yieldToMainThread();
    }
  });
  await Promise.all(tasks);
  if(changed)render();
}

function routeView(query){
  return {
    tab:query.get('tab'), mode:query.get('mode'), metric:query.get('metric'),
    horizon:Number(query.get('h')), timeline:query.get('timeline'), timelineLayout:query.get('timelineView'), graphic:query.get('view')==='graphic',
    compareModels:(query.get('models')||'').split(',').filter(Boolean).map(decodeURIComponent)
  };
}
function sharedCitySeed(query,slug,requestedId){
  const name=(query.get('name')||'').trim(),latitude=Number(query.get('lat')),longitude=Number(query.get('lon'));
  if(!name||!Number.isFinite(latitude)||!Number.isFinite(longitude)||Math.abs(latitude)>90||Math.abs(longitude)>180)return null;
  const timezone=(query.get('tz')||'UTC').trim()||'UTC',country=(query.get('country')||'').trim(),admin1=(query.get('admin1')||'').trim();
  return {id:requestedId||`shared:${slug}:${latitude.toFixed(4)}:${longitude.toFixed(4)}`,name,latitude,longitude,timezone,country,admin1,region:admin1,marineEnabled:false};
}
function cleanCityRoute(pathname,query){
  const match=String(pathname||'').match(/^\/meteo\/([^/]+)\/?$/i);if(!match)return null;
  const slug=slugifyCityName(decodeURIComponent(match[1]||'')),catalog=seoCityBySlug(slug),requestedId=query.get('id');
  let city=requestedId?routingCities.find(row=>String(row.id)===requestedId):null,seed=null;
  if(!city&&catalog){city=routingCities.find(row=>matchSeoCity(row)?.slug===catalog.slug)||catalog;if(city===catalog)seed=catalog;}
  if(!city)city=routingCities.find(row=>slugifyCityName(row.name)===slug)||null;
  if(!city){seed=sharedCitySeed(query,slug,requestedId);city=seed;}
  if(!city)return {name:'notfound',slug};
  return {name:'city',id:city.id,slug:catalog?.slug||slug,view:routeView(query),citySeed:seed};
}
function parseRoute(){
  const hash=String(location.hash||'');
  if(!hash.startsWith('#/')){
    const clean=cleanCityRoute(String(location.pathname||''),new URLSearchParams(String(location.search||'')));if(clean)return clean;
  }
  const raw=(hash||'#/').replace(/^#/,'');
  const [pathPart,queryString='']=raw.split('?',2),parts=pathPart.split('/').filter(Boolean),query=new URLSearchParams(queryString),view=routeView(query);
  if(parts[0]==='settings')return {name:'settings'};
  if(parts[0]==='data')return {name:'data'};
  if(parts[0]==='about')return {name:'about'};
  if(parts[0]==='compare')return {name:'compare',ids:(query.get('cities')||'').split(',').filter(Boolean).map(decodeURIComponent).slice(0,3)};
  if(parts[0]==='city'&&parts[1]&&parts[2]==='bias'&&parts[3]&&parts[4])return {name:'bias',id:decodeURIComponent(parts[1]),modelId:decodeURIComponent(parts[3]),variable:decodeURIComponent(parts[4])};
  if(parts[0]==='city'&&parts[1])return {name:'city',id:decodeURIComponent(parts[1]),view};
  return {name:'home'};
}
function routeKey(route){return route.name==='city'?`city:${route.id}`:route.name==='bias'?`bias:${route.id}:${route.modelId}:${route.variable}`:route.name==='compare'?`compare:${(route.ids||[]).join(',')}`:route.name;}
function applyRouteViewState(route){
  if(route?.name!=='city')return; const v=route.view||{};
  if(['CONDITIONS','TEMPERATURE','PRECIPITATION','WIND'].includes(v.tab))state.settings.detailTab=v.tab;
  if(['DAILY','HOURLY'].includes(v.mode))state.settings.detailViewMode=v.mode;
  if(['TEMPERATURE','PRECIPITATION_PROBABILITY','PRECIPITATION','CLOUD','WIND','GUST'].includes(v.metric))state.settings.confidenceMetric=v.metric;
  if([24,72,168].includes(v.horizon))state.settings.chartHorizon=v.horizon;
  if(['HOURLY','DAILY'].includes(v.timeline))state.settings.timelineMode=v.timeline;
  if(['COLUMNS','CHRONO'].includes(v.timelineLayout))state.settings.timelineLayout=v.timelineLayout;
  state.compareModelIds=(v.compareModels||[]).filter(id=>WEATHER_MODELS.some(m=>m.id===id)).slice(0,4);
}
function cityViewUrl(city,viewParams=null){
  const raw=cityPublicPath(city),[path,initialQuery='']=raw.split('?',2),q=new URLSearchParams(initialQuery);
  if(viewParams)for(const [key,value] of viewParams.entries())q.set(key,value);
  return `${path}${q.size?`?${q.toString()}`:''}`;
}
function syncCityViewUrl(){
  if(state.route.name!=='city')return;
  const city=state.cities.find(row=>row.id===state.route.id);if(!city)return;
  const q=new URLSearchParams();q.set('tab',state.settings.detailTab||'CONDITIONS');q.set('mode',state.settings.detailViewMode||'DAILY');q.set('metric',state.settings.confidenceMetric||'TEMPERATURE');q.set('h',String(state.settings.chartHorizon||168));q.set('timeline',state.settings.timelineMode||'HOURLY');q.set('timelineView',state.settings.timelineLayout||'COLUMNS');
  if(state.compareModelIds.length)q.set('models',state.compareModelIds.join(','));
  const url=cityViewUrl(city,q);
  state.route={...state.route,slug:matchSeoCity(city)?.slug||slugifyCityName(city.name),view:{tab:state.settings.detailTab,mode:state.settings.detailViewMode,metric:state.settings.confidenceMetric,horizon:Number(state.settings.chartHorizon),timeline:state.settings.timelineMode,timelineLayout:state.settings.timelineLayout,compareModels:[...state.compareModelIds]}};
  if(supportsHistoryRouting)replaceCurrentHistoryEntry(url);else if(location.href!==url)location.assign?.(url);
}

function currentScrollY(){return Number(window.scrollY ?? document.documentElement?.scrollTop ?? 0)||0;}
function scrollInstantTo(y){
  const top=Math.max(0,Number(y)||0),root=document.documentElement,body=document.body,previous=root?.style?.scrollBehavior;
  if(root?.style)root.style.scrollBehavior='auto';
  try{if(root)root.scrollTop=top;if(body)body.scrollTop=top;}catch{}
  try{window.scrollTo?.({top,left:0,behavior:'auto'});}catch{window.scrollTo?.(0,top);}
  try{if(root)root.scrollTop=top;if(body)body.scrollTop=top;}catch{}
  if(root?.style){if(previous)root.style.scrollBehavior=previous;else root.style.removeProperty?.('scroll-behavior');}
}
function scrollControlSelector(target){
  if(!target?.dataset)return null;
  const keys=[['confidenceMetric','data-confidence-metric'],['chartHorizon','data-chart-horizon'],['detailMode','data-detail-mode'],['detailTab','data-detail-tab'],['timelineMode','data-timeline-mode'],['timelineLayout','data-timeline-layout'],['theme','data-theme'],['language','data-language'],['timeFormat','data-time-format'],['refreshInterval','data-refresh-interval'],['modelSort','data-model-sort'],['modelToggle','data-model-toggle'],['biasRefreshCity','data-bias-refresh-city'],['compareModel','data-compare-model'],['density','data-density'],['unitSystem','data-unit-system'],['evolutionVariable','data-evolution-variable'],['reliabilityVariable','data-reliability-variable'],['action','data-action']];
  for(const [key,attrName] of keys){if(target.dataset[key]!=null){const value=String(target.dataset[key]).replace(/\\/g,'\\\\').replace(/"/g,'\\"');return `[${attrName}="${value}"]`;}}
  return null;
}
function captureScrollContext(target=null){
  const y=currentScrollY(),selector=scrollControlSelector(target);
  if(selector&&typeof target?.getBoundingClientRect==='function')return {type:'selector',selector,top:target.getBoundingClientRect().top,y};
  const section=target?.closest?.('section[id]');
  if(section?.id&&typeof section.getBoundingClientRect==='function')return {type:'anchor',id:section.id,top:section.getBoundingClientRect().top,y};
  return {type:'absolute',y};
}
function focusRouteLandmark(){
  const landmark=app?.querySelector?.('main h1, main h2, main');
  if(!landmark)return;
  const hadTabindex=landmark.hasAttribute?.('tabindex'),previousTabindex=landmark.getAttribute?.('tabindex');
  if(!hadTabindex)landmark.setAttribute?.('tabindex','-1');
  try{landmark.focus?.({preventScroll:true});}catch{}
  if(!hadTabindex)queueMicrotask(()=>{if(previousTabindex==null)landmark.removeAttribute?.('tabindex');else landmark.setAttribute?.('tabindex',previousTabindex);});
}
function stabilizeRouteTop(directive){
  if(!directive||directive.type!=='route-top')return;
  const token=directive.token,key=directive.routeKey;
  const stillCurrent=()=>token===routeTransitionToken&&routeKey(state.route)===key;
  const pin=()=>{if(stillCurrent())scrollInstantTo(0);};
  focusRouteLandmark();
  pin();
  queueMicrotask(pin);
  requestAnimationFrame(()=>{pin();requestAnimationFrame(pin);});
}
function applyScrollDirective(directive){
  if(!directive)return;
  if(directive.type==='route-top'){scrollInstantTo(0);return;}
  let anchor=null;
  if(directive.type==='selector')anchor=document.querySelector?.(directive.selector);
  else if(directive.type==='anchor')anchor=document.getElementById?.(directive.id);
  if(anchor&&typeof anchor.getBoundingClientRect==='function'){
    const delta=anchor.getBoundingClientRect().top-directive.top;
    scrollInstantTo((Number.isFinite(directive.y)?directive.y:currentScrollY())+delta);
    return;
  }
  scrollInstantTo(directive.y);
}
function stabilizeLocalScroll(directive){
  if(!directive||directive.type==='route-top'||(!directive.selector&&!directive.id))return false;
  let anchor=null;if(directive.type==='selector')anchor=document.querySelector?.(directive.selector);else if(directive.type==='anchor')anchor=document.getElementById?.(directive.id);
  if(!anchor||typeof anchor.getBoundingClientRect!=='function')return false;
  const targetY=Math.max(0,(Number.isFinite(directive.y)?directive.y:currentScrollY())+anchor.getBoundingClientRect().top-directive.top),token=++localScrollStabilizationToken;
  const pin=()=>{if(token===localScrollStabilizationToken)scrollInstantTo(targetY);};
  pin();queueMicrotask(pin);requestAnimationFrame(()=>{pin();requestAnimationFrame(pin);});return true;
}
function forecastEngineModalControlSelector(attribute,value){
  const escaped=String(value??'').replace(/\\/g,'\\\\').replace(/"/g,'\\"');
  return `[${attribute}="${escaped}"]`;
}
function captureForecastEngineModalView(){
  const modal=document.querySelector?.('.forecast-engine-modal'),timeline=modal?.querySelector?.('.forecast-engine-divergence-track');
  return {pageY:currentScrollY(),scrollTop:Math.max(0,Number(modal?.scrollTop)||0),timelineScrollLeft:Math.max(0,Number(timeline?.scrollLeft)||0)};
}
function restoreForecastEngineModalView(view,focusSelector=null){
  if(!view)return;
  const restore=()=>{if(state.modal?.type!=='forecastEngines')return;const modal=document.querySelector?.('.forecast-engine-modal');if(!modal)return;modal.scrollTop=view.scrollTop;const timeline=modal.querySelector?.('.forecast-engine-divergence-track');if(timeline)timeline.scrollLeft=view.timelineScrollLeft;};
  restore();
  queueMicrotask(()=>{restore();const control=focusSelector?document.querySelector?.(focusSelector):null;try{control?.focus?.({preventScroll:true});}catch{}});
  requestAnimationFrame(()=>{restore();requestAnimationFrame(restore);});
}
function rerenderForecastEngineModalPreservingView(focusSelector=null){
  const view=captureForecastEngineModalView();
  render({scroll:{type:'absolute',y:view.pageY},immediate:true});
  restoreForecastEngineModalView(view,focusSelector);
}
function replaceCurrentHistoryEntry(url=location.href,key=routeKey(state.route),y=currentScrollY()){
  if(!supportsHistoryRouting)return false;
  const stateY=Number(history.state?.mcScrollY),sameState=history.state?.mcRouteKey===key&&Number.isFinite(stateY)&&Math.abs(stateY-y)<1;
  let sameUrl=false;try{sameUrl=new URL(String(url||location.href),location.href).href===location.href;}catch{}
  if(sameState&&sameUrl)return false;
  try{history.replaceState({...history.state,mcRouteKey:key,mcScrollY:y},'',url);return true;}catch{return false;}
}
function rememberRouteScrollPosition(key,y){
  if(routeScrollPositions.has(key))routeScrollPositions.delete(key);
  routeScrollPositions.set(key,y);
  while(routeScrollPositions.size>ROUTE_SCROLL_CACHE_LIMIT)routeScrollPositions.delete(routeScrollPositions.keys().next().value);
}
function rememberCurrentRouteScroll(){
  const y=currentScrollY(),key=routeKey(state.route);rememberRouteScrollPosition(key,y);return {y,key};
}
function saveCurrentRouteScroll(){
  if(historyScrollTimer){clearTimeout(historyScrollTimer);historyScrollTimer=0;}
  const {y,key}=rememberCurrentRouteScroll();replaceCurrentHistoryEntry(location.href,key,y);
}
function scheduleHistoryScrollSnapshot(){
  if(!supportsHistoryRouting)return;
  rememberCurrentRouteScroll();
  if(historyScrollTimer)clearTimeout(historyScrollTimer);
  historyScrollTimer=setTimeout(()=>{historyScrollTimer=0;saveCurrentRouteScroll();},HISTORY_SCROLL_SAVE_DELAY_MS);
}
function applyRouteFromLocation(scrollY=0,options={}){
  state.route=parseRoute();applyRouteViewState(state.route);state.modal=null;cancelCitySearch();
  const y=Math.max(0,Number(scrollY)||0);
  if(options.newRoute){
    localScrollStabilizationToken++;
    const token=++routeTransitionToken;
    render({scroll:{type:'route-top',y:0,token,routeKey:routeKey(state.route)},immediate:true});
  }else render({scroll:{type:'absolute',y},immediate:Boolean(options.immediate)});
  if(options.newRoute)void trackCurrentPageView(state.route);
  onRouteSettled();
}
function handleHistoryNavigation(event){
  localScrollStabilizationToken++;rememberCurrentRouteScroll();
  const route=parseRoute(),key=routeKey(route),saved=Number(event?.state?.mcScrollY);
  state.route=route;applyRouteViewState(route);state.modal=null;cancelCitySearch();
  const fallback=routeScrollPositions.get(key),y=Number.isFinite(fallback)?fallback:(Number.isFinite(saved)?saved:0);
  render({scroll:{type:'absolute',y},immediate:true});void trackCurrentPageView(state.route);onRouteSettled();
}
function go(path){
  saveCurrentRouteScroll();
  const requested=String(path||'#/'),legacyCity=requested.match(/^#\/city\/([^/?]+)(\?[^#]*)?$/);let target;
  if(legacyCity){const id=decodeURIComponent(legacyCity[1]),city=state.cities.find(row=>row.id===id);target=city?cityViewUrl(city,new URLSearchParams((legacyCity[2]||'').replace(/^\?/,''))):requested;}
  else if(requested.startsWith('#'))target=`/${requested}`;
  else target=requested.startsWith('/')?requested:`/${requested}`;
  const current=`${String(location.pathname||'/')}${String(location.search||'')}${String(location.hash||'')}`;if(current===target)return;
  try{const active=document.activeElement;if(active&&active!==document.body&&typeof active.blur==='function')active.blur();}catch{}
  if(supportsHistoryRouting){
    try{history.pushState({mcRouteKey:null,mcScrollY:0},'',target);scrollInstantTo(0);applyRouteFromLocation(0,{newRoute:true});return;}catch{}
  }
  routeTransitionToken++;scrollInstantTo(0);
  if(target.includes('#'))location.hash=target.slice(target.indexOf('#'));else location.assign?.(target);
}
function i18n(){
  const key=`${state.settings.language}|${navigator.language||''}`;
  if(key!==i18nCacheKey){i18nCacheKey=key;i18nCache=makeI18n(state.settings.language);numberFormatters.clear();dateTimeFormatters.clear();documentMetaSignature=null;}
  return i18nCache;
}

function cityMetaCopy(city){
  const lang=i18n().lang,name=city?.name||'';
  const copy={
    fr:{title:`Météo ${name} : comparaison des modèles météo | MeteoCompare`,description:`Comparez les prévisions météo pour ${name} issues de plusieurs modèles : température, pluie, vent, convergence et dispersion des prévisions.`},
    en:{title:`${name} weather: compare forecast models | MeteoCompare`,description:`Compare weather forecasts for ${name} across multiple models, including temperature, rain, wind, convergence and forecast spread.`},
    es:{title:`Tiempo en ${name}: comparación de modelos | MeteoCompare`,description:`Compara las previsiones para ${name} de varios modelos: temperatura, lluvia, viento, convergencia y dispersión.`},
    de:{title:`Wetter ${name}: Wettermodelle vergleichen | MeteoCompare`,description:`Vergleichen Sie Wettervorhersagen für ${name}: Temperatur, Niederschlag, Wind, Modellkonvergenz und Streuung.`},
    it:{title:`Meteo ${name}: confronto dei modelli | MeteoCompare`,description:`Confronta le previsioni per ${name} tra più modelli: temperatura, pioggia, vento, convergenza e dispersione.`}
  };return copy[lang]||copy.fr;
}
function syncDocumentMeta(){
  const {t}=i18n(),city=state?.route?.name==='city'?state.cities.find(row=>row.id===state.route.id):null,seoCity=city?matchSeoCity(city):null,meta=city?cityMetaCopy(city):{title:t('siteTitle'),description:t('siteDescription')},canonicalHref=seoCity?`https://meteocompare.app${cityPublicPath(seoCity)}`:'https://meteocompare.app/',robotsContent=seoCity||state.route.name==='home'?'index,follow,max-image-preview:large':'noindex,follow',manifestHref=`manifest.${i18n().lang}.webmanifest`,signature=[meta.title,meta.description,canonicalHref,robotsContent,manifestHref].join('\u0000');
  if(signature===documentMetaSignature)return;documentMetaSignature=signature;
  document.title=meta.title;
  const description=document.querySelector('meta[name="description"]');if(description)description.setAttribute('content',meta.description);
  const canonical=document.querySelector('link[rel="canonical"]');if(canonical)canonical.setAttribute('href',canonicalHref);
  const robots=document.querySelector('meta[name="robots"]');if(robots)robots.setAttribute('content',robotsContent);
  const manifest=document.querySelector('link[rel="manifest"]');if(manifest)manifest.setAttribute('href',manifestHref);
}
function syncStickyOffsets(){
  stickyResizeObserver?.disconnect?.();
  const topbar=app?.querySelector?.('.topbar');
  const update=()=>{
    const topbarHeight=Math.ceil(topbar?.getBoundingClientRect?.().height||66);
    if(topbarHeight===stickyTopbarHeight)return;stickyTopbarHeight=topbarHeight;
    document.documentElement?.style?.setProperty?.('--topbar-height',`${topbarHeight}px`);
  };
  update();
  if(typeof ResizeObserver!=='undefined'&&topbar){
    stickyResizeObserver=new ResizeObserver(update);
    stickyResizeObserver.observe(topbar);
  }
}
function dateTimeFormatter(locale,options){
  const key=`${locale}|${Object.entries(options||{}).sort(([a],[b])=>a.localeCompare(b)).map(([name,value])=>`${name}:${String(value)}`).join('|')}`;
  let formatter=dateTimeFormatters.get(key);
  if(!formatter){formatter=new Intl.DateTimeFormat(locale,options);dateTimeFormatters.set(key,formatter);}
  return formatter;
}
function formatDateTime(value,options,locale=i18n().locale){return dateTimeFormatter(locale,withClockPreference(options,state.settings.timeFormat)).format(value);}
function timeLabel(localTs){return formatLocalClock(localTs,state.settings.timeFormat);}
function fmt(v,d=0){
  if(!Number.isFinite(v))return '—';
  const locale=i18n().locale,key=`${locale}|${d}`;
  let nf=numberFormatters.get(key);
  if(!nf){nf=new Intl.NumberFormat(locale,{maximumFractionDigits:d,minimumFractionDigits:d});numberFormatters.set(key,nf);}
  return nf.format(v);
}
function activeUnitSystem(){return state.settings.unitSystem||'METRIC';}
function unitValue(kind,value,options={}){return convertUnitValue(kind,value,activeUnitSystem(),options);}
function unitLabel(kind){return unitSymbol(kind,activeUnitSystem());}
function unitPrecision(kind,options={}){return unitDigits(kind,activeUnitSystem(),options);}
function measurement(kind,value,{digits=null,space=true,compact=false}={}){
  const converted=unitValue(kind,value);if(!Number.isFinite(converted))return '—';const precision=digits==null?(activeUnitSystem()==='IMPERIAL'&&kind==='precipitation'&&Math.abs(converted)>0&&Math.abs(converted)<.01?3:unitPrecision(kind,{compact})):digits;return `${fmt(converted,precision)}${space?' ':''}${unitLabel(kind)}`;
}
function measurementRange(kind,low,high,{digits=null,space=true,compact=false}={}){
  const a=unitValue(kind,low),b=unitValue(kind,high);if(!Number.isFinite(a)||!Number.isFinite(b))return '—';const precision=digits==null?(activeUnitSystem()==='IMPERIAL'&&kind==='precipitation'&&[a,b].some(value=>Math.abs(value)>0&&Math.abs(value)<.01)?3:unitPrecision(kind,{compact})):digits;return `${fmt(a,precision)}–${fmt(b,precision)}${space?' ':''}${unitLabel(kind)}`;
}
function chartDisplayValue(metric,value){return convertChartMetric(metric,value,activeUnitSystem());}
function chartDisplayDelta(metric,value){return convertChartMetricDelta(metric,value,activeUnitSystem());}
function chartDisplayUnit(metric){return chartMetricUnitFor(metric,activeUnitSystem());}
function chartDisplayDigits(metric){return chartMetricDigitsFor(metric,activeUnitSystem());}
function modelResolutionLabel(km){return measurement('distance',km,{digits:km<10?1:0});}
function compactTemperature(value,digits=0){const converted=unitValue('temperature',value);return Number.isFinite(converted)?`${fmt(converted,digits)}${unitLabel('temperature')}`:'—';}

function localizedConditionInfo(condition){
  const base=conditionInfo(condition); const {t}=i18n();
  const key={CLEAR:'weather_clear',MAINLY_CLEAR:'weather_mainly_clear',PARTLY_CLOUDY:'weather_partly_cloudy',OVERCAST:'weather_overcast',FOG:'weather_fog',DRIZZLE:'weather_drizzle',RAIN:'weather_rain',FREEZING_RAIN:'weather_freezing_rain',SNOW:'weather_snow',RAIN_SHOWERS:'weather_rain_showers',SNOW_SHOWERS:'weather_snow_showers',THUNDERSTORM:'weather_thunderstorm',UNKNOWN:'weather_unknown'}[condition]||'weather_unknown';
  return {...base,label:t(key)};
}
function conditionMarkup(condition,size='normal',inferred=false,animated=false,night=false){const inf=localizedConditionInfo(condition),{t}=i18n(),label=inferred?`${inf.label} · ${t('conditionInferred')}`:inf.label;return `<span class="condition-icon ${inferred?'is-inferred':''}" title="${attr(label)}" role="img" aria-label="${attr(label)}">${weatherIcons.render(condition,{size,animated,night})}</span>`;}
function aggregateConditionMarkup(value,size='normal',animated=false){
  const condition=value?.condition;if(!condition)return '';const inf=localizedConditionInfo(condition),{t}=i18n(),native=Number(value?.conditionNativeModelCount)||0,derived=Number(value?.conditionDerivedModelCount)||0,total=native+derived;let provenance='';
  if(value?.conditionSource==='MODEL_CODE_CONSENSUS')provenance=t('conditionConsensusNative',{models:modelCountLabel(native)});
  else if(value?.conditionSource==='CONSENSUS_VARIABLES')provenance=t('conditionConsensusVariables',{models:modelCountLabel(total||value?.modelCount||0)});
  else if(value?.conditionSource==='MODEL_CODE_LIMITED')provenance=t('conditionConsensusLimited',{models:modelCountLabel(native)});
  else if(value?.conditionSource==='MODEL_DERIVED_CONSENSUS')provenance=t('conditionConsensusDerivedVotes',{models:modelCountLabel(total||value?.modelCount||0)});
  const label=provenance?`${inf.label} · ${provenance}`:inf.label;
  return `<span class="condition-icon" data-condition-source="${attr(value?.conditionSource||'UNKNOWN')}" title="${attr(label)}" role="img" aria-label="${attr(label)}">${weatherIcons.render(condition,{size,animated,night:Boolean(value?.night)})}</span>`;
}
function confidenceClass(percent){return !Number.isFinite(percent)?'unknown':percent>=80?'high':percent>=50?'medium':'low';}
function modelCountLabel(count){const n=Number(count)||0;const {t}=i18n();return `${n} ${t(n===1?'modelSingular':'models')}`;}
function refreshIntervalLabel(id){const {t}=i18n();return ({MINUTES_15:'15 min',MINUTES_30:t('refresh30m'),HOUR_1:t('refresh1h'),HOURS_3:t('refresh3h'),HOURS_6:t('refresh6h'),MANUAL:t('manual')}[id]||id);}
function selectedForecastModels(){return selectedModels(state.settings.enabledModelIds||[]);}
function selectedForecastFamilyCount(models=selectedForecastModels()){return new Set(models.map(model=>consensusGroupFor(model.id))).size;}
function homeLatestSync(favorites){const timestamps=(favorites||[]).map(city=>state.forecasts[city.id]?.fetchedAt).filter(Boolean).map(value=>Date.parse(value)).filter(Number.isFinite);return timestamps.length?new Date(Math.max(...timestamps)).toISOString():null;}
function renderHomeForecastMeta(favorites){
  const {t}=i18n(),models=selectedForecastModels(),familyCount=selectedForecastFamilyCount(models),refresh=refreshIntervalLabel(state.settings.refreshInterval),latest=homeLatestSync(favorites),main=models.slice(0,4),extra=Math.max(0,models.length-main.length);
  const cadence=state.settings.refreshInterval==='MANUAL'?t('manual'):t('homeHeroAutoCadence',{interval:refresh});
  const modelSummary=`${modelCountLabel(models.length)} · ${t(familyCount===1?'homeFamilyCountOne':'homeFamilyCount',{count:familyCount})}`;
  const mainModels=`${main.map(model=>model.name).join(' · ')}${extra?` · +${extra}`:''}`;
  const syncLabel=latest?t('homeHeroLastSync',{age:formatExactAge(latest)}):t('homeHeroWaitingSync');
  return `<div class="home-hero-forecast-meta" aria-label="${attr(t('homeHeroForecastMetaAria'))}"><span class="home-hero-context-item home-hero-context-count">${uiIcon('layers',14)}<span>${esc(modelSummary)}</span></span><span class="home-hero-context-separator" aria-hidden="true"></span><span class="home-hero-context-models" title="${attr(`${t('homeHeroMainModels')} · ${mainModels}`)}">${esc(mainModels)}</span><span class="home-hero-context-separator" aria-hidden="true"></span><span class="home-hero-context-item home-hero-context-sync">${uiIcon('refresh',14)}<span>${esc(syncLabel)} · ${esc(cadence)}</span></span></div>`;
}
function archiveCallLabel(count){const n=Number(count)||0;return i18n().t(n===1?'archiveCallOne':'archiveCallMany',{count:n});}
function localizedWindDirection(direction){if(!Number.isFinite(direction))return '';const keys=['windDirN','windDirNE','windDirE','windDirSE','windDirS','windDirSW','windDirW','windDirNW'];return i18n().t(keys[Math.round(direction/45)%8]);}
function summaryMetricIcon(kind){return weatherIcons.renderMetric(kind,{size:'small'});}
function uiIcon(kind,size=17){
  const common=`viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"`;
  const paths={
    home:'<path d="M3.5 10.8 12 3.8l8.5 7"/><path d="M5.5 9.7V20h13V9.7"/><path d="M9.5 20v-6h5v6"/>',
    settings:'<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-2.83 2.83-.06-.06a1.7 1.7 0 0 0-1.88-.34 1.7 1.7 0 0 0-1.03 1.55V21h-4v-.08A1.7 1.7 0 0 0 9 19.37a1.7 1.7 0 0 0-1.88.34l-.06.06-2.83-2.83.06-.06A1.7 1.7 0 0 0 4.63 15 1.7 1.7 0 0 0 3.08 14H3v-4h.08A1.7 1.7 0 0 0 4.63 9a1.7 1.7 0 0 0-.34-1.88l-.06-.06 2.83-2.83.06.06A1.7 1.7 0 0 0 9 4.63a1.7 1.7 0 0 0 1-1.55V3h4v.08a1.7 1.7 0 0 0 1.03 1.55 1.7 1.7 0 0 0 1.88-.34l.06-.06 2.83 2.83-.06.06A1.7 1.7 0 0 0 19.4 9c.24.62.84 1.02 1.5 1.02H21v4h-.1c-.66 0-1.26.4-1.5.98Z"/>',
    tune:'<path d="M4 7h10"/><path d="M18 7h2"/><circle cx="16" cy="7" r="2"/><path d="M4 17h2"/><path d="M10 17h10"/><circle cx="8" cy="17" r="2"/><path d="M4 12h5"/><path d="M13 12h7"/><circle cx="11" cy="12" r="2"/>',
    back:'<path d="m15 18-6-6 6-6"/>',
    refresh:'<path d="M20 6v5h-5"/><path d="M4 18v-5h5"/><path d="M6.1 8.2A7 7 0 0 1 17.7 6L20 11"/><path d="M17.9 15.8A7 7 0 0 1 6.3 18L4 13"/>',
    plus:'<path d="M12 5v14M5 12h14"/>',
    layers:'<path d="m12 3 8 4.5-8 4.5-8-4.5L12 3Z"/><path d="m4 12 8 4.5 8-4.5"/><path d="m4 16.5 8 4.5 8-4.5"/>',
    check:'<path d="m5 12.5 4 4L19 6.5"/>',
    info:'<circle cx="12" cy="12" r="9"/><path d="M12 10.8v5.2"/><path d="M12 7.6h.01"/>',
    heart:'<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8Z"/>',
    download:'<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/>',
    external:'<path d="M14 4h6v6"/><path d="m20 4-9 9"/><path d="M18 13v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h6"/>',
    database:'<ellipse cx="12" cy="5.5" rx="7.5" ry="3"/><path d="M4.5 5.5v6c0 1.66 3.36 3 7.5 3s7.5-1.34 7.5-3v-6"/><path d="M4.5 11.5v6c0 1.66 3.36 3 7.5 3s7.5-1.34 7.5-3v-6"/>',
    expand:'<path d="M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5"/>',
    collapse:'<path d="M8 8H3V3M16 8h5V3M8 16H3v5M16 16h5v5"/>',
    alert:'<path d="M10.3 3.6 2.6 17a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 3.6a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    network:'<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3a15 15 0 0 1 0 18"/><path d="M12 3a15 15 0 0 0 0 18"/>',
    server:'<rect x="4" y="4" width="16" height="6" rx="2"/><rect x="4" y="14" width="16" height="6" rx="2"/><path d="M8 7h.01M8 17h.01"/>',
    chart:'<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
    calendar:'<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M7.5 3v4M16.5 3v4M3.5 9.5h17"/>',
    shield:'<path d="M12 3 5 6v5c0 4.6 2.9 8 7 10 4.1-2 7-5.4 7-10V6l-7-3Z"/><path d="m9 12 2 2 4-4"/>'
  };
  return `<svg ${common}>${paths[kind]||paths.home}</svg>`;
}

function storeBrandIcon(kind,size=24){
  if(kind==='google-play')return `<svg class="store-brand-icon google-play-brand-icon" viewBox="0 0 512 565" width="${size}" height="${size}" aria-hidden="true" focusable="false"><path fill="#00c7f2" d="M58 57C47 69 41 86 41 106v353c0 20 7 36 19 48l214-225L58 57Z"/><path fill="#00d17d" d="M75 49c13-5 27-2 42 7l294 173-137 53L75 49Z"/><path fill="#ffc928" d="m411 229 58 34c23 13 23 26 0 39l-60 35-135-55 137-53Z"/><path fill="#ff3b4b" d="m409 337-292 172c-17 10-32 10-49 0l206-227 135 55Z"/></svg>`;
  if(kind==='fdroid')return `<svg class="store-brand-icon fdroid-brand-icon" viewBox="0 0 512 512" width="${size}" height="${size}" aria-hidden="true" focusable="false"><path d="M92 83 45 31M420 83l47-52" fill="none" stroke="#7cb342" stroke-width="25" stroke-linecap="round"/><rect x="52" y="65" width="408" height="137" rx="43" fill="#aeea00"/><circle cx="159" cy="133" r="34" fill="#fff"/><circle cx="353" cy="133" r="34" fill="#fff"/><rect x="52" y="218" width="408" height="270" rx="43" fill="#2d86d4"/><path d="M347 354a91 91 0 1 1-21-58" fill="none" stroke="#1957a6" stroke-width="29" stroke-linecap="round"/><path d="M177 354h79" fill="none" stroke="#1957a6" stroke-width="29" stroke-linecap="round"/><circle cx="257" cy="354" r="35" fill="#1957a6"/></svg>`;
  return uiIcon('download',size);
}
function formatExactAge(iso){
  const {t}=i18n(),ms=Date.now()-Date.parse(iso||'');if(!Number.isFinite(ms)||ms<0)return t('unknownAge');
  const min=Math.floor(ms/60000);if(min<1)return t('justNow');if(min<60)return `${min} min`;const h=Math.floor(min/60),m=min%60;if(h<24)return `${h} h${m?` ${m} min`:''}`;const d=Math.floor(h/24);return `${d} ${t('dayShort')} ${h%24} h`;
}
function forecastHealth(f){
  const {t}=i18n();
  const stale=!forecastCurrentForDisplay(f,state.settings.enabledModelIds||[],refreshIntervalMinutes());
  if(!state.online)return {class:stale?'stale':'cached',label:t(stale?'offlineOldCache':'offlineRecentCache'),detail:f?.fetchedAt?t('dataAge',{age:formatExactAge(f.fetchedAt)}):t('noDataLower')};
  if(stale)return {class:'stale',label:t('forecastRefreshDue'),detail:f?.fetchedAt?t('loadedAgoSingular',{age:formatExactAge(f.fetchedAt)}):t('unknownDate')};
  return {class:'live',label:t('onlineData'),detail:f?.fetchedAt?t('loadedAgo',{age:formatExactAge(f.fetchedAt)}):t('recentData')};
}

function monitorItemStateLabel(stateName){
  const {t}=i18n();return t({ok:'monitorStateOk',warning:'monitorStateWarning',error:'monitorStateError',checking:'monitorStateChecking',idle:'monitorStateIdle'}[stateName]||'monitorStateIdle');
}
function monitorForecastItem(){
  const {t}=i18n(),routeCity=(state.route.name==='city'||state.route.name==='bias')?state.cities.find(c=>c.id===state.route.id):null,cities=routeCity?[routeCity]:favoriteCities();
  if(!cities.length)return {key:'forecast',icon:'layers',title:t('monitorForecasts'),state:'idle',detail:t('monitorForecastNoCity')};
  let fresh=0,stale=0,loaded=0,loading=0,errors=0,total=cities.length,models=0;
  for(const city of cities){const f=state.forecasts[city.id];if(state.loading.has(city.id))loading++;if(state.errors[city.id])errors++;if(!f)continue;loaded++;const health=forecastHealth(f);if(health.class==='live')fresh++;else stale++;if(routeCity&&city.id===routeCity.id)models=Object.keys(f.seriesByModel||{}).length;}
  let itemState='idle';if(!state.online)itemState=loaded?'warning':'error';else if(errors&&loaded===0)itemState='error';else if(errors||stale)itemState='warning';else if(loading||loaded<total)itemState='checking';else if(loaded)itemState='ok';
  const details=[t('monitorForecastSummary',{fresh,total})];if(loading)details.push(t('monitorForecastLoading',{count:loading}));if(errors)details.push(t('monitorForecastErrors',{count:errors}));if(stale)details.push(t('monitorForecastStale',{count:stale}));if(models)details.push(t('monitorForecastModels',{count:models}));
  return {key:'forecast',icon:'layers',title:t('monitorForecasts'),state:itemState,detail:details.join(' · ')};
}
function monitorVigilanceItem(){
  const {t}=i18n(),routeCity=state.route.name==='city'?state.cities.find(c=>c.id===state.route.id):null,cities=(routeCity?[routeCity]:favoriteCities()).filter(isVigilanceSupportedCity);
  if(!cities.length)return {key:'vigilance',icon:'alert',title:t('monitorVigilance'),state:'idle',detail:t('monitorNotApplicable')};
  const data=cities.map(c=>vigilanceByCity.get(c.id)).filter(Boolean),loading=cities.filter(c=>vigilanceLoading.has(c.id)).length,unavailable=data.filter(x=>x?.unavailable).length,notConfigured=data.filter(x=>x?.configured===false).length,usable=data.filter(x=>x?.supported&&!x?.unavailable),workerSaysUnconfigured=systemMonitorWorker.state==='ok'&&systemMonitorWorker.data?.capabilities?.vigilanceConfigured===false;
  let itemState='idle';if(!state.online)itemState=data.length?'warning':'idle';else if(unavailable&&unavailable===data.length)itemState='error';else if(unavailable||notConfigured||workerSaysUnconfigured)itemState='warning';else if(loading||data.length<cities.length)itemState='checking';else if(usable.length)itemState='ok';
  const details=[t('monitorVigilanceSummary',{known:data.length,total:cities.length})];if(notConfigured||workerSaysUnconfigured)details.push(t('monitorVigilanceNotConfigured'));else if(unavailable)details.push(t('monitorVigilanceUnavailable',{count:unavailable}));else if(usable.length){const max=Math.max(1,...usable.map(vigilanceMaxLevel));if(max>=2)details.push(`${t('vigilanceOfficialTitle')} ${vigilanceLevelLabel(max)}`);}
  return {key:'vigilance',icon:'alert',title:t('monitorVigilance'),state:itemState,detail:details.join(' · ')};
}
function monitorAnalyticsItem(){
  const {t}=i18n(),status=analyticsStatus(),runtime=globalThis.__METEOCOMPARE_ANALYTICS_RUNTIME__||{};
  if(!status.configured)return {key:'analytics',icon:'chart',title:t('monitorAnalytics'),state:'idle',detail:t('analyticsNotConfigured')};
  if(!status.hostAllowed)return {key:'analytics',icon:'chart',title:t('monitorAnalytics'),state:'idle',detail:t('monitorAnalyticsHostDisabled')};
  if(status.privacySignal)return {key:'analytics',icon:'chart',title:t('monitorAnalytics'),state:'idle',detail:t('analyticsPrivacySignal')};
  if(status.optedOut)return {key:'analytics',icon:'chart',title:t('monitorAnalytics'),state:'idle',detail:t('analyticsDisabled')};
  if(runtime.state==='error'){const key=runtime.lastDeliveryError==='network'?'monitorAnalyticsDeliveryError':'monitorAnalyticsError';return {key:'analytics',icon:'chart',title:t('monitorAnalytics'),state:'warning',detail:t(key)};}
  if(runtime.state==='loaded'){
    const age=Number.isFinite(Number(runtime.lastDeliveryAt))?formatExactAge(new Date(Number(runtime.lastDeliveryAt)).toISOString()):null;
    return {key:'analytics',icon:'chart',title:t('monitorAnalytics'),state:'ok',detail:age?t('monitorAnalyticsDelivered',{age}):t('monitorAnalyticsActive')};
  }
  return {key:'analytics',icon:'chart',title:t('monitorAnalytics'),state:'checking',detail:t('monitorAnalyticsLoading')};
}
function monitorPwaItem(){
  const {t}=i18n();if(!('serviceWorker' in navigator))return {key:'pwa',icon:'shield',title:t('monitorPwa'),state:'idle',detail:t('monitorPwaUnsupported')};
  if(navigator.serviceWorker.controller)return {key:'pwa',icon:'shield',title:t('monitorPwa'),state:'ok',detail:t('monitorPwaControlled')};
  return {key:'pwa',icon:'shield',title:t('monitorPwa'),state:'idle',detail:t(pwaInstalled?'monitorPwaInstalled':'monitorPwaReady')};
}
function monitorWorkerItem(){
  const {t}=i18n(),entry=systemMonitorWorker;
  if(!state.online)return {key:'worker',icon:'server',title:t('monitorWorker'),state:'idle',detail:t('monitorWorkerOffline')};
  if(entry.state==='checking')return {key:'worker',icon:'server',title:t('monitorWorker'),state:'checking',detail:t('monitorWorkerChecking')};
  if(entry.state==='error')return {key:'worker',icon:'server',title:t('monitorWorker'),state:'error',detail:t('monitorWorkerUnavailable')};
  if(entry.state==='ok'){const detail=[t('monitorWorkerOk')];if(Number.isFinite(entry.latencyMs))detail.push(t('monitorWorkerLatency',{ms:entry.latencyMs}));if(entry.data?.version)detail.push(`v${entry.data.version}`);return {key:'worker',icon:'server',title:t('monitorWorker'),state:'ok',detail:detail.join(' · ')};}
  return {key:'worker',icon:'server',title:t('monitorWorker'),state:'idle',detail:t('monitorNotChecked')};
}
function systemMonitorSnapshot(){
  const {t}=i18n(),connection={key:'connection',icon:'network',title:t('monitorConnection'),state:state.online?'ok':'error',detail:t(state.online?'monitorOnline':'monitorOffline')},items=[connection,monitorForecastItem(),monitorWorkerItem(),monitorVigilanceItem(),monitorAnalyticsItem(),monitorPwaItem()];
  const errors=items.filter(x=>x.state==='error').length,warnings=items.filter(x=>x.state==='warning').length,checking=items.filter(x=>x.state==='checking').length;
  const summary=!state.online?{state:'error',label:t('systemMonitorOffline')}:(errors||warnings)?{state:errors?'error':'warning',label:t('systemMonitorDegraded',{count:errors+warnings})}:checking?{state:'checking',label:t('systemMonitorChecking')}:{state:'ok',label:t('systemMonitorOperational')};
  return {items,summary};
}
function renderSystemMonitor(open=false){
  const {t}=i18n(),snapshot=systemMonitorSnapshot(),last=systemMonitorWorker.checkedAt?formatExactAge(new Date(systemMonitorWorker.checkedAt).toISOString()):null;
  const rows=snapshot.items.map(item=>`<div class="system-monitor-item ${item.state}"><span class="system-monitor-icon" aria-hidden="true">${uiIcon(item.icon,17)}</span><span class="system-monitor-copy"><strong>${esc(item.title)}</strong><small>${esc(item.detail)}</small></span><span class="system-monitor-state ${item.state}"><i aria-hidden="true"></i>${esc(monitorItemStateLabel(item.state))}</span></div>`).join('');
  return `<div class="topbar-system-monitor${open?' is-open':''}"><button class="topbar-system-status ${snapshot.summary.state}" type="button" data-action="toggle-system-monitor" aria-haspopup="dialog" aria-expanded="${open?'true':'false'}" aria-label="${esc(t('systemMonitoring'))}"><span class="system-led" aria-hidden="true"></span><span class="system-status-label">${esc(snapshot.summary.label)}</span><span class="system-status-chevron" aria-hidden="true"></span></button><div class="system-monitor-popover" role="dialog" aria-label="${esc(t('systemMonitoring'))}"><div class="system-monitor-head"><div><strong>${esc(t('systemMonitoring'))}</strong><small>${esc(last?t('monitorLastCheck',{age:last}):t('monitorNotChecked'))}</small></div><button class="system-monitor-refresh" type="button" data-action="refresh-system-monitor" title="${esc(t('monitorRefresh'))}" aria-label="${esc(t('monitorRefresh'))}">${uiIcon('refresh',16)}</button></div><div class="system-monitor-list">${rows}</div><div class="system-monitor-foot">${esc(t('monitorNoSyntheticProbes'))}</div></div></div>`;
}
function refreshSystemMonitorDom(){
  const current=app?.querySelector?.('.topbar-system-monitor');if(!current)return;
  // Only preserve an explicit click/touch opening. Hover/focus visibility is CSS-only:
  // turning :hover into .is-open here made the monitor stick open after a refresh.
  const wasOpen=Boolean(current.classList?.contains?.('is-open')),activeAction=current.contains?.(document.activeElement)?document.activeElement?.dataset?.action:null;
  current.outerHTML=renderSystemMonitor(wasOpen);
  if(activeAction)app?.querySelector?.(`.topbar-system-monitor [data-action="${activeAction}"]`)?.focus?.();
}
async function probeSystemHealth(force=false){
  if(!state.online){Object.assign(systemMonitorWorker,{state:'idle',error:null});refreshSystemMonitorDom();return null;}
  if(systemMonitorProbe)return systemMonitorProbe;if(!force&&systemMonitorWorker.checkedAt&&Date.now()-systemMonitorWorker.checkedAt<SYSTEM_MONITOR_TTL_MS)return systemMonitorWorker.data;
  systemMonitorWorker.state='checking';refreshSystemMonitorDom();const started=globalThis.performance?.now?.()??Date.now();
  systemMonitorProbe=(async()=>{try{const data=await fetchJsonResource(NETWORK_ENDPOINTS.firstParty.health,{timeoutMs:NETWORK_TIMEOUTS_MS.systemHealth,cache:'no-store'});Object.assign(systemMonitorWorker,{state:data?.ok===true?'ok':'error',checkedAt:Date.now(),latencyMs:Math.max(0,Math.round((globalThis.performance?.now?.()??Date.now())-started)),data,error:null});return data;}catch(error){Object.assign(systemMonitorWorker,{state:'error',checkedAt:Date.now(),latencyMs:null,data:null,error:error?.code||error?.message||'NETWORK_ERROR'});return null;}finally{systemMonitorProbe=null;refreshSystemMonitorDom();}})();return systemMonitorProbe;
}
function closeSystemMonitor(){const menu=app?.querySelector?.('.topbar-system-monitor.is-open');if(!menu)return;menu.classList.remove('is-open');menu.querySelector?.('[data-action="toggle-system-monitor"]')?.setAttribute('aria-expanded','false');}
function handleSystemMonitorIntent(event){if(event.target?.closest?.('.topbar-system-monitor'))void probeSystemHealth(false);}

function modelCoverageKey(tab){return tab==='TEMPERATURE'?'temperature':tab==='PRECIPITATION'?'precipitation':tab==='WIND'?'wind':'conditions';}
function modelRunInfo(f,modelId,tab='CONDITIONS'){
  const {t}=i18n(),meta=f?.modelMeta?.[modelId]||{},run=meta.runTimestamp?Date.parse(meta.runTimestamp):NaN;
  const runAge=Number.isFinite(run)?Math.max(0,Date.now()-run):null,c=f?viewCache(f):null;
  if(c&&c.newestRunTimestamp===undefined){const runs=Object.values(f?.modelMeta||{}).map(x=>Date.parse(x?.runTimestamp||'')).filter(Number.isFinite);c.newestRunTimestamp=runs.length?Math.max(...runs):null;}
  const newest=c?.newestRunTimestamp??null,older=runAge!=null&&newest!=null&&newest-run>6*3600e3,key=modelCoverageKey(tab);
  const variableCoverage=meta.coverageByVariable?.[key]||meta.byVariable?.[key]||null;
  const lastTimestamp=variableCoverage?.lastTimestamp||meta.lastTimestamp||null;
  const coverage=lastTimestamp?t('coversUntil',{date:dateLabel(lastTimestamp.slice(0,10),i18n().locale),time:timeLabel(lastTimestamp)}):t('coverageUnknown');
  // Open-Meteo does not consistently expose an exact initialization time for
  // every model in batched responses. Do not fill the UI with an unhelpful
  // “exact run unavailable” label: when the run is unknown, show the useful
  // variable-specific data coverage instead.
  return {known:runAge!=null,older,label:runAge!=null?`${t('runAge',{age:formatExactAge(meta.runTimestamp)})} · ${coverage}`:coverage,coverage,lastTimestamp};
}
const toastTimers=new Map();let toastSequence=0;
function dismissToast(id){const root=document.querySelector?.('#toast-root');if(!root)return;const key=String(id||'');const el=[...(root.children||[])].find(node=>node?.dataset?.toastId===key);if(el){el.classList?.add?.('toast-out');setTimeout(()=>el.remove?.(),160);}const timer=toastTimers.get(key);if(timer){clearTimeout(timer);toastTimers.delete(key);}}
function toast(message,options={}){
  const root=document.querySelector?.('#toast-root');if(!root)return null;if(typeof options==='string')options={type:options};
  const id=String(options.id||`toast-${++toastSequence}`),type=['success','warning','error','loading','info'].includes(options.type)?options.type:'info',loading=type==='loading'||options.loading===true,title=String(options.title||''),text=String(message??''),duration=loading?0:Math.max(0,Number(options.duration??(type==='error'?6500:type==='warning'?5200:4000)));
  let el=[...(root.children||[])].find(node=>node?.dataset?.toastId===id);const created=!el;if(!el){el=document.createElement('div');if(el.dataset)el.dataset.toastId=id;root.appendChild?.(el);}const previous=toastTimers.get(id);if(previous)clearTimeout(previous);toastTimers.delete(id);
  el.className=`toast toast-${type}${loading?' is-loading':''}${created?'':' toast-updated'}`;el.setAttribute?.('role',type==='error'?'alert':'status');el.setAttribute?.('aria-atomic','true');
  if(typeof el.replaceChildren==='function'&&typeof document.createElement==='function'){
    const icon=document.createElement('span');icon.className='toast-icon';icon.setAttribute?.('aria-hidden','true');
    const copy=document.createElement('span');copy.className='toast-copy';if(title){const heading=document.createElement('strong');heading.className='toast-title';heading.textContent=title;copy.appendChild?.(heading);}const body=document.createElement('span');body.className='toast-message';body.textContent=text;copy.appendChild?.(body);
    const close=document.createElement('button');close.className='toast-close';close.type='button';close.setAttribute?.('aria-label',i18n().t('close'));close.textContent='×';close.addEventListener?.('click',()=>dismissToast(id));
    el.replaceChildren(icon,copy,close);
  }else el.textContent=title?`${title} — ${text}`:text;
  while((root.children?.length||0)>4){const first=root.children?.[0];if(first===el)break;const oldId=first?.dataset?.toastId;if(oldId&&toastTimers.get(oldId))clearTimeout(toastTimers.get(oldId));toastTimers.delete(oldId);first?.remove?.();}
  if(duration>0){const timer=setTimeout(()=>{toastTimers.delete(id);dismissToast(id);},duration);toastTimers.set(id,timer);}return id;
}

function errorDescriptorMessage(item){
  const {t}=i18n();if(!item)return '';
  if(item.code==='HTTP_ERROR')return t(item.messageKey,{status:item.status||'?'});
  return t(item.messageKey||'unknownError');
}
function renderErrorIssue(item,{cityId=null}={}){
  if(!item)return '';const {t}=i18n(),actions=(item.actions||[]).map(action=>`<button class="btn ${action==='retry'?'tonal':'subtle'}" data-error-action="${attr(action)}" ${cityId?`data-error-city="${attr(cityId)}"`:''} data-error-scope="${attr(item.scope||'')}">${esc(t(ERROR_ACTIONS[action]||action))}</button>`).join('');
  return `<section class="error-panel ${attr(item.severity||'warning')}" role="${item.severity==='error'?'alert':'status'}"><div class="error-panel-icon" aria-hidden="true">${item.severity==='error'?'!':'i'}</div><div class="error-panel-copy"><strong>${esc(t(item.titleKey||'errorUnknownTitle'))}</strong><span>${esc(errorDescriptorMessage(item))}</span>${item.technical&&item.code==='UNKNOWN'?`<small>${esc(item.technical)}</small>`:''}</div>${actions?`<div class="error-panel-actions">${actions}</div>`:''}</section>`;
}
function renderCityErrors(cityId){return state.errorCenter.list(`city:${cityId}:`).map(item=>renderErrorIssue(item,{cityId})).join('');}
function syncStorageErrors(){for(const issue of getStorageIssues())state.errorCenter.report(`storage:${issue.code}`,storageIssueDescriptor(issue));}

function viewCache(f){let c=forecastViewCache.get(f);if(!c){c={days:new Map(),scenarios:new Map(),bands:new Map(),timelines:new Map(),homeCards:new Map(),evolutionSource:null,evolutionReport:null,biasSource:null,biasToday:null,biasReport:null,visibleModelIds:null,newestRunTimestamp:undefined};forecastViewCache.set(f,c);}else{if(!c.timelines)c.timelines=new Map();if(!c.homeCards)c.homeCards=new Map();}return c;}
function consensusWeightSignature(weights){if(!weights)return 'family';return ['temperature','precipitation','wind'].map(k=>`${k}:${Object.entries(weights[k]||{}).sort(([a],[b])=>a.localeCompare(b)).map(([id,w])=>`${id}=${Number(w).toFixed(3)}`).join(',')}`).join('|');}
function normalizeForecastOptions(value){return value&&typeof value==='object'&&('forecastEngine' in value||'weightsByVariable' in value||'calibrationByVariable' in value)?value:{weightsByVariable:value||{}};}
function canonicalSignatureValue(value){
  if(value==null)return null;
  if(typeof value==='number')return Number.isFinite(value)?value:null;
  if(typeof value==='string'||typeof value==='boolean')return value;
  if(Array.isArray(value))return value.map(canonicalSignatureValue);
  if(typeof value==='object')return Object.fromEntries(Object.keys(value).sort((a,b)=>a.localeCompare(b)).map(key=>[key,canonicalSignatureValue(value[key])]));
  return null;
}
function forecastOptionsSignature(value){const o=normalizeForecastOptions(value),cal=canonicalSignatureValue(o.calibrationByVariable||{});return `${o.forecastEngine||'MULTI_CONSENSUS'}|${consensusWeightSignature(o.weightsByVariable)}|${JSON.stringify(cal)}`;}
function cachedAggregateDay(f,date,options=null){const o=normalizeForecastOptions(options),c=viewCache(f),key=`${date}|${forecastOptionsSignature(o)}`;if(!c.days.has(key))c.days.set(key,aggregateDay(f,date,o));return c.days.get(key);}
function cachedScenarios(f,limit=null){const anchor=roundedHourLocal(f.city.timezone),key=`${anchor}|${limit==null?'all':String(limit)}`,c=viewCache(f);if(!c.scenarios.has(key))c.scenarios.set(key,buildScenarios(f,limit==null?Number.POSITIVE_INFINITY:limit));return c.scenarios.get(key);}
function cachedDailyScenarios(f,maxDays=4,maxScenariosPerDay=SCENARIO_DISPLAY_LIMIT){const today=cityToday(f.city.timezone),key=`daily|${today}|${maxDays}|${maxScenariosPerDay}`,c=viewCache(f);if(!c.scenarios.has(key))c.scenarios.set(key,buildDailyScenarios(f,maxDays,maxScenariosPerDay));return c.scenarios.get(key);}
function cachedBand(f,metric,horizon){const options=arguments[3]||null,o=normalizeForecastOptions(options),key=`${Math.floor(Date.now()/3600000)}|${roundedHourLocal(f.city.timezone)}|${metric}|${horizon}|${forecastOptionsSignature(o)}`,c=viewCache(f);if(!c.bands.has(key))c.bands.set(key,hourlyConfidenceBand(f,metric,horizon,new Date(),o));return c.bands.get(key);}
function cachedTimelinePoints(f,mode='HOURLY',now=new Date(),options=null){
  const o=normalizeForecastOptions(options),timezone=f?.city?.timezone||f?.timezone||'UTC',hourly=mode==='HOURLY',horizon=Math.max(1,Math.min(24*10,Number(o?.hourlyHorizonHours)||24)),anchorKey=hourly?roundedHourLocal(timezone,now):cityToday(timezone,now),key=`${mode}|${anchorKey}|${hourly?horizon:''}|${o?.includeModelValues?'models':'compact'}|${forecastOptionsSignature(o)}`,c=viewCache(f);
  if(c.timelines.has(key))return c.timelines.get(key);
  const points=buildTimelinePoints(f,mode,now,o);
  if(c.timelines.size>=8)c.timelines.clear();
  c.timelines.set(key,points);return points;
}
function cachedEvolution(f,snapshots){const c=viewCache(f);if(!lazyFeatures.evolution){void loadFeature('evolution').then(()=>{if(state.route.name==='city'&&state.forecasts[state.route.id]===f)rerenderCitySectionOrPage('evolution');});return c.evolutionReport||{days:[]};}if(c.evolutionSource!==snapshots){c.evolutionSource=snapshots;c.evolutionReport=lazyFeatures.evolution.buildEvolution(f,snapshots);}return c.evolutionReport||{days:[]};}
function cachedBiases(f,biasSource,today){const c=viewCache(f);if(!lazyFeatures.bias){void loadFeature('bias').then(()=>{if((state.route.name==='city'||state.route.name==='bias')&&state.forecasts[state.route.id]===f)render();});return c.biasReport||{};}if(c.biasSource!==biasSource||c.biasToday!==today){c.biasSource=biasSource;c.biasToday=today;c.biasReport=lazyFeatures.bias.computeBiases(biasSource,today);}return c.biasReport||{};}

function renderUserMessages({compact=false}={}){
  const {t}=i18n(),visible=visibleUserMessages(userMessages),rows=compact?visible.slice(0,1):visible;if(!rows.length)return '';
  const icon=type=>type==='success'?uiIcon('check',18):type==='warning'||type==='critical'?uiIcon('alert',18):uiIcon('info',18);
  const cards=rows.map(row=>`<article class="user-message user-message-${attr(row.type)}" data-user-message-id="${attr(row.id)}"><span class="user-message-icon" aria-hidden="true">${icon(row.type)}</span><div class="user-message-copy"><strong>${esc(row.title)}</strong><p>${esc(row.message)}</p>${row.link?`<a class="user-message-link" href="${attr(row.link.url)}" target="_blank" rel="noopener noreferrer">${esc(row.link.label)} ${uiIcon('external',14)}</a>`:''}</div>${row.dismissible?`<button class="user-message-dismiss" type="button" data-action="dismiss-user-message" data-message-id="${attr(row.id)}" data-message-revision="${row.revision}" aria-label="${attr(t('userMessageDismiss'))}" title="${attr(t('userMessageDismiss'))}">×</button>`:''}</article>`).join('');
  return `<div class="user-messages-shell${compact?' is-compact':''}"><section class="user-messages-region" aria-labelledby="user-messages-title" aria-live="polite"><div class="user-messages-head"><span aria-hidden="true">${uiIcon('info',18)}</span><h2 id="user-messages-title">${esc(t('userMessagesTitle'))}</h2></div><div class="user-messages-list">${cards}</div></section></div>`;
}
async function refreshUserMessages({force=false}={}){
  if(!state.online)return userMessages;
  if(userMessagesRefreshPromise)return userMessagesRefreshPromise;
  const now=Date.now();if(!force&&now-userMessagesCheckedAt<USER_MESSAGES_REFRESH_MS)return userMessages;userMessagesCheckedAt=now;
  userMessagesRefreshPromise=(async()=>{try{const next=await fetchUserMessages(),before=userMessagesVisibilityKey(userMessages),after=userMessagesVisibilityKey(next);userMessages=next;lastUserMessagesVisibilityKey=after;if(before!==after)render();return userMessages;}catch(error){console.warn('User messages:',error);return userMessages;}finally{userMessagesRefreshPromise=null;}})();
  return userMessagesRefreshPromise;
}
function stopUserMessagesTimer(){if(userMessagesTimer){clearTimeout(userMessagesTimer);userMessagesTimer=null;}}
function scheduleUserMessagesTimer(delay=60_000){
  stopUserMessagesTimer();if(document.visibilityState==='hidden')return;
  userMessagesTimer=setTimeout(async()=>{userMessagesTimer=null;const key=userMessagesVisibilityKey(userMessages);if(key!==lastUserMessagesVisibilityKey){lastUserMessagesVisibilityKey=key;render();}await refreshUserMessages();scheduleUserMessagesTimer(60_000);},Math.max(1000,delay));
}
function scheduleInitialUserMessagesRefresh(){
  const run=()=>{setTimeout(()=>{void refreshUserMessages({force:true}).finally(()=>scheduleUserMessagesTimer(60_000));},1000);};
  if(document.readyState==='complete')run();else window.addEventListener('load',run,{once:true});
}

function applyTheme(){
  let dark=state.settings.theme==='DARK'||(state.settings.theme==='SYSTEM'&&window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme=dark?'dark':'light'; document.documentElement.dataset.density=state.settings.density==='COMPACT'?'compact':'comfortable'; document.documentElement.dataset.clock=state.settings.timeFormat==='H12'?'h12':'h24'; document.documentElement.lang=languageCode(state.settings.language); syncDocumentMeta();
}

function render(options={}){
  if(options.scroll)pendingScrollDirective=options.scroll;
  else if(!pendingScrollDirective&&app?.innerHTML)pendingScrollDirective=interactionScrollContext||captureScrollContext();
  if(options.immediate){
    if(renderFrame){try{globalThis.cancelAnimationFrame?.(renderFrame);}catch{}renderFrame=0;}
    renderQueued=false;
    renderNow();
    return;
  }
  if(renderQueued)return;
  renderQueued=true;
  renderFrame=requestAnimationFrame(()=>{renderFrame=0;renderQueued=false;renderNow();});
}
function resetGraphicDeferredRender(){
  graphicDeferredRenderToken++;graphicDeferredRenderKey=null;graphicDeferredRenderReady=false;
  if(graphicDeferredRenderFrame){cancelAnimationFrame(graphicDeferredRenderFrame);graphicDeferredRenderFrame=0;}
  if(graphicDeferredRenderFrame2){cancelAnimationFrame(graphicDeferredRenderFrame2);graphicDeferredRenderFrame2=0;}
}
function scheduleGraphicDeferredRender(key){
  const token=++graphicDeferredRenderToken;
  graphicDeferredRenderFrame=requestAnimationFrame(()=>{graphicDeferredRenderFrame=0;graphicDeferredRenderFrame2=requestAnimationFrame(()=>{graphicDeferredRenderFrame2=0;if(token!==graphicDeferredRenderToken||graphicDeferredRenderKey!==key||!isGraphicForecastRoute())return;graphicDeferredRenderReady=true;render({immediate:true});});});
}
function renderGraphicBuildShell(city){
  const {t}=i18n();return `<main class="graphic-view graphic-view-building" aria-busy="true">${graphicForecastHeader(city)}<div class="graphic-build-shell" role="status" aria-live="polite"><div class="graphic-build-card"><div class="loader" aria-hidden="true"></div><strong>${esc(t('graphicBuildingView'))}</strong><span>${esc(t('graphicBuildingViewHint'))}</span></div><div class="graphic-build-preview" aria-hidden="true"><i></i><i></i><i></i><b></b><em></em></div></div></main>`;
}
function renderNow(){
  const scrollDirective=pendingScrollDirective;pendingScrollDirective=null;
  resetGraphicInteractions();
  const existingRadarRoot=state.modal?.type==='radar'?app?.querySelector?.('[data-radar-root]'):null,preservedRadarBackdrop=existingRadarRoot?.closest?.('.modal-backdrop')||null;
  if(preservedRadarBackdrop)preservedRadarBackdrop.remove();
  if(state.modal?.type!=='radar')lazyFeatures.radar?.destroyRadarModal?.();
  const {t}=i18n();syncStorageErrors();syncDocumentMeta();
  const graphicView=isGraphicForecastRoute(),graphicCity=graphicView?state.cities.find(row=>row.id===state.route.id):null,graphicKey=graphicView&&graphicCity?`city:${graphicCity.id}`:null;
  if(!graphicView&&graphicDeferredRenderKey)resetGraphicDeferredRender();
  let deferGraphic=false;if(graphicView&&graphicCity&&state.forecasts[graphicCity.id]){if(graphicDeferredRenderKey!==graphicKey){resetGraphicDeferredRender();graphicDeferredRenderKey=graphicKey;scheduleGraphicDeferredRender(graphicKey);}deferGraphic=!graphicDeferredRenderReady;}
  let content=''; if(state.route.name==='home')content=renderHome(); else if(state.route.name==='settings')content=renderSettings(); else if(state.route.name==='data')content=renderLocalDataPage(); else if(state.route.name==='about')content=renderAbout(); else if(state.route.name==='notfound')content=renderRouteNotFound(); else if(state.route.name==='bias'){if(!lazyFeatures.bias){void loadFeature('bias').then(()=>render());content=renderFeatureLoadingPage('bias');}else content=renderBiasDetailPage(state.route);} else if(state.route.name==='compare'){if(!lazyFeatures.comparison){void loadFeature('comparison').then(()=>{if(state.route.name==='compare')render();});content=renderFeatureLoadingPage('comparison');}else content=renderCityComparisonLazy(state.route);} else content=graphicView?(deferGraphic?renderGraphicBuildShell(graphicCity):renderGraphicForecastView(state.route.id)):renderCityDetail(state.route.id);
  const globalMessages=state.route.name==='home'?'':renderUserMessages({compact:graphicView});
  app.innerHTML=`${graphicView?'':renderTopbar()}${graphicView?'':renderPageBack()}${!state.online&&!graphicView?`<div class="page"><div class="banner warn" role="status">📡 ${esc(t('offline'))}</div></div>`:''}${content}${globalMessages}${preservedRadarBackdrop?'':renderModal()}`;
  if(preservedRadarBackdrop)app.append(preservedRadarBackdrop);
  enhanceCollapsibleCards(app);
  hydrateEvolutionTracks(app);
  syncStickyOffsets();
  if(!stabilizeLocalScroll(scrollDirective))applyScrollDirective(scrollDirective);
  stabilizeRouteTop(scrollDirective);
  document.body?.classList?.toggle?.('modal-open',Boolean(state.modal));
  document.body?.classList?.toggle?.('graphic-view-open',graphicView);
  if(state.modal&&!preservedRadarBackdrop){queueMicrotask(()=>{const input=document.querySelector('#city-search');const dialog=document.querySelector('.modal');(input||dialog?.querySelector('button,input,a,[tabindex]:not([tabindex="-1"])'))?.focus?.({preventScroll:true});});}
  if(state.modal?.type==='radar'&&!preservedRadarBackdrop)queueMicrotask(()=>void hydrateRadarModal());
}

async function hydrateRadarModal(){
  if(state.modal?.type!=='radar')return;
  const cityId=state.modal.cityId,city=state.cities.find(row=>row.id===cityId),root=document.querySelector?.('[data-radar-root]');if(!city||!root)return;
  try{
    const radar=await loadFeature('radar');if(state.modal?.type!=='radar'||state.modal.cityId!==cityId||!root.isConnected)return;
    const {t,locale}=i18n(),initialMode=state.modal.radarMode||'observation',initialRange=state.modal.radarRange||'near',initialHorizon=[15,30,45,60].includes(Number(state.modal.radarHorizon))?Number(state.modal.radarHorizon):30,initialFullscreen=Boolean(state.modal.radarFullscreen);await radar.mountRadarModal({root,city,forecast:state.forecasts[cityId]||null,forecastOptions:forecastEngineContext(cityId),t,locale,unitSystem:activeUnitSystem(),formatPrecipitation:value=>measurement('precipitation',value),formatWind:value=>measurement('wind',value,{compact:true}),timeFormat:state.settings.timeFormat,initialMode,initialRange,initialHorizon,initialFullscreen,onRangeChange:range=>{if(state.modal?.type==='radar'&&state.modal.cityId===cityId)state.modal.radarRange=range;void trackAnalyticsEvent('Rain Radar Range Changed',state.route,{range});},onModeChange:mode=>{if(state.modal?.type==='radar'&&state.modal.cityId===cityId)state.modal.radarMode=mode;void trackAnalyticsEvent('Rain Radar Mode Changed',state.route,{mode});},onHorizonChange:horizon=>{if(state.modal?.type==='radar'&&state.modal.cityId===cityId)state.modal.radarHorizon=horizon;void trackAnalyticsEvent('Rain Radar Horizon Changed',state.route,{horizon});},onFullscreenChange:fullscreen=>{if(state.modal?.type==='radar'&&state.modal.cityId===cityId)state.modal.radarFullscreen=Boolean(fullscreen);void trackAnalyticsEvent('Rain Radar Fullscreen Changed',state.route,{fullscreen:Boolean(fullscreen)});},onRecalculate:result=>{void trackAnalyticsEvent('Rain Radar Projection Recalculated',state.route,{success:Boolean(result?.success)});}});
  }catch(error){const status=root.querySelector?.('[data-radar-status]');if(status)status.textContent=i18n().t('radarUnavailable');console.warn('Radar module:',error);}
}

function rerenderCitySection(sectionId){
  if(state.route.name!=='city'||typeof Element==='undefined')return false;
  const target=document.getElementById?.(sectionId);
  if(!(target instanceof Element))return false;
  const cityId=state.route.id,f=state.forecasts[cityId];if(!f)return false;
  ensureCityAnalysisLoaded(cityId);
  const today=cityToday(f.city.timezone),engineContext=forecastEngineContext(cityId),biasSource=state.bias[cityId]||{forecasts:[],observations:[]},biases=cachedBiases(f,biasSource,today);
  let html='';
  if(sectionId==='scenarios')html=renderScenarios(cachedScenarios(f),cachedDailyScenarios(f),cityId,cityToday(f.city.timezone));
  else if(sectionId==='timeline')html=renderTimeline(f,engineContext);
  else if(sectionId==='agreement')html=renderConfidenceSection(f,cityId,engineContext);
  else if(sectionId==='evolution')html=renderEvolutionSection(cachedEvolution(f,state.evolution[cityId]||[]));
  else if(sectionId==='reliability')html=renderReliabilitySection(state.cities.find(c=>c.id===cityId),biases);
  else if(sectionId==='details')html=renderDetailedComparison(f,biases);
  else if(sectionId==='marine')html=renderMarineSection(state.cities.find(c=>c.id===cityId));
  else return false;
  const directive=interactionScrollContext||captureScrollContext();
  target.outerHTML=html;
  enhanceCollapsibleCards(app);
  hydrateEvolutionTracks(app);
  if(!stabilizeLocalScroll(directive))applyScrollDirective(directive);
  return true;
}
function rerenderTargetedComparisonPanel(){
  if(state.route.name!=='city'||typeof Element==='undefined')return false;
  const panel=document.querySelector?.('#details [data-target-compare]');
  if(!(panel instanceof Element))return false;
  const f=state.forecasts[state.route.id];if(!f)return false;
  const directive=interactionScrollContext||captureScrollContext(panel),tab=state.settings.detailTab||'CONDITIONS',mode=state.settings.detailViewMode||'DAILY';
  panel.outerHTML=renderTargetedModelComparison(f,tab,mode);
  if(!stabilizeLocalScroll(directive))applyScrollDirective(directive);
  return true;
}
function rerenderCitySectionOrPage(sectionId){if(!rerenderCitySection(sectionId))render();}

function renderFeatureLoadingPage(name){const {t}=i18n();return `<main class="page"><section class="section-card feature-loading"><div class="loader"></div><h2>${esc(t('loading'))}</h2><p>${esc(t(name==='bias'?'loadingBiasModule':'loadingFeatureModule'))}</p></section></main>`;}

function renderRouteNotFound(){const {t}=i18n();return `<main class="page"><section class="section-card empty-state"><h1>${esc(t('cityNotFound'))}</h1><p>${esc(t('seoCityNotFoundBody'))}</p><button class="btn primary" data-action="open-add-city">${esc(t('addCity'))}</button><button class="btn tonal" data-action="home">${esc(t('cities'))}</button></section></main>`;}

function renderPageBack(){
  if(state.route.name==='home'||state.route.name==='city')return '';
  const {t}=i18n(),sticky=['data','settings','about','bias'].includes(state.route.name);
  return `<div class="page-back-shell${sticky?' is-sticky':''}"><button class="page-back-button" data-action="back"><span class="detail-back-icon">${uiIcon('back',18)}</span><span>${esc(t('back'))}</span></button></div>`;
}
function installDeviceContext(){
  const ua=navigator.userAgent||'',ios=/iPad|iPhone|iPod/.test(ua)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1),android=/Android/i.test(ua),firefoxMatch=ua.match(/Firefox\/(\d+)/i),firefoxWindows=Boolean(firefoxMatch)&&/Windows/i.test(ua)&&Number(firefoxMatch?.[1]||0)>=143;
  const pwaDirect=!pwaInstalled&&Boolean(deferredInstallPrompt),pwaManual=!pwaInstalled&&(ios||firefoxWindows),pwaVisible=pwaInstalled||pwaDirect||pwaManual;
  return {android,pwaDirect,pwaManual,pwaVisible,pwaActionable:pwaDirect||pwaManual,installAvailable:android||pwaDirect||pwaManual};
}
function renderInstallNav(){
  const {t}=i18n(),availability=installDeviceContext();
  const dot=availability.installAvailable?`<span class="install-opportunity-dot" aria-hidden="true"></span>`:'';
  const pwaOption=availability.pwaVisible?`<button class="install-option ${availability.pwaActionable?'':'is-disabled'}" ${availability.pwaActionable?'data-action="install-pwa"':'disabled'} role="menuitem"><span class="install-option-icon">${uiIcon('download',18)}</span><span class="install-option-copy"><strong>PWA</strong><small>${esc(t(pwaInstalled?'installPwaInstalledShort':availability.pwaDirect?'installPwaReadyShort':'installPwaManualShort'))}</small></span><span class="install-option-status ${availability.pwaActionable?'ready':'installed'}">${esc(t(pwaInstalled?'installStatusInstalled':'installStatusAvailable'))}</span></button>`:'';
  return `<div class="nav-install-menu"><button class="nav-btn install-nav" data-action="toggle-install-menu" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(t('installNav'))}" title="${esc(t('installNav'))}"><span class="nav-icon install-nav-icon">${uiIcon('download')}${dot}</span><span>${esc(t('installNav'))}</span></button><div class="nav-install-popover" role="menu" aria-label="${esc(t('installMenuTitle'))}"><div class="nav-install-popover-head"><strong>${esc(t('installMenuTitle'))}</strong>${availability.installAvailable?`<span>${esc(t('installStatusAvailable'))}</span>`:''}</div><div class="install-option-list"><a class="install-option" data-action="install-play-store" role="menuitem" href="https://play.google.com/store/apps/details?id=com.meteocompare.app" target="_blank" rel="noopener"><span class="install-option-icon is-brand">${storeBrandIcon('google-play',24)}</span><span class="install-option-copy"><strong>Google Play</strong><small>${esc(t('installPlayStoreBody'))}</small></span><span class="install-option-status">Android</span></a><a class="install-option" data-action="install-fdroid" role="menuitem" href="https://f-droid.org/packages/com.meteocompare.app/" target="_blank" rel="noopener"><span class="install-option-icon is-brand">${storeBrandIcon('fdroid',25)}</span><span class="install-option-copy"><strong>F-Droid</strong><small>${esc(t('installFdroidBody'))}</small></span><span class="install-option-status">Android</span></a>${pwaOption}</div></div></div>`;
}
function refreshInstallNav(){
  const current=app?.querySelector?.('.nav-install-menu');
  if(current)current.outerHTML=renderInstallNav();
}
function closeInstallMenus(except=null){
  for(const menu of app?.querySelectorAll?.('.nav-install-menu.is-open')||[]){if(menu===except)continue;menu.classList.remove('is-open');menu.querySelector?.('[data-action="toggle-install-menu"]')?.setAttribute('aria-expanded','false');}
}
function closeConfigMenus(except=null){
  for(const menu of app?.querySelectorAll?.('.nav-config-menu.is-open')||[]){if(menu===except)continue;menu.classList.remove('is-open');menu.querySelector?.('[data-action="toggle-config-menu"]')?.setAttribute('aria-expanded','false');}
}
function renderConfigNav(isData,isSettings){
  const {t}=i18n(),active=isData||isSettings;
  const localDataOption=`<button class="config-option ${isData?'active':''}" type="button" role="menuitem" data-action="local-data" ${isData?'aria-current="page"':''}><span class="config-option-icon">${uiIcon('database',18)}</span><span class="config-option-copy"><strong>${esc(t('localDataNav'))}</strong><small>${esc(t('localDataIntro'))}</small></span></button>`;
  const settingsOption=`<button class="config-option ${isSettings?'active':''}" type="button" role="menuitem" data-action="settings" ${isSettings?'aria-current="page"':''}><span class="config-option-icon">${uiIcon('settings',18)}</span><span class="config-option-copy"><strong>${esc(t('settings'))}</strong><small>${esc(t('settingsIntro'))}</small></span></button>`;
  return `<div class="nav-config-menu"><button class="nav-btn config-nav ${active?'active':''}" data-action="toggle-config-menu" aria-haspopup="menu" aria-expanded="false" ${active?'aria-current="page"':''} aria-label="${esc(t('configuration'))}" title="${esc(t('configuration'))}"><span class="nav-icon">${uiIcon('tune')}</span><span>${esc(t('configuration'))}</span></button><div class="nav-config-popover" role="menu" aria-label="${esc(t('configuration'))}"><div class="nav-config-popover-head"><strong>${esc(t('configuration'))}</strong></div><div class="config-option-list">${localDataOption}${settingsOption}</div></div></div>`;
}

function renderTopbar(){
  const {t}=i18n();
  const isHome=state.route.name==='home',isCity=state.route.name==='city',isData=state.route.name==='data',isSettings=state.route.name==='settings',isAbout=state.route.name==='about';
  const favorites=favoriteCities();
  const cityLinks=favorites.length?favorites.map(city=>{const forecast=state.forecasts[city.id],cityHealth=forecast?forecastHealth(forecast):null;return `<button class="quick-city-link" role="menuitem" data-action="quick-city" data-city-id="${attr(city.id)}"><span class="quick-city-status ${cityHealth?.class||'unknown'}" aria-hidden="true"></span><span class="quick-city-copy"><strong>${esc(city.name)}</strong><small>${esc(placeLine(city))}</small></span><span class="quick-city-arrow" aria-hidden="true">→</span></button>`;}).join(''):`<div class="quick-city-empty">${esc(t('emptyTitle'))}</div>`;
  const citiesNav=`<div class="nav-cities-menu"><button class="nav-btn ${isHome?'active':''}" data-action="home" ${isHome?'aria-current="page"':''} aria-haspopup="menu"><span class="nav-icon">${uiIcon('home')}</span><span>${esc(t('cities'))}</span></button><div class="nav-cities-popover" role="menu" aria-label="${esc(t('cities'))}"><div class="nav-cities-popover-head"><strong>${esc(t('cities'))}</strong><span>${favorites.length}</span></div><div class="nav-cities-list">${cityLinks}</div><button class="quick-city-add" data-action="open-add-city"><span>${uiIcon('plus',15)}</span>${esc(t('addCity'))}</button></div></div>`;
  const configNav=renderConfigNav(isData,isSettings),installNav=renderInstallNav();
  return `<header class="topbar"><div class="topbar-inner">
    <div class="brand" role="link" tabindex="0" data-action="home" aria-label="MeteoCompare — ${esc(t('cities'))}"><img class="logo" src="${attr(appAssetUrl('assets/icon.png'))}" alt=""><div><div class="brand-title-row"><div class="brand-title">MeteoCompare</div><span class="brand-version" title="${esc(t('versionInfoLabel',{version:APP_VERSION,schema:DATA_SCHEMA_VERSION}))}">v${esc(APP_VERSION)}</span></div><div class="brand-subtitle">${esc(t('subtitle'))}</div></div></div>
    <nav class="topbar-nav" aria-label="${esc(t('navMain'))}">${citiesNav}${configNav}<button class="nav-btn ${isAbout?'active':''}" data-action="about" ${isAbout?'aria-current="page"':''}><span class="nav-icon">${uiIcon('info')}</span><span>${esc(t('about'))}</span></button>${installNav}<button class="nav-btn support-nav" data-action="donate"><span class="nav-icon">${uiIcon('heart')}</span><span>${esc(t('supportShort'))}</span></button></nav>
    <div class="topbar-spacer"></div>${renderSystemMonitor()}
  </div></header>`;
}

function collapseSectionKey(sectionId){return state.route.name==='city'?`city:${state.route.id}:${sectionId}`:`${state.route.name}:${sectionId}`;}
function sectionCollapsed(sectionId){return Boolean(state.settings.collapsedSections?.[collapseSectionKey(sectionId)]);}
function setSectionCollapsed(sectionId,collapsed){state.settings.collapsedSections={...(state.settings.collapsedSections||{}),[collapseSectionKey(sectionId)]:Boolean(collapsed)};persistSettings();}
function collapsibleCitySpecs(){return [
  ['timeline','.section-card','.section-head'],
  ['agreement','.section-card','.section-head'],
  ['evolution','.section-card','.section-head'],
  ['reliability','.section-card','.section-head'],
  ['details','.section-card','.section-head'],
  ['marine','.section-card','.section-head']
];}
function decorateCollapsibleCard(card,head,sectionId,t){
  if(!card||!head)return;
  card.classList.add('collapsible-card');
  const collapsed=sectionCollapsed(sectionId);card.dataset.collapsed=String(collapsed);
  let btn=head.querySelector?.('[data-collapse-section]');
  if(!btn){
    btn=document.createElement('button');btn.type='button';btn.className='collapse-card-btn';btn.dataset.collapseSection=sectionId;
    const actionGroup=sectionId==='details'?head.querySelector?.('.detailed-export-actions'):null;
    (actionGroup||head).append(btn);
  }
  btn.setAttribute('aria-expanded',String(!collapsed));btn.setAttribute('aria-label',collapsed?t('expandSection'):t('collapseSection'));btn.title=collapsed?t('expandSection'):t('collapseSection');btn.innerHTML='<span class="mc-disclosure-chevron" aria-hidden="true"></span>';
}
function enhanceCollapsibleCards(root=document){
  const {t}=i18n();
  if(state.route.name==='city'){
    for(const [sectionId,cardSelector,headSelector] of collapsibleCitySpecs()){
      const section=root.querySelector?.(`#${sectionId}`);if(!section)continue;
      const card=section.matches?.(cardSelector)?section:section.querySelector?.(cardSelector);if(!card)continue;
      decorateCollapsibleCard(card,card.querySelector?.(headSelector),sectionId,t);
    }
    return;
  }
}

function pwaInstallGuidance(){
  const ua=navigator.userAgent||'',ios=/iPad|iPhone|iPod/.test(ua)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1),firefoxMatch=ua.match(/Firefox\/(\d+)/i),firefox=Boolean(firefoxMatch),firefoxVersion=firefoxMatch?Number(firefoxMatch[1]):0,windows=/Windows/i.test(ua),android=/Android/i.test(ua);
  if(pwaInstalled)return {kind:'installed',text:i18n().t('pwaInstalled')};
  if(deferredInstallPrompt)return {kind:'ready',text:i18n().t('pwaInstallReady')};
  if(ios)return {kind:'manual',text:i18n().t('pwaInstallIos')};
  if(firefox&&!android&&windows&&firefoxVersion>=143)return {kind:'manual',text:i18n().t('pwaInstallFirefoxWindows')};
  if(firefox&&!android)return {kind:'manual',text:i18n().t('pwaInstallFirefoxDesktop')};
  return {kind:'manual',text:i18n().t('pwaInstallBrowser')};
}
function renderForecastExpertiseDisclaimer(){
  const {t}=i18n();
  return `<aside class="forecast-expertise-disclaimer" role="note" aria-labelledby="forecast-expertise-disclaimer-title"><span class="forecast-expertise-disclaimer-icon" aria-hidden="true">${uiIcon('info',20)}</span><div><strong id="forecast-expertise-disclaimer-title">${esc(t('forecastExpertiseDisclaimerTitle'))}</strong><p>${esc(t('forecastExpertiseDisclaimerBody'))}</p></div></aside>`;
}

function renderAbout(){
  const {t}=i18n();
  const engineCards=FORECAST_ENGINES.map(engine=>{const meta=forecastEngineUi(engine);return `<article class="about-visual-engine ${meta.modeClass}"><span class="about-visual-engine-symbol" aria-hidden="true">${meta.symbol}</span><div class="about-visual-engine-copy"><h3>${esc(t(`forecastEngine${meta.key}`))}</h3><p>${esc(t(`aboutVisualEngine${meta.key}Short`))}</p></div></article>`;}).join('');
  const modelCards=['AROME','ICON','ECMWF','GFS','UKMO'].map((model,index)=>`<span class="about-visual-model model-${index+1}"><i aria-hidden="true">${model.slice(0,1)}</i><strong>${model}</strong></span>`).join('');
  const conditionsDry=['CLEAR','MAINLY_CLEAR','OVERCAST','FOG'].map(condition=>`<span>${weatherIcons.render(condition,{size:'small'})}</span>`).join('');
  const conditionsWet=['RAIN','SNOW','FREEZING_RAIN','THUNDERSTORM'].map(condition=>`<span>${weatherIcons.render(condition,{size:'small'})}</span>`).join('');
  const radarFrames=[['now','aboutVisualRadarObserved'],[15,null],[30,null],[45,null],[60,null]].map(([horizon,key],index)=>`<div class="about-visual-radar-frame frame-${index}"><span>${key?esc(t(key)):`+${horizon} min`}</span><div class="about-visual-radar-map"><i class="about-visual-radar-cell" aria-hidden="true"></i>${index?`<i class="about-visual-radar-envelope" aria-hidden="true"></i>`:''}${index===0?`<i class="about-visual-radar-origin" aria-hidden="true"></i>`:''}</div></div>`).join('');
  const trendSvg=`<svg class="about-visual-mini-chart" viewBox="0 0 210 74" aria-hidden="true"><path d="M5 56L43 29L82 43L121 17L160 34L205 12"/><path d="M5 43L43 50L82 25L121 46L160 20L205 36"/><path d="M5 61L43 42L82 55L121 35L160 48L205 27"/></svg>`;
  return `<main class="page about-page about-visual-page">
    <section class="about-hero about-hero-simple about-visual-hero">
      <h1>${esc(t('aboutVisualTitle'))}</h1>
      <p>${esc(t('aboutVisualLead'))}</p>
    </section>
    <section class="about-visual-takeaways" aria-label="${esc(t('aboutVisualTakeawaysTitle'))}"><article><span>${uiIcon('layers',21)}</span><div><h3>${esc(t('aboutVisualTakeawayModelsTitle'))}</h3><p>${esc(t('aboutVisualTakeawayModelsBody'))}</p></div></article><article><span class="about-visual-takeaway-sigma">Σ</span><div><h3>${esc(t('aboutVisualTakeawaySynthesisTitle'))}</h3><p>${esc(t('aboutVisualTakeawaySynthesisBody'))}</p></div></article><article><span>◎</span><div><h3>${esc(t('aboutVisualTakeawayUncertaintyTitle'))}</h3><p>${esc(t('aboutVisualTakeawayUncertaintyBody'))}</p></div></article></section>
    ${renderForecastExpertiseDisclaimer()}

    <section class="about-visual-story about-method" aria-label="${esc(t('aboutVisualTitle'))}">
      <div class="about-method-flow about-visual-steps">
        <article class="about-visual-step about-visual-step-models">
          <div class="about-visual-step-copy"><span class="about-visual-step-number">1</span><div><h2>${esc(t('aboutVisualStepModelsTitle'))}</h2><p>${esc(t('aboutVisualStepModelsBody'))}</p></div></div>
          <div class="about-visual-step-scene about-visual-model-scene"><div class="about-visual-model-grid">${modelCards}</div><div class="about-visual-model-collector" aria-hidden="true"><span></span><div><img src="${attr(appAssetUrl('assets/icon.png'))}" alt=""></div></div></div>
        </article>

        <article class="about-visual-step about-visual-step-engines">
          <div class="about-visual-step-copy"><span class="about-visual-step-number">2</span><div><h2>${esc(t('aboutVisualStepEnginesTitle'))}</h2><p>${esc(t('aboutVisualStepEnginesBody'))}</p></div></div>
          <div class="about-visual-step-scene"><div class="about-visual-scene-kicker">${esc(t('aboutVisualEnginesKicker'))}</div><div class="about-visual-engine-grid">${engineCards}</div><div class="about-visual-variable-row" aria-label="${esc(t('aboutVisualVariablesTitle'))}"><span><i>${summaryMetricIcon('temperature')}</i><strong>${esc(t('aboutVisualVariableTemperature'))}</strong></span><span><i>${summaryMetricIcon('precipitation')}</i><strong>${esc(t('aboutVisualVariablePrecipitation'))}</strong></span><span><i>${summaryMetricIcon('wind')}</i><strong>${esc(t('aboutVisualVariableWind'))}</strong></span><span><i>${summaryMetricIcon('wind')}</i><strong>${esc(t('aboutVisualVariableGusts'))}</strong></span><span><i class="about-visual-percent">%</i><strong>${esc(t('aboutVisualVariableHumidity'))}</strong></span><span><i>${summaryMetricIcon('cloud')}</i><strong>${esc(t('aboutVisualVariableCloud'))}</strong></span></div></div>
        </article>

        <article class="about-visual-step about-visual-step-conditions">
          <div class="about-visual-step-copy"><span class="about-visual-step-number">3</span><div><h2>${esc(t('aboutVisualStepConditionsTitle'))}</h2><p>${esc(t('aboutVisualStepConditionsBody'))}</p></div></div>
          <div class="about-visual-step-scene about-visual-consensus"><div class="about-visual-consensus-top"><div class="dry"><strong>${esc(t('aboutVisualDryFamily'))}</strong><span>${weatherIcons.render('MAINLY_CLEAR',{size:'small'})}</span></div><b>VS</b><div class="wet"><span>${weatherIcons.render('RAIN',{size:'small'})}</span><strong>${esc(t('aboutVisualPrecipFamily'))}</strong></div></div><div class="about-visual-consensus-branches"><div><strong>${esc(t('aboutVisualSkyFog'))}</strong><div class="about-visual-condition-icons">${conditionsDry}</div></div><div><strong>${esc(t('aboutVisualRainSnowIceStorm'))}</strong><div class="about-visual-condition-icons">${conditionsWet}</div></div></div><div class="about-visual-note">${uiIcon('check',16)}<span>${esc(t('aboutVisualConsensusNote'))}</span></div></div>
        </article>

        <article class="about-visual-step about-visual-step-agreement">
          <div class="about-visual-step-copy"><span class="about-visual-step-number">4</span><div><h2>${esc(t('aboutVisualStepAgreementTitle'))}</h2><p>${esc(t('aboutVisualStepAgreementBody'))}</p></div></div>
          <div class="about-visual-step-scene about-visual-agreement-grid"><div class="about-visual-signal-card convergence"><div class="about-visual-signal-head"><span>${uiIcon('check',18)}</span><strong>${esc(t('aboutVisualConvergenceStrong'))}</strong></div><div class="about-visual-signal-dots"><i></i><i></i><i></i><i></i><i></i></div><svg viewBox="0 0 120 36" aria-hidden="true"><path d="M4 30L28 24L50 25L72 14L94 17L116 5"/></svg><small>${esc(t('aboutVisualAgreementCaption'))}</small></div><div class="about-visual-signal-card divergence"><div class="about-visual-signal-head"><span>!</span><strong>${esc(t('aboutVisualDivergence'))}</strong></div><div class="about-visual-signal-dots"><i></i><i></i><i></i><i></i><i></i></div><svg viewBox="0 0 120 36" aria-hidden="true"><path d="M4 25L28 11L50 29L72 8L94 23L116 4"/></svg><small>${esc(t('aboutVisualUncertaintyCaption'))}</small></div><div class="about-callout about-visual-agreement-callout">${esc(t('aboutAgreementCallout'))}</div></div>
        </article>

        <article class="about-visual-step about-visual-step-radar">
          <div class="about-visual-step-copy"><span class="about-visual-step-number">5</span><div><h2>${esc(t('aboutVisualStepRadarTitle'))}</h2><p>${esc(t('aboutVisualStepRadarBody'))}</p></div></div>
          <div class="about-visual-step-scene"><div class="about-visual-radar-frames">${radarFrames}</div><div class="about-visual-radar-direction" aria-hidden="true"><span></span><i></i></div><div class="about-visual-note radar">${uiIcon('info',16)}<span>${esc(t('aboutVisualRadarHelp'))}</span></div></div>
        </article>

        <article class="about-visual-step about-visual-step-decision">
          <div class="about-visual-step-copy"><span class="about-visual-step-number">6</span><div><h2>${esc(t('aboutVisualStepDecisionTitle'))}</h2><p>${esc(t('aboutVisualStepDecisionBody'))}</p></div></div>
          <div class="about-visual-step-scene about-visual-dashboard"><div class="about-visual-dashboard-card"><strong>${esc(t('aboutVisualDecisionSynthesis'))}</strong>${trendSvg}</div><div class="about-visual-dashboard-card"><strong>${esc(t('aboutVisualDecisionAgreement'))}</strong><div class="about-visual-dashboard-dots"><span class="good"></span><span class="good"></span><span class="good"></span><span></span><span></span><span class="medium"></span><span class="medium"></span><span class="low"></span><span></span><span></span></div></div><div class="about-visual-dashboard-card conditions"><strong>${esc(t('aboutVisualDecisionConditions'))}</strong><div>${weatherIcons.render('CLEAR',{size:'small'})}${weatherIcons.render('PARTLY_CLOUDY',{size:'small'})}${weatherIcons.render('RAIN',{size:'small'})}${weatherIcons.render('THUNDERSTORM',{size:'small'})}</div><small>${esc(t('aboutVisualDecisionConfidence'))}</small><i class="about-visual-confidence-bar" aria-hidden="true"></i></div></div>
        </article>
      </div>
    </section>

    <section class="about-visual-practical"><div class="about-layout about-layout-simple"><section class="section-card about-principle-card"><div class="about-section-head"><div><h2>${esc(t('aboutDataTitle'))}</h2><p>${esc(t('aboutDataBody'))}</p></div><span class="about-mini-badge">Open-Meteo</span></div><div class="about-callout">${esc(t('aboutLocalCallout'))}</div></section><section class="section-card about-principle-card"><div class="about-section-head"><div><h2>${esc(t('aboutMarineTitle'))}</h2><p>${esc(t('aboutMarineBody'))}</p></div><span class="about-mini-badge">Marine</span></div><div class="about-callout warning">${esc(t('marineDisclaimer'))}</div></section></div></section>

  </main>`;
}

function homeTimelinePoints(f,forecastOptions,maxPoints=12,now=new Date(),stepHours=1){
  return selectRegularTimelinePoints(cachedTimelinePoints(f,'HOURLY',now,normalizeForecastOptions(forecastOptions)),maxPoints,stepHours).map(point=>({...point,night:isNightAt(f,point.timestamp)}));
}
function homeAgreementText(percent,familyCount){
  const {t}=i18n();
  if(!Number.isFinite(percent))return familyCount<2?t('homeAgreementUnavailable'):t('homeAgreementPending');
  if(percent>=80)return t('homeAgreementHigh');
  if(percent>=60)return t('homeAgreementGood');
  return t('homeAgreementLow');
}
function homeCoherenceText(percent,familyCount){
  const {t}=i18n();
  if(!Number.isFinite(percent))return familyCount<2?t('homeCoherenceUnavailable'):t('homeCoherencePending');
  if(percent>=80)return t('homeCoherenceHigh');
  if(percent>=60)return t('homeCoherenceMedium');
  return t('homeCoherenceLow');
}
function apparentTemperatureText(value){return Number.isFinite(value)?measurement('temperature',value,{digits:1}):'—';}
function apparentDailyText(min,max){return Number.isFinite(min)||Number.isFinite(max)?`${apparentTemperatureText(min)} / ${apparentTemperatureText(max)}`:'—';}
function apparentPointText(point,mode='HOURLY'){
  return mode==='HOURLY'?apparentTemperatureText(point.apparentTemperatureC):apparentDailyText(point.apparentTempMinC,point.apparentTempMaxC);
}
function renderHomeWeatherTimeline(points,chartKey='home'){
  const {t}=i18n();
  if(!points.length)return '';
  const step=64,width=points.length*step,height=92,plotTop=20,plotBottom=76,finiteTemps=points.flatMap(point=>[point.temperatureC,point.apparentTemperatureC,point.dewPointC]).filter(Number.isFinite),rawMin=finiteTemps.length?Math.min(...finiteTemps):0,rawMax=finiteTemps.length?Math.max(...finiteTemps):1,center=(rawMin+rawMax)/2,span=Math.max(4,rawMax-rawMin+2),min=center-span/2,max=center+span/2,y=temp=>plotTop+(max-temp)*(plotBottom-plotTop)/(max-min),x=index=>index*step+step/2,safeKey=String(chartKey||'home').replace(/[^a-zA-Z0-9_-]/g,'-'),gradientId=`home-temp-gradient-${safeKey}`;
  const coords=points.map((point,index)=>Number.isFinite(point.temperatureC)?{x:x(index),y:y(point.temperatureC),temp:point.temperatureC}:null),path=svgPathFromPoints(coords),apparentPath=svgPathFromPoints(points.map((point,index)=>Number.isFinite(point.apparentTemperatureC)?{x:x(index),y:y(point.apparentTemperatureC)}:null)),allFinite=coords.every(Boolean),area=allFinite&&path?`${path} L ${coords.at(-1).x.toFixed(2)} ${plotBottom} L ${coords[0].x.toFixed(2)} ${plotBottom} Z`:'';
  const gradientStops=points.map((point,index)=>`<stop offset="${points.length===1?0:(index/(points.length-1))*100}%" stop-color="${attr(temperatureHeatColor(point.temperatureC))}"/>`).join('');
  const columns=points.map((point,index)=>`<rect class="home-weather-heat-column" x="${index*step}" y="0" width="${step}" height="${height}" fill="${attr(temperatureHeatColor(point.temperatureC))}"/>`).join('');
  const pointMarks=points.map((point,index)=>{
    if(!Number.isFinite(point.temperatureC))return '';
    const conditionInfo=localizedConditionInfo(point.condition),prob=point.precipitationPercent,amount=point.precipitationConditionalMm,tooltip=`${timeLabel(point.timestamp)} · ${conditionInfo.label} · ${measurement('temperature',point.temperatureC,{digits:1})} · ${t('apparentTemperature')} ${apparentTemperatureText(point.apparentTemperatureC)}${Number.isFinite(prob)?` · ${t('homeRainProbabilityValue',{percent:Math.round(prob)})}`:''}${isWetPrecipitation(amount)?` · ${t('homeWatchRainAmount',{amount:measurement('precipitation',amount)})}`:''}`;
    return `<g class="home-temperature-point"><title>${esc(tooltip)}</title><circle cx="${x(index)}" cy="${y(point.temperatureC).toFixed(2)}" r="3.8" fill="${attr(temperatureHeatColor(point.temperatureC))}"/><text x="${x(index)}" y="${Math.max(12,y(point.temperatureC)-8).toFixed(2)}" text-anchor="middle">${esc(`${fmt(unitValue('temperature',point.temperatureC))}°`)}</text></g>`;
  }).join('');
  const hourAxis=points.map(point=>{
    const conditionInfo=localizedConditionInfo(point.condition),prob=point.precipitationPercent,amount=point.precipitationConditionalMm,temp=point.temperatureC,tooltip=`${timeLabel(point.timestamp)} · ${point.condition?conditionInfo.label:t('dataUnavailable')} · ${Number.isFinite(temp)?measurement('temperature',temp,{digits:1}):'—'} · ${t('apparentTemperature')} ${apparentTemperatureText(point.apparentTemperatureC)}${Number.isFinite(prob)?` · ${t('homeRainProbabilityValue',{percent:Math.round(prob)})}`:''}${isWetPrecipitation(amount)?` · ${t('homeWatchRainAmount',{amount:measurement('precipitation',amount)})}`:''}`;
    return `<div class="home-weather-axis-hour" style="--heat-color:${attr(temperatureHeatColor(temp))}" title="${attr(tooltip)}"><span class="home-weather-axis-condition">${point.condition?aggregateConditionMarkup(point,'tiny'):'<span class="home-weather-axis-empty" aria-hidden="true">—</span>'}</span><time>${esc(timeLabel(point.timestamp))}</time></div>`;
  }).join('');
  const rainEvents=groupRainTimelineEvents(points),eventStarts=new Set(rainEvents.map(event=>event.start)),eventEnds=new Set(rainEvents.map(event=>event.end));
  const rainHours=points.map((point,index)=>{
    const probability=Number.isFinite(point.precipitationPercent)?Math.max(0,Math.min(100,point.precipitationPercent)):null,amount=point.precipitationConditionalMm,wet=eventStarts.has(index)||eventEnds.has(index)||rainEvents.some(event=>index>event.start&&index<event.end),classes=['home-weather-rain-hour',wet?'is-wet':'is-low',eventStarts.has(index)?'is-event-start':'',eventEnds.has(index)?'is-event-end':''].filter(Boolean).join(' '),probabilityLabel=Number.isFinite(probability)?`${Math.round(probability)}%`:'—',amountLabel=isWetPrecipitation(amount)?measurement('precipitation',amount):'',tooltip=`${timeLabel(point.timestamp)} · ${t('timelineRain')} · ${Number.isFinite(probability)?t('homeRainProbabilityValue',{percent:Math.round(probability)}):t('dataUnavailable')}${amountLabel?` · ${t('homeWatchRainAmount',{amount:measurement('precipitation',amount)})}`:''}`;
    return `<div class="${classes}" style="--rain-soft:${Number.isFinite(probability)?Math.round(probability*.15):0}%;--rain-wet-top:${Number.isFinite(probability)?Math.round(12+probability*.42):12}%;--rain-wet-bottom:${Number.isFinite(probability)?Math.round(5+probability*.18):5}%" title="${attr(tooltip)}" aria-label="${attr(tooltip)}"><span class="home-weather-rain-probability">${weatherIcons.renderMetric('precipitation',{size:'micro'})}<strong>${esc(probabilityLabel)}</strong></span>${amountLabel?`<small>${esc(amountLabel)}</small>`:''}</div>`;
  }).join('');
  return `<div class="home-weather-timeline-wrap"><div class="home-weather-timeline-scroll" role="region" tabindex="0" aria-label="${esc(t('homeMiniTimelineAria'))}"><div class="home-weather-timeline" style="--home-timeline-cols:${points.length};--home-timeline-step:${step}px"><svg class="home-temperature-plot" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="button" tabindex="0" data-action="open-graphic-view" data-graphic-city-id="${attr(chartKey)}" aria-label="${attr(`${t('temperature')} · ${t('graphicView')}`)}"><defs><linearGradient id="${attr(gradientId)}" x1="0" x2="1" y1="0" y2="0">${gradientStops}</linearGradient></defs>${columns}<line class="home-temperature-baseline" x1="0" y1="${plotBottom}" x2="${width}" y2="${plotBottom}"/>${area?`<path class="home-temperature-area" d="${area}" fill="url(#${attr(gradientId)})"/>`:''}${path?`<path class="home-temperature-line" d="${path}" stroke="url(#${attr(gradientId)})"/>`:''}${apparentPath?`<path class="home-apparent-temperature-line" d="${apparentPath}"/>`:''}${pointMarks}</svg><div class="home-weather-axis" aria-hidden="true">${hourAxis}</div><div class="home-weather-event-lane"><div class="home-weather-rain-track" style="--home-timeline-cols:${points.length}">${rainHours}</div></div></div></div></div>`;
}
function homeWatchCandidate(city,f,forecastOptions,now=new Date()){
  const {t}=i18n(),timezone=f?.city?.timezone||f?.timezone||city?.timezone||'UTC',points=activeTodayHourlyPoints(homeTimelinePoints(f,forecastOptions,8,now,3),timezone,now).slice(0,8);if(!points.length)return null;
  const candidates=[];
  const low=points.filter(p=>Number.isFinite(p.convergencePercent)).sort((a,b)=>a.convergencePercent-b.convergencePercent)[0];
  if(low&&low.convergencePercent<50)candidates.push({score:110-low.convergencePercent,tone:'warning',icon:'⚠',city,body:t('homeWatchDivergence',{time:timeLabel(low.timestamp),percent:Math.round(low.convergencePercent)})});
  const rain=points.filter(p=>Number.isFinite(p.precipitationPercent)&&p.precipitationPercent>=60).sort((a,b)=>(b.precipitationPercent||0)-(a.precipitationPercent||0))[0];
  if(rain){const amount=Number.isFinite(rain.precipitationConditionalMm)?` · ${t('homeWatchRainAmount',{amount:measurement('precipitation',rain.precipitationConditionalMm)})}`:'';candidates.push({score:78+(rain.precipitationPercent||0)/10,tone:'rain',icon:weatherIcons.renderMetric('rain',{size:'small'}),city,body:`${t('homeWatchRain',{time:timeLabel(rain.timestamp),percent:Math.round(rain.precipitationPercent)})}${amount}`});}
  const windy=points.filter(p=>Number.isFinite(p.windGustKmh)&&p.windGustKmh>=60||Number.isFinite(p.windKmh)&&p.windKmh>=40).sort((a,b)=>Math.max(b.windGustKmh||0,b.windKmh||0)-Math.max(a.windGustKmh||0,a.windKmh||0))[0];
  if(windy)candidates.push({score:72+Math.max(windy.windGustKmh||0,windy.windKmh||0)/10,tone:'wind',icon:weatherIcons.renderMetric('wind',{size:'small'}),city,body:t('homeWatchWind',{time:timeLabel(windy.timestamp),value:measurement('wind',windy.windGustKmh||windy.windKmh,{compact:true})})});
  const first=points.find(p=>Number.isFinite(p.temperatureC));if(first){let shift=null;for(const p of points){if(!Number.isFinite(p.temperatureC))continue;const delta=p.temperatureC-first.temperatureC;if(!shift||Math.abs(delta)>Math.abs(shift.delta))shift={delta,p};}if(shift&&Math.abs(shift.delta)>=5)candidates.push({score:58+Math.abs(shift.delta),tone:'temperature',icon:weatherIcons.renderMetric('temperature',{size:'small'}),city,body:t(shift.delta>0?'homeWatchTempUp':'homeWatchTempDown',{time:timeLabel(shift.p.timestamp),value:measurement('temperatureDelta',Math.abs(shift.delta))})});}
  return candidates.sort((a,b)=>b.score-a.score)[0]||null;
}
function renderHomeWatchlist(){
  const {t}=i18n(),now=new Date(),items=favoriteCities().map(city=>{const f=state.forecasts[city.id];return f?homeWatchCandidate(city,f,forecastEngineContext(city.id),now):null;}).filter(Boolean).sort((a,b)=>b.score-a.score).slice(0,4);
  return `<aside class="home-watch-section" aria-label="${esc(t('homeWatchTitle'))}"><p class="home-watch-lead">${esc(t('homeWatchLead'))}</p>${items.length?`<div class="home-watch-grid">${items.map(item=>`<button class="home-watch-item ${item.tone}" data-action="open-watch-city" data-city-id="${attr(item.city.id)}"><span class="home-watch-icon">${item.icon}</span><span><strong>${esc(item.city.name)}</strong><small>${esc(item.body)}</small></span><span class="home-watch-arrow">→</span></button>`).join('')}</div>`:`<div class="home-watch-clear"><span>✓</span><div><strong>${esc(t('homeWatchClearTitle'))}</strong><p>${esc(t('homeWatchClearBody'))}</p></div></div>`}</aside>`;
}
function localizedCountryName(city){
  const code=String(city?.countryCode||'').trim().toUpperCase();if(!code)return String(city?.country||'').trim();
  const locale=i18n().locale;let formatter=displayNames.get(locale);
  try{if(!formatter){formatter=new Intl.DisplayNames([locale],{type:'region'});displayNames.set(locale,formatter);}return formatter.of(code)||String(city?.country||'').trim();}catch{return String(city?.country||'').trim();}
}
function seoCityLocationLabel(city){
  const cityKey=slugifyCityName(city?.name||''),parts=[city?.department,city?.region||city?.admin1,localizedCountryName(city)].map(value=>String(value||'').trim()).filter(value=>value&&slugifyCityName(value)!==cityKey);
  return [...new Set(parts)].join(' · ');
}
function renderSeoDetailTitleContext(city){
  const {t}=i18n(),seo=matchSeoCity(city);if(!seo)return '';
  return `<div class="detail-seo-context"><strong>${esc(t('seoCityContextTitle',{city:seo.name}))}</strong><span>${esc(t('seoCityContextLead',{city:seo.name}))} ${esc(t('seoCityContextLocation',{city:seo.name,location:seoCityLocationLabel(seo)}))}</span></div>`;
}

function vigilanceLevelMeta(level){return VIGILANCE_LEVELS[Math.max(1,Math.min(4,Number(level)||1))]||VIGILANCE_LEVELS[1];}
function vigilanceLevelLabel(level){return i18n().t(vigilanceLevelMeta(level).labelKey);}
function vigilancePhenomenonLabel(id){return i18n().t(VIGILANCE_PHENOMENA[String(id)]?.labelKey||'vigilancePhenomenonOther');}
function vigilancePhenomenonIcon(id){
  const kind=VIGILANCE_PHENOMENA[String(id)]?.icon;
  if(kind==='wind')return weatherIcons.renderMetric('wind',{size:'small'});
  if(kind==='rain'||kind==='flood'||kind==='waves')return weatherIcons.renderMetric('precipitation',{size:'small'});
  if(kind==='storm')return weatherIcons.render('THUNDERSTORM',{size:'small'});
  if(kind==='snow')return weatherIcons.render('SNOW',{size:'small'});
  if(kind==='heat'||kind==='cold')return weatherIcons.renderMetric('temperature',{size:'small'});
  return `<span class="vigilance-fallback-icon" aria-hidden="true">${kind==='avalanche'?'△':'!'}</span>`;
}
function vigilanceDateTime(timestamp,city,{date=true,time=true}={}){
  const d=new Date(timestamp);if(!Number.isFinite(d.getTime()))return '—';
  try{return formatDateTime(d,{timeZone:city?.timezone||'Europe/Paris',...(date?{weekday:'short',day:'numeric',month:'short'}:{}),...(time?{hour:'2-digit',minute:'2-digit'}:{})});}catch{return d.toLocaleString();}
}
function vigilanceFullDate(timestamp,city){
  const d=new Date(timestamp);if(!Number.isFinite(d.getTime()))return '—';
  try{return formatDateTime(d,{timeZone:city?.timezone||'Europe/Paris',weekday:'long',day:'numeric',month:'long'});}catch{return vigilanceDateTime(timestamp,city,{date:true,time:false});}
}
function vigilanceFresh(data){return data&&Number.isFinite(data.cachedAt)&&Date.now()-data.cachedAt<5*60_000;}
async function refreshVigilanceData(cityId,force=false,renderUpdates=true){
  const city=state.cities.find(c=>c.id===cityId);if(!city||!state.online||vigilanceLoading.has(cityId))return;
  const existing=vigilanceByCity.get(cityId);if(!force&&vigilanceFresh(existing))return;
  vigilanceLoading.add(cityId);if(renderUpdates&&state.route.name==='city'&&state.route.id===cityId)render();
  try{
    const data=await fetchVigilanceForCity(city,{force,includeCoast:marineOptionAvailable(city)});vigilanceByCity.set(cityId,data);
    const resolved=data?.departmentResolution;if(resolved?.supported&&resolved.code){let changed=false;if(city.departmentCode!==resolved.code){city.departmentCode=resolved.code;changed=true;}if(resolved.admin2&&!city.admin2){city.admin2=resolved.admin2;changed=true;}if(resolved.countryCode&&!city.countryCode){city.countryCode=resolved.countryCode;changed=true;}if(resolved.postcodes?.length&&!city.postcodes?.length){city.postcodes=[...resolved.postcodes];changed=true;}if(changed&&!city.seoTransient)persistFavoriteCities();}
  }catch(error){console.warn('Vigilance Météo-France:',error);vigilanceByCity.set(cityId,{supported:true,configured:true,unavailable:true,error:error?.code||'NETWORK_ERROR',periods:[],cachedAt:Date.now()});}
  finally{vigilanceLoading.delete(cityId);if(renderUpdates&&((state.route.name==='city'&&state.route.id===cityId)||state.route.name==='home'))render();}
}
function vigilanceActiveSummary(data){
  const max=vigilanceMaxLevel(data),phenomena=activeVigilancePhenomena(data,2);return {max,phenomena};
}
function renderHomeVigilance(){
  const {t}=i18n(),items=favoriteCities().filter(isVigilanceSupportedCity).map(city=>{const data=vigilanceByCity.get(city.id);if(!data?.supported||data.unavailable)return null;const summary=vigilanceActiveSummary(data);return summary.max>=2?{city,data,...summary}:null;}).filter(Boolean).sort((a,b)=>b.max-a.max||a.city.name.localeCompare(b.city.name,i18n().locale));if(!items.length)return '';
  const globalMax=Math.max(...items.map(x=>x.max)),meta=vigilanceLevelMeta(globalMax);
  return `<section class="home-vigilance vigilance-level-${meta.key}" aria-label="${attr(t('vigilanceOfficialTitle'))}"><div class="home-vigilance-head"><div class="home-vigilance-title"><span class="home-vigilance-alert-mark" aria-hidden="true">${uiIcon('alert',18)}</span><div><span class="home-section-kicker">${esc(t('vigilanceOfficialSource'))}</span><h2>${esc(t('vigilanceOfficialTitle'))}</h2></div></div><span class="vigilance-level-badge vigilance-level-${meta.key}">${esc(vigilanceLevelLabel(globalMax))}</span></div><div class="home-vigilance-grid">${items.map(item=>{const level=vigilanceLevelMeta(item.max),names=item.phenomena.map(x=>vigilancePhenomenonLabel(x.id)).join(' · '),phenomena=item.phenomena.map(x=>`<span class="home-vigilance-phenomenon"><span class="home-vigilance-phenomenon-icon" aria-hidden="true">${vigilancePhenomenonIcon(x.id)}</span><span>${esc(vigilancePhenomenonLabel(x.id))}</span></span>`).join('<span class="home-vigilance-separator" aria-hidden="true">·</span>');return `<button class="home-vigilance-item vigilance-level-${level.key}" data-city-open="${attr(item.city.id)}" title="${attr(names||vigilanceLevelLabel(item.max))}"><span class="home-vigilance-status" aria-hidden="true">${uiIcon('alert',14)}</span><span class="home-vigilance-copy"><strong>${esc(item.city.name)}</strong><small class="home-vigilance-phenomena">${phenomena||esc(vigilanceLevelLabel(item.max))}</small></span><b>${esc(vigilanceLevelLabel(item.max))}</b></button>`;}).join('')}</div></section>`;
}
function vigilanceTimeline(data,city){
  const {t}=i18n(),phenomena=activeVigilancePhenomena(data,2);if(!phenomena.length)return `<div class="vigilance-clear"><span>✓</span><div><strong>${esc(t('vigilanceClearTitle'))}</strong><p>${esc(t('vigilanceClearBody'))}</p></div></div>`;
  const periods=(data.periods||[]).filter(p=>p.beginTime&&p.endTime),start=Math.min(...periods.map(p=>Date.parse(p.beginTime)).filter(Number.isFinite)),end=Math.max(...periods.map(p=>Date.parse(p.endTime)).filter(Number.isFinite));if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start)return '';
  const duration=end-start,hours=duration/3600_000,minWidth=Math.max(900,Math.round(220+hours*28)),tickStep=3*3600_000,edgeLabelGap=2.25*3600_000,ticks=[];for(let ms=start;ms<=end+60_000;ms+=tickStep)ticks.push(ms);if(Math.abs((ticks.at(-1)||start)-end)>60_000)ticks.push(end);else ticks[ticks.length-1]=end;if(ticks.length>2&&ticks[1]-start<edgeLabelGap)ticks.splice(1,1);if(ticks.length>2&&end-ticks.at(-2)<edgeLabelGap)ticks.splice(-2,1);
  const now=Date.now(),nowPct=now>=start&&now<=end?((now-start)/duration)*100:null;
  const termBands=`<div class="vigilance-term-bands" aria-hidden="true">${periods.map(period=>{const a=Math.max(start,Date.parse(period.beginTime)),b=Math.min(end,Date.parse(period.endTime)),left=(a-start)/duration*100,width=(b-a)/duration*100,label=String(period.term||'').toUpperCase()==='J'?t('today'):(String(period.term||'').toUpperCase()==='J1'?'J+1':String(period.term||'')),dateLabel=vigilanceFullDate(period.beginTime,city);return Number.isFinite(a)&&Number.isFinite(b)&&b>a?`<span style="left:${left.toFixed(3)}%;width:${width.toFixed(3)}%"><b>${esc(label)}</b><small>${esc(dateLabel)}</small></span>`:'';}).join('')}</div>`;
  const axis=`<div class="vigilance-axis" aria-hidden="true">${ticks.map((ms,index)=>`<span class="${index===0?'vigilance-axis-start':index===ticks.length-1?'vigilance-axis-end':''}" style="left:${((ms-start)/duration*100).toFixed(3)}%"><b>${esc(vigilanceDateTime(new Date(ms).toISOString(),city,{date:false,time:true}))}</b></span>`).join('')}</div>`;
  const rows=phenomena.map(phen=>{const intervals=phen.intervals.filter(x=>Number(x.colorId)>=2&&x.beginTime&&x.endTime),meta=vigilanceLevelMeta(phen.maxColorId);return `<div class="vigilance-timeline-row"><div class="vigilance-timeline-label"><span class="vigilance-phenomenon-icon">${vigilancePhenomenonIcon(phen.id)}</span><span><strong>${esc(vigilancePhenomenonLabel(phen.id))}</strong><small class="vigilance-level-${meta.key}">${esc(vigilanceLevelLabel(phen.maxColorId))}</small></span></div><div class="vigilance-track">${intervals.map(interval=>{const a=Math.max(start,Date.parse(interval.beginTime)),b=Math.min(end,Date.parse(interval.endTime));if(!Number.isFinite(a)||!Number.isFinite(b)||b<=a)return '';const left=(a-start)/duration*100,width=(b-a)/duration*100,level=vigilanceLevelMeta(interval.colorId),scope=interval.scope==='coast'?` · ${t('vigilanceCoast')}`:'',approx=interval.timingApproximate?` · ${t('vigilanceTimingApproximate')}`:'';return `<span class="vigilance-segment vigilance-level-${level.key}${interval.timingApproximate?' vigilance-segment-approximate':''}" style="left:${left.toFixed(3)}%;width:${Math.max(.6,width).toFixed(3)}%" title="${attr(`${vigilancePhenomenonLabel(phen.id)} · ${vigilanceLevelLabel(interval.colorId)}${scope}${approx} · ${vigilanceDateTime(interval.beginTime,city)} → ${vigilanceDateTime(interval.endTime,city)}`)}"></span>`;}).join('')}${nowPct!=null?`<i class="vigilance-now" style="left:${nowPct.toFixed(3)}%" title="${attr(t('now'))}"></i>`:''}</div></div>`;}).join('');
  return `<div class="vigilance-timeline-scroll"><div class="vigilance-timeline" style="min-width:${minWidth}px;--vigilance-duration:${duration}">${termBands}${axis}${rows}</div></div><div class="vigilance-timeline-legend"><span class="vigilance-level-yellow"><i></i>${esc(t('vigilanceLevelYellow'))}</span><span class="vigilance-level-orange"><i></i>${esc(t('vigilanceLevelOrange'))}</span><span class="vigilance-level-red"><i></i>${esc(t('vigilanceLevelRed'))}</span><span class="vigilance-now-legend"><i></i>${esc(t('now'))}</span><span class="vigilance-approx-legend"><i></i>${esc(t('vigilanceTimingApproximate'))}</span></div>`;
}
function renderVigilanceSection(city){
  if(!isVigilanceSupportedCity(city))return '';
  const {t}=i18n(),data=vigilanceByCity.get(city.id),loading=vigilanceLoading.has(city.id);if(data?.supported===false)return '';
  if(!data&&!loading&&state.online)queueMicrotask(()=>refreshVigilanceData(city.id,false));
  const title=`<div><h2>${esc(t('vigilanceOfficialTitle'))}</h2><p>${esc(t('vigilanceDetailIntro'))}</p></div>`;
  if(loading&&!data)return `<section class="section section-card vigilance-section" id="vigilance"><div class="section-head">${title}</div><div class="loader"></div></section>`;
  if(data?.configured===false)return `<section class="section section-card vigilance-section" id="vigilance"><div class="section-head">${title}</div><div class="banner info"><strong>${esc(t('vigilanceNotConfiguredTitle'))}</strong><span>${esc(t('vigilanceNotConfiguredBody'))}</span></div></section>`;
  if(data?.unavailable)return `<section class="section section-card vigilance-section" id="vigilance"><div class="section-head">${title}<button class="btn tonal" data-action="refresh-vigilance">${esc(t('refresh'))}</button></div><div class="banner warning">${esc(t('vigilanceUnavailable'))}</div></section>`;
  if(!data)return '';
  const max=vigilanceMaxLevel(data),meta=vigilanceLevelMeta(max),active=activeVigilancePhenomena(data,2),updated=data.updateTime||data.productDatetime;
  return `<section class="section section-card vigilance-section vigilance-level-${meta.key}" id="vigilance"><div class="section-head vigilance-section-head">${title}<div class="vigilance-head-actions"><span class="vigilance-level-badge vigilance-level-${meta.key}">${esc(vigilanceLevelLabel(max))}</span><button class="btn subtle" data-action="refresh-vigilance" ${loading?'disabled':''}><span class="btn-icon ${loading?'spinning':''}">${uiIcon('refresh')}</span>${esc(t('refresh'))}</button></div></div><div class="vigilance-summary"><strong>${esc(active.length?t('vigilanceActiveCount',{count:active.length}):t('vigilanceNoActivePhenomenon'))}</strong><span>${esc(t('vigilanceDepartmentLabel',{code:data.departmentCode||data.department||city.departmentCode||'—'}))}${updated?` · ${esc(t('vigilanceUpdatedAt',{date:vigilanceDateTime(updated,city)}))}`:''}</span></div>${vigilanceTimeline(data,city)}<div class="vigilance-source-note"><span>${esc(t('vigilanceOfficialIndependent'))}</span><a data-analytics-link="meteofrance_vigilance" href="https://vigilance.meteofrance.fr/" target="_blank" rel="noopener">${esc(t('vigilanceOpenOfficial'))} ↗</a></div></section>`;
}

function renderHome(){
  const {t}=i18n(),favorites=favoriteCities(),cards=favorites.map(renderCityCard).join(''),busy=state.loading.size,hasCities=favorites.length>0;
  const heroActions=`<div class="home-hero-actions"><button class="btn primary" data-action="open-add-city"><span class="btn-icon">${uiIcon('plus')}</span>${esc(t('addCity'))}</button>${favorites.length>=2?`<button class="btn tonal" data-action="open-city-compare">${esc(t('compareCities'))}</button>`:''}<button class="btn tonal" data-action="refresh-all" ${busy?'disabled':''}><span class="btn-icon ${busy?'spinning':''}">${uiIcon('refresh')}</span>${esc(t('refresh'))}</button></div>`;
  const columnHeading=(kicker,title)=>`<div class="home-section-heading home-column-heading"><div><span class="home-section-kicker">${esc(kicker)}</span><h2>${esc(title)}</h2></div></div>`;
  return `<main class="page home-page"><section class="home-hero"><div class="home-hero-main"><div class="home-hero-copy"><h1 class="home-hero-kicker">${esc(t('homeModernKicker'))}</h1><p>${esc(t('homeModernLead'))}</p>${renderHomeForecastMeta(favorites)}${heroActions}</div>${renderForecastExpertiseDisclaimer()}</div></section>${renderHomeVigilance()}${renderUserMessages()}${hasCities?`<div class="home-dashboard"><section class="home-cities-section">${columnHeading(t('homeFavoritesKicker'),t('cities'))}<div class="home-city-grid" aria-label="${esc(t('cities'))}">${cards}</div></section><div class="home-watch-column">${columnHeading(t('homeWatchKicker'),t('homeWatchTitle'))}${renderHomeWatchlist()}</div></div>`:`<section class="empty-state home-empty"><div class="big home-empty-logo-wrap"><img class="home-empty-logo" src="${attr(appAssetUrl('assets/icon.png'))}" alt="" aria-hidden="true"></div><h2>${esc(t('emptyTitle'))}</h2><p>${esc(t('emptyBody'))}</p><button class="btn primary" data-action="open-add-city">＋ ${esc(t('addCity'))}</button></section>`}</main>`;
}

// The daily cards use the day's maximum UV; hourly views use each slot's UV.
// UV is a single best-match forecast, not a multi-model agreement percentage.
function uvDisplayValue(value){return Number.isFinite(value)?fmt(value,1):'—';}
function uvRiskText(value){return i18n().t(`uvRisk${({low:'Low',moderate:'Moderate',high:'High','very-high':'VeryHigh',extreme:'Extreme',unavailable:'Unavailable'})[uvLevel(value)]}`);}
function renderUvInline(value){
  const {t}=i18n(),level=uvLevel(value),title=`${t('uvIndex')} : ${uvDisplayValue(value)} · ${uvRiskText(value)}`;
  return `<span class="uv-inline uv-level-${level}" title="${attr(title)}" aria-label="${attr(title)}"><span>UV</span><strong>${uvDisplayValue(value)}</strong></span>`;
}
function renderUvGauge(value,{summary=false}={}){
  const {t}=i18n(),available=Number.isFinite(value),level=uvLevel(value),progress=available?Math.max(0,Math.min(100,value/11*100)):0;
  const label=`${t('uvDailyMax')} : ${uvDisplayValue(value)} · ${uvRiskText(value)}`;
  // The summary and home UV tiles each provide their own header and value.
  return `<div class="uv-gauge ${summary?'uv-gauge-embedded ':''}uv-level-${level}" title="${attr(label)}" aria-label="${attr(label)}">${summary?'':`<div class="uv-gauge-header"><span>${esc(t('uvDailyMax'))}</span><strong>${uvDisplayValue(value)}</strong><small>${esc(uvRiskText(value))}</small></div>`}<div class="uv-gauge-track ${available?'':'uv-unavailable'}" style="--uv-progress:${progress.toFixed(1)}%" ${available?`role="meter" aria-label="${attr(t('uvIndex'))}" aria-valuemin="0" aria-valuemax="25" aria-valuenow="${value}"`:''}><i aria-hidden="true"></i></div><div class="uv-gauge-ticks" aria-hidden="true"><span>0</span><span>3</span><span>6</span><span>8</span><span>11+</span></div></div>`;
}

// The UV maximum is a regular home weather fact. Keep the detailed gauge within
// that tile so it shares the same grid, icon, spacing and responsive breakpoints.
function renderHomeUvFact(value){
  const {t}=i18n(),level=uvLevel(value);
  return `<div class="home-weather-fact uv uv-level-${level}"><span class="home-weather-fact-icon">${weatherIcons.renderMetric('uv',{size:'micro'})}</span><div class="home-weather-fact-copy"><span>${esc(t('uvDailyMax'))}</span><div class="home-uv-reading"><strong>${uvDisplayValue(value)}</strong><small>${esc(uvRiskText(value))}</small></div></div>${renderUvGauge(value,{summary:true})}</div>`;
}

// UV is a single-source forecast, so it belongs in the same visual grid as the
// other summary metrics but must not pretend to have a model-agreement score.
function sunshineDurationText(hours,{estimated=false,short=false}={}){
  if(!Number.isFinite(hours))return '—';
  const minutes=Math.round(Math.max(0,hours)*60),h=Math.floor(minutes/60),m=minutes%60;
  const formatted=h===0?`${minutes} min`:short&&m===0?`${h} h`:`${h} h ${String(m).padStart(2,'0')}`;
  return `${estimated?'≈ ':''}${formatted}`;
}
function sunshineDurationHint(estimated){return i18n().t(estimated?'sunshineEstimatedHint':'sunshineNativeHint');}
function renderTodaySunCard(value,agg,timezone){
  const {t}=i18n(),level=uvLevel(value),sunrise=agg?.sunrise,sunset=agg?.sunset;
  const sunriseEpoch=sunrise?zonedTimestampEpoch(sunrise,timezone):NaN,sunsetEpoch=sunset?zonedTimestampEpoch(sunset,timezone):NaN;
  const minutes=Number.isFinite(sunriseEpoch)&&Number.isFinite(sunsetEpoch)&&sunsetEpoch>sunriseEpoch?Math.round((sunsetEpoch-sunriseEpoch)/60000):null;
  const duration=minutes===null?'—':`${Math.floor(minutes/60)} h ${String(minutes%60).padStart(2,'0')}`;
  const fact=(icon,label,value)=>`<div class="summary-sun-fact"${icon==='sunshine'?` title="${attr(sunshineDurationHint(agg?.sunshineEstimated))}"`:''}><span class="summary-sun-fact-label">${weatherIcons.renderMetric(icon,{size:'micro'})}<span>${esc(label)}</span></span><strong>${esc(value)}</strong></div>`;
  return `<article class="summary-dispersion summary-uv-card metric-uv uv-level-${level}"><div class="summary-dispersion-head"><span class="summary-metric-icon uv">${summaryMetricIcon('uv')}</span><div class="summary-dispersion-title"><div class="tile-label">${esc(t('sunSection'))}</div><div class="tile-hint">${esc(uvRiskText(value))}</div></div><strong class="summary-dispersion-value">${uvDisplayValue(value)}</strong></div><div class="summary-dispersion-visual summary-uv-visual"><div class="summary-sun-uv-label">${esc(t('uvDailyMax'))}</div>${renderUvGauge(value,{summary:true})}</div><div class="summary-sun-facts">${fact('sunrise',t('sunrise'),sunrise?timeLabel(sunrise):'—')}${fact('sunset',t('sunset'),sunset?timeLabel(sunset):'—')}${fact('daylight',t('daylightDuration'),duration)}${fact('sunshine',t('sunshineDuration'),sunshineDurationText(agg?.sunshineHours,{estimated:agg?.sunshineEstimated}))}</div><div class="summary-uv-source">${esc(t('uvIndex'))} · ${esc(t('singleSourceEstimate'))}</div></article>`;
}

function cityLocationLine(city){
  // The same administrative hierarchy as the search results is kept for
  // saved favorites, detail pages and the hourly chart. Translate the country
  // from its ISO code at render time when a code is available.
  const localize=c=>({ ...c, country:localizedCountryName(c) });
  return citySearchLocationLabel(localize(city),state.cities.map(localize));
}
function homeCityPlaceLine(city){
  // Older favorite/SEO records sometimes expose only region instead of admin1.
  const region=city?.region||city?.admin1;
  return cityLocationLine({...city,region});
}
function renderCityCard(city){
  const {t}=i18n(),f=state.forecasts[city.id],loading=state.loading.has(city.id),err=state.errors[city.id];
  if(!f&&loading)return `<article class="home-city-card skeleton" aria-label="${esc(t('loading'))}"></article>`;
  if(!f){const marineAvailable=marineOptionAvailable(city);return `<article class="home-city-card home-city-card-empty" role="link" tabindex="0" data-city-open="${attr(city.id)}"><div class="home-city-head"><div><h2>${marineTitleMarkup(city)}</h2><p>${esc(homeCityPlaceLine(city))}</p></div><button class="icon-btn home-city-menu-button" data-city-menu="${attr(city.id)}" aria-label="${esc(t('options'))}"${marineAvailable?` title="${attr(t('marineTitle'))}"`:''}>⋮${marineAvailable?'<span class="home-city-marine-available-dot" aria-hidden="true"></span>':''}</button></div><div class="banner ${err?'error':'info'}">${err?esc(err):esc(t('noCache'))}</div><button class="btn tonal" data-refresh-city="${attr(city.id)}">↻ ${esc(t('refresh'))}</button></article>`;}
  const engineContext=forecastEngineContext(city.id),now=currentConditions(f,new Date(),engineContext);
  const cache=viewCache(f),minuteBucket=Math.floor(Date.now()/60_000),cacheKey=`${i18n().lang}|${state.settings.timeFormat}|${activeUnitSystem()}|${minuteBucket}|${forecastOptionsSignature(engineContext)}|${loading?'1':'0'}|${err||''}|${city.marineEnabled?'1':'0'}|${city.marineAvailable===true?'1':city.marineAvailable===false?'0':'u'}`;
  if(cache.homeCards.has(cacheKey))return cache.homeCards.get(cacheKey);
  const today=cityToday(f.city.timezone),day=cachedAggregateDay(f,today,engineContext),info=localizedConditionInfo(now.condition||day.condition),conf=day.confidence?.overallPercent,minT=day.tempMin,maxT=day.tempMax,precipProb=day.precipProbability,precipAmount=day.precipConditional,wind=Number.isFinite(now.wind)?now.wind:day.wind,points=homeTimelinePoints(f,engineContext,12),modelCount=Object.keys(f.seriesByModel).length,familyCount=Math.max(day.consensusFamilyCount||0,day.confidence?.tempMax?.familyCount||0,day.confidence?.windMax?.familyCount||0,day.confidence?.precipitation?.familyCount||0),health=forecastHealth(f),marineAvailable=marineOptionAvailable(city);
  const html=`<article class="home-city-card" role="link" tabindex="0" data-city-open="${attr(city.id)}" style="--weather-accent:${info.accent}"><div class="home-city-accent"></div><div class="home-city-head"><div><h2>${marineTitleMarkup(city)}</h2><p>${esc(homeCityPlaceLine(city))}</p></div><button class="icon-btn home-city-menu-button" data-city-menu="${attr(city.id)}" aria-label="${esc(t('options'))}"${marineAvailable?` title="${attr(t('marineTitle'))}"`:''}>⋮${marineAvailable?'<span class="home-city-marine-available-dot" aria-hidden="true"></span>':''}</button></div><div class="home-weather-primary"><div class="home-weather-icon">${aggregateConditionMarkup({...((now.condition?now:day)),night:isNightAt(f,localNowTimestamp(f.city?.timezone))},'normal',true)}</div><div class="home-weather-value"><strong>${Number.isFinite(now.temperature)?compactTemperature(now.temperature,1):'—'}</strong><span>${esc(info.label)}</span><small class="apparent-temperature-caption" title="${attr(t('apparentTemperature'))}">${esc(t('apparentTemperatureShort'))} ${apparentTemperatureText(now.apparentTemperature)}</small></div><div class="home-weather-coherence ${Number.isFinite(conf)?confidenceClass(conf):'neutral'}" title="${attr(homeAgreementText(conf,familyCount))}"><span>${esc(t('homeCoherenceLabel'))}</span><strong>${Number.isFinite(conf)?`${Math.round(conf)}%`:'—'}</strong><small>${esc(homeCoherenceText(conf,familyCount))}</small></div></div><div class="home-weather-facts"><div class="home-weather-fact temperature"><span class="home-weather-fact-icon">${weatherIcons.renderMetric('temperature',{size:'micro'})}</span><div class="home-weather-fact-copy"><span>${esc(t('tempMinMax'))}</span><strong>${Number.isFinite(minT)&&Number.isFinite(maxT)?`${fmt(unitValue('temperature',minT))} / ${fmt(unitValue('temperature',maxT))} ${unitLabel('temperature')}`:'—'}</strong><small title="${attr(t('apparentTemperature'))}">${esc(t('apparentTemperatureShort'))} ${apparentDailyText(day.apparentTempMin,day.apparentTempMax)}</small></div></div><div class="home-weather-fact rain"><span class="home-weather-fact-icon">${weatherIcons.renderMetric('precipitation-probability',{size:'micro'})}</span><div class="home-weather-fact-copy"><span>${esc(t('precipitation'))}</span><strong>${Number.isFinite(precipProb)?`${Math.round(precipProb)} %`:'—'}</strong><small>${isWetPrecipitation(precipAmount)?`${measurement('precipitation',precipAmount)} ${esc(t('homeIfRainShort'))}`:esc(t('homeDryOrLowRain'))}</small></div></div><div class="home-weather-fact cloud"><span class="home-weather-fact-icon">${weatherIcons.renderMetric('cloud',{size:'micro'})}</span><div class="home-weather-fact-copy"><span>${esc(t('cloudCoverage'))}</span><strong>${Number.isFinite(day.cloud)?`${Math.round(day.cloud)} %`:'—'}</strong><small>${Number.isFinite(day.cloudRange?.[0])&&Number.isFinite(day.cloudRange?.[1])?`${Math.round(day.cloudRange[0])}–${Math.round(day.cloudRange[1])} %`:esc(t('weightedMedianCentral'))}</small></div></div><div class="home-weather-fact wind"><span class="home-weather-fact-icon">${weatherIcons.renderMetric('wind',{size:'micro'})}</span><div class="home-weather-fact-copy"><span>${esc(t('wind'))}</span><strong>${Number.isFinite(wind)?measurement('wind',wind,{compact:true}):'—'}</strong><small>${Number.isFinite(day.gust)?`${esc(t('gusts'))} ${measurement('wind',day.gust,{compact:true})}`:esc(t('homeNoGustData'))}</small></div></div><div class="home-weather-fact sunshine" title="${attr(sunshineDurationHint(day.sunshineEstimated))}"><span class="home-weather-fact-icon">${weatherIcons.renderMetric('sunshine',{size:'micro'})}</span><div class="home-weather-fact-copy"><span>${esc(t('sunshineDuration'))}</span><strong>${esc(sunshineDurationText(day.sunshineHours,{estimated:day.sunshineEstimated}))}</strong><small>${esc(day.sunshineEstimated?t('sunshineEstimatedHint'):t('sunshineNativeHint'))}</small></div></div>${renderHomeUvFact(uvMaxForDate(f,today))}</div>${renderHomeWeatherTimeline(points,city.id)}<div class="home-city-footer"><span>${modelCountLabel(modelCount)}</span><span class="cache-inline ${health.class}">${esc(health.label)} · ${esc(formatExactAge(f.fetchedAt))}${loading?' · ⟳':''}</span></div>${err?`<div class="banner error home-city-error">${esc(err)}</div>`:''}</article>`;
  if(cache.homeCards.size>=4)cache.homeCards.clear();cache.homeCards.set(cacheKey,html);return html;
}


function comparisonRenderContext(){const {t,locale}=i18n(),comparisonAggregateDay=(f,date)=>{const cityId=f?.city?.id,context=cityId?forecastEngineContext(cityId):{forecastEngine:state.settings.forecastEngine||'MULTI_CONSENSUS',weightsByVariable:{},calibrationByVariable:{}};return cachedAggregateDay(f,date,context);};return {t,locale,state,esc,attr,fmt,dateLabel,timeLabel,cachedAggregateDay:comparisonAggregateDay,visibleModelIds,selectedModelIds:state.compareModelIds,targetCompareOpen:state.route.name==='city'?state.comparePanelOpen[state.route.id]:undefined,unitSystem:activeUnitSystem(),chartValue:chartDisplayValue,chartUnit:chartDisplayUnit,chartDigits:chartDisplayDigits,distanceLabel:modelResolutionLabel};}
function renderCityComparisonLazy(route){return lazyFeatures.comparison?.renderCityComparison(route,comparisonRenderContext())||renderFeatureLoadingPage('comparison');}

function marineChartWindow(data,hours=48){
  const ts=data?.hourly?.timestamps||[],epochs=Array.isArray(data?.hourly?.timestampEpochMs)&&data.hourly.timestampEpochMs.length===ts.length?data.hourly.timestampEpochMs:zonedTimestampEpochs(ts,data?.timezone||'UTC'),now=Date.now();let start=epochs.findIndex(x=>Number.isFinite(x)&&x>=now-3600e3);if(start<0)start=0;return {start,ts:ts.slice(start,start+hours)};
}
function marineChartDateTick(timestamp){
  const [year,month,day]=String(timestamp||'').slice(0,10).split('-').map(Number);if(!year||!month||!day)return '';
  try{return formatDateTime(new Date(Date.UTC(year,month-1,day,12)),{weekday:'short',day:'numeric'});}catch{return String(timestamp||'').slice(5,10);}
}
function marineSparkline(data){
  const allTs=data?.hourly?.timestamps||[],allValues=data?.hourly?.waveHeight||[],window=marineChartWindow(data,48),ts=window.ts,values=allValues.slice(window.start,window.start+ts.length),finite=values.filter(Number.isFinite);if(finite.length<2)return `<div class="empty-state compact marine-chart-empty">${esc(i18n().t('marineChartUnavailable'))}</div>`;
  const w=960,h=240,pad={l:56,r:26,t:24,b:52},min=0,max=Math.max(1,...finite)*1.12,x=i=>pad.l+i*(w-pad.l-pad.r)/Math.max(1,values.length-1),y=v=>h-pad.b-(v-min)*(h-pad.t-pad.b)/(max-min),pts=values.map((v,i)=>Number.isFinite(v)?[x(i),y(v)]:null),path=svgLinePath(pts),finitePts=pts.filter(Boolean),area=path&&finitePts.length===pts.length?`${path} L ${finitePts.at(-1)[0].toFixed(2)} ${h-pad.b} L ${finitePts[0][0].toFixed(2)} ${h-pad.b} Z`:'';
  const yTickValues=Array.from({length:5},(_,i)=>min+(max-min)*i/4),yTicks=yTickValues.map(v=>`<line x1="${pad.l}" y1="${y(v)}" x2="${w-pad.r}" y2="${y(v)}" class="marine-grid"/><text x="${pad.l-10}" y="${y(v)+4}" text-anchor="end" class="marine-axis">${measurement('length',v,{digits:1})}</text>`).join('');
  const tickIdx=chartTickIndices(ts.length,7),xTicks=tickIdx.map(i=>`<line x1="${x(i)}" y1="${pad.t}" x2="${x(i)}" y2="${h-pad.b}" class="marine-grid vertical"/><text x="${x(i)}" y="${h-27}" text-anchor="middle" class="marine-axis">${esc(timeLabel(ts[i]))}</text><text x="${x(i)}" y="${h-12}" text-anchor="middle" class="marine-axis secondary">${esc(marineChartDateTick(ts[i]))}</text>`).join('');
  return `<div class="marine-chart-block marine-chart-integrated"><svg class="marine-chart wave-chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(i18n().t('marineWaveHeight'))}" preserveAspectRatio="xMidYMid meet"><defs><linearGradient id="marineWaveFill" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" class="marine-wave-fill-start"/><stop offset="100%" class="marine-wave-fill-end"/></linearGradient></defs><rect x="${pad.l}" y="${pad.t}" width="${w-pad.l-pad.r}" height="${h-pad.t-pad.b}" rx="10" class="marine-plot-bg"/>${yTicks}${xTicks}${area?`<path d="${area}" class="marine-wave-area"/>`:''}<path d="${path}" class="marine-wave-line"/></svg></div>`;
}
function marineTideChart(data,events=[]){
  const allTs=data?.hourly?.timestamps||[],allVals=data?.hourly?.seaLevelHeightMsl||[],allEpochs=Array.isArray(data?.hourly?.timestampEpochMs)&&data.hourly.timestampEpochMs.length===allTs.length?data.hourly.timestampEpochMs:zonedTimestampEpochs(allTs,data?.timezone||'UTC'),window=marineChartWindow(data,72),ts=window.ts,vals=allVals.slice(window.start,window.start+ts.length),finite=vals.filter(Number.isFinite);if(finite.length<3)return `<div class="empty-state compact marine-chart-empty">${esc(i18n().t('marineTideUnavailable'))}</div>`;
  const w=960,h=360,pad={l:58,r:26,t:30,b:50},rawMin=Math.min(...finite),rawMax=Math.max(...finite),rawSpan=Math.max(.05,rawMax-rawMin),min=rawMin-rawSpan*.12,max=rawMax+rawSpan*.12,span=max-min,x=i=>pad.l+i*(w-pad.l-pad.r)/Math.max(1,vals.length-1),y=v=>pad.t+(max-v)*(h-pad.t-pad.b)/span,points=vals.map((v,i)=>Number.isFinite(v)?[x(i),y(v)]:null),path=svgLinePath(points),finitePoints=points.filter(Boolean),area=path&&finitePoints.length===points.length?`${path} L ${finitePoints.at(-1)[0].toFixed(2)} ${h-pad.b} L ${finitePoints[0][0].toFixed(2)} ${h-pad.b} Z`:'';
  const mean=finite.reduce((a,b)=>a+b,0)/finite.length,yTicks=Array.from({length:6},(_,i)=>min+(max-min)*i/5),grid=yTicks.map(v=>`<line x1="${pad.l}" y1="${y(v)}" x2="${w-pad.r}" y2="${y(v)}" class="marine-grid"/><text x="${pad.l-10}" y="${y(v)+4}" text-anchor="end" class="marine-axis">${measurement('length',v,{digits:2})}</text>`).join('');
  const xIdx=chartTickIndices(ts.length,7),xGrid=xIdx.map(i=>`<line x1="${x(i)}" y1="${pad.t}" x2="${x(i)}" y2="${h-pad.b}" class="marine-grid vertical"/><text x="${x(i)}" y="${h-23}" text-anchor="middle" class="marine-axis">${esc(timeLabel(ts[i]))}</text><text x="${x(i)}" y="${h-10}" text-anchor="middle" class="marine-axis secondary">${esc(marineChartDateTick(ts[i]))}</text>`).join('');
  const eventMarks=events.map(e=>{let absoluteIndex=Number.isFinite(e.epochMs)?allEpochs.findIndex(ms=>ms===e.epochMs):allTs.indexOf(e.timestamp);if(absoluteIndex<0&&Number.isFinite(e.epochMs)){let best=-1,delta=Infinity;allEpochs.forEach((ms,j)=>{const d=Math.abs(ms-e.epochMs);if(Number.isFinite(d)&&d<delta){delta=d;best=j;}});absoluteIndex=best;}const i=absoluteIndex-window.start;if(i<0||i>=vals.length||!Number.isFinite(e.value))return '';const cls=e.type==='HIGH'?'high':'low',label=e.type==='HIGH'?i18n().t('marineHighShort'):i18n().t('marineLowShort');return `<g class="tide-marker ${cls}"><circle cx="${x(i)}" cy="${y(e.value)}" r="5"/><text x="${x(i)}" y="${y(e.value)+(e.type==='HIGH'?-10:18)}" text-anchor="middle">${esc(label)} · ${measurement('length',e.value,{digits:2})}</text></g>`;}).join('');
  const zeroY=y(0),zeroLine=zeroY>=pad.t&&zeroY<=h-pad.b?`<line x1="${pad.l}" y1="${zeroY}" x2="${w-pad.r}" y2="${zeroY}" class="chart-zero-line"/>`:'';
  return `<div class="marine-chart-block tide-chart-block marine-chart-integrated"><svg class="marine-chart tide-chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="${attr(i18n().t('marineTideChartAria'))}" preserveAspectRatio="xMidYMid meet"><defs><linearGradient id="marineTideFill" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" class="marine-tide-fill-start"/><stop offset="100%" class="marine-tide-fill-end"/></linearGradient></defs><rect x="${pad.l}" y="${pad.t}" width="${w-pad.l-pad.r}" height="${h-pad.t-pad.b}" rx="10" class="marine-plot-bg"/>${grid}${xGrid}${zeroLine}<line x1="${pad.l}" y1="${y(mean)}" x2="${w-pad.r}" y2="${y(mean)}" class="marine-mean-line"/><text x="${w-pad.r-5}" y="${y(mean)-6}" text-anchor="end" class="marine-axis mean-label">${esc(i18n().t('marineMeanLevel'))} ${measurement('length',mean,{digits:2})}</text>${area?`<path d="${area}" class="marine-tide-area"/>`:''}<path d="${path}" class="marine-tide-line"/>${eventMarks}</svg><div class="tide-chart-legend"><span><i class="line"></i>${esc(i18n().t('marineSeaLevel'))}</span><span><i class="dot high"></i>${esc(i18n().t('marineHighWater'))}</span><span><i class="dot low"></i>${esc(i18n().t('marineLowWater'))}</span><span><i class="dash"></i>${esc(i18n().t('marineMeanLevel'))}</span></div></div>`;
}
function renderMarineSection(city){
  if(!city?.marineEnabled)return '';
  const {t}=i18n(),data=ensureMarineLoaded(city.id),loading=state.marineLoading.has(city.id);
  if(!lazyFeatures.marine){void loadFeature('marine').then(()=>rerenderCitySectionOrPage('marine'));return `<section class="section section-card marine-section" id="marine"><div class="section-head"><div><h2>${esc(t('marineTitle'))}</h2><p>${esc(t('marineIntro'))}</p></div></div><div class="loader"></div></section>`;}
  if(!data&&!loading&&state.online)queueMicrotask(()=>refreshMarineData(city.id,false,false));
  if(!data)return `<section class="section section-card marine-section" id="marine"><div class="section-head"><div><h2>${esc(t('marineTitle'))}</h2><p>${esc(t('marineIntro'))}</p></div></div>${loading?'<div class="loader"></div>':`<div class="empty-state compact">${esc(t('marineUnavailable'))}</div>`}</section>`;
  const idx=lazyFeatures.marine.nearestMarineIndex(data),h=data.hourly||{},value=(a,d=1)=>idx>=0&&Number.isFinite(a?.[idx])?fmt(a[idx],d):'—',lengthValue=a=>idx>=0&&Number.isFinite(a?.[idx])?measurement('length',a[idx],{digits:1}):'—',temperatureValue=a=>idx>=0&&Number.isFinite(a?.[idx])?measurement('temperature',a[idx],{digits:1}):'—',direction=idx>=0&&Number.isFinite(h.waveDirection?.[idx])?`${Math.round(h.waveDirection[idx])}° ${localizedWindDirection(h.waveDirection[idx])}`:'—',tideEvents=lazyFeatures.marine.detectTideEvents(data,{hours:72}).slice(0,6),tideRange=lazyFeatures.marine.tideRangeNext24h(data),currentLevel=idx>=0&&Number.isFinite(h.seaLevelHeightMsl?.[idx])?h.seaLevelHeightMsl[idx]:null,nextLevel=idx>=0&&Number.isFinite(h.seaLevelHeightMsl?.[idx+1])?h.seaLevelHeightMsl[idx+1]:null,tideTrend=Number.isFinite(currentLevel)&&Number.isFinite(nextLevel)?(nextLevel-currentLevel>.015?'rising':currentLevel-nextLevel>.015?'falling':'steady'):'unknown';
  const days=(data.daily?.dates||[]).slice(0,7).map((date,i)=>{const wave=Number.isFinite(data.daily.waveHeightMax?.[i])?measurement('length',data.daily.waveHeightMax[i],{digits:1}):'—',period=Number.isFinite(data.daily.wavePeriodMax?.[i])?fmt(data.daily.wavePeriodMax[i],1)+' s':'—',dir=Number.isFinite(data.daily.waveDirectionDominant?.[i])?`${Math.round(data.daily.waveDirectionDominant[i])}° ${localizedWindDirection(data.daily.waveDirectionDominant[i])}`:'—',swell=Number.isFinite(data.daily.swellHeightMax?.[i])?measurement('length',data.daily.swellHeightMax[i],{digits:1}):'—';return `<div class="marine-day"><strong class="marine-day-date">${esc(dateLabel(date,i18n().locale))}</strong><div class="marine-day-wave"><span>${esc(t('marineWaveHeight'))}</span><strong>${wave}</strong></div><div class="marine-day-meta"><span title="${attr(t('marineWavePeriod'))}">${period}</span><span title="${attr(t('marineSwellHeight'))}">${swell}</span></div><div class="marine-day-direction">${esc(dir)}</div></div>`;}).join('');
  const tideRows=tideEvents.slice(0,4).map(e=>`<div class="marine-tide-row ${e.type.toLowerCase()}"><span class="marine-tide-row-mark">${e.type==='HIGH'?'↥':'↧'}</span><div><strong>${esc(t(e.type==='HIGH'?'marineHighWater':'marineLowWater'))}</strong><small>${esc(dateLabel(e.timestamp.slice(0,10),i18n().locale))} · ${esc(timeLabel(e.timestamp))}</small></div><b>${measurement('length',e.value,{digits:2})}</b></div>`).join('');
  const trendKey=tideTrend==='rising'?'marineTrendRising':tideTrend==='falling'?'marineTrendFalling':tideTrend==='steady'?'marineTrendSteady':'unavailable';
  return `<section class="section section-card marine-section" id="marine"><div class="section-head marine-section-head"><div><h2>${esc(t('marineTitle'))}</h2><p>${esc(t('marineDistance',{distance:measurement('distance',data.grid?.distanceKm,{digits:1})}))}</p></div></div><div class="marine-kpis"><div class="marine-kpi"><span>${esc(t('marineWaveHeight'))}</span><strong>${lengthValue(h.waveHeight)}</strong></div><div class="marine-kpi"><span>${esc(t('marineWavePeriod'))}</span><strong>${value(h.wavePeriod)} s</strong></div><div class="marine-kpi"><span>${esc(t('marineWaveDirection'))}</span><strong>${esc(direction)}</strong></div><div class="marine-kpi"><span>${esc(t('marineSwellHeight'))}</span><strong>${lengthValue(h.swellHeight)}</strong></div><div class="marine-kpi"><span>${esc(t('marineSeaTemp'))}</span><strong>${temperatureValue(h.seaSurfaceTemperature)}</strong></div></div><div class="marine-dashboard"><article class="marine-surface marine-sea-surface"><div class="marine-surface-head"><div><h3>${esc(t('marineWaveEvolution'))}</h3><p>${esc(t('marineNext48h'))}</p></div></div>${marineSparkline(data)}<div class="marine-outlook"><div class="marine-outlook-head"><strong>${esc(t('marineDailyOutlook'))}</strong><span>${esc(t('marineWaveHeight'))} · ${esc(t('marineWavePeriod'))} · ${esc(t('marineSwellHeight'))}</span></div><div class="marine-days">${days}</div></div></article><article class="marine-surface marine-tide-surface"><div class="marine-surface-head"><div><h3>${esc(t('marineTides'))}</h3><p>${esc(t('marineTidesIntro'))}</p></div></div><div class="marine-tide-layout"><div class="marine-tide-chart-zone">${marineTideChart(data,tideEvents)}</div><aside class="marine-tide-rail"><div class="marine-level-hero"><span>${esc(t('marineCurrentLevel'))}</span><div class="marine-level-value">${Number.isFinite(currentLevel)?measurement('length',currentLevel,{digits:2}):'—'}</div><div class="marine-level-meta"><small>${esc(t('marineReferenceMsl'))}</small><span class="marine-trend-pill ${tideTrend}">${esc(t(trendKey))}</span></div></div><div class="marine-tide-facts single"><div><span>${esc(t('marineTideRangeShort'))}</span><strong>${tideRange?measurement('length',tideRange.range,{digits:2}):'—'}</strong><small>${esc(t('marineNext24h'))}</small></div></div><div class="marine-next-tides-block"><div class="marine-next-tides-head">${esc(t('marineUpcomingTides'))}</div><div class="marine-next-tides">${tideRows||`<div class="small">${esc(t('marineTideUnavailable'))}</div>`}</div></div></aside></div><p class="marine-datum-note">${esc(t('marineTideDatumNote'))}</p></article></div><div class="marine-footer-note"><span>${esc(t('marineDisclaimer'))}</span><span>${esc(t('marineSource'))}</span></div></section>`;
}

async function refreshMarineData(cityId,force=false,activate=false,silent=false){
  const city=state.cities.find(c=>c.id===cityId);if(!city||state.marineLoading.has(cityId))return;const {t}=i18n();if(!state.online){if(!silent)toast(t('historyOnlineRequired'));return;}
  const marine=await loadFeature('marine'),cached=ensureMarineLoaded(cityId);
  if(!force&&cached&&marine.marineCacheFresh(cached)&&!(activate&&cached.coastal!==true)&&!(city.marineAvailable===true&&cached.coastal!==true)){
    const available=cached.coastal===true;
    if(city.marineAvailable!==available){city.marineAvailable=available;city.marineCapabilityCheckedAt=Date.now();persistFavoriteCities();if(state.route.name==='home')render();}
    return;
  }
  state.marineLoading.add(cityId);if(state.route.name==='city'&&state.route.id===cityId)rerenderCitySectionOrPage('marine');
  try{
    const data=await marine.fetchMarineForCity(city),available=data.coastal===true;
    if(city.marineAvailable!==available||!Number.isFinite(Number(city.marineCapabilityCheckedAt))){city.marineAvailable=available;city.marineCapabilityCheckedAt=Date.now();persistFavoriteCities();}
    if(!available){if(activate)toast(t('marineNotCoastal'),{type:'warning',title:t('marineTitle')});if(state.route.name==='home')render();return;}
    state.marine[cityId]=data;analysisStore.mark('marine',cityId);saveMarine(cityId,data);
    if(activate&&!city.marineEnabled){city.marineEnabled=true;city.marineAvailable=true;persistFavoriteCities();toast(t('marineEnabled'),{type:'success',title:t('marineTitle')});}
    if((state.route.name==='city'&&state.route.id===cityId)||state.route.name==='home')render();
  }
  catch(err){if(!silent)toast(humanError(err),{type:'error'});}
  finally{state.marineLoading.delete(cityId);if(state.route.name==='city'&&state.route.id===cityId)rerenderCitySectionOrPage('marine');}
}

function renderCityDetail(cityId){
  ensureCityAnalysisLoaded(cityId);
  const {t}=i18n(),city=state.cities.find(c=>c.id===cityId); if(!city)return `<main class="page"><div class="empty-state"><h2>${esc(t('cityNotFound'))}</h2><button class="btn" data-action="home">${esc(t('back'))}</button></div></main>`;
  const f=state.forecasts[cityId],loading=state.loading.has(cityId);
  if(!f)return `<main class="page"><section class="detail-hero"><div class="detail-title"><h1>${esc(city.name)}</h1><p>${esc(placeLine(city))}</p></div></section>${renderCityErrors(cityId)}<div class="section-card">${loading?'<div class="loader"></div> '+esc(t('loading')):`<button class="btn primary" data-refresh-city="${attr(city.id)}">↻ ${esc(t('refresh'))}</button>`}</div></main>`;
  const today=cityToday(f.city.timezone),engineContext=forecastEngineContext(cityId),consensusProfile=engineContext.profile,agg=cachedAggregateDay(f,today,engineContext),now=currentConditions(f,new Date(),engineContext),scenarios=cachedScenarios(f),dailyScenarios=cachedDailyScenarios(f),evolution=cachedEvolution(f,state.evolution[cityId]||[]),biasSource=state.bias[cityId]||{forecasts:[],observations:[]},biases=cachedBiases(f,biasSource,today),modelCount=Object.keys(f.seriesByModel).length;
  const health=forecastHealth(f),healthDetail=`${health.detail}${loading?` · ${t('updatingSuffix')}`:''}`;
  return `<main class="page detail-page"><section class="detail-hero professional-hero"><div class="detail-hero-primary"><div class="detail-weather-mark" aria-hidden="true">${weatherIcons.render(now.condition||agg.condition,{size:'large',night:isNightAt(f,localNowTimestamp(f.city?.timezone))})}</div><div class="detail-title"><div class="eyebrow">${esc(t('multiModelForecast'))}</div><h1>${esc(city.name)}</h1><p>${esc(placeLine(city))}</p></div></div><div class="detail-hero-actions"><button class="btn tonal detail-refresh-action" data-refresh-city="${attr(city.id)}" ${loading?'disabled':''}><span class="btn-icon ${loading?'spinning':''}">${uiIcon('refresh')}</span>${esc(t(loading?'refreshing':'refreshWeather'))}</button><button class="btn tonal radar-hero-action" data-action="open-radar"><span class="btn-icon radar-button-icon" aria-hidden="true">◉</span>${esc(t('rainRadar'))}</button>${city.marineEnabled?`<button class="btn tonal detail-refresh-action marine-hero-refresh" data-action="refresh-marine" data-marine-city="${attr(city.id)}" ${state.marineLoading.has(city.id)?'disabled':''}><span class="btn-icon ${state.marineLoading.has(city.id)?'spinning':''}">${uiIcon('refresh')}</span>${esc(state.marineLoading.has(city.id)?t('marineLoading'):t('refreshMarine'))}</button>`:''}<button class="btn subtle" data-action="copy-link">${esc(t('shareView'))}</button></div><div class="detail-hero-support"><div class="detail-hero-support-meta"><div class="hero-meta"><span class="data-health ${health.class}"><i></i>${esc(health.label)}</span><span>${esc(healthDetail)}</span><span>${esc(t('availableModelsCount',{models:modelCountLabel(modelCount)}))}</span><span>${esc(f.city.timezone||'UTC')}</span></div>${city.seoTransient?`<button class="btn tonal detail-favorite-action" data-action="favorite-route-city"><span class="btn-icon">${uiIcon('plus')}</span>${esc(t('seoAddFavorite'))}</button>`:''}</div><div class="detail-hero-support-context">${renderSeoDetailTitleContext(city)}</div></div></section>${renderCityErrors(cityId)}<div class="detail-workspace"><aside class="detail-sidebar" aria-label="${esc(t('navForecast'))}"><div class="sidebar-card"><div class="sidebar-title">${esc(t('overview'))}</div><nav class="detail-nav" aria-label="${esc(t('forecastSections'))}"><button data-scroll-section="today-summary">${esc(t('today'))}</button>${isVigilanceSupportedCity(city)?`<button data-scroll-section="vigilance">${esc(t('vigilanceNav'))}</button>`:''}<button data-scroll-section="timeline">${esc(t('forecastTimeline'))}</button><button data-scroll-section="agreement">${esc(t('confidenceBand'))}</button><button data-scroll-section="evolution">${esc(t('evolution'))}</button><button data-scroll-section="reliability">${esc(t('reliability'))}</button><button data-scroll-section="details">${esc(t('detailedComparison'))}</button>${city.marineEnabled?`<button data-scroll-section="marine">${esc(t('marineTitle'))}</button>`:''}</nav></div>${renderForecastEngineCompareAction()}<button class="detail-back-button detail-sidebar-back" data-action="back"><span class="detail-back-icon">${uiIcon('back',18)}</span><span>${esc(t('back'))}</span></button></aside><div class="detail-main"><div class="overview-layout"><div class="overview-primary">${renderTodaySummary(f,agg,now,city.id,consensusProfile)}</div><div class="overview-secondary">${renderGlobalAgreementCard(f,agg,city.id,consensusProfile)}${renderScenarios(scenarios,dailyScenarios,cityId,today)}</div></div>${renderVigilanceSection(city)}${renderTimeline(f,engineContext)}${renderConfidenceSection(f,cityId,engineContext)}${renderEvolutionSection(evolution)}${renderReliabilitySection(city,biases)}${renderDetailedComparison(f,biases)}${renderMarineSection(city)}<div class="small source-note">${esc(t('source'))}</div></div></div></main>`;
}


function calibrationProfilePayload(reliability){return reliability?{bias:reliability.meanBias,score:reliability.score,standardDeviation:reliability.standardDeviation,meanAbsoluteError:reliability.meanAbsoluteError,sampleSize:reliability.sampleSize,precipitation:reliability.precipitation||null}:null;}
function localConsensusWeights(cityId){
  const source=state.bias[cityId]||null,city=state.cities.find(item=>item.id===cityId),cacheDay=city?cityToday(city.timezone):null,cached=source?localConsensusProfileCache.get(source):null;
  if(cached?.day===cacheDay)return cached.value;
  const variables=[['TEMPERATURE','temperature'],['PRECIPITATION','precipitation'],['WIND_SPEED','wind']],maps={},calibrationByVariable={},historicalByVariable={},calibrated=new Set(),calibratedFamilies=new Set();
  for(const [variable,key] of variables){
    const histories=biasHistoriesByModel(cityId,variable,1),cohort=comparableBiasCohort(histories);maps[key]={};calibrationByVariable[key]={};historicalByVariable[key]=null;
    const biasSource=source||{forecasts:[]},allIds=[...new Set((biasSource.forecasts||[]).filter(x=>x.variable===variable).map(x=>x.modelId))].filter(id=>Boolean(getModel(id))).sort();
    for(const modelId of allIds){
      const byLeadDay={};
      for(const leadDay of biasLeadDaysForModel(modelId)){const reliability=computeLocalReliability(variable,rawBiasSamples(cityId,modelId,variable,30,leadDay),30);if(reliability)byLeadDay[leadDay]=calibrationProfilePayload(reliability);}
      if(!Object.keys(byLeadDay).length)continue;
      calibrationByVariable[key][modelId]={...(byLeadDay[1]||{}),byLeadDay};
    }
    if(!cohort||cohort.ids.length<3)continue;
    const scored=cohort.ids.map(modelId=>{const rows=(histories[modelId]||[]).filter(x=>cohort.dates.has(x.date)),r=computeLocalReliability(variable,rows,30);return r?{modelId,score:r.score}:null;}).filter(Boolean);if(scored.length<3)continue;
    const raw=scored.map(x=>0.8+(x.score/100)*0.4),avg=raw.reduce((a,b)=>a+b,0)/raw.length;
    scored.forEach((x,i)=>{maps[key][x.modelId]=Math.max(.75,Math.min(1.25,raw[i]/avg));calibrated.add(x.modelId);calibratedFamilies.add(consensusGroupFor(x.modelId));});
    const groups=new Map();for(const x of scored){const g=consensusGroupFor(x.modelId),a=groups.get(g)||[];a.push(x.score);groups.set(g,a);}const familyScores=[...groups.values()].map(a=>average(a));
    if(familyScores.length>=2)historicalByVariable[key]=Math.round(average(familyScores));
  }
  const availableHistorical=Object.values(historicalByVariable).filter(Number.isFinite),historicalOverall=availableHistorical.length>=2?Math.round(average(availableHistorical)):null;
  const value={maps,calibrationByVariable,calibratedCount:calibrated.size,calibratedFamilyCount:calibratedFamilies.size,ready:calibrated.size>=3&&calibratedFamilies.size>=2,historicalByVariable,historicalOverall};
  if(source)localConsensusProfileCache.set(source,{day:cacheDay,value});
  return value;
}
function forecastEngineContext(cityId,engine=state.settings.forecastEngine){
  const profile=localConsensusWeights(cityId),weights=state.settings.localWeightedConsensus&&profile.ready?profile.maps:{};
  return {forecastEngine:FORECAST_ENGINES.includes(engine)?engine:'MULTI_CONSENSUS',weightsByVariable:weights||{},calibrationByVariable:profile.calibrationByVariable||{},profile};
}
function forecastEngineName(engine){const key={MULTI_CONSENSUS:'forecastEngineMulti',CALIBRATION:'forecastEngineCalibration',SCENARIOS:'forecastEngineScenarios',ADAPTIVE:'forecastEngineAdaptive'}[engine]||'forecastEngineMulti';return i18n().t(key);}

function summaryDispersionCard({agg,key,metricFamily,label,hint,iconKind,iconClass,central,range,engineDetail=null,confidence,agreementLabel=null,unit,unitKind=null,digits=1,miniFacts=[],historicalReliability=null}){
  const {t}=i18n(),rows=(agg.data||[]).filter(x=>x.comparable?.[metricFamily]&&Number.isFinite(x[key])),values=rows.map(x=>x[key]),fallbackMin=values.length?Math.min(...values):null,fallbackMax=values.length?Math.max(...values):null,rawMin=Number.isFinite(range?.[0])?range[0]:fallbackMin,rawMax=Number.isFinite(range?.[1])?range[1]:fallbackMax;
  const normalizedInterval=interval=>Number.isFinite(interval?.low)&&Number.isFinite(interval?.high)?{low:Math.min(interval.low,interval.high),high:Math.max(interval.low,interval.high)}:null;
  const rawInterval=Number.isFinite(rawMin)&&Number.isFinite(rawMax)?{low:Math.min(rawMin,rawMax),high:Math.max(rawMin,rawMax)}:null;
  const probableInterval=normalizedInterval(engineDetail?.allSourceInterval||engineDetail?.interval),retainedInterval=normalizedInterval(engineDetail?.interval);
  const axisValues=[central,rawInterval?.low,rawInterval?.high,probableInterval?.low,probableInterval?.high,retainedInterval?.low,retainedInterval?.high].filter(Number.isFinite),min=axisValues.length?Math.min(...axisValues):null,max=axisValues.length?Math.max(...axisValues):null;
  const span=Number.isFinite(min)&&Number.isFinite(max)?Math.max(.0001,max-min):null,pos=value=>Number.isFinite(value)&&Number.isFinite(span)?(span<=.0001?50:Math.max(0,Math.min(1,(value-min)/span))*100):50;
  const intervalStyle=interval=>interval?`--range-start:${pos(interval.low)}%;--range-end:${pos(interval.high)}%`:'';
  const formatted=value=>Number.isFinite(value)?(unitKind?`${fmt(unitValue(unitKind,value),digits)}${unit}`:`${fmt(value,digits)}${unit}`):'—',formattedInterval=interval=>interval?`${formatted(interval.low)} – ${formatted(interval.high)}`:'—',modelDots=rows.map((row,index)=>{const model=getModel(row.modelId),name=model?.shortName||model?.name||row.modelId;return `<i class="summary-model-dot" style="--dot:${pos(row[key])}%;--dot-row:${index%2}" title="${attr(`${name} · ${formatted(row[key])}`)}" aria-label="${attr(`${name} ${formatted(row[key])}`)}"></i>`;}).join('');
  const confidenceValue=Number.isFinite(confidence?.percent)?Math.round(confidence.percent):null,confidenceClassName=Number.isFinite(confidenceValue)?confidenceClass(confidenceValue):'muted',rawRangeLabel=formattedInterval(rawInterval),probableRangeLabel=formattedInterval(probableInterval),retainedRangeLabel=formattedInterval(retainedInterval),centerPosition=pos(central),centerAtMin=Number.isFinite(central)&&Number.isFinite(min)&&Math.abs(central-min)<1e-7,centerAtMax=Number.isFinite(central)&&Number.isFinite(max)&&Math.abs(central-max)<1e-7;
  const miniCards=(miniFacts||[]).filter(fact=>fact&&fact.label&&fact.value!=null).map(fact=>`<span class="summary-dispersion-meta-item summary-mini-card ${fact.tone==='probability'?'probability':'secondary'} ${fact.wide?'wide':''}"${fact.title?` title="${attr(fact.title)}"`:''}><span class="summary-mini-card-label">${esc(fact.label)}</span><strong>${esc(fact.value)}</strong></span>`).join('');
  const evidenceMeta=confidence?.evidenceLevel==='SINGLE_SOURCE'?`<span class="summary-dispersion-meta-item secondary">${esc(t('singleSourceEstimate'))}</span>`:confidence?.evidenceLevel==='LIMITED'?`<span class="summary-dispersion-meta-item secondary">${esc(t('limitedComparison'))}</span>`:'';
  const reliabilityMeta=Number.isFinite(historicalReliability)?`<span class="summary-dispersion-meta-item secondary">${esc(t('historicalReliabilityShort',{percent:Math.round(historicalReliability)}))}</span>`:'';
  const supplementalMeta=`${reliabilityMeta}${evidenceMeta}`;
  const metadata=miniCards||supplementalMeta?`<div class="summary-dispersion-meta">${miniCards?`<div class="summary-dispersion-facts">${miniCards}</div>`:''}${supplementalMeta?`<div class="summary-dispersion-support">${supplementalMeta}</div>`:''}</div>`:'';
  const agreement=confidenceValue!=null?Math.max(0,Math.min(100,confidenceValue)):0;
  const railLabel=[`${label} · ${t('modelRange')} ${rawRangeLabel}`,probableInterval?`${t('summaryProbableRange')} ${probableRangeLabel}`:'',retainedInterval?`${t('summaryEngineRange')} ${retainedRangeLabel}`:''].filter(Boolean).join(' · ');
  const rangeValues=probableInterval||retainedInterval?`<div class="summary-range-values">${probableInterval?`<span class="probable"><span>${esc(t('summaryProbableRange'))}</span><strong>${formattedInterval(probableInterval)}</strong></span>`:''}${retainedInterval?`<span class="retained"><span>${esc(t('summaryEngineRange'))}</span><strong>${formattedInterval(retainedInterval)}</strong></span>`:''}</div>`:'';
  return `<article class="summary-dispersion metric-${iconClass} ${confidenceClassName}"><div class="summary-dispersion-head"><span class="summary-metric-icon ${iconClass}">${summaryMetricIcon(iconKind)}</span><div class="summary-dispersion-title"><div class="tile-label">${esc(label)}</div><div class="tile-hint">${esc(hint)}</div></div><strong class="summary-dispersion-value">${formatted(central)}</strong></div><div class="summary-dispersion-visual"><div class="summary-dispersion-rail" aria-label="${attr(railLabel)}"><div class="summary-dispersion-track">${rawInterval?`<span class="summary-dispersion-envelope" style="${intervalStyle(rawInterval)}" title="${attr(`${t('modelRange')} ${rawRangeLabel}`)}"></span>`:''}${probableInterval?`<span class="summary-probable-interval" style="${intervalStyle(probableInterval)}" title="${attr(`${t('summaryProbableRange')} ${probableRangeLabel}`)}"></span>`:''}${retainedInterval?`<span class="summary-engine-interval" style="${intervalStyle(retainedInterval)}" title="${attr(`${t('summaryEngineRange')} ${retainedRangeLabel}`)}"></span>`:''}${modelDots}<i class="summary-dispersion-center" style="--center:${centerPosition}%" title="${attr(`${hint} · ${formatted(central)}`)}"></i></div></div><div class="summary-dispersion-scale" style="--center:${centerPosition}%"><span class="${centerAtMin?'is-central':''}">${formatted(min)}</span>${!centerAtMin&&!centerAtMax?`<strong>${formatted(central)}</strong>`:''}<span class="${centerAtMax?'is-central':''}">${formatted(max)}</span></div>${rangeValues}</div>${metadata}<div class="summary-agreement"><div class="summary-agreement-label"><span>${esc(agreementLabel||t('modelConvergence'))}</span><strong>${confidenceValue!=null?`${confidenceValue}%`:'—'}</strong></div><div class="summary-agreement-track" aria-hidden="true"><i style="--agreement:${agreement}%"></i></div></div></article>`;
}

function renderGlobalAgreementCard(f,agg,cityId,profile=localConsensusWeights(cityId)){
  const {t}=i18n(),overall=agg.confidence?.overallPercent,modelIds=Object.keys(f.seriesByModel||{}),modelCount=modelIds.length,familyCount=Number(agg.confidence?.familyCount)||new Set(modelIds.map(consensusGroupFor)).size,historical=profile?.historicalOverall,convergence=Number.isFinite(overall)?t(overall>=80?'convergenceHigh':overall>=50?'convergenceMedium':'convergenceLow'):t('insufficientData'),evidence=familyCount>0&&familyCount<3?` · ${t('limitedComparison')}`:'';
  const historicalBlock=Number.isFinite(historical)?`<div class="weighted-consensus historical-confidence"><span>${esc(t('historicalConfidence'))}</span><strong>${Math.round(historical)}%</strong><small>${esc(t('historicalConfidenceMeta',{count:profile.calibratedCount,families:profile.calibratedFamilyCount}))}</small></div>`:`<div class="weighted-consensus unavailable"><span>${esc(t('historicalConfidence'))}</span><strong>—</strong><small>${esc(t('historicalConfidenceInsufficient'))}</small></div>`;
  return `<section class="section global-agreement-section" id="global-agreement"><div class="section-card global-agreement global-agreement-card ${Number.isFinite(overall)?confidenceClass(overall):'muted'}"><div class="global-agreement-head"><div class="global-agreement-heading-row"><div class="global-agreement-label">${esc(t('modelConvergence'))}</div><div class="global-agreement-value">${Number.isFinite(overall)?`${overall}%`:'—'}</div></div><div class="global-agreement-meta">${esc(Number.isFinite(overall)?`${convergence} · ${familyCount} ${t('familiesShort')} · ${modelCountLabel(modelCount)}${evidence}`:`${t('insufficientData')} · ${familyCount} ${t('familiesShort')} · ${modelCountLabel(modelCount)}${evidence}`)}</div></div>${historicalBlock}<button class="btn agreement-link" data-action="why-confidence">ⓘ ${esc(t('whyConvergence'))}</button></div></section>`;
}

function renderForecastEngineCompareAction(){
  const {t}=i18n(),engine=state.settings.forecastEngine||'MULTI_CONSENSUS';
  const engineMarks=FORECAST_ENGINES.map(item=>`<i class="${item===engine?'active':''}" title="${attr(forecastEngineName(item))}"></i>`).join('');
  return `<div class="forecast-engine-compare-slot"><button class="forecast-engine-compare-card" data-action="open-engine-comparison"><span class="forecast-engine-compare-icon" aria-hidden="true">Σ</span><span class="forecast-engine-overview-copy"><strong>${esc(t('forecastEngineCompare'))}</strong><small>${esc(t('forecastEngineCompareIntro'))}</small><span class="forecast-engine-compare-meta"><b>${esc(t('forecastEngineActiveLabel',{engine:forecastEngineName(engine)}))}</b><span class="forecast-engine-marks" aria-hidden="true">${engineMarks}</span></span></span><span class="forecast-engine-overview-chevron" aria-hidden="true">${uiIcon('external',16)}</span></button></div>${renderGraphicViewAction()}`;
}

function renderGraphicViewAction(){
  const {t}=i18n();
  return `<div class="graphic-view-action-slot"><button class="graphic-view-action" data-action="open-graphic-view"><span class="graphic-view-action-icon" aria-hidden="true">${uiIcon('chart',21)}</span><span><strong>${esc(t('graphicView'))}</strong><small>${esc(t('graphicViewIntro'))}</small></span><span class="graphic-view-action-arrow" aria-hidden="true">${uiIcon('external',16)}</span></button></div>`;
}
function graphicIntervalText(detail,kind,digits=null){const interval=detail?.allSourceInterval||detail?.interval;if(!Number.isFinite(interval?.low)||!Number.isFinite(interval?.high))return '—';return measurementRange(kind,interval.low,interval.high,{digits});}
function graphicModelName(id){return getModel(id)?.name||id||'—';}
function graphicDateRangeLabel(startDate,endDate,locale){
  const start=new Date(`${startDate}T12:00:00Z`),end=new Date(`${endDate}T12:00:00Z`);if(!Number.isFinite(start.getTime())||!Number.isFinite(end.getTime()))return '';
  const day=dateTimeFormatter(locale,{day:'numeric',timeZone:'UTC'}),monthDay=dateTimeFormatter(locale,{day:'numeric',month:'short',timeZone:'UTC'}),sameMonth=start.getUTCFullYear()===end.getUTCFullYear()&&start.getUTCMonth()===end.getUTCMonth();
  return sameMonth?`${day.format(start)}–${monthDay.format(end)}`:`${monthDay.format(start)} – ${monthDay.format(end)}`;
}
function graphicAgreementColor(value){
  const score=Math.max(0,Math.min(100,Number(value)||0));
  // Muted coral → amber → teal reads as uncertainty without overpowering the weather data.
  const hue=score<=50?8+(score/50)*30:38+((score-50)/50)*112;
  const light=52-score*.035;
  return `hsl(${Math.round(hue)} 62% ${light.toFixed(1)}%)`;
}
function graphicAgreementGradientStops(points,key,{sampleEvery=6}={}){
  if(!points.length)return '';const indexes=[];for(let i=0;i<points.length;i+=Math.max(1,sampleEvery))indexes.push(i);if(indexes.at(-1)!==points.length-1)indexes.push(points.length-1);
  return indexes.map(index=>{const point=points[index],score=Number.isFinite(point?.[key])?point[key]:point?.consensusPercent,offset=points.length>1?index/(points.length-1)*100:0;return `<stop offset="${offset.toFixed(2)}%" stop-color="${attr(graphicAgreementColor(score))}"/>`;}).join('');
}
function graphicSolarWindow(forecast,date,timezone){
  for(const series of Object.values(forecast?.seriesByModel||{})){
    const dates=series?.daily?.dates||[],index=dates.indexOf(date);if(index<0)continue;
    const sunrise=zonedTimestampEpoch(series.daily?.sunrise?.[index],timezone),sunset=zonedTimestampEpoch(series.daily?.sunset?.[index],timezone);
    if(Number.isFinite(sunrise)&&Number.isFinite(sunset)&&sunset>sunrise)return {sunrise,sunset};
  }
  const sunrise=zonedTimestampEpoch(`${date}T07:00`,timezone),sunset=zonedTimestampEpoch(`${date}T19:00`,timezone);
  return {sunrise:Number.isFinite(sunrise)?sunrise:null,sunset:Number.isFinite(sunset)?sunset:null};
}
function graphicDaylightGradient(forecast,points,groups,timezone,{leftPad,step,totalWidth}){
  if(!points.length||!Number.isFinite(points[0]?.epochMs))return 'linear-gradient(90deg,var(--gv-night-overlay),var(--gv-night-overlay))';
  const day='var(--gv-day-overlay)',night='var(--gv-night-overlay)',firstEpoch=points[0].epochMs,lastEpoch=points.at(-1)?.epochMs;
  const solarByDate=new Map(groups.map(group=>[group.date,graphicSolarWindow(forecast,group.date,timezone)]));
  const firstSolar=solarByDate.get(points[0].date)||{},firstPhase=Number.isFinite(firstSolar.sunrise)&&Number.isFinite(firstSolar.sunset)&&firstEpoch>=firstSolar.sunrise&&firstEpoch<firstSolar.sunset?'day':'night';
  const epochToX=epoch=>leftPad+step/2+((epoch-firstEpoch)/3600000)*step,pct=x=>Math.max(0,Math.min(100,x/totalWidth*100));
  const transitions=[];
  for(const group of groups){
    const solar=solarByDate.get(group.date)||{};
    if(Number.isFinite(solar.sunrise))transitions.push({epoch:solar.sunrise,next:'day'});
    if(Number.isFinite(solar.sunset))transitions.push({epoch:solar.sunset,next:'night'});
  }
  transitions.sort((a,b)=>a.epoch-b.epoch);
  const visibleStart=firstEpoch-((leftPad+step/2)/step)*3600000,visibleEnd=Number.isFinite(lastEpoch)?firstEpoch+((totalWidth-leftPad-step/2)/step)*3600000:firstEpoch;
  const fadePx=Math.max(8,step/3);let current=firstPhase,stops=[`${current==='day'?day:night} 0%`];
  for(const transition of transitions){
    if(transition.epoch<=visibleStart){current=transition.next;stops=[`${current==='day'?day:night} 0%`];continue;}
    if(transition.epoch>=visibleEnd)break;
    const eventX=epochToX(transition.epoch),before=pct(eventX-fadePx/2),after=pct(eventX+fadePx/2),nextColor=transition.next==='day'?day:night,currentColor=current==='day'?day:night;
    stops.push(`${currentColor} ${before.toFixed(3)}%`,`${nextColor} ${after.toFixed(3)}%`);current=transition.next;
  }
  stops.push(`${current==='day'?day:night} 100%`);return `linear-gradient(90deg,${stops.join(',')})`;
}
function graphicForecastHeader(city,{period=''}={}){
  const {t}=i18n();return `<header class="graphic-header"><div class="graphic-header-city"><button class="graphic-icon-button" data-action="close-graphic-view" aria-label="${attr(t('back'))}">${uiIcon('back',24)}</button><div><h1>${esc(city.name)}</h1><p>${esc(placeLine(city))}</p></div></div><div class="graphic-header-title"><strong>${esc(t('graphicView'))}</strong><span>${esc(t('graphicHourlySevenDays'))}</span></div><div class="graphic-header-context">${period?`<strong>${esc(period)}</strong>`:''}<span><b aria-hidden="true">↔</b>${esc(t('graphicExploreHint'))}</span></div></header>`;
}
function graphicTemperatureTooltip(point){
  const {t}=i18n(),ci=localizedConditionInfo(point.condition),agreement=Number.isFinite(point.temperatureAgreementPercent)?`${Math.round(point.temperatureAgreementPercent)} %`:'—';
  return `<div class="graphic-tooltip-accent"></div><div class="graphic-tooltip-head"><div><strong>${esc(dateLabel(point.date,i18n().locale))} · ${esc(timeLabel(point.timestamp))}</strong><span>${esc(ci.label)}</span>${renderUvInline(point.uvIndex)}</div>${aggregateConditionMarkup(point,'small')}</div><div class="graphic-tooltip-hero"><strong>${Number.isFinite(point.temperatureC)?`${measurement('temperature',point.temperatureC,{digits:1})}`:'—'}</strong><span>${esc(t('graphicForecastCentral'))}</span></div><dl class="graphic-tooltip-facts"><div><dt>${esc(t('apparentTemperature'))}</dt><dd>${apparentTemperatureText(point.apparentTemperatureC)}</dd></div><div><dt>${esc(t('dewPoint'))}</dt><dd>${Number.isFinite(point.dewPointC)?measurement('temperature',point.dewPointC,{digits:1}):'—'}</dd></div><div><dt>${esc(t('sunshineDuration'))}</dt><dd title="${attr(sunshineDurationHint(point.sunshineEstimated))}">${esc(sunshineDurationText(point.sunshineHours,{estimated:point.sunshineEstimated}))}</dd></div><div><dt>${esc(t('modelRange'))}</dt><dd>${esc(measurementRange('temperature',point.temperatureMinAcrossModels,point.temperatureMaxAcrossModels,{digits:1}))}</dd></div><div><dt>${esc(t('summaryProbableRange'))}</dt><dd>${esc(graphicIntervalText(point.engineDetails?.temperature,'temperature',1))}</dd></div><div><dt>${esc(t('modelConvergence'))}</dt><dd>${esc(agreement)}</dd></div><div><dt>${esc(t('models'))}</dt><dd>${esc(String(point.modelCount||0))}</dd></div></dl>`;
}
function graphicRainTooltip(point){
  const {t}=i18n(),amount=Number.isFinite(point.precipitationMm)?point.precipitationMm:point.precipitationConditionalMm,prob=Number.isFinite(point.precipitationPercent)?Math.round(point.precipitationPercent):null,rows=(point.modelValues||[]).filter(row=>Number.isFinite(row.precipitation)||Number.isFinite(row.precipitationProbability)).map(row=>`<div class="graphic-model-row"><b>${esc(graphicModelName(row.modelId))}</b><span>${Number.isFinite(row.precipitation)?measurement('precipitation',row.precipitation):'—'}</span><span>${Number.isFinite(row.precipitationProbability)?`${Math.round(row.precipitationProbability)} %`:'—'}</span></div>`).join('');
  const agreement=Number.isFinite(point.precipitationOccurrenceAgreementPercent)?`${Math.round(point.precipitationOccurrenceAgreementPercent)} %`:'—';
  return `<div class="graphic-tooltip-accent"></div><div class="graphic-tooltip-head"><div><strong>${esc(t('precipitation'))}</strong><span>${esc(dateLabel(point.date,i18n().locale))} · ${esc(timeLabel(point.timestamp))}</span></div>${weatherIcons.renderMetric('precipitation',{size:'small'})}</div><div class="graphic-tooltip-hero rain"><strong>${Number.isFinite(amount)?measurement('precipitation',amount):'—'}</strong><span>${esc(t('graphicHourlyAccumulation'))}</span></div><div class="graphic-probability"><span>${esc(t('timelineRainProbabilityShort'))}</span><b>${prob!=null?`${prob} %`:'—'}</b><i><em style="width:${prob??0}%"></em></i></div><dl class="graphic-tooltip-facts"><div><dt>${esc(t('relativeHumidity'))}</dt><dd>${Number.isFinite(point.relativeHumidityPercent)?`${Math.round(point.relativeHumidityPercent)} %`:'—'}</dd></div><div><dt>${esc(t('modelRange'))}</dt><dd>${esc(measurementRange('precipitation',point.precipitationMinAcrossModelsMm,point.precipitationMaxAcrossModelsMm))}</dd></div><div><dt>${esc(t('rainAgreement'))}</dt><dd>${esc(agreement)}</dd></div><div><dt>${esc(t('graphicWetModels'))}</dt><dd>${esc(`${point.wetModelCount||0} / ${point.precipitationModelCount||point.modelCount||0}`)}</dd></div><div><dt>${esc(t('summaryProbableRange'))}</dt><dd>${esc(graphicIntervalText(point.engineDetails?.precipitation,'precipitation'))}</dd></div></dl>${rows?`<div class="graphic-model-table"><div class="graphic-model-row head"><b>${esc(t('models'))}</b><span>${esc(t('graphicRainAmount'))}</span><span>${esc(t('timelineRainProbabilityShort'))}</span></div>${rows}</div>`:''}`;
}
function graphicPressureTooltip(point){
  const {t}=i18n(),agreement=Number.isFinite(point.pressureAgreementPercent)?`${Math.round(point.pressureAgreementPercent)} %`:'—',rows=(point.modelValues||[]).filter(row=>Number.isFinite(row.pressure)).map(row=>`<div class="graphic-model-row"><b>${esc(graphicModelName(row.modelId))}</b><span>${measurement('pressure',row.pressure)}</span></div>`).join('');
  return `<div class="graphic-tooltip-accent"></div><div class="graphic-tooltip-head"><div><strong>${esc(t('pressureMsl'))}</strong><span>${esc(dateLabel(point.date,i18n().locale))} · ${esc(timeLabel(point.timestamp))}</span></div>${weatherIcons.renderMetric('pressure',{size:'small'})}</div><div class="graphic-tooltip-hero pressure"><strong>${Number.isFinite(point.pressureMslHpa)?measurement('pressure',point.pressureMslHpa):'—'}</strong><span>${esc(t('graphicForecastCentral'))}</span></div><dl class="graphic-tooltip-facts"><div><dt>${esc(t('modelRange'))}</dt><dd>${esc(measurementRange('pressure',point.pressureMslMinAcrossModels,point.pressureMslMaxAcrossModels))}</dd></div><div><dt>${esc(t('summaryProbableRange'))}</dt><dd>${esc(graphicIntervalText(point.engineDetails?.pressure,'pressure'))}</dd></div><div><dt>${esc(t('modelConvergence'))}</dt><dd>${esc(agreement)}</dd></div><div><dt>${esc(t('models'))}</dt><dd>${esc(String(point.modelCount||0))}</dd></div></dl>${rows?`<div class="graphic-model-table pressure"><div class="graphic-model-row head"><b>${esc(t('models'))}</b><span>${esc(t('pressureMsl'))}</span></div>${rows}</div>`:''}`;
}
function graphicWindTooltip(point){
  const {t}=i18n(),direction=Number.isFinite(point.windDirectionDeg)?`${Math.round(point.windDirectionDeg)}° · ${localizedWindDirection(point.windDirectionDeg)}`:'—',agreement=Number.isFinite(point.windAgreementPercent)?`${Math.round(point.windAgreementPercent)} %`:'—',rows=(point.modelValues||[]).filter(row=>Number.isFinite(row.wind)||Number.isFinite(row.windGust)).map(row=>`<div class="graphic-model-row"><b>${esc(graphicModelName(row.modelId))}</b><span>${Number.isFinite(row.wind)?measurement('wind',row.wind,{compact:true}):'—'}</span><span>${Number.isFinite(row.windGust)?measurement('wind',row.windGust,{compact:true}):'—'}</span></div>`).join('');
  return `<div class="graphic-tooltip-accent"></div><div class="graphic-tooltip-head"><div><strong>${esc(t('wind'))}</strong><span>${esc(dateLabel(point.date,i18n().locale))} · ${esc(timeLabel(point.timestamp))}</span></div>${weatherIcons.renderMetric('wind',{size:'small'})}</div><div class="graphic-tooltip-hero wind"><strong>${Number.isFinite(point.windKmh)?measurement('wind',point.windKmh,{compact:true}):'—'}</strong><span>${esc(t('graphicMeanWind'))}</span></div><dl class="graphic-tooltip-facts"><div><dt>${esc(t('gusts'))}</dt><dd>${Number.isFinite(point.windGustKmh)?measurement('wind',point.windGustKmh,{compact:true}):'—'}</dd></div><div><dt>${esc(t('graphicWindDirection'))}</dt><dd>${esc(direction)}</dd></div><div><dt>${esc(t('modelRange'))}</dt><dd>${esc(measurementRange('wind',point.windMinAcrossModels,point.windMaxAcrossModels,{compact:true}))}</dd></div><div><dt>${esc(t('modelConvergence'))}</dt><dd>${esc(agreement)}</dd></div></dl>${rows?`<div class="graphic-model-table"><div class="graphic-model-row head"><b>${esc(t('models'))}</b><span>${esc(t('wind'))}</span><span>${esc(t('gusts'))}</span></div>${rows}</div>`:''}`;
}
function graphicTooltipMarkup(type,point){return type==='rain'?graphicRainTooltip(point):type==='wind'?graphicWindTooltip(point):type==='pressure'?graphicPressureTooltip(point):graphicTemperatureTooltip(point);}
function graphicVigilanceLane(city,data,startMs,endMs,leftPad,step,totalWidth){
  const {t}=i18n(),phenomena=data&&!data.unavailable?activeVigilancePhenomena(data,2):[],rows=phenomena.map(phen=>{const intervals=(phen.intervals||[]).filter(interval=>Number(interval.colorId)>=2&&interval.beginTime&&interval.endTime).map(interval=>{const a=Math.max(startMs,Date.parse(interval.beginTime)),b=Math.min(endMs,Date.parse(interval.endTime));if(!Number.isFinite(a)||!Number.isFinite(b)||b<=a)return '';const x=(a-startMs)/3600000*step,w=Math.max(8,(b-a)/3600000*step),meta=vigilanceLevelMeta(interval.colorId),label=`${vigilancePhenomenonLabel(phen.id)} · ${vigilanceLevelLabel(interval.colorId)} · ${vigilanceDateTime(interval.beginTime,city)} → ${vigilanceDateTime(interval.endTime,city)}`;return `<span class="graphic-vigilance-event vigilance-level-${meta.key}" style="left:${x.toFixed(1)}px;width:${w.toFixed(1)}px" role="img" aria-label="${attr(label)}" title="${attr(label)}"><span class="graphic-vigilance-event-content"><i class="graphic-vigilance-event-icon" aria-hidden="true">${vigilancePhenomenonIcon(phen.id)}</i><b>${esc(vigilancePhenomenonLabel(phen.id))}</b><small>${esc(vigilanceDateTime(interval.beginTime,city,{date:false,time:true}))}–${esc(vigilanceDateTime(interval.endTime,city,{date:false,time:true}))}</small></span></span>`;}).join('');return intervals?`<div class="graphic-vigilance-row">${intervals}</div>`:'';}).filter(Boolean).slice(0,3);
  if(!rows.length)return `<div class="graphic-vigilance-zone" style="width:${totalWidth}px;grid-template-columns:${leftPad}px minmax(0,1fr)"><div class="graphic-vigilance-label"><strong>${esc(t('vigilanceNav'))}</strong></div><div class="graphic-vigilance-empty"><span>✓</span>${esc(t('graphicNoVigilance'))}</div></div>`;
  return `<div class="graphic-vigilance-zone" style="width:${totalWidth}px;grid-template-columns:${leftPad}px minmax(0,1fr)"><div class="graphic-vigilance-label"><strong>${esc(t('vigilanceNav'))}</strong></div><div class="graphic-vigilance-rows">${rows.join('')}</div></div>`;
}
function renderGraphicForecastView(cityId){
  const {t,locale}=i18n(),city=state.cities.find(row=>row.id===cityId);if(!city)return `<main class="graphic-view"><div class="graphic-empty"><h1>${esc(t('cityNotFound'))}</h1><button class="btn" data-action="home">${esc(t('back'))}</button></div></main>`;
  const f=state.forecasts[cityId],loading=state.loading.has(cityId),baseHeader=graphicForecastHeader(city);
  if(!f)return `<main class="graphic-view">${baseHeader}<div class="graphic-loading">${loading?'<div class="loader"></div>':`<button class="btn primary" data-refresh-city="${attr(city.id)}">${esc(t('refresh'))}</button>`}<p>${esc(t(loading?'loading':'dataUnavailable'))}</p></div></main>`;
  const engineContext=forecastEngineContext(cityId),normals=ensureNormalsLoaded(cityId)?.normals||null,points=cachedTimelinePoints(f,'HOURLY',new Date(),{...normalizeForecastOptions(engineContext),hourlyHorizonHours:168,includeModelValues:false}).slice(0,168).map(point=>({...point,night:isNightAt(f,point.timestamp)}));if(!points.length)return `<main class="graphic-view">${baseHeader}<div class="graphic-loading"><p>${esc(t('dataUnavailable'))}</p></div></main>`;
  const header=graphicForecastHeader(city,{period:graphicDateRangeLabel(points[0].date,points.at(-1).date,locale)}),step=state.settings.timeFormat==='H12'?70:54,leftPad=120,rightPad=108,totalWidth=Math.round(leftPad+points.length*step+rightPad),tempPlotHeight=270,pressurePlotHeight=140,rainPlotHeight=155,windPlotHeight=155,tempTop=52,tempBottom=256,pressureTop=52,pressureBottom=125,rainTop=54,rainBottom=131,windTop=54,windBottom=131;
  const x=index=>leftPad+index*step+step/2,groups=[];for(let i=0;i<points.length;i++){if(i===0||points[i].date!==points[i-1].date){let end=i;while(end+1<points.length&&points[end+1].date===points[i].date)end++;groups.push({date:points[i].date,start:i,end});i=end;}}
  const graphicTimezone=f.city?.timezone||f.timezone||city.timezone||'UTC',daylightGradient=graphicDaylightGradient(f,points,groups,graphicTimezone,{leftPad,step,totalWidth});
  // Focus the temperature scale on the actual forecast, feels-like and dew
  // point series. Normals and extreme model envelopes remain available as
  // overlays and in tooltips, but cannot flatten the forecast's daily changes.
  const normalByPoint=normals?points.map(point=>normals[point.date?.slice?.(5,10)]||null):points.map(()=>null);
  const tempValues=points.flatMap(point=>[point.temperatureC,point.apparentTemperatureC,point.dewPointC]).filter(Number.isFinite);
  const tempAxis=graphicNiceRange(tempValues.length?tempValues:[0,30],{minimumSpan:0.8,targetTicks:5,paddingSteps:0.05,snug:true}),tempMin=tempAxis.min,tempMax=tempAxis.max,tempSpan=tempMax-tempMin;
  const yTemp=value=>tempBottom-(value-tempMin)/tempSpan*(tempBottom-tempTop);
  const pressureValues=points.flatMap(point=>[point.pressureMslMinAcrossModels,point.pressureMslMaxAcrossModels,point.pressureMslHpa]).filter(Number.isFinite);
  const pressureAxis=graphicNiceRange(pressureValues,{minimumSpan:1.2,targetTicks:4}),pressureSpan=pressureAxis.max-pressureAxis.min;
  const yPressure=value=>pressureBottom-(value-pressureAxis.min)/pressureSpan*(pressureBottom-pressureTop);
  // Rainfall is represented by bars: its baseline must stay at 0 even when
  // the highest hourly amount is tiny. Only its upper bound is data-driven.
  const rainMaxRaw=Math.max(0,...points.map(point=>Number.isFinite(point.precipitationMm)?point.precipitationMm:Number.isFinite(point.precipitationConditionalMm)?point.precipitationConditionalMm:0));
  const rainAxis=graphicNiceAxis(rainMaxRaw,{minimum:rainMaxRaw>0?.1:1,targetTicks:4}),rainMax=rainAxis.max;
  const yRain=value=>rainBottom-Math.max(0,Math.min(rainMax,value||0))/rainMax*(rainBottom-rainTop);
  const windValues=points.flatMap(point=>[point.windKmh,point.windGustKmh]).filter(Number.isFinite);
  const windAxis=graphicBoundedRange(windValues,{minimumSpan:4,targetTicks:4,minBound:0,fallback:[0,20]}),windSpan=windAxis.max-windAxis.min;
  const yWind=value=>windBottom-(Math.max(windAxis.min,Math.min(windAxis.max,value))-windAxis.min)/windSpan*(windBottom-windTop);
  const humidityValues=points.map(point=>point.relativeHumidityPercent).filter(value=>Number.isFinite(value)&&value>=0&&value<=100);
  const humidityAxis=graphicBoundedRange(humidityValues,{minimumSpan:10,targetTicks:4,minBound:0,maxBound:100,fallback:[0,100]}),humiditySpan=humidityAxis.max-humidityAxis.min;
  const dewPointLine=svgPathFromPoints(points.map((point,index)=>Number.isFinite(point.dewPointC)?{x:x(index),y:yTemp(point.dewPointC)}:null));
  const yHumidity=value=>rainBottom-(Math.max(humidityAxis.min,Math.min(humidityAxis.max,value))-humidityAxis.min)/humiditySpan*(rainBottom-rainTop);
  const humidityLine=svgPathFromPoints(points.map((point,index)=>Number.isFinite(point.relativeHumidityPercent)?{x:x(index),y:yHumidity(point.relativeHumidityPercent)}:null));
  const tempLine=svgPathFromPoints(points.map((point,index)=>Number.isFinite(point.temperatureC)?{x:x(index),y:yTemp(point.temperatureC)}:null)),apparentTempLine=svgPathFromPoints(points.map((point,index)=>Number.isFinite(point.apparentTemperatureC)?{x:x(index),y:yTemp(point.apparentTemperatureC)}:null)),era5MaxLine=svgPathFromPoints(normalByPoint.map((normal,index)=>Number.isFinite(normal?.tempMaxNormal)?{x:x(index),y:yTemp(normal.tempMaxNormal)}:null)),era5MinLine=svgPathFromPoints(normalByPoint.map((normal,index)=>Number.isFinite(normal?.tempMinNormal)?{x:x(index),y:yTemp(normal.tempMinNormal)}:null)),pressureLine=svgPathFromPoints(points.map((point,index)=>Number.isFinite(point.pressureMslHpa)?{x:x(index),y:yPressure(point.pressureMslHpa)}:null)),windLine=svgPathFromPoints(points.map((point,index)=>Number.isFinite(point.windKmh)?{x:x(index),y:yWind(point.windKmh)}:null)),gustLine=svgPathFromPoints(points.map((point,index)=>Number.isFinite(point.windGustKmh)?{x:x(index),y:yWind(point.windGustKmh)}:null));
  const upper=points.map((point,index)=>Number.isFinite(point.temperatureMaxAcrossModels)?[x(index),yTemp(point.temperatureMaxAcrossModels)]:null),lower=points.map((point,index)=>Number.isFinite(point.temperatureMinAcrossModels)?[x(index),yTemp(point.temperatureMinAcrossModels)]:null),bandValid=upper.every(Boolean)&&lower.every(Boolean),bandPath=bandValid?`M ${upper.map(p=>`${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' L ')} L ${[...lower].reverse().map(p=>`${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' L ')} Z`:'';
  const pressureUpper=points.map((point,index)=>Number.isFinite(point.pressureMslMaxAcrossModels)?[x(index),yPressure(point.pressureMslMaxAcrossModels)]:null),pressureLower=points.map((point,index)=>Number.isFinite(point.pressureMslMinAcrossModels)?[x(index),yPressure(point.pressureMslMinAcrossModels)]:null),pressureBandValid=pressureUpper.every(Boolean)&&pressureLower.every(Boolean),pressureBandPath=pressureBandValid?`M ${pressureUpper.map(p=>`${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' L ')} L ${[...pressureLower].reverse().map(p=>`${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' L ')} Z`:'';
  const tempTicks=tempAxis.ticks,pressureTicks=graphicReadableTicks(pressureAxis.ticks),rainTicks=graphicReadableTicks(rainAxis.ticks),humidityTicks=graphicReadableTicks(humidityAxis.ticks),windTicks=graphicReadableTicks(windAxis.ticks),linePath=(coords,vertical=false)=>coords.length?coords.map(([a,b,c,d])=>vertical?`M ${a.toFixed(1)} ${b} V ${d}`:`M ${a} ${b.toFixed(1)} H ${c}`).join(' '):'',verticalGrid=(height)=>{const minor=[],major=[];points.forEach((point,index)=>(index%6===0?major:minor).push([x(index),0,x(index),height]));return `${minor.length?`<path class="graphic-grid vertical" d="${linePath(minor,true)}"/>`:''}${major.length?`<path class="graphic-grid vertical major" d="${linePath(major,true)}"/>`:''}`;},horizontalGrid=(ticks,y,kind='')=>ticks.length?`<path class="graphic-grid horizontal${kind?` ${kind}`:''}" d="${linePath(ticks.map(value=>[leftPad,y(value),totalWidth-rightPad,y(value)]))}"/>`:'',dayBreaks=(top,bottom)=>{const lines=[];groups.slice(1).forEach(group=>lines.push([x(group.start)-step/2,top,x(group.start)-step/2,bottom]));return lines.length?`<path class="graphic-day-break" d="${linePath(lines,true)}"/>`:'';};
  const tempGrid=horizontalGrid(tempTicks,yTemp)+verticalGrid(tempPlotHeight),pressureGrid=horizontalGrid(pressureTicks,yPressure,'pressure')+verticalGrid(pressurePlotHeight),rainGrid=horizontalGrid(rainTicks,yRain,'rain')+horizontalGrid(humidityTicks,yHumidity,'humidity')+verticalGrid(rainPlotHeight),windGrid=horizontalGrid(windTicks,yWind,'wind')+verticalGrid(windPlotHeight);
  const heatStops=points.flatMap((point,index)=>{const color=temperatureHeatColor(point.temperatureC),start=(index/points.length*100).toFixed(3),end=((index+1)/points.length*100).toFixed(3);return [`${color} ${start}%`,`${color} ${end}%`];}).join(','),tint=`<div class="graphic-temperature-tint" style="--graphic-heatmap:${attr(`linear-gradient(90deg,${heatStops})`)}"></div>`;
  const tempAgreementStops=graphicAgreementGradientStops(points,'temperatureAgreementPercent'),windAgreementStops=graphicAgreementGradientStops(points,'windAgreementPercent');
  // UV is a fixed row at the top of the temperature panel, aligned to every
  // hourly slot (even if that slot has no temperature reading). It stays
  // independent of the weather-condition icon and temperature point.
  const uvTargets=points.map((point,index)=>`<span class="graphic-uv-slot" style="left:${x(index)}px">${renderUvInline(point.uvIndex)}</span>`).join('');
  const tempTargets=points.map((point,index)=>{if(!Number.isFinite(point.temperatureC))return '';const px=x(index),py=yTemp(point.temperatureC),id=`graphic-temp-tip-${index}`,label=`${dateLabel(point.date,locale)} ${timeLabel(point.timestamp)} · ${t('temperature')} ${measurement('temperature',point.temperatureC,{digits:1})} · ${t('apparentTemperature')} ${apparentTemperatureText(point.apparentTemperatureC)}`;graphicTooltipContentCache.set(id,{type:'temperature',point,html:null});return `<div class="graphic-condition" style="left:${px}px;top:${(Math.max(42,py-45)/tempPlotHeight*100).toFixed(3)}%" title="${attr(localizedConditionInfo(point.condition).label)}">${point.condition?weatherIcons.render(point.condition,{size:'small',night:point.night}):''}</div><button class="graphic-point graphic-temp-point" data-graphic-tooltip-target="temperature" data-graphic-tooltip-key="${attr(id)}" data-graphic-index="${index}" style="left:${px}px;top:${(py/tempPlotHeight*100).toFixed(3)}%" aria-label="${attr(label)}" aria-describedby="${attr(id)}" aria-expanded="false"><i></i><span class="graphic-temp-value">${fmt(unitValue('temperature',point.temperatureC))}°</span></button>`;}).join('');
  const pressureTargets=points.map((point,index)=>{if(!Number.isFinite(point.pressureMslHpa))return '';const px=x(index),py=yPressure(point.pressureMslHpa),id=`graphic-pressure-tip-${index}`,label=`${dateLabel(point.date,locale)} ${timeLabel(point.timestamp)} · ${t('pressureMsl')} ${measurement('pressure',point.pressureMslHpa)}`;graphicTooltipContentCache.set(id,{type:'pressure',point,html:null});return `<button class="graphic-point graphic-pressure-point" data-graphic-tooltip-target="pressure" data-graphic-tooltip-key="${attr(id)}" data-graphic-index="${index}" style="left:${px}px;top:${(py/pressurePlotHeight*100).toFixed(3)}%" aria-label="${attr(label)}" aria-describedby="${attr(id)}" aria-expanded="false"><i></i></button>`;}).join('');
  const rainTargets=points.map((point,index)=>{const amount=Number.isFinite(point.precipitationMm)?point.precipitationMm:Number.isFinite(point.precipitationConditionalMm)?point.precipitationConditionalMm:null;if(!Number.isFinite(amount)&&!Number.isFinite(point.precipitationPercent))return '';const px=x(index),barAmount=Math.max(0,amount||0),height=Math.max(barAmount>0?3:1,(barAmount/rainMax)*(rainBottom-rainTop)),top=yRain(barAmount),prob=Math.max(0,Math.min(100,Number(point.precipitationPercent)||0)),id=`graphic-rain-tip-${index}`,label=`${dateLabel(point.date,locale)} ${timeLabel(point.timestamp)} · ${t('precipitation')} ${Number.isFinite(amount)?measurement('precipitation',amount):'—'} · ${Math.round(prob)} %`;graphicTooltipContentCache.set(id,{type:'rain',point,html:null});return `<button class="graphic-rain-bar" data-graphic-tooltip-target="rain" data-graphic-tooltip-key="${attr(id)}" data-graphic-index="${index}" style="left:${px-step*.31}px;top:${(top/rainPlotHeight*100).toFixed(3)}%;width:${Math.max(12,step*.62)}px;height:${(height/rainPlotHeight*100).toFixed(3)}%;--prob:${prob}%;--agreement-color:${graphicAgreementColor(point.precipitationAgreementPercent)}" aria-label="${attr(label)}" aria-describedby="${attr(id)}" aria-expanded="false">${barAmount>=.2?`<span>${fmt(unitValue('precipitation',barAmount),unitPrecision('precipitation'))}</span>`:''}</button>`;}).join('');
  const windDirectionTargets=points.map((point,index)=>{const px=x(index),direction=Number(point.windDirectionDeg),available=Number.isFinite(direction),cardinal=available?localizedWindDirection(direction):'—',flowAngle=available?(direction+180)%360:0,calm=Number.isFinite(point.windKmh)&&point.windKmh<=5;return `<span class="graphic-wind-direction${calm?' calm':''}${available?'':' unavailable'}" style="left:${px}px;--graphic-wind-direction:${flowAngle.toFixed(1)}deg" data-direction="${attr(cardinal)}" aria-hidden="true"></span>`;}).join('');
  const windTargets=points.map((point,index)=>{if(!Number.isFinite(point.windKmh))return '';const px=x(index),py=yWind(point.windKmh),id=`graphic-wind-tip-${index}`,direction=Number.isFinite(point.windDirectionDeg)?`${localizedWindDirection(point.windDirectionDeg)} ${Math.round(point.windDirectionDeg)}°`:'—',label=`${dateLabel(point.date,locale)} ${timeLabel(point.timestamp)} · ${t('wind')} ${measurement('wind',point.windKmh,{compact:true})} · ${t('gusts')} ${Number.isFinite(point.windGustKmh)?measurement('wind',point.windGustKmh,{compact:true}):'—'} · ${t('graphicWindOrientation')} ${direction}`;graphicTooltipContentCache.set(id,{type:'wind',point,html:null});return `<button class="graphic-point graphic-wind-point" data-graphic-tooltip-target="wind" data-graphic-tooltip-key="${attr(id)}" data-graphic-index="${index}" style="left:${px}px;top:${(py/windPlotHeight*100).toFixed(3)}%" aria-label="${attr(label)}" aria-describedby="${attr(id)}" aria-expanded="false"><i></i></button>`;}).join('');
  const axisMarkup=(kind,label,unit,ticks,y,formatter,start,end,plotHeight,icon)=>`<div class="graphic-y-axis ${kind}" role="img" aria-label="${attr(`${label} (${unit})`)}" style="--axis-start:${(start/plotHeight*100).toFixed(3)}%;--axis-end:${(end/plotHeight*100).toFixed(3)}%"><div class="graphic-axis-heading"><span class="graphic-axis-icon">${icon}</span><span><strong>${esc(label)}</strong><small>${esc(unit)}</small></span></div><div class="graphic-axis-rail" aria-hidden="true"></div>${ticks.map(value=>`<span class="graphic-axis-tick" style="top:${(y(value)/plotHeight*100).toFixed(3)}%"><em>${esc(formatter(value))}</em><i aria-hidden="true"></i></span>`).join('')}</div>`;
  const tempAxisMarkup=axisMarkup('temp',t('temperature'),unitLabel('temperature'),tempTicks,yTemp,value=>`${fmt(unitValue('temperature',value),graphicAxisDigits('temperature',tempAxis.step,activeUnitSystem()))}°`,tempTop,tempBottom,tempPlotHeight,weatherIcons.renderMetric('temperature',{size:'tiny'})),pressureAxisMarkup=axisMarkup('pressure',t('pressureMsl'),unitLabel('pressure'),pressureTicks,yPressure,value=>fmt(unitValue('pressure',value),graphicAxisDigits('pressure',pressureAxis.step,activeUnitSystem())),pressureTop,pressureBottom,pressurePlotHeight,weatherIcons.renderMetric('pressure',{size:'tiny'})),rainAxisMarkup=axisMarkup('rain',t('widget_metric_precipitation'),unitLabel('precipitationRate'),rainTicks,yRain,value=>fmt(unitValue('precipitationRate',value),graphicAxisDigits('precipitationRate',rainAxis.step,activeUnitSystem())),rainTop,rainBottom,rainPlotHeight,weatherIcons.renderMetric('precipitation',{size:'tiny'})),windAxisMarkup=axisMarkup('wind',t('wind'),unitLabel('wind'),windTicks,yWind,value=>fmt(unitValue('wind',value),graphicAxisDigits('wind',windAxis.step,activeUnitSystem())),windTop,windBottom,windPlotHeight,weatherIcons.renderMetric('wind',{size:'tiny'})),humidityAxisMarkup=axisMarkup('humidity',t('aboutVisualVariableHumidity'),'%',humidityTicks,yHumidity,value=>`${fmt(value,0)}%`,rainTop,rainBottom,rainPlotHeight,weatherIcons.renderMetric('humidity',{size:'tiny'}));
  // Rain and relative humidity share the LEFT sticky panel, each with its own
  // non-overlapping tick lane and independently fitted scale.
  const timeAxis=points.map((point,index)=>{const amount=Number.isFinite(point.precipitationMm)?point.precipitationMm:Number.isFinite(point.precipitationConditionalMm)?point.precipitationConditionalMm:null,prob=Number.isFinite(point.precipitationPercent)?Math.round(point.precipitationPercent):null,temp=Number.isFinite(point.temperatureC)?`${fmt(unitValue('temperature',point.temperatureC))}°`:'—',apparentTemp=apparentTemperatureText(point.apparentTemperatureC),rain=Number.isFinite(amount)?`${measurement('precipitation',amount)}${prob!=null?` · ${prob}%`:''}`:(prob!=null?`${prob}%`:'—'),pressure=Number.isFinite(point.pressureMslHpa)?measurement('pressure',point.pressureMslHpa):'—',wind=Number.isFinite(point.windKmh)?measurement('wind',point.windKmh,{compact:true}):'—',gust=Number.isFinite(point.windGustKmh)?measurement('wind',point.windGustKmh,{compact:true}):'—';return `<div class="graphic-hour ${point.date!==points[index-1]?.date?'day-start':''}" data-graphic-hour-index="${index}" data-graphic-ruler-hour="${attr(timeLabel(point.timestamp))}" data-graphic-ruler-date="${attr(dateLabel(point.date,locale))}" data-graphic-ruler-temp="${attr(temp)}" data-graphic-ruler-apparent="${attr(apparentTemp)}" data-graphic-ruler-dew="${attr(Number.isFinite(point.dewPointC)?measurement('temperature',point.dewPointC,{digits:1}):'—')}" data-graphic-ruler-humidity="${attr(Number.isFinite(point.relativeHumidityPercent)?`${Math.round(point.relativeHumidityPercent)} %`:'—')}" data-graphic-ruler-rain="${attr(rain)}" data-graphic-ruler-pressure="${attr(pressure)}" data-graphic-ruler-wind="${attr(wind)}" data-graphic-ruler-gust="${attr(gust)}" style="left:${(x(index)-step/2).toFixed(1)}px;width:${step}px"><strong>${esc(timeLabel(point.timestamp))}</strong><small class="graphic-sunshine-hour" title="${attr(sunshineDurationHint(point.sunshineEstimated))}">${esc(sunshineDurationText(point.sunshineHours,{estimated:point.sunshineEstimated,short:true}))}</small></div>`;}).join('');
  const dateAxis=groups.map((group,index)=>{const startX=x(group.start)-step/2,width=(group.end-group.start+1)*step,offset=Math.max(0,startX-leftPad);return `<button class="graphic-date-block ${index===0?'active':''}" style="left:${startX.toFixed(1)}px;width:${width}px" data-graphic-day="${offset.toFixed(0)}"><strong>${esc(dateLabel(group.date,locale))}</strong><span>${group.end-group.start+1} h · ☀ ${esc(sunshineDurationText(cachedAggregateDay(f,group.date,engineContext).sunshineHours,{estimated:cachedAggregateDay(f,group.date,engineContext).sunshineEstimated,short:true}))}</span></button>`;}).join('');
  const dayDividers=groups.slice(1).map(group=>`<span class="graphic-day-divider" style="left:${(x(group.start)-step/2).toFixed(1)}px"></span>`).join('');
  const era5Legend=era5MaxLine&&era5MinLine?`<span class="era5-max"><i></i>${esc(t('chart_normals_legend_temp_max'))}</span><span class="era5-min"><i></i>${esc(t('chart_normals_legend_temp_min'))}</span>`:`<span class="era5-pending"><i></i>${esc(t('webNormals'))} · ${esc(state.online?t('webLoading'):t('webUnavailableOffline'))}</span>`,agreementToggle=`<label class="graphic-agreement-toggle" title="${attr(t('graphicAgreementOverlayHint'))}"><input type="checkbox" data-graphic-agreement-toggle${state.graphicAgreementVisible?' checked':''}><span class="graphic-agreement-toggle-box" aria-hidden="true"></span><span class="graphic-agreement-toggle-copy"><b>${esc(t('graphicAgreementOverlay'))}</b><small>${esc(t('graphicAgreementDivergence'))} ↔ ${esc(t('graphicAgreementStrong'))}</small></span><i class="graphic-agreement-gradient" aria-hidden="true"></i></label>`,legend=`<div class="graphic-legend"><span class="temp"><i></i>${esc(t('temperature'))}</span><span class="apparent-temp" title="${attr(t('apparentTemperature'))}"><i></i>${esc(t('apparentTemperatureShort'))}</span><span class="dew-point">${weatherIcons.renderMetric('dewPoint',{size:'tiny'})}<i></i>${esc(t('dewPoint'))}</span><span class="spread"><i></i>${esc(t('graphicDispersion'))}</span>${era5Legend}<span class="pressure"><i></i>${esc(t('pressureMsl'))}</span><span class="rain"><i></i>${esc(t('precipitation'))} (${esc(unitLabel('precipitationRate'))})</span><span class="humidity">${weatherIcons.renderMetric('humidity',{size:'tiny'})}<i></i>${esc(t('relativeHumidity'))} (%)</span><span class="wind"><i></i>${esc(t('wind'))}</span><span class="gust"><i></i>${esc(t('gusts'))}</span><span class="wind-direction"><i></i>${esc(t('graphicWindOrientation'))}</span>${agreementToggle}<span class="graphic-rain-scale"><b>${esc(t('graphicRainProbability'))}</b><i></i><small>0 %</small><small>50 %</small><small>100 %</small></span></div>`;
  const startMs=points[0].epochMs,endMs=(points.at(-1).epochMs||startMs)+3600000,vigilance=graphicVigilanceLane(city,vigilanceByCity.get(city.id),startMs,endMs,leftPad,step,totalWidth),agreementClass=state.graphicAgreementVisible?' show-agreement':'';
  return `<main class="graphic-view${agreementClass}">${header}<div class="graphic-scroll" role="region" tabindex="0" aria-label="${attr(t('graphicExploreAria'))}"><div class="graphic-track" style="width:${totalWidth}px;--graphic-daylight:${attr(daylightGradient)}" data-graphic-ruler-track data-graphic-left-pad="${leftPad}" data-graphic-step="${step}" data-graphic-count="${points.length}"><div class="graphic-chart graphic-plots" style="width:${totalWidth}px"><section class="graphic-plot graphic-plot-temperature"><div class="graphic-temp-data">${tint}<svg class="graphic-chart-svg" width="${totalWidth}" height="${tempPlotHeight}" viewBox="0 0 ${totalWidth} ${tempPlotHeight}" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="graphic-temp-agreement-gradient" x1="0" x2="1" y1="0" y2="0">${tempAgreementStops}</linearGradient></defs>${tempGrid}${dayBreaks(0,tempPlotHeight)}${bandPath?`<path class="graphic-temp-band" d="${bandPath}"/>`:''}${era5MaxLine?`<path class="graphic-era5-line max" d="${era5MaxLine}"/>`:''}${era5MinLine?`<path class="graphic-era5-line min" d="${era5MinLine}"/>`:''}<path class="graphic-agreement-path temperature halo" d="${tempLine}" stroke="url(#graphic-temp-agreement-gradient)"/><path class="graphic-agreement-path temperature core" d="${tempLine}" stroke="url(#graphic-temp-agreement-gradient)"/><path class="graphic-temp-line" d="${tempLine}"/>${apparentTempLine?`<path class="graphic-apparent-temp-line" d="${apparentTempLine}"/>`:''}${dewPointLine?`<path class="graphic-dew-point-line" d="${dewPointLine}"/>`:''}</svg>${tempTargets}</div><div class="graphic-uv-strip" aria-label="${attr(t('uvIndex'))}">${uvTargets}</div></section><section class="graphic-plot graphic-plot-pressure"><svg class="graphic-chart-svg" width="${totalWidth}" height="${pressurePlotHeight}" viewBox="0 0 ${totalWidth} ${pressurePlotHeight}" preserveAspectRatio="none" aria-hidden="true">${pressureGrid}${dayBreaks(0,pressurePlotHeight)}${pressureBandPath?`<path class="graphic-pressure-band" d="${pressureBandPath}"/>`:''}${pressureLine?`<path class="graphic-pressure-line" d="${pressureLine}"/>`:''}</svg>${pressureTargets}</section><section class="graphic-plot graphic-plot-rain"><svg class="graphic-chart-svg" width="${totalWidth}" height="${rainPlotHeight}" viewBox="0 0 ${totalWidth} ${rainPlotHeight}" preserveAspectRatio="none" aria-hidden="true">${rainGrid}${dayBreaks(0,rainPlotHeight)}<line class="graphic-rain-baseline" x1="${leftPad}" x2="${totalWidth-rightPad}" y1="${rainBottom}" y2="${rainBottom}"/>${humidityLine?`<path class="graphic-humidity-line" d="${humidityLine}"/>`:''}</svg>${rainTargets}</section><section class="graphic-plot graphic-plot-wind"><svg class="graphic-chart-svg" width="${totalWidth}" height="${windPlotHeight}" viewBox="0 0 ${totalWidth} ${windPlotHeight}" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="graphic-wind-agreement-gradient" x1="0" x2="1" y1="0" y2="0">${windAgreementStops}</linearGradient></defs>${windGrid}${dayBreaks(0,windPlotHeight)}<line class="graphic-wind-baseline" x1="${leftPad}" x2="${totalWidth-rightPad}" y1="${windBottom}" y2="${windBottom}"/><path class="graphic-agreement-path wind halo" d="${windLine}" stroke="url(#graphic-wind-agreement-gradient)"/><path class="graphic-agreement-path wind core" d="${windLine}" stroke="url(#graphic-wind-agreement-gradient)"/><path class="graphic-gust-line" d="${gustLine}"/><path class="graphic-wind-line" d="${windLine}"/></svg><div class="graphic-wind-direction-strip" aria-hidden="true">${windDirectionTargets}</div>${windTargets}</section><div class="graphic-day-divider-layer" aria-hidden="true">${dayDividers}</div><div class="graphic-ruler" data-graphic-ruler hidden aria-hidden="true"><span class="graphic-ruler-badge"><strong data-graphic-ruler-label></strong><span class="graphic-ruler-summary"><span class="temp"><i></i><b data-graphic-ruler-temp>—</b></span><span class="apparent-temp" title="${attr(t('apparentTemperature'))}"><i></i><b data-graphic-ruler-apparent>—</b></span><span class="dew-point" title="${attr(t('dewPoint'))}"><i></i><b data-graphic-ruler-dew>—</b></span><span class="humidity" title="${attr(t('relativeHumidity'))}"><i></i><b data-graphic-ruler-humidity>—</b></span><span class="pressure"><i></i><b data-graphic-ruler-pressure>—</b></span><span class="rain"><i></i><b data-graphic-ruler-rain>—</b></span><span class="wind"><i></i><b data-graphic-ruler-wind>—</b><em data-graphic-ruler-gust>—</em></span></span></span></div></div><div class="graphic-sticky-axes" style="width:${leftPad}px"><div class="graphic-sticky-axis-slot">${tempAxisMarkup}</div><div class="graphic-sticky-axis-slot">${pressureAxisMarkup}</div><div class="graphic-sticky-axis-slot graphic-sticky-rain-axes">${rainAxisMarkup}${humidityAxisMarkup}</div><div class="graphic-sticky-axis-slot">${windAxisMarkup}</div></div><div class="graphic-legend-row">${legend}</div><div class="graphic-time-axis" style="width:${totalWidth}px"><div class="graphic-hour-row">${timeAxis}</div><div class="graphic-date-row">${dateAxis}</div></div>${vigilance}</div></div><div class="graphic-tooltip-layer" data-graphic-tooltip-layer hidden><div class="graphic-floating-tooltip"></div></div></main>`;
}

function renderTodaySummary(f,agg,now,cityId,profile=localConsensusWeights(cityId)){
  const {t}=i18n(),c=agg.confidence,modelIds=Object.keys(f.seriesByModel||{}),modelCount=modelIds.length,familyCount=new Set(modelIds.map(consensusGroupFor)).size,precipConfidence=c.precipitation,info=localizedConditionInfo(now.condition||agg.condition),localActive=Boolean(state.settings.localWeightedConsensus&&profile?.ready),engine=agg.forecastEngine||state.settings.forecastEngine||'MULTI_CONSENSUS',engineLabel=forecastEngineName(engine),method=localActive?`${engineLabel} · ${t('forecastEngineLocalWeighting')}`:engineLabel;
  const engineHintFor=key=>{const detail=agg.engineDetails?.[key];return detail?.fallback?`${engineLabel} → ${forecastEngineName(detail.effectiveEngine)}`:forecastEngineName(detail?.effectiveEngine||engine);};
  const expectedRain=Number.isFinite(agg.precipExpected)?agg.precipExpected:agg.precip,rainMiniFacts=[{label:t('insightsMetricProbability'),value:Number.isFinite(agg.precipProbability)?`${Math.round(agg.precipProbability)}%`:'—',tone:'probability'},{label:t('summaryRainExpectedLabel'),value:Number.isFinite(expectedRain)?measurement('precipitation',expectedRain):'—',title:t('rainExpectedAmountTitle')},{label:t('summaryRainIfWetLabel'),value:Number.isFinite(agg.precipConditional)?measurement('precipitation',agg.precipConditional):'—'}],windMiniFacts=Number.isFinite(agg.gust)?[{label:t('gusts'),value:measurement('wind',agg.gust,{compact:true}),wide:true}]:[];
  const cards=[
    summaryDispersionCard({agg,key:'tempMin',metricFamily:'temperature',label:t('tempMinimum'),hint:engineHintFor('tempMin'),iconKind:'temperature',iconClass:'temp-min',central:agg.tempMin,range:agg.tempMinRange,engineDetail:agg.engineDetails?.tempMin,confidence:c.tempMin,unit:` ${unitLabel('temperature')}`,unitKind:'temperature',digits:1}),
    summaryDispersionCard({agg,key:'tempMax',metricFamily:'temperature',label:t('tempMaximum'),hint:engineHintFor('tempMax'),iconKind:'temperature',iconClass:'temp-max',central:agg.tempMax,range:agg.tempMaxRange,engineDetail:agg.engineDetails?.tempMax,confidence:c.tempMax,unit:` ${unitLabel('temperature')}`,unitKind:'temperature',digits:1}),
    summaryDispersionCard({agg,key:'apparentTempMin',metricFamily:'temperature',label:t('apparentTemperatureMin'),hint:engineHintFor('apparentTempMin'),iconKind:'temperature',iconClass:'temp-min',central:agg.apparentTempMin,range:agg.apparentTempMinRange,engineDetail:agg.engineDetails?.apparentTempMin,confidence:c.tempMin,unit:` ${unitLabel('temperature')}`,unitKind:'temperature',digits:1}),
    summaryDispersionCard({agg,key:'apparentTempMax',metricFamily:'temperature',label:t('apparentTemperatureMax'),hint:engineHintFor('apparentTempMax'),iconKind:'temperature',iconClass:'temp-max',central:agg.apparentTempMax,range:agg.apparentTempMaxRange,engineDetail:agg.engineDetails?.apparentTempMax,confidence:c.tempMax,unit:` ${unitLabel('temperature')}`,unitKind:'temperature',digits:1}),
    summaryDispersionCard({agg,key:'precipExpectedSource',metricFamily:'precipitation',label:t('precipitation'),hint:engineHintFor('precipitation'),iconKind:'precipitation',iconClass:'rain',central:agg.precip,range:agg.precipRange,engineDetail:agg.engineDetails?.precipitation,confidence:precipConfidence,agreementLabel:t('rainAgreement'),unit:` ${unitLabel('precipitation')}`,unitKind:'precipitation',digits:unitPrecision('precipitation'),miniFacts:rainMiniFacts,historicalReliability:agg.precipitationDiagnostics?.historicalReliabilityPercent}),
    summaryDispersionCard({agg,key:'dewPoint',metricFamily:'temperature',label:t('dewPoint'),hint:engineHintFor('dewPoint'),iconKind:'dewPoint',iconClass:'dew-point',central:agg.dewPoint,range:agg.dewPointRange,engineDetail:agg.engineDetails?.dewPoint,unitKind:'temperature',unit:` ${unitLabel('temperature')}`,digits:1}),
    summaryDispersionCard({agg,key:'humidity',metricFamily:'condition',label:t('relativeHumidity'),hint:engineHintFor('humidity'),iconKind:'humidity',iconClass:'humidity',central:agg.humidity,range:agg.humidityRange,engineDetail:agg.engineDetails?.humidity,unit:' %',digits:0}),
    summaryDispersionCard({agg,key:'wind',metricFamily:'wind',label:t('wind'),hint:engineHintFor('wind'),iconKind:'wind',iconClass:'wind',central:agg.wind,range:agg.windRange,engineDetail:agg.engineDetails?.wind,confidence:c.windMax,unit:` ${unitLabel('wind')}`,unitKind:'wind',digits:0,miniFacts:windMiniFacts}),
    summaryDispersionCard({agg,key:'cloud',metricFamily:'condition',label:t('cloudCoverage'),hint:engineHintFor('cloud'),iconKind:'cloud',iconClass:'cloud',central:agg.cloud,range:agg.cloudRange,engineDetail:agg.engineDetails?.cloud,confidence:agg.cloudConfidence,unit:' %',digits:0}),
    renderTodaySunCard(uvMaxForDate(f,agg.date),agg,f.city?.timezone)
  ].join('');
  const railLegend=`<div class="summary-rail-legend" aria-label="${attr(t('summaryRailLegend'))}"><div class="summary-legend-item spread"><i aria-hidden="true"><b></b><b></b><b></b></i><span><strong>${esc(t('summarySpreadLegend'))}</strong><small>${esc(t('summarySpreadLegendHint'))}</small></span></div><div class="summary-legend-item interval"><i aria-hidden="true"><b></b></i><span><strong>${esc(t('summaryIntervalLegend'))}</strong><small>${esc(t('summaryIntervalLegendHint'))}</small></span></div></div>`;
  return `<section class="section today-summary" id="today-summary"><div class="summary-card"><div class="summary-accent" style="--summary-accent:${info.accent||'var(--primary)'}"></div><div class="summary-header"><div class="summary-now"><div class="summary-weather-icon">${aggregateConditionMarkup({...((now.condition?now:agg)),night:isNightAt(f,localNowTimestamp(f.city?.timezone))},'normal',true)}</div><div class="summary-now-copy"><div class="summary-kicker">${esc(dateLabel(agg.date,i18n().locale,'long'))}</div><div class="summary-now-line"><span class="summary-temperature-stack"><span class="summary-current-temp">${Number.isFinite(now.temperature)?compactTemperature(now.temperature,1):'—'}</span><small class="apparent-temperature-caption">${esc(t('apparentTemperature'))} ${apparentTemperatureText(now.apparentTemperature)}</small></span><span class="summary-condition">${esc(info.label)}</span></div><div class="summary-context-chips"><span class="summary-context-item">${esc(t('analysedModels',{models:modelCountLabel(modelCount)}))}</span><span class="summary-context-item">${esc(t('independentFamilies',{count:familyCount}))}</span><span class="summary-context-item summary-context-method">${esc(method)}</span></div></div></div></div><div class="today-grid summary-dispersion-grid">${cards}</div>${railLegend}</div></section>`;
}

function scenarioLabel(s){
  const {t}=i18n();
  if(s.kind==='SHOWERS') return t({EARLY:'home_scenario_showers_early',MIDDLE:'home_scenario_showers_middle',LATE:'home_scenario_showers_late',THROUGHOUT:'home_scenario_showers_throughout'}[s.timing]||'weather_rain_showers');
  if(s.kind==='RAIN') return t({EARLY:'home_scenario_rain_early',MIDDLE:'home_scenario_rain_middle',LATE:'home_scenario_rain_late',THROUGHOUT:'home_scenario_rain_throughout'}[s.timing]||'weather_rain');
  const key={CLEAR:'home_scenario_clear',VARIABLE_SKY:'home_scenario_variable_sky',OVERCAST:'home_scenario_overcast',DRY_UNSPECIFIED:'home_scenario_dry_unspecified',SNOW:'home_scenario_snow',FREEZING_RAIN:'home_scenario_freezing_rain',THUNDERSTORM:'home_scenario_thunderstorm',OTHER:'home_scenario_other'}[s.kind];
  return key?t(key):s.kind;
}
function scenarioIcon(kind){return weatherIcons.renderScenario(kind,{size:'small'});}
function scenarioRankTitle(s){const {t}=i18n();return t('scenarioRankMeta',{families:s.familyCount,totalFamilies:s.totalFamilyCount,share:s.voteSharePercent});}
function scenarioRangeValue(min,max,kind,{digits=null,compact=false}={}){
  if(Number.isFinite(min)&&Number.isFinite(max))return measurementRange(kind,min,max,{digits,compact});
  const value=Number.isFinite(min)?min:max;
  return Number.isFinite(value)?measurement(kind,value,{digits,compact}):'—';
}
function scenarioTimingMarkup(s,{dayMode=false}={}){
  if(!['EARLY','MIDDLE','LATE','THROUGHOUT'].includes(s.timing))return '';
  const {t}=i18n(),segments=[['EARLY','scenarioTimingEarly'],['MIDDLE','scenarioTimingMiddle'],['LATE','scenarioTimingLate']],timingKey={EARLY:'scenarioTimingEarly',MIDDLE:'scenarioTimingMiddle',LATE:'scenarioTimingLate',THROUGHOUT:'scenarioTimingThroughout'}[s.timing],ariaKey=dayMode?'scenarioTimingAriaDay':'scenarioTimingAria';
  return `<div class="scenario-timing" role="img" aria-label="${attr(t(ariaKey,{timing:t(timingKey)}))}">${segments.map(([timing,key])=>`<span class="scenario-timing-segment ${s.timing===timing||s.timing==='THROUGHOUT'?'active':''}"><i aria-hidden="true"></i><small>${esc(t(key))}</small></span>`).join('')}</div>`;
}
function scenarioFactsMarkup(s){
  const {t}=i18n(),facts=[
    ['temp',weatherIcons.renderMetric('temperature',{size:'tiny'}),t('temperature'),scenarioRangeValue(s.tempMin,s.tempMax,'temperature',{digits:0})],
    ['rain',weatherIcons.renderMetric('precipitation-amount',{size:'tiny'}),t('timelineRainAmountShort'),scenarioRangeValue(s.precipMin,s.precipMax,'precipitation')],
    ['gust',weatherIcons.renderMetric('gust',{size:'tiny'}),t('gusts'),scenarioRangeValue(s.gustMin,s.gustMax,'wind',{compact:true})],
  ];
  return `<div class="scenario-facts">${facts.map(([kind,icon,label,value])=>`<div class="scenario-fact scenario-fact-${kind}"><span>${icon}${esc(label)}</span><strong>${esc(value)}</strong></div>`).join('')}</div>`;
}
function scenarioRemainderMarkup(scenarios,limit=SCENARIO_DISPLAY_LIMIT){
  const hidden=scenarios.slice(limit);if(!hidden.length)return '';
  const {t}=i18n(),models=hidden.reduce((sum,s)=>sum+s.modelCount,0),total=scenarios[0]?.totalModelCount||models,key=hidden.length===1?'scenarioOtherVariantSummary':'scenarioOtherVariantsSummary';
  return `<div class="scenario-more">${esc(t(key,{count:hidden.length,used:models,total}))}</div>`;
}
function renderScenarioRows(scenarios,{compact=false,limit=SCENARIO_DISPLAY_LIMIT,dayMode=false}={}){
  const {t}=i18n(),visible=scenarios.slice(0,limit);
  return visible.map((s,index)=>{
    const rankTitle=attr(scenarioRankTitle(s)),share=Math.max(0,Math.min(100,Number(s.voteSharePercent)||0)),support=`${t('independentFamilies',{count:s.familyCount})} · ${modelCountLabel(s.modelCount)}`;
    if(compact)return `<div class="scenario scenario-compact"><span class="scenario-icon">${scenarioIcon(s.kind)}</span><span><span class="scenario-main">${esc(scenarioLabel(s))}</span><span class="cell-sub" title="${rankTitle}">${esc(support)}</span></span><span class="scenario-compact-weight" title="${rankTitle}"><strong>${share}%</strong><small>${esc(t('scenarioFamilyWeightCompact'))}</small></span></div>`;
    return `<article class="scenario scenario-card ${index===0?'scenario-principal':''}"><div class="scenario-card-header"><div class="scenario-icon">${scenarioIcon(s.kind)}</div><div class="scenario-card-title"><div class="scenario-heading-row"><div class="scenario-main">${esc(scenarioLabel(s))}</div>${index===0?`<span class="scenario-primary-badge">${esc(t('scenarioPrimary'))}</span>`:''}</div><div class="scenario-support">${esc(support)}</div></div></div>${scenarioTimingMarkup(s,{dayMode})}<div class="scenario-weight" title="${rankTitle}"><div class="scenario-weight-head"><span>${esc(t('scenarioFamilyWeight'))}</span><strong>${share}%</strong></div><div class="scenario-weight-track" aria-hidden="true"><i style="--scenario-share:${share}%"></i></div></div>${scenarioFactsMarkup(s)}</article>`;
  }).join('');
}
function renderDailyScenarioDay(day){
  const {t}=i18n();if(!day)return `<div class="small scenario-empty">${esc(t('noScenarioAvailable'))}</div>`;
  const variants=day.scenarios||[],visible=variants.slice(0,SCENARIO_DISPLAY_LIMIT),otherCount=Math.max(0,(day.scenarioCount||variants.length)-visible.length),date=dateLabel(day.date,i18n().locale,'long');
  return `<div class="scenario-day-selected"><div class="scenario-day-head"><strong>${esc(date)}</strong><span>${esc(t('scenarioDayModels',{models:modelCountLabel(day.modelCount||0)}))}</span></div><div class="scenario-list">${renderScenarioRows(visible,{limit:SCENARIO_DISPLAY_LIMIT,dayMode:true})}${otherCount?`<div class="scenario-more">${esc(t(otherCount===1?'scenarioDayOtherVariant':'scenarioDayOtherVariants',{count:otherCount}))}</div>`:''}</div></div>`;
}
function renderScenarios(scenarios,dailyDays=[],cityId=state.route.id,today=null){
  const {t}=i18n();if(!scenarios.length&&!dailyDays.length)return '';
  const baseDate=today||dailyDays[0]?.date||null,dayForOffset=offset=>{const date=baseDate?addDays(baseDate,offset):null;return date?dailyDays.find(day=>day.date===date)||null:null;},j1=dayForOffset(1),j2=dayForOffset(2),j3=dayForOffset(3),j4=dayForOffset(4),has12h=scenarios.length>0;
  if(!has12h&&!j1&&!j2&&!j3&&!j4)return '';
  const daysByMode={J1:j1,J2:j2,J3:j3,J4:j4},available={'12H':has12h,J1:Boolean(j1),J2:Boolean(j2),J3:Boolean(j3),J4:Boolean(j4)},modes=['12H','J1','J2','J3','J4'],requested=modes.includes(state.scenarioModeByCity?.[cityId])?state.scenarioModeByCity[cityId]:'12H',fallback=modes.find(candidate=>available[candidate])||'12H',mode=available[requested]?requested:fallback,day=daysByMode[mode]||null,offset=mode==='12H'?null:Number(mode.slice(1)),title=mode==='12H'?t('home_scenarios_title'):t('scenarioDayOffsetTitle',{offset}),subtitle=mode==='12H'?t('scenarioSectionSubtitle'):t('scenarioDaySubtitle');
  const controls=`<div class="segmented scenario-mode-selector" aria-label="${attr(t('scenarioModeAria'))}">${modes.map(candidate=>`<button class="seg-btn ${mode===candidate?'active':''}" data-scenario-mode="${candidate}" aria-pressed="${String(mode===candidate)}" ${!available[candidate]?'disabled':''}>${esc(t(candidate==='12H'?'scenarioMode12h':`scenarioMode${candidate}`))}</button>`).join('')}</div>`;
  const body=mode==='12H'?`<div class="scenario-list">${renderScenarioRows(scenarios)}${scenarioRemainderMarkup(scenarios)}</div>`:renderDailyScenarioDay(day);
  return `<section class="section scenario-section" id="scenarios"><div class="section-card"><div class="section-head scenario-section-head"><div class="scenario-section-copy"><h2>${esc(title)}</h2><p>${esc(subtitle)}</p></div>${controls}</div>${body}<p class="scenario-method-note"><span aria-hidden="true">ⓘ</span>${esc(t('scenarioFamilyWeightNote'))}</p></div></section>`;
}

function detailChronoPointLabel(point,mode,index){
  const {t}=i18n();
  if(mode==='HOURLY')return index===0?t('now'):timeLabel(point.timestamp);
  return dateLabel(point.date,i18n().locale);
}
function detailChronoTemperature(point,mode){
  if(mode==='HOURLY')return point.temperatureC;
  if(Number.isFinite(point.tempMinC)&&Number.isFinite(point.tempMaxC))return (point.tempMinC+point.tempMaxC)/2;
  return Number.isFinite(point.tempMaxC)?point.tempMaxC:point.tempMinC;
}
function renderDetailChronoTimeline(points,mode,cityId=null){
  const {t}=i18n();if(!points.length)return '';
  const step=mode==='HOURLY'?96:132,width=points.length*step,height=118,plotTop=25,plotBottom=94,temps=points.flatMap(point=>[detailChronoTemperature(point,mode),mode==='HOURLY'?point.apparentTemperatureC:point.apparentTempMaxC,mode==='DAILY'?point.apparentTempMinC:null]).filter(Number.isFinite),rawMin=temps.length?Math.min(...temps):0,rawMax=temps.length?Math.max(...temps):1,center=(rawMin+rawMax)/2,span=Math.max(5,rawMax-rawMin+3),min=center-span/2,max=center+span/2,y=value=>plotTop+(max-value)*(plotBottom-plotTop)/(max-min),x=index=>index*step+step/2,gradientId=`detail-chrono-temp-${mode.toLowerCase()}-${points.length}`;
  const coords=points.map((point,index)=>{const value=detailChronoTemperature(point,mode);return Number.isFinite(value)?{x:x(index),y:y(value),value}:null;}),path=svgPathFromPoints(coords),apparentPath=svgPathFromPoints(points.map((point,index)=>{const value=mode==='HOURLY'?point.apparentTemperatureC:point.apparentTempMaxC;return Number.isFinite(value)?{x:x(index),y:y(value)}:null;})),allFinite=coords.every(Boolean),area=allFinite&&path?`${path} L ${coords.at(-1).x.toFixed(2)} ${plotBottom} L ${coords[0].x.toFixed(2)} ${plotBottom} Z`:'';
  const stops=points.map((point,index)=>`<stop offset="${points.length===1?0:(index/(points.length-1))*100}%" stop-color="${attr(temperatureHeatColor(detailChronoTemperature(point,mode)))}"/>`).join('');
  const heat=points.map((point,index)=>`<rect class="detail-chrono-heat-column" x="${index*step}" y="0" width="${step}" height="${height}" fill="${attr(temperatureHeatColor(detailChronoTemperature(point,mode)))}"/>`).join('');
  const tempMarks=points.map((point,index)=>{const value=detailChronoTemperature(point,mode);if(!Number.isFinite(value))return '';const low=mode==='DAILY'&&Number.isFinite(point.tempMinC)?point.tempMinC:null,high=mode==='DAILY'&&Number.isFinite(point.tempMaxC)?point.tempMaxC:null,label=mode==='DAILY'&&Number.isFinite(low)&&Number.isFinite(high)?`${fmt(unitValue('temperature',high))}° / ${fmt(unitValue('temperature',low))}°`:`${fmt(unitValue('temperature',value))}°`;return `<g class="detail-chrono-temp-point"><circle cx="${x(index)}" cy="${y(value).toFixed(2)}" r="4" fill="${attr(temperatureHeatColor(value))}"/><text x="${x(index)}" y="${Math.max(14,y(value)-9).toFixed(2)}" text-anchor="middle">${esc(label)}</text><title>${esc(t('apparentTemperature'))} ${esc(apparentPointText(point,mode))}</title></g>`;}).join('');
  const dateGroups=[];for(const point of points){const key=point.date||String(point.timestamp||'').slice(0,10),last=dateGroups.at(-1);if(last?.date===key)last.span++;else dateGroups.push({date:key,span:1});}
  const dates=dateGroups.map(group=>{const label=dateLabel(group.date,i18n().locale,mode==='HOURLY'?'long':'short');return `<div class="detail-chrono-date-cell" style="grid-column:span ${group.span}" title="${attr(label)}"><strong>${esc(label)}</strong></div>`;}).join('');
  const axis=points.map((point,index)=>{const ci=localizedConditionInfo(point.condition),pointLabel=detailChronoPointLabel(point,mode,index),conditionLabel=point.condition?ci.label:'',visibleLabel=mode==='HOURLY'?pointLabel:conditionLabel,tooltip=[dateLabel(point.date,i18n().locale,'long'),mode==='HOURLY'?pointLabel:'',conditionLabel,`${t('apparentTemperature')} ${apparentPointText(point,mode)}`].filter(Boolean).join(' · ');return `<div class="detail-chrono-axis-hour" title="${attr(tooltip)}"><span class="detail-chrono-condition-icon">${point.condition?aggregateConditionMarkup(point,'small'):'—'}</span>${visibleLabel?`<strong>${esc(visibleLabel)}</strong>`:''}${renderUvInline(point.uvIndex)}</div>`;}).join('');
  const rainEvents=groupRainTimelineEvents(points),starts=new Set(rainEvents.map(event=>event.start)),ends=new Set(rainEvents.map(event=>event.end));
  const rain=points.map((point,index)=>{const probability=Number.isFinite(point.precipitationPercent)?Math.max(0,Math.min(100,point.precipitationPercent)):null,amount=point.precipitationConditionalMm,expected=point.precipitationExpectedMm,wet=starts.has(index)||ends.has(index)||rainEvents.some(event=>index>event.start&&index<event.end),classes=['detail-chrono-rain-cell',wet?'is-wet':'',starts.has(index)?'is-start':'',ends.has(index)?'is-end':''].filter(Boolean).join(' '),tooltip=[detailChronoPointLabel(point,mode,index),t('timelineRain'),Number.isFinite(probability)?`${Math.round(probability)}%`:'—',isWetPrecipitation(amount)?`${measurement('precipitation',amount)} ${t('timelineRainIfWetShort').toLowerCase()}`:'',Number.isFinite(expected)?`${t('summaryRainExpectedLabel')} ${measurement('precipitation',expected)}`:''].filter(Boolean).join(' · ');return `<div class="${classes}" style="--rain-strength:${Number.isFinite(probability)?Math.round(probability*.34):0}%" title="${attr(tooltip)}"><strong>${weatherIcons.renderMetric('precipitation',{size:'micro'})}${Number.isFinite(probability)?`${Math.round(probability)}%`:'—'}</strong>${isWetPrecipitation(amount)?`<small>${measurement('precipitation',amount)}</small>`:'<small>—</small>'}</div>`;}).join('');
  const pressure=points.map(point=>{const value=point.pressureMslHpa,minValue=point.pressureMslMinHpa,maxValue=point.pressureMslMaxHpa,range=mode==='DAILY'&&Number.isFinite(minValue)&&Number.isFinite(maxValue)?measurementRange('pressure',minValue,maxValue):Number.isFinite(point.pressureMslMinAcrossModels)&&Number.isFinite(point.pressureMslMaxAcrossModels)?measurementRange('pressure',point.pressureMslMinAcrossModels,point.pressureMslMaxAcrossModels):'';return `<div class="detail-chrono-pressure-cell" title="${attr(t('pressureMslDescription'))}"><strong>${Number.isFinite(value)?measurement('pressure',value):'—'}</strong><small>${esc(range||'—')}</small></div>`;}).join('');
  const dewPoint=points.map(point=>`<div class="detail-chrono-atmosphere-cell"><strong>${Number.isFinite(point.dewPointC)?measurement('temperature',point.dewPointC,{digits:1}):'—'}</strong></div>`).join('');
  const humidity=points.map(point=>`<div class="detail-chrono-atmosphere-cell"><strong>${Number.isFinite(point.relativeHumidityPercent)?`${Math.round(point.relativeHumidityPercent)} %`:'—'}</strong></div>`).join('');
  const sunshine=points.map(point=>`<div class="detail-chrono-atmosphere-cell" title="${attr(sunshineDurationHint(point.sunshineEstimated))}"><strong>${esc(sunshineDurationText(point.sunshineHours,{estimated:point.sunshineEstimated,short:true}))}</strong></div>`).join('');
  const cloud=points.map(point=>{const value=Number.isFinite(point.cloudCoverPercent)?Math.max(0,Math.min(100,point.cloudCoverPercent)):null;return `<div class="detail-chrono-cloud-cell" style="--cloud:${value??0}%"><i aria-hidden="true"></i><strong>${value==null?'—':`${Math.round(value)}%`}</strong></div>`;}).join('');
  const wind=points.map(point=>{const speed=point.windKmh,gust=point.windGustKmh,maxValue=Math.max(Number(speed)||0,Number(gust)||0),strength=Math.max(0,Math.min(100,maxValue/90*100));return `<div class="detail-chrono-wind-cell" style="--wind-strength:${strength}%"><span>${weatherIcons.renderMetric('wind',{size:'micro'})}</span><strong>${Number.isFinite(speed)?measurement('wind',speed,{compact:true}):'—'}</strong><small>${Number.isFinite(gust)?`${esc(t('gustAbbr'))} ${measurement('wind',gust,{compact:true})}`:'—'}</small></div>`;}).join('');
  const agreement=points.map(point=>{const value=Number.isFinite(point.consensusPercent)?Math.max(0,Math.min(100,Math.round(point.consensusPercent))):null,tone=value==null?'muted':confidenceClass(value),reasons=[...new Set(point.divergenceReasons||[])],reasonLabels=reasons.map(divergenceShort),reasonTitle=reasons.map(divergenceLabel).join(' · '),warning=reasons.length?`<div class="detail-chrono-disagreement" title="${attr(reasonTitle)}" aria-label="${attr(`${t('disagreementVariableLegend')} : ${reasonLabels.join(', ')}`)}"><span class="detail-chrono-disagreement-icons">${reasons.map(reason=>`<span class="detail-chrono-disagreement-icon" title="${attr(divergenceLabel(reason))}" aria-label="${attr(divergenceLabel(reason))}">${divergenceIcon(reason)}</span>`).join('')}</span></div>`:`<span class="detail-chrono-agreement-ok" aria-label="${attr(t('coherent'))}">✓</span>`;return `<div class="detail-chrono-agreement-cell ${tone}" style="--agreement:${value??0}%"><div class="detail-chrono-agreement-status">${warning}</div><div class="detail-chrono-agreement-bar" aria-hidden="true"><span></span></div><strong class="detail-chrono-agreement-percent">${value==null?'—':`${value}%`}</strong></div>`;}).join('');
  const labels=`<div class="detail-chrono-labels" aria-hidden="true"><div class="detail-chrono-row-label date">${uiIcon('calendar',17)}<span><strong>${esc(t('dateColumn'))}</strong></span></div><div class="detail-chrono-row-label temp">${weatherIcons.renderMetric('temperature',{size:'small'})}<span><strong>${esc(t('temperature'))}</strong><small title="${attr(t('apparentTemperature'))}">${esc(t('apparentTemperatureShort'))} · ${esc(unitLabel('temperature'))}</small></span></div><div class="detail-chrono-row-label dew-point">${weatherIcons.renderMetric('dewPoint',{size:'small'})}<span><strong>${esc(t('dewPoint'))}</strong><small>${esc(unitLabel('temperature'))}</small></span></div><div class="detail-chrono-row-label humidity">${weatherIcons.renderMetric('humidity',{size:'small'})}<span><strong>${esc(t('relativeHumidity'))}</strong></span></div><div class="detail-chrono-row-label sunshine">${weatherIcons.renderMetric('sunshine',{size:'small'})}<span><strong>${esc(t('sunshineDuration'))}</strong><small>${esc(t('sunshineShort'))}</small></span></div><div class="detail-chrono-row-label pressure">${weatherIcons.renderMetric('pressure',{size:'small'})}<span><strong>${esc(t('pressureMsl'))}</strong><small>${esc(unitLabel('pressure'))}</small></span></div><div class="detail-chrono-row-label conditions"><span class="detail-chrono-label-dot">●</span><span><strong>${esc(t('conditions'))}</strong><small>${esc(mode==='HOURLY'?'24 h':t('dayMode7'))}</small></span></div><div class="detail-chrono-row-label rain">${weatherIcons.renderMetric('precipitation',{size:'small'})}<span><strong>${esc(t('timelineRain'))}</strong><small>% · ${esc(unitLabel('precipitation'))}</small></span></div><div class="detail-chrono-row-label cloud">${weatherIcons.renderMetric('cloud',{size:'small'})}<span><strong>${esc(t('cloudCoverage'))}</strong><small>%</small></span></div><div class="detail-chrono-row-label wind">${weatherIcons.renderMetric('wind',{size:'small'})}<span><strong>${esc(t('wind'))}</strong><small>${esc(unitLabel('wind'))}</small></span></div><div class="detail-chrono-row-label agreement"><span class="detail-chrono-label-dot">◎</span><span><strong>${esc(t('modelConvergence'))}</strong><small>%</small></span></div></div>`;
  return `<div class="detail-chrono-view" data-chrono-mode="${attr(mode)}" style="--detail-chrono-cols:${points.length};--detail-chrono-step:${step}px">${labels}<div class="detail-chrono-scroll" role="region" tabindex="0" aria-label="${attr(t('timelineChronoView'))}"><div class="detail-chrono-canvas"><div class="detail-chrono-date">${dates}</div><svg class="detail-chrono-temp-plot" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="button" tabindex="0" data-action="open-graphic-view"${cityId?` data-graphic-city-id="${attr(cityId)}"`:''} aria-label="${attr(`${t('temperature')} · ${t('graphicView')}`)}"><defs><linearGradient id="${attr(gradientId)}" x1="0" x2="1" y1="0" y2="0">${stops}</linearGradient></defs>${heat}<line class="detail-chrono-temp-baseline" x1="0" y1="${plotBottom}" x2="${width}" y2="${plotBottom}"/>${area?`<path class="detail-chrono-temp-area" d="${area}" fill="url(#${attr(gradientId)})"/>`:''}${apparentPath?`<path class="detail-chrono-apparent-line" d="${apparentPath}"/>`:''}${path?`<path class="detail-chrono-temp-line" d="${path}" stroke="url(#${attr(gradientId)})"/>`:''}${tempMarks}</svg><div class="detail-chrono-lane detail-chrono-dew-point">${dewPoint}</div><div class="detail-chrono-lane detail-chrono-humidity">${humidity}</div><div class="detail-chrono-lane detail-chrono-sunshine">${sunshine}</div><div class="detail-chrono-lane detail-chrono-pressure">${pressure}</div><div class="detail-chrono-axis">${axis}</div><div class="detail-chrono-lane detail-chrono-rain">${rain}</div><div class="detail-chrono-lane detail-chrono-cloud">${cloud}</div><div class="detail-chrono-lane detail-chrono-wind">${wind}</div><div class="detail-chrono-lane detail-chrono-agreement">${agreement}</div></div></div></div>`;
}

function renderTimeline(f,engineContext=null){
  const opts=normalizeForecastOptions(engineContext),{t}=i18n(),hourlyAll=cachedTimelinePoints(f,'HOURLY',new Date(),opts),dailyAll=cachedTimelinePoints(f,'DAILY',new Date(),opts);let mode=state.settings.timelineMode||'HOURLY';if(mode==='HOURLY'&&hourlyAll.length<2)mode='DAILY';if(mode==='DAILY'&&!dailyAll.length&&hourlyAll.length)mode='HOURLY';const analysis=mode==='HOURLY'?hourlyAll:dailyAll,points=selectRegularTimelinePoints(analysis,mode==='HOURLY'?24:7,1).map(point=>({...point,night:mode==='HOURLY'&&isNightAt(f,point.timestamp)}));if(!points.length)return '';
  const layout=['COLUMNS','CHRONO'].includes(state.settings.timelineLayout)?state.settings.timelineLayout:'COLUMNS',columns=`<div class="timeline-scroll" style="--timeline-cols:${points.length}"><div class="timeline-ruler" aria-hidden="true">${points.map((p,i)=>timelineEventMarker(p,points[i-1])).join('')}</div><div class="timeline-full" role="list" aria-label="${esc(t('forecastTimeline'))}">${points.map((p,i)=>renderTimelinePoint(p,mode,i===0,i===points.length-1)).join('')}</div></div><div class="timeline-legend"><span><i class="legend-swatch temp-gradient"></i> ${esc(t('thermalBand'))}</span><span>${weatherIcons.renderMetric('pressure',{size:'tiny'})} ${esc(t('pressureMsl'))}</span><span>${weatherIcons.renderMetric('precipitation-probability',{size:'tiny'})} ${esc(t('precipSignalLegend'))}</span><span>${weatherIcons.renderMetric('precipitation-amount',{size:'tiny'})} ${esc(t('summaryRainExpectedLabel'))}</span><span>${weatherIcons.renderMetric('cloud',{size:'tiny'})} ${esc(t('cloudMedianLegend'))}</span><span>${weatherIcons.renderMetric('wind',{size:'tiny'})} ${esc(t('windMedianLegend'))}</span><span>${weatherIcons.renderMetric('gust',{size:'tiny'})} ${esc(t('gusts'))}</span><span class="timeline-rail-legend" aria-label="${attr(t('summaryRailLegend'))}" title="${attr(`${t('summarySpreadLegendHint')} · ${t('summaryIntervalLegendHint')}`)}"><i aria-hidden="true"><b class="raw"></b><b class="probable"></b><b class="retained"></b><b class="center"></b></i>${esc(t('summarySpreadLegend'))} · ${esc(t('summaryIntervalLegend'))}</span><span>⚠ ${esc(t('disagreementVariableLegend'))}</span></div>`;
  const controls=`<div class="timeline-controls"><div class="segmented timeline-mode" aria-label="${esc(t('timelineModeAria'))}"><button class="seg-btn ${mode==='HOURLY'?'active':''}" data-timeline-mode="HOURLY" ${hourlyAll.length<2?'disabled':''}>24 h</button><button class="seg-btn ${mode==='DAILY'?'active':''}" data-timeline-mode="DAILY" ${!dailyAll.length?'disabled':''}>${esc(t('dayMode7'))}</button></div><div class="segmented timeline-layout" aria-label="${attr(t('timelineLayoutAria'))}"><button class="seg-btn ${layout==='COLUMNS'?'active':''}" data-timeline-layout="COLUMNS">${esc(t('timelineColumnsView'))}</button><button class="seg-btn ${layout==='CHRONO'?'active':''}" data-timeline-layout="CHRONO">${esc(t('timelineChronoView'))}</button></div></div>`;
  return `<section class="section timeline-section" id="timeline"><div class="section-card timeline-card timeline-layout-${layout.toLowerCase()}"><div class="section-head"><div><h2>${esc(t('forecastTimeline'))}</h2><p>${esc(t(mode==='HOURLY'?'next24Regular':'nextDaysConsensus'))}</p></div>${controls}</div>${layout==='CHRONO'?renderDetailChronoTimeline(points,mode,f.city.id):columns}</div></section>`;
}

function renderConfidenceSection(f,cityId,engineContext=null){
  const {t}=i18n(),allowed=['TEMPERATURE','PRECIPITATION_PROBABILITY','PRECIPITATION','CLOUD','WIND','GUST'],metric=allowed.includes(state.settings.confidenceMetric)?state.settings.confidenceMetric:'TEMPERATURE',horizon=[24,72,168].includes(Number(state.settings.chartHorizon))?Number(state.settings.chartHorizon):168,bands=cachedBand(f,metric,horizon,engineContext),normals=state.normals[cityId]?.normals||null;
  const metrics=[['TEMPERATURE',t('temperature'),'temperature'],['PRECIPITATION_PROBABILITY',t('timelineRainProbabilityShort'),'precipitation-probability'],['PRECIPITATION',t('timelineRainAmountShort'),'precipitation-amount'],['CLOUD',t('cloudCoverage'),'cloud'],['WIND',t('wind'),'wind'],['GUST',t('gusts'),'gust']],metricHint=metric==='PRECIPITATION_PROBABILITY'?t('hourlyBandProbabilityHint'):metric==='PRECIPITATION'?t('hourlyBandAmountHint'):'';
  return `<section class="section agreement-section agreement-metric-${metric.toLowerCase().replaceAll('_','-')}" id="agreement"><div class="section-card"><div class="section-head"><div><h2>${esc(t('confidenceBand'))}</h2><p>${esc(t('chart_confidence_band_desc'))}</p></div></div><div class="chart-controls"><div class="segmented agreement-metric-tabs" data-control="confidence-metric">${metrics.map(([id,label,icon])=>`<button class="seg-btn ${metric===id?'active':''}" data-confidence-metric="${id}">${weatherIcons.renderMetric(icon,{size:'micro'})}<span>${esc(label)}</span></button>`).join('')}</div><div class="segmented" aria-label="${esc(t('chartHorizonAria'))}">${[[24,'24 h'],[72,'72 h'],[168,t('dayMode7')]].map(([hours,label])=>`<button class="seg-btn ${horizon===hours?'active':''}" data-chart-horizon="${hours}">${esc(label)}</button>`).join('')}</div></div>${metricHint?`<p class="agreement-metric-context">${esc(metricHint)}</p>`:''}${renderBandLegend(metric,Boolean(normals),bands)}<div class="chart-wrap agreement-chart-wrap" title="${esc(t('chartScrollTitle'))}">${renderBandChart(bands,metric,normals)}</div>${renderConfidenceTimeline(bands,metric)}${metric==='TEMPERATURE'&&!normals?`<div class="small">${esc(t('webNormals'))} : ${state.online?esc(t('webLoading')):esc(t('webUnavailableOffline'))}</div>`:''}</div></section>`;
}

function timelineMetricRail({label,central,rawMin,rawMax,engineDetail,unit,digits=0,tone='',unitKind=null}){
  const {t}=i18n(),normalizedInterval=interval=>Number.isFinite(interval?.low)&&Number.isFinite(interval?.high)?{low:Math.min(interval.low,interval.high),high:Math.max(interval.low,interval.high)}:null;
  const rawInterval=Number.isFinite(rawMin)&&Number.isFinite(rawMax)?{low:Math.min(rawMin,rawMax),high:Math.max(rawMin,rawMax)}:null,probableInterval=normalizedInterval(engineDetail?.allSourceInterval||engineDetail?.interval),retainedInterval=normalizedInterval(engineDetail?.interval);
  if(!rawInterval&&!probableInterval&&!retainedInterval)return '';
  const axisValues=[central,rawInterval?.low,rawInterval?.high,probableInterval?.low,probableInterval?.high,retainedInterval?.low,retainedInterval?.high].filter(Number.isFinite),min=axisValues.length?Math.min(...axisValues):null,max=axisValues.length?Math.max(...axisValues):null,span=Number.isFinite(min)&&Number.isFinite(max)?Math.max(.0001,max-min):null,pos=value=>Number.isFinite(value)&&Number.isFinite(span)?(span<=.0001?50:Math.max(0,Math.min(1,(value-min)/span))*100):50;
  const intervalStyle=interval=>interval?`--range-start:${pos(interval.low)}%;--range-end:${pos(interval.high)}%`:'',formatted=value=>{if(!Number.isFinite(value))return '—';if(unitKind)return measurement(unitKind,value,{digits});return `${fmt(value,digits)}${unit}`;},formattedInterval=interval=>interval?`${formatted(interval.low)} – ${formatted(interval.high)}`:'—';
  const railLabel=[label,rawInterval?`${t('modelRange')} ${formattedInterval(rawInterval)}`:'',probableInterval?`${t('summaryProbableRange')} ${formattedInterval(probableInterval)}`:'',retainedInterval?`${t('summaryEngineRange')} ${formattedInterval(retainedInterval)}`:''].filter(Boolean).join(' · ');
  return `<div class="timeline-dispersion-rail metric-${tone}" style="--center:${pos(central)}%" role="img" aria-label="${attr(railLabel)}" title="${attr(railLabel)}">${rawInterval?`<span class="timeline-dispersion-envelope" style="${intervalStyle(rawInterval)}" aria-hidden="true"></span>`:''}${probableInterval?`<span class="timeline-dispersion-probable" style="${intervalStyle(probableInterval)}" aria-hidden="true"></span>`:''}${retainedInterval?`<span class="timeline-dispersion-retained" style="${intervalStyle(retainedInterval)}" aria-hidden="true"></span>`:''}${Number.isFinite(central)?'<i class="timeline-dispersion-center" aria-hidden="true"></i>':''}</div>`;
}

function renderTimelinePoint(p,mode,isFirst,isLast){
  const {t}=i18n(),empty=!p.modelCount,ci=localizedConditionInfo(p.condition),divergence=p.divergenceReasons||[],dateText=mode==='HOURLY'?(isFirst?t('now'):timeLabel(p.timestamp)):dateLabel(p.date,i18n().locale),context=mode==='HOURLY'?dateLabel(p.date,i18n().locale):'',tempMain=mode==='HOURLY'?p.temperatureC:p.tempMaxC,tempLow=mode==='DAILY'?p.tempMinC:p.temperatureMinAcrossModels,tempHigh=mode==='DAILY'?p.tempMaxC:p.temperatureMaxAcrossModels,topHeat=Number.isFinite(tempHigh)?heatColor('TEMPERATURE',tempHigh):Number.isFinite(tempMain)?heatColor('TEMPERATURE',tempMain):null,bottomHeat=Number.isFinite(tempLow)?heatColor('TEMPERATURE',tempLow):Number.isFinite(tempMain)?heatColor('TEMPERATURE',tempMain):null,tempSpan=Number.isFinite(tempLow)&&Number.isFinite(tempHigh)?Math.max(.01,tempHigh-tempLow):null,tempCenter=Number.isFinite(tempMain)&&Number.isFinite(tempSpan)&&tempSpan>.01?Math.max(8,Math.min(92,8+((tempMain-tempLow)/tempSpan)*84)):50,tempStyle=(topHeat||bottomHeat)?`style="--heat:${topHeat||bottomHeat};--heat-top:${topHeat||bottomHeat};--heat-bottom:${bottomHeat||topHeat};--temp-center:${tempCenter}%"`:`style="--temp-center:${tempCenter}%"`,source=p.precipitationSource==='PROBABILITY'?t('modelProbability'):p.precipitationSource==='MIXED'?t('mixedRainProbability'):p.precipitationSource==='MODEL_AGREEMENT'&&p.precipitationModelCount>=2?t('modelsProbability',{wet:p.wetModelCount,total:p.precipitationModelCount}):'',rainProb=Number.isFinite(p.precipitationPercent)?p.precipitationPercent:null,rainStrength=rainProb==null?0:Math.max(0,Math.min(100,rainProb)),rainHeat=rainProb!=null?`<span class="timeline-precip-heat" title="${esc(source||t('limitedSignal'))}" aria-hidden="true"><i style="--rain-size:${Math.round(5+rainStrength*.1)}px;--rain:var(--primary);--rain-opacity:${(0.28+rainStrength*.0065).toFixed(2)}"></i></span>`:'<span class="timeline-precip-heat empty" aria-hidden="true"></span>',consensus=Number.isFinite(p.consensusPercent)?Math.max(0,Math.min(100,Math.round(p.consensusPercent))):null,consensusClass=consensus!=null?confidenceClass(consensus):'muted';
  const dewPointRail=timelineMetricRail({label:t('dewPoint'),central:p.dewPointC,rawMin:p.dewPointMinAcrossModels,rawMax:p.dewPointMaxAcrossModels,engineDetail:p.engineDetails?.dewPoint,unit:'',digits:1,tone:'dew-point',unitKind:'temperature'}),humidityRail=timelineMetricRail({label:t('relativeHumidity'),central:p.relativeHumidityPercent,rawMin:p.humidityMinAcrossModels,rawMax:p.humidityMaxAcrossModels,engineDetail:p.engineDetails?.humidity,unit:' %',digits:0,tone:'humidity'});
  const dewPointRange=Number.isFinite(p.dewPointMinAcrossModels)&&Number.isFinite(p.dewPointMaxAcrossModels)?measurementRange('temperature',p.dewPointMinAcrossModels,p.dewPointMaxAcrossModels,{digits:1}):'—',humidityRange=Number.isFinite(p.humidityMinAcrossModels)&&Number.isFinite(p.humidityMaxAcrossModels)?`${Math.round(p.humidityMinAcrossModels)}–${Math.round(p.humidityMaxAcrossModels)} %`:'—';
  const rainProbabilityRail=timelineMetricRail({label:t('insightsMetricProbability'),central:rainProb,rawMin:p.precipitationProbabilityMin,rawMax:p.precipitationProbabilityMax,engineDetail:null,unit:' %',digits:0,tone:'rain'}),rainAmountRail=timelineMetricRail({label:t('summaryRainExpectedLabel'),central:p.precipitationExpectedMm,rawMin:p.precipitationExpectedMinAcrossModelsMm,rawMax:p.precipitationExpectedMaxAcrossModelsMm,engineDetail:p.engineDetails?.precipitation,unit:'',digits:unitPrecision('precipitation'),tone:'rain',unitKind:'precipitation'}),pressureRail=timelineMetricRail({label:t('pressureMsl'),central:p.pressureMslHpa,rawMin:p.pressureMslMinAcrossModels,rawMax:p.pressureMslMaxAcrossModels,engineDetail:p.engineDetails?.pressure,unit:'',digits:unitPrecision('pressure'),tone:'pressure',unitKind:'pressure'}),cloudRail=timelineMetricRail({label:t('cloudCoverage'),central:p.cloudCoverPercent,rawMin:p.cloudCoverMinAcrossModels,rawMax:p.cloudCoverMaxAcrossModels,engineDetail:p.engineDetails?.cloud,unit:' %',digits:0,tone:'cloud'}),windRail=timelineMetricRail({label:t('wind'),central:p.windKmh,rawMin:p.windMinAcrossModels,rawMax:p.windMaxAcrossModels,engineDetail:p.engineDetails?.wind,unit:'',digits:0,tone:'wind',unitKind:'wind'}),gustRail=timelineMetricRail({label:t('gusts'),central:p.windGustKmh,rawMin:p.windGustMinAcrossModels,rawMax:p.windGustMaxAcrossModels,engineDetail:p.engineDetails?.gust,unit:'',digits:0,tone:'wind',unitKind:'wind'});
  const rainAgreement=Number.isFinite(p.precipitationOccurrenceAgreementPercent)?`${Math.round(p.precipitationOccurrenceAgreementPercent)}%`:'—',rainProbabilityMeta=`${t('insightsMetricProbability')} · ${t('rainAgreement')} ${rainAgreement}`,rainProbabilityCompact=`${t('timelineRainAgreementShort')} ${rainAgreement}`,rainConditionalValue=Number.isFinite(p.precipitationConditionalMm)?measurement('precipitation',p.precipitationConditionalMm):'—',rainConditionalMeta=Number.isFinite(p.precipitationConditionalMm)?`${t('summaryRainIfWetLabel')} ${rainConditionalValue}`:t('rainAmountUnavailable'),rainAmountMeta=`${t('summaryRainExpectedLabel')} · ${rainConditionalMeta}`,rainAmountCompact=`${t('timelineRainIfWetShort')} ${rainConditionalValue}`,pressureRange=mode==='DAILY'&&Number.isFinite(p.pressureMslMinHpa)&&Number.isFinite(p.pressureMslMaxHpa)?measurementRange('pressure',p.pressureMslMinHpa,p.pressureMslMaxHpa):Number.isFinite(p.pressureMslMinAcrossModels)&&Number.isFinite(p.pressureMslMaxAcrossModels)?measurementRange('pressure',p.pressureMslMinAcrossModels,p.pressureMslMaxAcrossModels):'—',cloudRange=Number.isFinite(p.cloudCoverMinAcrossModels)&&Number.isFinite(p.cloudCoverMaxAcrossModels)?`${p.cloudCoverMinAcrossModels}–${p.cloudCoverMaxAcrossModels}%`:'—',windRange=Number.isFinite(p.windMinAcrossModels)&&Number.isFinite(p.windMaxAcrossModels)?measurementRange('wind',p.windMinAcrossModels,p.windMaxAcrossModels,{compact:true}):'—',gustRange=Number.isFinite(p.windGustMinAcrossModels)&&Number.isFinite(p.windGustMaxAcrossModels)?measurementRange('wind',p.windGustMinAcrossModels,p.windGustMaxAcrossModels,{compact:true}):'—';
  return `<article class="timeline-point ${empty?'empty':''} ${consensusClass}" role="listitem"><div class="timeline-point-head"><strong>${esc(dateText)}</strong><span${context?` title="${attr(context)}"`:''}>${esc(context)}</span></div><div class="timeline-condition">${p.condition?aggregateConditionMarkup(p,'small'):'<span class="muted">—</span>'}<span${p.condition?` title="${attr(ci.label)}"`:''}>${p.condition?esc(ci.label):esc(t('dataUnavailable'))}</span><div class="timeline-uv">${renderUvInline(p.uvIndex)}</div></div><div class="timeline-temp-band" ${tempStyle}><div class="timeline-temp-value"><strong>${Number.isFinite(tempMain)?`${fmt(unitValue('temperature',tempMain))}°`:'—'}</strong>${Number.isFinite(tempLow)&&Number.isFinite(tempHigh)&&Math.abs(tempHigh-tempLow)>=1?`<small>${fmt(unitValue('temperature',tempLow))}–${fmt(unitValue('temperature',tempHigh))}°</small>`:''}</div><small class="timeline-apparent-value" title="${attr(t('apparentTemperature'))}"><span class="timeline-apparent-label">${esc(t('apparentTemperatureShort'))}</span><span class="timeline-apparent-measure">${esc(apparentPointText(p,mode))}</span></small><div class="timeline-temp-track" aria-hidden="true"><i></i><b></b></div>${rainHeat}</div><div class="timeline-metric timeline-dew-point-metric" title="${attr(`${t('dewPoint')} · ${dewPointRange}`)}"><span class="timeline-metric-icon">${weatherIcons.renderMetric('dewPoint',{size:'tiny'})}</span><span class="timeline-metric-label" title="${attr(t('dewPoint'))}">${esc(t('dewPointShort'))}</span><strong>${Number.isFinite(p.dewPointC)?measurement('temperature',p.dewPointC,{digits:1}):'—'}</strong>${dewPointRail}<small title="${attr(dewPointRange)}">${esc(dewPointRange)}</small></div><div class="timeline-metric timeline-humidity-metric" title="${attr(`${t('relativeHumidity')} · ${humidityRange}`)}"><span class="timeline-metric-icon">${weatherIcons.renderMetric('humidity',{size:'tiny'})}</span><span class="timeline-metric-label" title="${attr(t('relativeHumidity'))}">${esc(t('relativeHumidityShort'))}</span><strong>${Number.isFinite(p.relativeHumidityPercent)?`${Math.round(p.relativeHumidityPercent)} %`:'—'}</strong>${humidityRail}<small title="${attr(humidityRange)}">${esc(humidityRange)}</small></div><div class="timeline-metric timeline-sunshine-metric" title="${attr(`${t('sunshineDuration')} · ${sunshineDurationHint(p.sunshineEstimated)}`)}"><span class="timeline-metric-icon">${weatherIcons.renderMetric('sunshine',{size:'tiny'})}</span><span class="timeline-metric-label" title="${attr(t('sunshineDuration'))}">${esc(t('sunshineShort'))}</span><strong>${esc(sunshineDurationText(p.sunshineHours,{estimated:p.sunshineEstimated,short:true}))}</strong><small aria-hidden="true"></small></div><div class="timeline-metric timeline-pressure-metric" title="${attr(`${t('pressureMslDescription')} · ${pressureRange}`)}"><span class="timeline-metric-icon">${weatherIcons.renderMetric('pressure',{size:'tiny'})}</span><span class="timeline-metric-label">${esc(t('pressureShort'))}</span><strong>${Number.isFinite(p.pressureMslHpa)?measurement('pressure',p.pressureMslHpa):'—'}</strong>${pressureRail}<small>${esc(pressureRange)}</small></div><div class="timeline-metric timeline-rain-metric timeline-rain-probability-metric" title="${attr(`${rainProbabilityMeta} · ${source||t('limitedSignal')}`)}"><span class="timeline-metric-icon">${weatherIcons.renderMetric('precipitation-probability',{size:'tiny'})}</span><span class="timeline-metric-label">${esc(t('timelineRainProbabilityShort'))}</span><strong>${rainProb!=null?`${Math.round(rainProb)}%`:'—'}</strong>${rainProbabilityRail}<small>${esc(rainProbabilityCompact)}</small></div><div class="timeline-metric timeline-rain-metric timeline-rain-amount-metric" title="${attr(rainAmountMeta)}"><span class="timeline-metric-icon">${weatherIcons.renderMetric('precipitation-amount',{size:'tiny'})}</span><span class="timeline-metric-label">${esc(t('timelineRainAmountShort'))}</span><strong>${Number.isFinite(p.precipitationExpectedMm)?measurement('precipitation',p.precipitationExpectedMm):'—'}</strong>${rainAmountRail}<small>${esc(rainAmountCompact)}</small></div><div class="timeline-metric timeline-cloud-metric" title="${attr(`${t('cloudCoverage')} · ${cloudRange}`)}"><span class="timeline-metric-icon">${weatherIcons.renderMetric('cloud',{size:'tiny'})}</span><span class="timeline-metric-label">${esc(t('cloudCoverage'))}</span><strong>${Number.isFinite(p.cloudCoverPercent)?`${p.cloudCoverPercent}%`:'—'}</strong>${cloudRail}<small>${esc(cloudRange)}</small></div><div class="timeline-metric timeline-wind-metric" title="${attr(`${t('windMedianLegend')} · ${windRange}`)}"><span class="timeline-metric-icon">${weatherIcons.renderMetric('wind',{size:'tiny'})}</span><span class="timeline-metric-label">${esc(t('wind'))}</span><strong>${Number.isFinite(p.windKmh)?measurement('wind',p.windKmh,{compact:true}):'—'}</strong>${windRail}<small>${esc(windRange)}</small></div><div class="timeline-metric timeline-gust-metric" title="${attr(`${t('gusts')} · ${gustRange}`)}"><span class="timeline-metric-icon">${weatherIcons.renderMetric('gust',{size:'tiny'})}</span><span class="timeline-metric-label">${esc(t('gusts'))}</span><strong>${Number.isFinite(p.windGustKmh)?measurement('wind',p.windGustKmh,{compact:true}):'—'}</strong>${gustRail}<small>${esc(gustRange)}</small></div><div class="timeline-consensus"><div class="timeline-consensus-line"><span>${esc(t('modelConvergence'))}</span><strong>${consensus!=null?`${consensus}%`:'—'}</strong></div><div class="timeline-consensus-track" aria-hidden="true"><i style="--agreement:${consensus??0}%"></i></div><div class="timeline-consensus-meta">${consensus!=null?esc(modelCountLabel(p.modelCount)):esc(t('limitedComparison'))}</div>${divergence.length?`<div class="divergence-list" aria-label="${esc(t('disagreementVariableLegend'))}">${divergence.map(d=>`<span title="${esc(divergenceLabel(d))}">⚠ ${esc(divergenceShort(d))}</span>`).join('')}</div>`:`<div class="divergence-list stable"><span>✓ ${esc(t('coherent'))}</span></div>`}</div></article>`;
}

function timelineEventMarker(p,prev){
  const {t}=i18n();let kind='stable',label=t('timelineStable'),icon='·';
  if((p.divergenceReasons||[]).length){kind='uncertain';label=t('timelineUncertain');icon='!';}
  else if(Number.isFinite(p.precipitationPercent)&&p.precipitationPercent>=60){kind='rain';label=t('timelineRain');icon=weatherIcons.renderMetric('precipitation',{size:'micro'});}
  else if(Number.isFinite(p.windKmh)&&p.windKmh>=40){kind='wind';label=t('timelineWind');icon=weatherIcons.renderMetric('wind',{size:'micro'});}
  else if(prev&&Number.isFinite(p.temperatureC)&&Number.isFinite(prev.temperatureC)&&Math.abs(p.temperatureC-prev.temperatureC)>=4){kind='temp';label=t('timelineTemp');icon=weatherIcons.renderMetric('temperature',{size:'micro'});}
  else if(prev&&p.condition&&prev.condition&&p.condition!==prev.condition){kind='weather';label=t('timelineWeather');icon='◆';}
  return `<div class="timeline-ruler-slot ${kind}" title="${esc(label)}"><span>${icon}</span></div>`;
}

function divergenceLabel(x){const {t}=i18n();return {TEMPERATURE:t('divergenceTemperature'),PRECIPITATION:t('divergenceRain'),WIND:t('divergenceWind'),CONDITION:t('divergenceConditions')}[x]||x;}

function divergenceShort(x){const {t}=i18n();return {TEMPERATURE:t('shortTemp'),PRECIPITATION:t('precipitation'),WIND:t('wind'),CONDITION:t('conditions')}[x]||x;}
function divergenceIcon(x){
  if(x==='TEMPERATURE')return weatherIcons.renderMetric('temperature',{size:'micro'});
  if(x==='PRECIPITATION')return weatherIcons.renderMetric('precipitation',{size:'micro'});
  if(x==='WIND')return weatherIcons.renderMetric('wind',{size:'micro'});
  if(x==='CONDITION')return weatherIcons.render('PARTLY_CLOUDY',{size:'micro'});
  return '<span aria-hidden="true">?</span>';
}

function heatColor(metric,value){
  if(!Number.isFinite(value))return null;
  if(metric==='TEMPERATURE') return value>=30?'#c62828':value>=25?'#ff7043':value>=20?'#ffb74d':value>=15?'#fff59d':value>=10?'#dcedc8':value>=5?'#b3e5fc':value>=0?'#4fc3f7':value>=-5?'#1e88e5':value>=-10?'#1565c0':'#0d47a1';
  if(metric==='PRECIPITATION') return value<.05?null:value<.1?'#e3f2fd':value<.2?'#bbdefb':value<.5?'#90caf9':value<1?'#64b5f6':value<2?'#42a5f5':value<3?'#2196f3':value<5?'#1e88e5':value<7?'#1976d2':value<10?'#1565c0':'#0d47a1';
  if(metric==='WIND') return value<20?null:value<30?'#fff9c4':value<40?'#fff176':value<50?'#ffeb3b':value<60?'#ffca28':value<70?'#ffb74d':value<80?'#ff9800':value<90?'#fb8c00':value<100?'#f57c00':value<120?'#e64a19':'#c62828';
  return null;
}
function heatStyle(metric,value){const color=heatColor(metric,value);return color?`style="--heat:${color}"`:'';}
function dailyIntensityStyle(metric,value){
  let color=null;
  if(metric==='PRECIPITATION') color=value<.05?null:value<1?'#4fc3f7':value<5?'#1e88e5':value<15?'#1565c0':'#0d47a1';
  if(metric==='WIND') color=value<20?null:value<40?'#ffb74d':value<60?'#fb8c00':value<80?'#e64a19':'#c62828';
  return color?`style="--heat:${color}"`:'';
}
function renderBandLegend(metric,hasNormals,bands=[]){
  const {t}=i18n(),unit=chartDisplayUnit(metric),hasProbable=bands.some(b=>Number.isFinite(b.engineDetail?.allSourceInterval?.low)&&Number.isFinite(b.engineDetail?.allSourceInterval?.high)),hasRetained=bands.some(b=>Number.isFinite(b.engineDetail?.interval?.low)&&Number.isFinite(b.engineDetail?.interval?.high));
  return `<div class="chart-legend agreement-band-legend" aria-label="${esc(t('chartLegendAria'))}"><span><i class="legend-line mean"></i>${esc(t('centralForecastLine',{unit}))}</span><span><i class="legend-line raw-spread"></i>${esc(t('summarySpreadLegend'))}</span>${hasProbable?`<span><i class="legend-area probable-range"></i>${esc(t('summaryProbableRange'))}</span>`:''}${hasRetained?`<span><i class="legend-area retained-range"></i>${esc(t('summaryEngineRange'))}</span>`:''}${metric==='TEMPERATURE'&&hasNormals?`<span><i class="legend-line normal"></i>${esc(t('era5Thermal'))}</span>`:''}</div>`;
}

function renderConfidenceTimeline(bands,metric='TEMPERATURE'){
  const {t}=i18n();if(!bands?.length)return '';const agreementName=metric==='PRECIPITATION_PROBABILITY'?t('rainAgreement'):metric==='PRECIPITATION'?t('rainAmountAgreement'):t('modelConvergence'),maxSegments=24,step=Math.max(1,Math.ceil(bands.length/maxSegments)),sample=bands.filter((_,i)=>i%step===0).slice(0,maxSegments);if(sample[sample.length-1]!==bands[bands.length-1])sample[sample.length-1]=bands[bands.length-1];const first=bands[0],last=bands[bands.length-1],start=Number.isFinite(first.epochMs)?first.epochMs:localTimestampValue(first.timestamp),end=Number.isFinite(last.epochMs)?last.epochMs:localTimestampValue(last.timestamp),hours=Number.isFinite(start)&&Number.isFinite(end)?Math.max(0,Math.round((end-start)/36e5)):0,horizon=hours>=48?`J+${Math.max(1,Math.round(hours/24))}`:`+${hours} h`,percentLabel=b=>Number.isFinite(b?.percent)?`${Math.round(b.percent)}%`:'—',agreementLabel=b=>`${timeLabel(b.timestamp)} · ${agreementName} ${Number.isFinite(b?.percent)?`${Math.round(b.percent)}%`:t('unavailable')} · ${modelCountLabel(b.modelCount)}`;
  return `<div class="agreement-timeline" aria-label="${esc(t('agreementEvolutionAria'))}"><div class="agreement-timeline-head"><div><strong>${esc(t('agreementOverTime'))}</strong><span>${esc(agreementName)} · ${esc(t('agreementColorExplanation'))}</span></div><div class="agreement-level-legend"><span class="high"><i></i>${esc(t('levelHigh'))}</span><span class="medium"><i></i>${esc(t('levelMedium'))}</span><span class="low"><i></i>${esc(t('levelLow'))}</span></div></div><div class="agreement-strip">${sample.map(b=>`<button type="button" class="${confidenceClass(b.percent)}" data-agreement-time="${attr(b.timestamp)}" ${Number.isFinite(b.epochMs)?`data-agreement-epoch="${b.epochMs}"`:''} aria-label="${esc(agreementLabel(b))}" title="${esc(agreementLabel(b))}"></button>`).join('')}</div><div class="agreement-strip-labels"><span>${esc(t('now'))} <strong class="confidence ${confidenceClass(first.percent)}">${percentLabel(first)}</strong> · ${modelCountLabel(first.modelCount)}</span><span>${horizon} <strong class="confidence ${confidenceClass(last.percent)}">${percentLabel(last)}</strong> · ${modelCountLabel(last.modelCount)}</span></div></div>`;
}

function heatmapValueLabels(kind,values,{firstPrefix='',lastPrefix='≥'}={}){
  const digits=activeUnitSystem()==='IMPERIAL'&&kind==='precipitation'?3:unitPrecision(kind,{compact:true}),unit=unitLabel(kind);
  return values.map((value,index)=>`${index===0?firstPrefix:index===values.length-1?lastPrefix:''}${fmt(unitValue(kind,value),digits)}${index===values.length-1?` ${unit}`:''}`);
}
function renderTableLegend(tab,mode,normals=null){
  const {t}=i18n();
  if(tab==='CONDITIONS')return `<div class="table-legend weather-legend"><span>${weatherIcons.render('CLEAR',{size:'micro'})} ${esc(t('legendSun'))}</span><span>${weatherIcons.render('PARTLY_CLOUDY',{size:'micro'})} ${esc(t('legendPartlyCloudy'))}</span><span>${weatherIcons.render('OVERCAST',{size:'micro'})} ${esc(t('legendOvercast'))}</span><span>${weatherIcons.render('RAIN',{size:'micro'})} ${esc(t('legendRain'))}</span><span>${weatherIcons.render('SNOW',{size:'micro'})} ${esc(t('legendSnow'))}</span><span>${weatherIcons.render('THUNDERSTORM',{size:'micro'})} ${esc(t('legendStorm'))}</span><small>${esc(t('conditionsLegendNote'))}</small></div>`;
  if(tab==='TEMPERATURE'&&mode==='HOURLY')return heatmapLegend(['#0d47a1','#1565c0','#1e88e5','#4fc3f7','#b3e5fc','#dcedc8','#fff59d','#ffb74d','#ff7043','#c62828'],heatmapValueLabels('temperature',[-10,-10,-5,0,5,10,15,20,25,30],{firstPrefix:'<'}),t('hourlyTemperatureLegend'));
  if(tab==='TEMPERATURE'&&mode==='DAILY'&&normals){const normalDelta=measurement('temperatureDelta',2);return `<div class="table-legend chips-legend"><span><i style="--legend:#e53935"></i>${esc(t('aboveNormal',{value:normalDelta}))}</span><span><i style="--legend:#1e88e5"></i>${esc(t('belowNormal',{value:normalDelta}))}</span><span><i class="legend-neutral"></i>${esc(t('nearNormal',{value:normalDelta}))}</span><small>${esc(t('era5Reference'))}</small></div>`;}
  if(tab==='TEMPERATURE'&&mode==='DAILY')return `<div class="table-legend"><span>${esc(t('dailyTempNoNormals'))}</span></div>`;
  if(tab==='PRECIPITATION'&&mode==='HOURLY')return heatmapLegend(['#e3f2fd','#bbdefb','#90caf9','#64b5f6','#42a5f5','#2196f3','#1e88e5','#1976d2','#1565c0','#0d47a1'],heatmapValueLabels('precipitation',[.05,.1,.2,.5,1,2,3,5,7,10]),t('hourlyPrecipLegend'));
  if(tab==='PRECIPITATION')return `<div class="table-legend chips-legend"><span><i style="--legend:#4fc3f7"></i>${esc(t('lightRain',{value:measurement('precipitation',1)}))}</span><span><i style="--legend:#1e88e5"></i>${esc(t('moderateRain',{range:measurementRange('precipitation',1,5)}))}</span><span><i style="--legend:#1565c0"></i>${esc(t('strongRain',{range:measurementRange('precipitation',5,15)}))}</span><span><i style="--legend:#0d47a1"></i>${esc(t('veryStrongRain',{value:measurement('precipitation',15)}))}</span><small>${esc(t('dailyRainProbabilityLegend'))}</small></div>`;
  if(tab==='WIND'&&mode==='HOURLY')return heatmapLegend(['#fff9c4','#fff176','#ffeb3b','#ffca28','#ffb74d','#ff9800','#fb8c00','#f57c00','#e64a19','#c62828'],heatmapValueLabels('wind',[20,30,40,50,60,70,80,90,100,120]),t('hourlyWindLegend',{value:measurement('wind',20,{compact:true})}));
  return `<div class="table-legend chips-legend"><span><i style="--legend:#ffb74d"></i>${esc(t('lightWind',{range:measurementRange('wind',20,40,{compact:true})}))}</span><span><i style="--legend:#fb8c00"></i>${esc(t('moderateWind',{range:measurementRange('wind',40,60,{compact:true})}))}</span><span><i style="--legend:#e64a19"></i>${esc(t('strongWind',{range:measurementRange('wind',60,80,{compact:true})}))}</span><span><i style="--legend:#c62828"></i>${esc(t('stormWind',{value:measurement('wind',80,{compact:true})}))}</span><small>${esc(t('windLegendNote',{height:measurement('length',10,{digits:0})}))}</small></div>`;
}

function heatmapLegend(colors,labels,title){
  return `<div class="table-legend heatmap-legend"><div class="legend-title">${esc(title)}</div><div class="heatmap-scale">${colors.map((c,i)=>`<span style="--legend:${c}"><i></i><small>${esc(labels[i])}</small></span>`).join('')}</div></div>`;
}

function renderBandChart(bands,metric,normals){
  if(bands.length<2)return `<div class="empty-state" style="padding:28px">${esc(i18n().t('webNoBand'))}</div>`;
  const {t}=i18n(),width=940,height=326,pad={l:62,r:24,t:30,b:54},unit=chartDisplayUnit(metric),digits=chartDisplayDigits(metric),display=value=>Number.isFinite(value)?chartDisplayValue(metric,value):null,interval=(b,key)=>{const value=key==='probable'?(b.engineDetail?.allSourceInterval||b.engineDetail?.interval):b.engineDetail?.interval;return Number.isFinite(value?.low)&&Number.isFinite(value?.high)?{low:display(Math.min(value.low,value.high)),high:display(Math.max(value.low,value.high))}:null;};
  const displayBands=bands.map(b=>({...b,minDisplay:display(b.minValue),maxDisplay:display(b.maxValue),meanDisplay:display(b.meanValue)}));
  let ys=displayBands.flatMap(x=>[x.minDisplay,x.maxDisplay,x.meanDisplay,interval(x,'probable')?.low,interval(x,'probable')?.high,interval(x,'retained')?.low,interval(x,'retained')?.high]);
  if(metric==='TEMPERATURE'&&normals){for(const b of bands){const n=normals[b.timestamp.slice(5,10)];if(n)ys.push(display(n.tempMaxNormal),display(n.tempMinNormal));}}
  const scale=metric==='PRECIPITATION_PROBABILITY'?chartScale(ys,{agreement:true}):chartScale(ys,{includeZero:metric!=='TEMPERATURE',ticks:6,minSpan:chartDisplayDelta(metric,metric==='TEMPERATURE'?2:1),padding:.06}),x=i=>pad.l+i*(width-pad.l-pad.r)/(bands.length-1),y=v=>pad.t+(scale.max-v)*(height-pad.t-pad.b)/(scale.max-scale.min);
  const upper=displayBands.map((b,i)=>[x(i),y(b.maxDisplay)]),lower=displayBands.map((b,i)=>[x(i),y(b.minDisplay)]),mean=displayBands.map((b,i)=>[x(i),y(b.meanDisplay)]);
  const areaSegments=(kind,className,label)=>displayBands.slice(0,-1).map((b,i)=>{const next=displayBands[i+1],a=kind==='raw'?{low:b.minDisplay,high:b.maxDisplay}:interval(b,kind),z=kind==='raw'?{low:next.minDisplay,high:next.maxDisplay}:interval(next,kind);if(![a?.low,a?.high,z?.low,z?.high].every(Number.isFinite))return '';const points=`${x(i)},${y(a.high)} ${x(i+1)},${y(z.high)} ${x(i+1)},${y(z.low)} ${x(i)},${y(a.low)}`;return `<polygon class="chart-band-segment ${className}" points="${points}"><title>${esc(timeLabel(b.timestamp))} · ${esc(label)} ${fmt(a.low,digits)}–${fmt(a.high,digits)} ${esc(unit)}</title></polygon>`;}).join('');
  const rawSegments=areaSegments('raw','chart-band-raw',t('summarySpreadLegend')),probableSegments=areaSegments('probable','chart-band-probable',t('summaryProbableRange')),retainedSegments=areaSegments('retained','chart-band-retained',t('summaryEngineRange')),probableUpper=displayBands.map((b,i)=>{const v=interval(b,'probable');return v?[x(i),y(v.high)]:null;}),probableLower=displayBands.map((b,i)=>{const v=interval(b,'probable');return v?[x(i),y(v.low)]:null;}),retainedUpper=displayBands.map((b,i)=>{const v=interval(b,'retained');return v?[x(i),y(v.high)]:null;}),retainedLower=displayBands.map((b,i)=>{const v=interval(b,'retained');return v?[x(i),y(v.low)]:null;}),hasProbable=probableUpper.some(Boolean),hasRetained=retainedUpper.some(Boolean);
  let normalsSvg='';if(metric==='TEMPERATURE'&&normals){const maxPts=[],minPts=[];bands.forEach((b,i)=>{const n=normals[b.timestamp.slice(5,10)];if(n){maxPts.push([x(i),y(display(n.tempMaxNormal))]);minPts.push([x(i),y(display(n.tempMinNormal))]);}});if(maxPts.length>1)normalsSvg=`<path class="chart-normal-max" d="${svgLinePath(maxPts)}"/><path class="chart-normal-min" d="${svgLinePath(minPts)}"/>`;}
  const yGrid=scale.ticks.map(val=>{const yy=y(val);return `<line class="chart-grid" x1="${pad.l}" y1="${yy}" x2="${width-pad.r}" y2="${yy}"/><text class="chart-axis" x="${pad.l-10}" y="${yy+4}" text-anchor="end">${fmt(val,digits)}</text>`;}).join('');
  const xTickIdx=chartTickIndices(bands.length,5),xGrid=xTickIdx.map((i,tickPosition)=>{const anchor=tickPosition===0?'start':tickPosition===xTickIdx.length-1?'end':'middle';return `<text class="chart-axis agreement-date-axis" x="${x(i)}" y="${height-19}" text-anchor="${anchor}">${esc(dateLabel(bands[i].timestamp.slice(0,10),i18n().locale,'long'))}</text><text class="chart-axis secondary" x="${x(i)}" y="${height-7}" text-anchor="${anchor}">${esc(timeLabel(bands[i].timestamp))}</text>`;}).join(''),dateGuides=xTickIdx.map(i=>`<line class="chart-date-guide" x1="${x(i)}" y1="${pad.t}" x2="${x(i)}" y2="${height-pad.b}"/>`).join('');
  const pointStep=Math.max(1,Math.ceil(bands.length/36)),points=displayBands.map((b,i)=>i%pointStep===0||i===bands.length-1?`<circle class="chart-point mean" cx="${x(i)}" cy="${y(b.meanDisplay)}" r="4"><title>${esc(dateLabel(b.timestamp.slice(0,10),i18n().locale))} ${esc(timeLabel(b.timestamp))} · ${esc(t('centralForecastLine',{unit}))} ${fmt(b.meanDisplay,digits)} ${unit} · ${esc(t('agreement'))} ${Number.isFinite(b.percent)?Math.round(b.percent)+'%':'—'}</title></circle>`:'').join('');
  const hoverValues=displayBands.map(b=>{const probable=interval(b,'probable'),retained=interval(b,'retained');return [b.meanDisplay,b.minDisplay,b.maxDisplay,probable?.low??null,probable?.high??null,retained?.low??null,retained?.high??null,Number.isFinite(b.percent)?b.percent:null,Number.isFinite(b.modelCount)?b.modelCount:null,Number.isFinite(b.familyCount)?b.familyCount:null,Number.isFinite(b.precipitationProbability)?b.precipitationProbability:null,Number.isFinite(b.conditionalAmountMm)?unitValue('precipitation',b.conditionalAmountMm):null];}),agreementName=metric==='PRECIPITATION_PROBABILITY'?t('rainAgreement'):metric==='PRECIPITATION'?t('rainAmountAgreement'):t('modelConvergence'),rainMetric=['PRECIPITATION_PROBABILITY','PRECIPITATION'].includes(metric),rainUnit=unitLabel('precipitation'),rainDigits=unitPrecision('precipitation');
  return `<div class="chart-pro hover-chart-shell agreement-band-hover"><div class="chart-pro-head"><div class="chart-stat"><span>${esc(t('centralForecastLine',{unit}))}</span><strong data-band-hover-mean>—</strong>${rainMetric?`<small data-band-hover-rain></small>`:''}</div><div class="chart-stat"><span>${esc(t('summarySpreadLegend'))}</span><strong data-band-hover-range>—</strong></div>${hasProbable?`<div class="chart-stat"><span>${esc(t('summaryProbableRange'))}</span><strong data-band-hover-probable>—</strong></div>`:''}${hasRetained?`<div class="chart-stat"><span>${esc(t('summaryEngineRange'))}</span><strong data-band-hover-retained>—</strong></div>`:''}<div class="chart-stat compact"><span>${esc(agreementName)}</span><strong class="confidence" data-band-hover-agreement>—</strong><small data-band-hover-models></small></div></div><svg class="chart" data-hover-chart="agreement-band" data-hover-keys="${attr(JSON.stringify(bands.map(b=>b.timestamp)))}" data-hover-values="${attr(JSON.stringify(hoverValues))}" data-hover-mode="HOURLY" data-hover-unit="${attr(unit)}" data-hover-digits="${digits}" data-hover-rain-unit="${attr(rainUnit)}" data-hover-rain-digits="${rainDigits}" data-plot-left="${pad.l}" data-plot-right="${width-pad.r}" data-plot-top="${pad.t}" data-plot-bottom="${height-pad.b}" data-scale-min="${scale.min}" data-scale-max="${scale.max}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(t('agreementBandAria'))}"><rect class="chart-plot-bg" x="${pad.l}" y="${pad.t}" width="${width-pad.l-pad.r}" height="${height-pad.t-pad.b}" rx="9"/>${yGrid}${xGrid}<text class="chart-axis-unit" x="${pad.l}" y="${pad.t-11}">${unit}</text>${rawSegments}${probableSegments}${retainedSegments}${dateGuides}<path class="chart-range-edge" d="${svgLinePath(upper)}"/><path class="chart-range-edge" d="${svgLinePath(lower)}"/>${hasProbable?`<path class="chart-probable-edge" d="${svgLinePath(probableUpper)}"/><path class="chart-probable-edge" d="${svgLinePath(probableLower)}"/>`:''}${hasRetained?`<path class="chart-retained-edge" d="${svgLinePath(retainedUpper)}"/><path class="chart-retained-edge" d="${svgLinePath(retainedLower)}"/>`:''}<path class="chart-line" d="${svgLinePath(mean)}"/>${normalsSvg}${points}<line class="chart-hover-crosshair" data-hover-crosshair x1="${pad.l}" x2="${pad.l}" y1="${pad.t}" y2="${height-pad.b}"/><circle class="chart-hover-marker mean" data-hover-marker="0" cx="${pad.l}" cy="${pad.t}" r="5"/><circle class="chart-hover-marker range-min" data-hover-marker="1" cx="${pad.l}" cy="${pad.t}" r="4"/><circle class="chart-hover-marker range-max" data-hover-marker="2" cx="${pad.l}" cy="${pad.t}" r="4"/></svg><div class="chart-hover-status" data-hover-status>${esc(t('chartHoverHint'))}</div></div>`;
}

function evolutionVariableMeta(){const {t}=i18n();return {temperature:{label:t('temperature'),unit:` ${unitLabel('temperature')}`,kind:'temperature',deltaKind:'temperatureDelta',threshold:unitValue('temperatureDelta',.5),minSpan:unitValue('temperatureDelta',.8),min:null,icon:weatherIcons.renderMetric('temperature',{size:'tiny'})},precipitation:{label:t('precipitation'),unit:` ${unitLabel('precipitation')}`,kind:'precipitation',deltaKind:'precipitation',threshold:unitValue('precipitation',1),minSpan:unitValue('precipitation',.8),min:0,icon:weatherIcons.renderMetric('precipitation',{size:'tiny'})},wind:{label:t('wind'),unit:` ${unitLabel('wind')}`,kind:'wind',deltaKind:'wind',threshold:unitValue('wind',3),minSpan:unitValue('wind',.8),min:0,icon:weatherIcons.renderMetric('wind',{size:'tiny'})}};}
function evolutionDisplayEntry(e,meta){if(!e)return e;const absolute=value=>unitValue(meta.kind,value),delta=value=>unitValue(meta.deltaKind,value);return {...e,currentMedian:absolute(e.currentMedian),currentLow:absolute(e.currentLow),currentHigh:absolute(e.currentHigh),medianDelta:delta(e.medianDelta),medianAbsDelta:delta(e.medianAbsDelta),previous:(e.previous||[]).map(row=>({...row,median:absolute(row.median),low:absolute(row.low),high:absolute(row.high)}))};}
function evolutionTrendClass(trend){return trend==='INCREASING'?'up':trend==='DECREASING'?'down':trend==='VOLATILE'?'volatile':'stable';}
function evolutionRangeText(low,high,unit){return Number.isFinite(low)&&Number.isFinite(high)?`${fmt(low,1)}–${fmt(high,1)}${unit}`:'—';}
function renderEvolutionSummary(days,meta){
  const {t}=i18n(),candidates=days.filter(day=>day?.e),peak=candidates.reduce((best,row)=>(row.e.medianAbsDelta/(meta.threshold||1))>(best.e.medianAbsDelta/(meta.threshold||1))?row:best,candidates[0]);if(!peak)return '';
  const e=peak.e,delta=e.medianDelta,sign=delta>0?'+':'',revision=`${sign}${fmt(delta,1)}${meta.unit}`,trend=trendText(e.trend,delta,meta.unit),range=evolutionRangeText(e.currentLow,e.currentHigh,meta.unit);
  return `<div class="evolution-summary ${evolutionTrendClass(e.trend)}"><div class="evolution-summary-head"><div><strong>${esc(t('evolutionReadingTitle'))}</strong><span>${esc(t('evolutionReadingBody',{variable:meta.label}))}</span></div><span>${meta.icon}${esc(meta.label)}</span></div><div class="evolution-summary-grid"><div><span>${esc(t('evolutionStrongestLead'))}</span><strong>${esc(dateLabel(peak.date,i18n().locale))}</strong><small>${esc(t('modelsCompared',{count:e.comparedModels}))}</small></div><div><span>${esc(t('evolutionCentralRevision'))}</span><strong>${esc(revision)}</strong><small>${esc(trend)}</small></div><div><span>${esc(t('evolutionCurrentSpread'))}</span><strong>${esc(range)}</strong><small>${esc(t('evolutionComparableSpread'))}</small></div></div></div>`;
}
function renderEvolutionLegend(meta){
  const {t}=i18n();return `<div class="evolution-legend" aria-label="${attr(t('chartLegendAria'))}"><div><span><i class="legend-line evolution-median"></i>${esc(t('evolutionComparableMedian'))}</span><span><i class="legend-area evolution-spread"></i>${esc(t('evolutionComparableSpread'))}</span><span><i class="legend-area evolution-stable-zone"></i>${esc(t('evolutionStableZone',{value:`${fmt(meta.threshold,1)}${meta.unit}`}))}</span></div><p>${esc(t('evolutionDispersionMethod'))}</p></div>`;
}
function evolutionTrackHeight(width){return width<420?142:width<680?148:154;}
function renderEvolutionTrackSvg(data,width=640){
  const {t}=i18n(),points=(data.points||[]).filter(p=>Number.isFinite(p.value)),unit=data.unit||'',thresholdValue=Number.isFinite(data.threshold)?data.threshold:0,minValue=Number.isFinite(data.minValue)?data.minValue:null,minSpan=Number.isFinite(data.minSpan)?Math.max(0,data.minSpan):.8;
  if(points.length<2)return '';
  width=Math.max(280,Math.round(width||640));
  const height=evolutionTrackHeight(width),pad={l:52,r:14,t:16,b:29},reference=points[points.length-1]?.value,values=[...points.flatMap(p=>[p.value,p.low,p.high]),reference-thresholdValue,reference+thresholdValue].filter(Number.isFinite),min=Math.min(...values),max=Math.max(...values),span=Math.max(max-min,Math.abs(max||1)*.02,thresholdValue*2,minSpan),lo=minValue==null?min-span*.12:Math.max(minValue,min-span*.12),hi=max+span*.12,plotHeight=height-pad.t-pad.b;
  const x=i=>pad.l+i*(width-pad.l-pad.r)/Math.max(1,points.length-1),y=v=>pad.t+(hi-v)*plotHeight/(hi-lo),coords=points.map((p,i)=>[x(i),y(p.value)]),path=svgLinePath(coords),tickValues=[lo,(lo+hi)/2,hi];
  const grid=tickValues.map(v=>`<g><line class="evolution-track-grid" x1="${pad.l}" x2="${width-pad.r}" y1="${y(v)}" y2="${y(v)}"/><text class="evolution-track-axis" x="${pad.l-7}" y="${y(v)+3.5}" text-anchor="end">${esc(fmt(v,1))}</text></g>`).join('');
  const plotTop=pad.t,plotBottom=height-pad.b,clampPlotY=v=>Math.min(plotBottom,Math.max(plotTop,v));
  const rawBandTop=y(reference+thresholdValue),rawBandBottom=y(reference-thresholdValue),bandTop=clampPlotY(rawBandTop),bandBottom=clampPlotY(rawBandBottom),bandY=Math.min(bandTop,bandBottom),bandH=Math.max(1,Math.abs(bandBottom-bandTop));
  const thresholdTopVisible=rawBandTop>=plotTop&&rawBandTop<=plotBottom,thresholdBottomVisible=rawBandBottom>=plotTop&&rawBandBottom<=plotBottom;
  const thresholdTopLine=thresholdTopVisible?`<line class="evolution-threshold-line" x1="${pad.l}" x2="${width-pad.r}" y1="${bandTop}" y2="${bandTop}"/>`:'';
  const thresholdBottomLine=thresholdBottomVisible?`<line class="evolution-threshold-line" x1="${pad.l}" x2="${width-pad.r}" y1="${bandBottom}" y2="${bandBottom}"/>`:'';
  const thresholdTopLabel=thresholdTopVisible?`<text class="evolution-threshold-label" x="${width-pad.r-2}" y="${Math.max(plotTop+9,bandTop-3)}" text-anchor="end">+${esc(fmt(thresholdValue,1))}${esc(unit)}</text>`:'';
  const thresholdBottomLabel=thresholdBottomVisible?`<text class="evolution-threshold-label" x="${width-pad.r-2}" y="${Math.min(plotBottom-3,bandBottom+10)}" text-anchor="end">−${esc(fmt(thresholdValue,1))}${esc(unit)}</text>`:'';
  const thresholdBand=thresholdValue>0?`<rect class="evolution-threshold-band" x="${pad.l}" y="${bandY}" width="${width-pad.l-pad.r}" height="${bandH}"/>${thresholdTopLine}${thresholdBottomLine}${thresholdTopLabel}${thresholdBottomLabel}`:'';
  const hasDispersion=points.every(p=>Number.isFinite(p.low)&&Number.isFinite(p.high)),dispersionUpper=hasDispersion?points.map((p,i)=>[x(i),y(p.high)]):[],dispersionLower=hasDispersion?points.map((p,i)=>[x(i),y(p.low)]):[],dispersionPolygon=hasDispersion?`<polygon class="evolution-dispersion-band" points="${[...dispersionUpper,...dispersionLower.slice().reverse()].map(([px,py])=>`${px},${py}`).join(' ')}"/>`:'',dispersionEdges=hasDispersion?`<path class="evolution-dispersion-edge" d="${svgLinePath(dispersionUpper)}"/><path class="evolution-dispersion-edge" d="${svgLinePath(dispersionLower)}"/>`:'';
  const referenceLine=Number.isFinite(reference)?`<line class="evolution-reference-line" x1="${pad.l}" x2="${width-pad.r}" y1="${y(reference)}" y2="${y(reference)}"/>`:'';
  const nodes=points.map((p,i)=>{const range=evolutionRangeText(p.low,p.high,unit);return `<g><circle class="evolution-track-point ${i===points.length-1?'current':''}" cx="${x(i)}" cy="${y(p.value)}" r="${i===points.length-1?4.5:3.5}"><title>${esc(p.label)} · ${esc(t('evolutionComparableMedian'))} ${fmt(p.value,1)}${unit} · ${esc(t('evolutionSpreadValue',{range}))}</title></circle><text class="evolution-track-label" x="${x(i)}" y="${height-6}" text-anchor="middle">${esc(p.label)}</text></g>`;}).join('');
  return `<svg class="evolution-track" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="${attr(t('evolutionTrajectoryAria'))}">${thresholdBand}${dispersionPolygon}${grid}${dispersionEdges}${referenceLine}<line class="evolution-track-y-axis" x1="${pad.l}" y1="${pad.t}" x2="${pad.l}" y2="${height-pad.b}"/><path class="evolution-track-line" d="${path}"/>${nodes}</svg>`;
}
function resizeEvolutionTrack(shell,width=null){
  let data=evolutionTrackDataCache.get(shell);if(!data){try{data=JSON.parse(shell.dataset.evolutionTrack||'{}');evolutionTrackDataCache.set(shell,data);}catch{return;}}
  const measured=Number(width)||shell.getBoundingClientRect?.().width||shell.clientWidth||640,nextWidth=Math.max(280,Math.round(measured));
  if(Math.abs(nextWidth-Number(shell.dataset.evolutionRenderWidth||0))<2)return;
  shell.dataset.evolutionRenderWidth=String(nextWidth);shell.innerHTML=renderEvolutionTrackSvg(data,nextWidth);
}
function hydrateEvolutionTracks(root=app){
  evolutionTrackResizeObserver?.disconnect?.();evolutionTrackResizeObserver=null;
  const shells=[...(root?.querySelectorAll?.('[data-evolution-track]')||[])];if(!shells.length)return;
  shells.forEach(shell=>resizeEvolutionTrack(shell));
  if(typeof ResizeObserver==='undefined')return;
  evolutionTrackResizeObserver=new ResizeObserver(entries=>{
    for(const entry of entries){const width=entry.contentRect?.width;if(width>0)pendingEvolutionWidths.set(entry.target,width);}
    if(evolutionResizeFrame)return;
    evolutionResizeFrame=requestAnimationFrame(()=>{evolutionResizeFrame=0;for(const [target,width] of pendingEvolutionWidths){if(target.isConnected)resizeEvolutionTrack(target,width);}pendingEvolutionWidths.clear();});
  });
  shells.forEach(shell=>evolutionTrackResizeObserver.observe(shell));
}
function renderEvolutionTrajectory(e,unit,threshold,minValue=null,minSpan=.8){
  const {t}=i18n(),history=[...(e.previous||[])].sort((a,b)=>b.ageHours-a.ageHours).map(p=>({ageHours:p.ageHours,value:p.median,low:p.low,high:p.high,label:`H−${p.ageHours}`}));
  const points=[...history,{ageHours:0,value:e.currentMedian,low:e.currentLow,high:e.currentHigh,label:t('current')}].filter(p=>Number.isFinite(p.value));
  if(points.length<2)return `<div class="evolution-no-track">${esc(t('evolutionNoTrack'))}</div>`;
  const data={points,unit,threshold:Number.isFinite(threshold)?threshold:0,minValue:Number.isFinite(minValue)?minValue:null,minSpan:Number.isFinite(minSpan)?Math.max(0,minSpan):.8};
  return `<div class="evolution-track-shell" data-evolution-track="${attr(JSON.stringify(data))}">${renderEvolutionTrackSvg(data,640)}</div>`;
}
function renderEvolutionSection(report){
  const {t}=i18n();if(!report.days?.length)return `<section class="section" id="evolution"><div class="section-card"><div class="section-head"><div><h2>${esc(t('evolution'))}</h2><p>${esc(t('forecast_evolution_subtitle'))}</p></div></div><div class="banner info">${esc(t('evolutionNoPoints'))}</div></div></section>`;
  const meta=evolutionVariableMeta(),available=Object.keys(meta).filter(v=>report.days.some(d=>d.variables?.[v])),selected=available.includes(state.evolutionVariable)?state.evolutionVariable:available[0];state.evolutionVariable=selected;
  const m=meta[selected],dayRows=report.days.filter(d=>d.variables?.[selected]).slice(0,7).map(day=>({date:day.date,e:evolutionDisplayEntry(day.variables[selected],m)})),rows=dayRows.map(day=>{const e=day.e,delta=e.medianDelta,sign=delta>0?'+':'',trend=trendText(e.trend,delta,m.unit),spread=evolutionRangeText(e.currentLow,e.currentHigh,m.unit);return `<div class="evolution-row"><div class="evolution-row-date"><strong>${esc(dateLabel(day.date,i18n().locale))}</strong><span>${esc(t('modelsCompared',{count:e.comparedModels}))}</span></div><div class="evolution-row-chart">${renderEvolutionTrajectory(e,m.unit,m.threshold,m.min,m.minSpan)}</div><div class="evolution-row-now"><span>${esc(t('current'))}</span><strong>${fmt(e.currentMedian,1)}${m.unit}</strong><small class="evolution-trend ${evolutionTrendClass(e.trend)}">${esc(trend)}</small><span class="evolution-row-spread">${esc(t('evolutionSpreadValue',{range:spread}))}</span></div></div>`;}).join('');
  return `<section class="section" id="evolution"><div class="section-card evolution-panel evolution-variable-${attr(selected)}"><div class="section-head"><div><h2>${esc(t('evolution'))}</h2><p>${esc(t('forecast_evolution_subtitle'))}</p></div></div><div class="evolution-toolbar"><div class="segmented evolution-variable-tabs" aria-label="${attr(t('evolutionVariableAria'))}">${available.map(v=>`<button class="seg-btn ${selected===v?'active':''}" data-evolution-variable="${attr(v)}">${meta[v].icon} ${esc(meta[v].label)}</button>`).join('')}</div><span class="small">${esc(t('evolutionTimelineHint'))}</span></div>${renderEvolutionSummary(dayRows,m)}${renderEvolutionLegend(m)}<div class="evolution-table-head"><span>${esc(t('day'))}</span><span>${esc(t('evolutionForecastHistory'))}</span><span>${esc(t('current'))}</span></div><div class="evolution-list">${rows}</div></div></section>`;
}

function trendText(trend,delta,unit){const {t}=i18n(),sign=delta>0?'+':'',value=`${sign}${fmt(delta,1)}${unit}`;return t({INCREASING:'increasing',DECREASING:'decreasing',STABLE:'stable',VOLATILE:'volatile'}[trend]||'stable',{delta:value});}

function reliabilitySummaryRanking(cityId,variable){
  const histories=biasHistoriesByModel(cityId,variable),cohort=comparableBiasCohort(histories);
  const ids=cohort?.ids?.length?cohort.ids:Object.keys(histories).filter(id=>(histories[id]||[]).length>=BIAS_MIN_SAMPLES);
  return ids.map(modelId=>{
    const samples=(histories[modelId]||[]).filter(x=>!cohort||cohort.dates.has(x.date)),reliability=computeLocalReliability(variable,samples,30);
    if(!reliability)return null;
    return {modelId,reliability,bias:{ready:true,sampleSize:reliability.sampleSize,meanBias:reliability.meanBias,stdDev:reliability.standardDeviation}};
  }).filter(Boolean).sort((a,b)=>b.reliability.score-a.reliability.score||a.reliability.meanAbsoluteError-b.reliability.meanAbsoluteError||(getModel(a.modelId)?.name||a.modelId).localeCompare(getModel(b.modelId)?.name||b.modelId));
}
function renderReliabilitySection(city,biases){
  const {t}=i18n(),vars=[['TEMPERATURE',weatherIcons.renderMetric('temperature',{size:'tiny'}),t('temperature'),biasUnit('TEMPERATURE')],['PRECIPITATION',weatherIcons.renderMetric('precipitation',{size:'tiny'}),t('precipitation'),biasUnit('PRECIPITATION')],['WIND_SPEED',weatherIcons.renderMetric('wind',{size:'tiny'}),t('wind'),biasUnit('WIND_SPEED')]],availableKeys=vars.map(x=>x[0]),selected=availableKeys.includes(state.reliabilityVariable)?state.reliabilityVariable:'TEMPERATURE';state.reliabilityVariable=selected;
  const selectedMeta=vars.find(x=>x[0]===selected),[,ico,label,unit]=selectedMeta,allRanks=Object.fromEntries(vars.map(([key])=>[key,reliabilitySummaryRanking(city.id,key)])),rank=allRanks[selected]||[],any=Object.values(allRanks).some(x=>x.length);
  const rows=rank.map((x,i)=>`<button type="button" class="reliability-rank-row" data-bias-model="${attr(x.modelId)}" data-bias-variable="${attr(selected)}" data-bias-city="${attr(city.id)}" aria-label="${attr(t('openReliability',{model:getModel(x.modelId)?.name||x.modelId,variable:label}))}"><span class="rank-number">${i+1}</span><span class="rank-model"><b>${esc(getModel(x.modelId)?.name||x.modelId)}</b><span class="cell-sub">${esc(t('daysCount',{count:x.bias.sampleSize}))}</span></span><span class="reliability-score"><b>${x.reliability.score}</b><small>/100</small><em>${esc(reliabilityLevelLabel(x.reliability.level))}</em></span>${renderBiasChip(x.bias,selected,unit)}<span class="rank-chevron" aria-hidden="true">›</span></button>`).join('');
  return `<section class="section" id="reliability"><div class="section-card reliability-compact"><div class="section-head"><div><h2>${esc(t('reliability'))}</h2><p>${esc(t('localReliabilityIntro'))}</p></div><div class="reliability-summary-count">${rank.length?esc(modelCountLabel(rank.length)):''}</div></div>${!any?`<div class="banner info">${esc(t('noReadyBias'))} ${esc(t('atLeast14Days'))}</div>`:''}<div class="reliability-toolbar"><div class="segmented" aria-label="${attr(t('reliabilityVariableAria'))}">${vars.map(([key,vico,vlabel])=>`<button class="seg-btn ${selected===key?'active':''}" data-reliability-variable="${attr(key)}">${vico} ${esc(vlabel)}${allRanks[key].length?` <span>${allRanks[key].length}</span>`:''}</button>`).join('')}</div><span class="small">${esc(t('reliabilityCompactHint'))}</span></div>${rank.length?`<div class="reliability-table-head"><span>#</span><span>${esc(t('models'))}</span><span>${esc(t('reliabilityScoreShort'))}</span><span>${esc(t('biasMean'))}</span><span></span></div><div class="reliability-rank-list">${rows}</div>`:`<div class="small reliability-empty">${esc(t('noReadyBias'))}</div>`}</div></section>`;
}

function biasSignificance(bias,variable){if(!bias?.ready)return 'NONE';const a=Math.abs(bias.meanBias),ratio=bias.stdDev>0?a/bias.stdDev:Infinity;const th=variable==='TEMPERATURE'?[.3,1]:variable==='PRECIPITATION'?[.5,2]:[3,8];if(a>=th[1]&&ratio>=1)return 'HIGH';if(a>=th[0]&&ratio>=.5)return 'MODERATE';return 'LOW';}
function renderBiasChip(bias,variable,unit){const {t}=i18n();if(!bias?.ready)return `<span class="bias-chip pending">${bias?.sampleSize||0}/14 ${esc(t('dayShort'))}</span>`;const sig=biasSignificance(bias,variable),sign=bias.meanBias>0?'+':'',displayUnit=biasUnit(variable);return `<span class="bias-chip confidence ${sig==='HIGH'?'low':sig==='MODERATE'?'medium':'high'}" title="${attr(t('biasStdDevTitle',{value:`${fmt(biasDisplayValue(bias.stdDev,variable),1)}${displayUnit}`}))}">${sign}${fmt(biasDisplayValue(bias.meanBias,variable),1)}${displayUnit}</span>`;}

function tableBiasVariable(tab){return tab==='TEMPERATURE'?'TEMPERATURE':tab==='PRECIPITATION'?'PRECIPITATION':tab==='WIND'?'WIND_SPEED':null;}
function biasKind(variable,{absolute=false}={}){return variable==='TEMPERATURE'?(absolute?'temperature':'temperatureDelta'):variable==='PRECIPITATION'?'precipitation':'wind';}
function biasUnit(variable){return ` ${unitLabel(biasKind(variable))}`;}
function biasDisplayValue(value,variable,{absolute=false}={}){return unitValue(biasKind(variable,{absolute}),value);}
function renderTableBiasChip(bias,modelId,variable,cityId){
  const {t}=i18n();if(!variable)return '';const model=getModel(modelId);if(model?.supportsDay1Bias===false)return `<span class="bias-chip pending bias-unavailable" title="${attr(t('day1BiasUnavailableHelp'))}">${esc(t('day1BiasUnavailable'))}</span>`;const samples=bias?.sampleSize||0;
  if(!bias?.ready)return `<button type="button" class="bias-chip bias-chip-button pending table-bias-chip" data-bias-model="${attr(modelId)}" data-bias-variable="${attr(variable)}" data-bias-city="${attr(cityId)}" title="${attr(t('openCalibration',{count:samples}))}"><span>${esc(t('calibration',{count:samples}).split(' ')[0])}</span><small>${samples}/14 ${esc(t('dayShort'))}</small></button>`;
  const sig=biasSignificance(bias,variable),sign=bias.meanBias>0?'+':'',unit=biasUnit(variable),value=`${sign}${fmt(biasDisplayValue(bias.meanBias,variable),1)}${unit}`;
  return `<button type="button" class="bias-chip bias-chip-button table-bias-chip confidence ${sig==='HIGH'?'low':sig==='MODERATE'?'medium':'high'}" data-bias-model="${attr(modelId)}" data-bias-variable="${attr(variable)}" data-bias-city="${attr(cityId)}" title="${attr(t('openBias',{value:`${fmt(biasDisplayValue(bias.stdDev,variable),1)}${unit}`}))}">${esc(t('biasLabel',{value}))}</button>`;
}

function renderForecastModelHeader(modelId,tab,biases,cityId,showFamily=false){
  const {t}=i18n(),m=getModel(modelId),variable=tableBiasVariable(tab),bias=variable?biases?.[modelId]?.[variable]:null,forecast=state.forecasts[cityId],run=modelRunInfo(forecast,modelId,tab),partial=forecast?.modelMeta?.[modelId]?.dataWarning==='PARTIAL_HOURLY_SERIES';
  return `<span class="model-header-stack"${variable?' data-has-bias="true"':''}><span class="model-header-slot"><span class="model-header">${esc(m?.name||modelId)}</span></span><span class="model-description-slot"><span class="model-meta cell-sub">${Number.isFinite(m?.resolutionKm)?modelResolutionLabel(m.resolutionKm):'?'}${showFamily?` · ${esc(m?.family||'')}`:''}</span></span><span class="model-run-slot"><span class="model-run ${run.older?'stale':''}" title="${esc(run.coverage)}">${esc(run.label)}${run.older?esc(t('olderRunSuffix')):''}</span></span><span class="model-warning-slot">${partial?`<span class="model-data-warning" title="${attr(t('partialHourlyDataTitle'))}">${esc(t('partialHourlyData'))}</span>`:''}</span>${variable?`<span class="model-bias-slot">${renderTableBiasChip(bias,modelId,variable,cityId)}</span>`:''}</span>`;
}

function renderDetailedComparison(f,biases){
  const {t}=i18n(),mode=state.settings.detailViewMode||'DAILY',tab=state.settings.detailTab||'CONDITIONS',normals=state.normals[f.city.id]?.normals||null,tabs=[['CONDITIONS',t('conditions')],['TEMPERATURE',t('temperature')],['PRECIPITATION',t('precipitation')],['WIND',t('wind')]];
  return `<section class="section" id="details"><div class="section-card detailed-card"><div class="section-head detailed-section-head"><div><h2>${esc(t('detailedComparison'))}</h2><p>${esc(t('webDetailedDesc'))}</p></div><div class="section-actions detailed-export-actions"><button class="btn subtle" data-export-format="csv">${esc(t('exportCsv'))}</button><button class="btn subtle" data-export-format="json">${esc(t('exportJson'))}</button></div></div><div class="comparison-toolbar"><div class="segmented">${[['DAILY',t('daily')],['HOURLY',t('hourly')]].map(([id,l])=>`<button class="seg-btn ${mode===id?'active':''}" data-detail-mode="${id}">${esc(l)}</button>`).join('')}</div><div class="segmented">${tabs.map(([id,l])=>`<button class="seg-btn ${tab===id?'active':''}" data-detail-tab="${id}">${esc(l)}</button>`).join('')}</div></div>${renderTargetedModelComparison(f,tab,mode)}${renderTableLegend(tab,mode,normals)}${mode==='DAILY'?renderDailyTable(f,tab,biases,normals):renderHourlyTable(f,tab,biases)}</div></section>`;
}

function renderTargetedModelComparison(f,tab,mode){
  if(!lazyFeatures.comparison){void loadFeature('comparison').then(()=>{if(state.route.name==='city'&&state.forecasts[state.route.id]===f)rerenderCitySectionOrPage('details');});return `<div class="feature-inline-loading"><span class="loader small"></span>${esc(i18n().t('loadingComparisonModule'))}</div>`;}
  return lazyFeatures.comparison.renderTargetedModelComparison(f,tab,mode,comparisonRenderContext());
}

function csvCell(v){const text=v==null?'':String(v);return /[";,\n]/.test(text)?`"${text.replace(/"/g,'""')}"`:text;}
function downloadText(filename,text,type){
  try{const blob=new Blob([text],{type}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=filename;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);toast(i18n().t('exportPrepared',{file:filename}),{type:'success',title:i18n().t('export')});return true;}catch(err){toast(i18n().t('exportImpossible',{error:humanError(err)}),{type:'error',title:i18n().t('export')});return false;}
}
function buildExportRows(cityId){
  const f=state.forecasts[cityId];if(!f)return [];
  const mode=state.settings.detailViewMode||'DAILY',biases=cachedBiases(f,state.bias[cityId]||{forecasts:[],observations:[]},cityToday(f.city.timezone)),rows=[],bands=Object.fromEntries(['TEMPERATURE','PRECIPITATION','WIND'].map(metric=>[metric,cachedBand(f,metric,168)])),bandMaps=Object.fromEntries(Object.entries(bands).map(([metric,list])=>[metric,new Map(list.map(b=>[Number.isFinite(b.epochMs)?b.epochMs:b.timestamp,b.percent]))]));
  const anchorLocal=roundedHourLocal(f.city.timezone),anchorEpoch=zonedLocalTimestampEpoch(anchorLocal,f.city.timezone,Date.now());
  for(const modelId of visibleModelIds(f)){
    const s=f.seriesByModel[modelId],m=getModel(modelId);
    if(mode==='HOURLY'){
      const epochs=Array.isArray(s.hourly.timestampEpochMs)&&s.hourly.timestampEpochMs.length===s.hourly.timestamps.length?s.hourly.timestampEpochMs:zonedTimestampEpochs(s.hourly.timestamps,f.city.timezone),indices=s.hourly.timestamps.map((ts,i)=>({ts,i,epochMs:epochs[i]})).filter(x=>Number.isFinite(x.epochMs)&&x.epochMs>=anchorEpoch).slice(0,168);
      for(const {ts,i,epochMs} of indices)rows.push({time:ts,epochMs,modelId,model:m?.name||modelId,temperature:s.hourly.temperature2m[i],apparentTemperature:s.hourly.apparentTemperature?.[i]??null,precipitation:s.hourly.precipitation[i],precipProbability:s.hourly.precipitationProbability[i],wind:s.hourly.windSpeed10m[i],gust:s.hourly.windGusts10m[i],condition:fromWmoCode(s.hourly.weatherCode[i]),temperatureAgreement:bandMaps.TEMPERATURE.get(epochMs)??bandMaps.TEMPERATURE.get(ts),precipitationAgreement:bandMaps.PRECIPITATION.get(epochMs)??bandMaps.PRECIPITATION.get(ts),windAgreement:bandMaps.WIND.get(epochMs)??bandMaps.WIND.get(ts),temperatureBias:biases?.[modelId]?.TEMPERATURE?.meanBias,precipitationBias:biases?.[modelId]?.PRECIPITATION?.meanBias,windBias:biases?.[modelId]?.WIND_SPEED?.meanBias});
    }else{
      for(let i=0;i<s.daily.dates.length;i++){const date=s.daily.dates[i],conf=dayConfidence(f,date),status=metric=>s.daily.completeness?.[metric]?.[i]?.status||'UNKNOWN';rows.push({time:date,modelId,model:m?.name||modelId,tempMin:s.daily.tempMin[i],tempMax:s.daily.tempMax[i],apparentTempMin:s.daily.apparentTempMin?.[i]??null,apparentTempMax:s.daily.apparentTempMax?.[i]??null,precipitation:s.daily.precipitationSum[i],precipProbability:s.daily.precipitationProbabilityMax[i],wind:s.daily.windSpeedMax[i],gust:s.daily.windGustsMax[i],condition:dailyCondition(s,date).condition,temperatureCompleteness:status('temperature'),precipitationCompleteness:status('precipitation'),windCompleteness:status('wind'),conditionCompleteness:status('condition'),agreement:conf?.overallPercent,temperatureAgreement:conf?.tempMax?.percent,precipitationAgreement:conf?.precipitation?.percent,windAgreement:conf?.windMax?.percent,temperatureBias:biases?.[modelId]?.TEMPERATURE?.meanBias,precipitationBias:biases?.[modelId]?.PRECIPITATION?.meanBias,windBias:biases?.[modelId]?.WIND_SPEED?.meanBias});}
    }
  }
  return rows;
}
function exportCityData(cityId,format){
  const city=state.cities.find(c=>c.id===cityId),f=state.forecasts[cityId];if(!city||!f){toast(i18n().t('nothingToExport'),{type:'warning',title:i18n().t('export')});return;}const rows=buildExportRows(cityId),stamp=new Date().toISOString().slice(0,10),base=`meteocompare-${city.name.toLowerCase().replace(/[^a-z0-9]+/gi,'-')}-${stamp}`;
  if(format==='json'){const payload={exportedAt:new Date().toISOString(),city,view:{mode:state.settings.detailViewMode,tab:state.settings.detailTab,metric:state.settings.confidenceMetric,horizon:state.settings.chartHorizon,compareModels:state.compareModelIds},forecast:f,agreement:{temperature:cachedBand(f,'TEMPERATURE',168),precipitationProbability:cachedBand(f,'PRECIPITATION_PROBABILITY',168),precipitation:cachedBand(f,'PRECIPITATION',168),cloud:cachedBand(f,'CLOUD',168),wind:cachedBand(f,'WIND',168),gust:cachedBand(f,'GUST',168)},bias:state.bias[cityId],rows};if(downloadText(`${base}.json`,JSON.stringify(payload,null,2),'application/json;charset=utf-8'))void trackAnalyticsEvent('Data Exported',state.route,{format});return;}
  const keys=[...new Set(rows.flatMap(r=>Object.keys(r)))],csv=[keys.map(csvCell).join(';'),...rows.map(r=>keys.map(k=>csvCell(r[k])).join(';'))].join('\n');if(downloadText(`${base}.csv`,csv,'text/csv;charset=utf-8'))void trackAnalyticsEvent('Data Exported',state.route,{format});
}

function seriesIndexes(series){
  let cached=seriesIndexCache.get(series);
  if(!cached){const ts=series.hourly.timestamps||[],epochs=Array.isArray(series.hourly.timestampEpochMs)&&series.hourly.timestampEpochMs.length===ts.length?series.hourly.timestampEpochMs:[];cached={hourly:new Map(ts.map((value,i)=>[value,i])),hourlyEpoch:new Map(epochs.map((value,i)=>[value,i]).filter(([value])=>Number.isFinite(value))),daily:new Map(series.daily.dates.map((date,i)=>[date,i]))};seriesIndexCache.set(series,cached);}
  return cached;
}
function visibleModelIds(f){const c=viewCache(f);if(!c.visibleModelIds)c.visibleModelIds=Object.keys(f.seriesByModel||{}).sort((a,b)=>(getModel(a)?.resolutionKm||999)-(getModel(b)?.resolutionKm||999));return c.visibleModelIds;}
function forecastDateCellParts(date,locale=i18n().locale){
  const d=new Date(`${date}T12:00:00Z`);
  try{return {weekdayDay:formatDateTime(d,{weekday:'short',day:'numeric',timeZone:'UTC'},locale),day:formatDateTime(d,{day:'numeric',timeZone:'UTC'},locale),month:formatDateTime(d,{month:'short',timeZone:'UTC'},locale)};}
  catch{return {weekdayDay:String(date||'').slice(5),day:String(date||'').slice(8,10),month:String(date||'').slice(5,7)};}
}

function renderDailyTable(f,tab,biases,normals=null){
  const {t}=i18n(),ids=visibleModelIds(f),today=cityToday(f.city.timezone),dates=[...new Set(ids.flatMap(id=>f.seriesByModel[id].daily.dates))].filter(d=>d>=today).sort().slice(0,7);
  return `<div class="table-wrap"><table class="forecast-table"><thead><tr><th>${esc(t('day'))}</th>${ids.map(id=>{const m=getModel(id);return `<th title="${m?.family||''} · ${Number.isFinite(m?.resolutionKm)?modelResolutionLabel(m.resolutionKm):'?'}">${renderForecastModelHeader(id,tab,biases,f.city.id||state.route.id,true)}</th>`;}).join('')}</tr></thead><tbody>${dates.map(date=>{const parts=forecastDateCellParts(date);return `<tr class="${date===today?'current':''}"><td><strong class="forecast-date-primary">${esc(parts.weekdayDay)}</strong><span class="forecast-date-month">${esc(parts.month)}</span>${date===today?`<span class="cell-sub">${esc(t('currentDay'))}</span>`:''}</td>${ids.map(id=>renderDailyCell(f.seriesByModel[id],date,tab,biases?.[id],normals?.[date.slice(5)])).join('')}</tr>`;}).join('')}</tbody></table></div>`;
}

function dailyCellCompleteness(s,i,tab){const metric=tab==='TEMPERATURE'?'temperature':tab==='PRECIPITATION'?'precipitation':tab==='WIND'?'wind':'condition';return s?.daily?.completeness?.[metric]?.[i]||null;}
function dailyPartialNote(info){if(info?.status!=='PARTIAL')return '';const {t}=i18n(),available=Number(info.availableHours)||0,expected=Number(info.expectedHours)||24;return `<span class="cell-sub partial-day-note" title="${attr(t('partialDayValueTitle',{available,expected}))}">◐ ${esc(t('partialDayValue',{available,expected}))}</span>`;}

function renderDailyCell(s,date,tab,modelBias,normal=null){
  const i=seriesIndexes(s).daily.get(date)??-1;if(i<0)return '<td class="no-data">—</td>';const partial=dailyPartialNote(dailyCellCompleteness(s,i,tab));
  if(tab==='CONDITIONS'){const x=dailyCondition(s,date),ci=localizedConditionInfo(x.condition),prob=s.daily.precipitationProbabilityMax[i],cloud=dailyCloudCoverMean(s,date);const isWet=['RAIN','RAIN_SHOWERS','THUNDERSTORM','FREEZING_RAIN','SNOW','SNOW_SHOWERS'].includes(x.condition),isSky=['CLEAR','MAINLY_CLEAR','PARTLY_CLOUDY','OVERCAST'].includes(x.condition);const badge=isWet?(Number.isFinite(prob)?`${weatherIcons.renderMetric('precipitation',{size:'micro'})} ${prob}%`:null):(isSky&&Number.isFinite(cloud)?`${weatherIcons.renderMetric('cloud',{size:'micro'})} ${cloud}%`:null);return `<td title="${esc(ci.label)}${x.inferred?' · '+i18n().t('conditionInferred'):''}">${conditionMarkup(x.condition,'small',x.inferred)}<span class="condition-label">${esc(ci.label)}</span>${badge?`<span class="cell-sub weather-cell-meta">${badge}</span>`:''}${partial}</td>`;}
  if(tab==='TEMPERATURE'){const max=s.daily.tempMax[i],min=s.daily.tempMin[i];const maxClass=temperatureNormalClass(max,normal?.tempMaxNormal),minClass=temperatureNormalClass(min,normal?.tempMinNormal);return `<td class="normal-temp-cell"><span class="${maxClass}">${Number.isFinite(max)?fmt(unitValue('temperature',max),1)+'°':'—'}</span><span class="temp-separator"> / </span><span class="${minClass}">${Number.isFinite(min)?fmt(unitValue('temperature',min),1)+'°':'—'}</span><span class="cell-sub apparent-table-value" title="${attr(i18n().t('apparentTemperature'))}">${esc(i18n().t('apparentTemperatureShort'))} ${esc(apparentDailyText(s.daily.apparentTempMin?.[i],s.daily.apparentTempMax?.[i]))}</span>${partial}</td>`;}
  if(tab==='PRECIPITATION'){const p=s.daily.precipitationSum[i],prob=s.daily.precipitationProbabilityMax[i];const style=Number.isFinite(p)?dailyIntensityStyle('PRECIPITATION',p):'';return `<td class="heatmap-data-cell" ${style}>${Number.isFinite(p)?measurement('precipitation',p):'—'}${Number.isFinite(prob)?`<span class="cell-sub" title="${attr(i18n().t('maxProbabilityTitle'))}">${esc(i18n().t('maxProbability',{value:prob}))}</span>`:''}${partial}</td>`;}
  const w=s.daily.windSpeedMax[i],g=s.daily.windGustsMax[i],dir=s.daily.windDirection10mDominant[i],arrow=windArrow(dir,w);const style=Number.isFinite(w)?dailyIntensityStyle('WIND',w):'';return `<td class="heatmap-data-cell" ${style}>${Number.isFinite(w)?measurement('wind',w,{compact:true}):'—'} ${arrow?`<span class="wind-arrow" style="transform:rotate(${arrow.deg}deg)">${arrow.char}</span>`:''}${Number.isFinite(dir)?`<span class="cell-sub">${esc(localizedWindDirection(dir))}${Number.isFinite(g)?` · ${esc(i18n().t('gustAbbr'))} ${measurement('wind',g,{compact:true})}`:''}</span>`:''}${partial}</td>`;
}

function temperatureNormalClass(value,normal){if(!Number.isFinite(value)||!Number.isFinite(normal))return 'temp-normal';const d=value-normal;return d>2?'temp-above':d<-2?'temp-below':'temp-normal';}

function renderHourlyTable(f,tab,biases){
  const {t}=i18n(),ids=visibleModelIds(f),anchorLocal=roundedHourLocal(f.city.timezone),anchorEpoch=zonedLocalTimestampEpoch(anchorLocal,f.city.timezone,Date.now()),rowByEpoch=new Map();
  for(const id of ids){const h=f.seriesByModel[id].hourly,timestamps=h.timestamps||[],epochs=Array.isArray(h.timestampEpochMs)&&h.timestampEpochMs.length===timestamps.length?h.timestampEpochMs:zonedTimestampEpochs(timestamps,f.city.timezone);timestamps.forEach((ts,i)=>{const epochMs=epochs[i];if(Number.isFinite(epochMs)&&epochMs>=anchorEpoch&&!rowByEpoch.has(epochMs))rowByEpoch.set(epochMs,{ts,epochMs});});}
  const rows=[...rowByEpoch.values()].sort((a,b)=>a.epochMs-b.epochMs).slice(0,48),targetEpoch=rows[0]?.epochMs??null;
  return `<div class="table-wrap"><table class="forecast-table"><thead><tr><th>${esc(t('hour'))}</th>${ids.map(id=>`<th>${renderForecastModelHeader(id,tab,biases,f.city.id||state.route.id,false)}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>{const parts=forecastDateCellParts(row.ts.slice(0,10));return `<tr class="${row.epochMs===targetEpoch?'current':''}"><td><strong class="forecast-date-primary">${esc(parts.day)}</strong><span class="forecast-date-month">${esc(parts.month)}</span><span class="forecast-date-time">${esc(timeLabel(row.ts))}</span>${row.epochMs===targetEpoch?`<span class="forecast-date-now">${esc(t('nowSuffix'))}</span>`:''}</td>${ids.map(id=>renderHourlyCell(f.seriesByModel[id],row,tab)).join('')}</tr>`;}).join('')}</tbody></table></div>`;
}

function renderHourlyCell(s,row,tab){
  const indexes=seriesIndexes(s),i=Number.isFinite(row?.epochMs)&&indexes.hourlyEpoch.has(row.epochMs)?indexes.hourlyEpoch.get(row.epochMs):(indexes.hourly.get(row?.ts)??-1);if(i<0)return '<td class="no-data">—</td>';
  if(tab==='CONDITIONS'){const x=hourlyCondition(s,i),c=x.condition,ci=localizedConditionInfo(c),pp=s.hourly.precipitationProbability[i],cl=s.hourly.cloudCover[i];return `<td title="${c?esc(ci.label):''}${x.inferred?' · '+esc(i18n().t('conditionInferred')):''}">${c?conditionMarkup(c,'small',x.inferred,false,isNightAt(s,row.ts)):'—'}${c?`<span class="condition-label">${esc(ci.label)}</span>`:''}${Number.isFinite(pp)?`<span class="cell-sub weather-cell-meta">${weatherIcons.renderMetric('precipitation',{size:'micro'})} ${pp}%</span>`:Number.isFinite(cl)?`<span class="cell-sub weather-cell-meta">${weatherIcons.renderMetric('cloud',{size:'micro'})} ${cl}%</span>`:''}</td>`;}
  if(tab==='TEMPERATURE'){const v=s.hourly.temperature2m[i];return `<td class="heatmap-data-cell" ${Number.isFinite(v)?heatStyle('TEMPERATURE',v):''}>${Number.isFinite(v)?measurement('temperature',v,{digits:1}):'—'}<span class="cell-sub apparent-table-value" title="${attr(i18n().t('apparentTemperature'))}">${esc(i18n().t('apparentTemperatureShort'))} ${apparentTemperatureText(s.hourly.apparentTemperature?.[i])}</span></td>`;}
  if(tab==='PRECIPITATION'){const v=s.hourly.precipitation[i],pp=s.hourly.precipitationProbability[i];return `<td class="heatmap-data-cell" ${Number.isFinite(v)?heatStyle('PRECIPITATION',v):''}>${Number.isFinite(v)?measurement('precipitation',v):'—'}${Number.isFinite(pp)?`<span class="cell-sub">${pp}%</span>`:''}</td>`;}
  const w=s.hourly.windSpeed10m[i],g=s.hourly.windGusts10m[i],dir=s.hourly.windDirection10m[i],arrow=windArrow(dir,w);return `<td class="heatmap-data-cell" ${Number.isFinite(w)?heatStyle('WIND',w):''}>${Number.isFinite(w)?measurement('wind',w,{compact:true}):'—'} ${arrow?`<span class="wind-arrow" style="transform:rotate(${arrow.deg}deg)">${arrow.char}</span>`:''}${Number.isFinite(g)?`<span class="cell-sub">${esc(i18n().t('gustAbbr'))} ${measurement('wind',g,{compact:true})}</span>`:''}</td>`;
}


function biasVariableLabel(variable){const {t}=i18n();return variable==='TEMPERATURE'?t('temperature'):variable==='PRECIPITATION'?t('precipitation'):t('wind');}
function biasScale(variable){return variable==='TEMPERATURE'?{closeTolerance:1.5,maeScale:2.4,biasScale:1.2,spreadScale:3}:variable==='PRECIPITATION'?{closeTolerance:1,maeScale:3,biasScale:1.5,spreadScale:4}:{closeTolerance:5,maeScale:8,biasScale:5,spreadScale:10};}
function average(values){return values.length?values.reduce((a,b)=>a+b,0)/values.length:null;}
function sampleStdDev(values,mean){if(values.length<=1)return 0;return Math.sqrt(values.reduce((sum,v)=>sum+(v-mean)**2,0)/(values.length-1));}
function rawBiasSamples(cityId,modelId,variable,windowDays=30,leadDay=1){
  const city=state.cities.find(c=>c.id===cityId),source=state.bias[cityId]||{forecasts:[],observations:[]};if(!city||source.reference!==BIAS_REFERENCE_ID)return [];
  const today=cityToday(city.timezone),end=addDays(today,-BIAS_REFERENCE_LAG_DAYS),start=addDays(end,-windowDays+1),obs=new Map();
  for(const o of source.observations||[])if(o.variable===variable&&o.targetDate>=start&&o.targetDate<=end&&Number.isFinite(o.value))obs.set(o.targetDate,o.value);
  const forecastByDate=new Map();
  for(const f of source.forecasts||[]){const rowLead=Number.isInteger(f.leadDay)?f.leadDay:1;if(rowLead===leadDay&&f.modelId===modelId&&f.variable===variable&&f.targetDate>=start&&f.targetDate<=end&&Number.isFinite(f.value))forecastByDate.set(f.targetDate,f.value);}
  return [...forecastByDate].map(([date,forecast])=>({date,forecast,observation:obs.get(date)})).filter(x=>Number.isFinite(x.observation)).map(x=>({...x,error:x.forecast-x.observation})).sort((a,b)=>a.date.localeCompare(b.date));
}
function computeLocalReliability(variable,samples,windowDays=30){
  if(samples.length<BIAS_MIN_SAMPLES)return null;
  const errors=samples.map(x=>x.error),absErrors=errors.map(Math.abs),meanBias=average(errors),mae=average(absErrors),rmse=Math.sqrt(average(errors.map(x=>x*x))),stdDev=sampleStdDev(errors,meanBias),scale=biasScale(variable);
  const withinToleranceRate=absErrors.filter(x=>x<=scale.closeTolerance).length/errors.length;
  const overestimateRate=errors.filter(x=>x>0).length/errors.length,underestimateRate=errors.filter(x=>x<0).length/errors.length;
  const overToleranceOverestimateRate=errors.filter(x=>x>scale.closeTolerance).length/errors.length,underToleranceUnderestimateRate=errors.filter(x=>x<-scale.closeTolerance).length/errors.length;
  const expScore=(value,scaleValue)=>Math.exp(-Math.max(0,value)/scaleValue);
  const score=Math.max(0,Math.min(100,Math.round((expScore(mae,scale.maeScale)*.42+expScore(Math.abs(meanBias),scale.biasScale)*.20+expScore(stdDev,scale.spreadScale)*.16+withinToleranceRate*.17+Math.min(1,samples.length/windowDays)*.05)*100)));
  const level=score>=85?'EXCELLENT':score>=70?'GOOD':score>=50?'FAIR':'LIMITED';
  let recentMeanAbsoluteError=null,previousMeanAbsoluteError=null,trend='INSUFFICIENT_DATA';
  if(absErrors.length>=10){const recentCount=Math.min(7,Math.floor(absErrors.length/2)),previousCount=Math.min(recentCount,absErrors.length-recentCount);if(previousCount>=3){recentMeanAbsoluteError=average(absErrors.slice(-recentCount));previousMeanAbsoluteError=average(absErrors.slice(-(recentCount+previousCount),-recentCount));const meaningful=Math.max(scale.closeTolerance*.15,previousMeanAbsoluteError*.12);trend=recentMeanAbsoluteError<previousMeanAbsoluteError-meaningful?'IMPROVING':recentMeanAbsoluteError>previousMeanAbsoluteError+meaningful?'DECLINING':'STABLE';}}
  let precipitation=null;
  if(variable==='PRECIPITATION'){let hits=0,misses=0,falseAlarms=0,observedWetDays=0,forecastWetDays=0;const wetAmountErrors=[];for(const x of samples){const fw=isWetPrecipitation(x.forecast),ow=isWetPrecipitation(x.observation);if(fw)forecastWetDays++;if(ow)observedWetDays++;if(fw&&ow){hits++;wetAmountErrors.push(x.forecast-x.observation);}else if(fw&&!ow)falseAlarms++;else if(!fw&&ow)misses++;}let conditionalAmount=null;if(wetAmountErrors.length){const amountBias=average(wetAmountErrors),amountAbs=wetAmountErrors.map(Math.abs),amountMae=average(amountAbs),amountStdDev=sampleStdDev(wetAmountErrors,amountBias),amountWithin=amountAbs.filter(x=>x<=scale.closeTolerance).length/wetAmountErrors.length,amountScore=Math.max(0,Math.min(100,Math.round((expScore(amountMae,scale.maeScale)*.5+expScore(Math.abs(amountBias),scale.biasScale)*.22+expScore(amountStdDev,scale.spreadScale)*.18+amountWithin*.1)*100)));conditionalAmount={bias:amountBias,meanAbsoluteError:amountMae,standardDeviation:amountStdDev,sampleSize:wetAmountErrors.length,score:amountScore,condition:'FORECAST_AND_OBSERVED_WET'};}precipitation={hitRate:observedWetDays?hits/observedWetDays:null,falseAlarmRate:forecastWetDays?falseAlarms/forecastWetDays:null,missedEventRate:observedWetDays?misses/observedWetDays:null,hitCount:hits,falseAlarmCount:falseAlarms,missedEventCount:misses,observedWetDays,forecastWetDays,conditionalAmount};}
  return {variable,score,level,meanBias,meanAbsoluteError:mae,rootMeanSquareError:rmse,standardDeviation:stdDev,withinToleranceRate,overestimateRate,underestimateRate,closeRate:withinToleranceRate,overToleranceOverestimateRate,underToleranceUnderestimateRate,closeTolerance:scale.closeTolerance,sampleSize:samples.length,windowDays,recentMeanAbsoluteError,previousMeanAbsoluteError,trend,precipitation};
}
function biasHistoriesByModel(cityId,variable,leadDay=1){
  const source=state.bias[cityId]||{forecasts:[]};const ids=[...new Set((source.forecasts||[]).filter(x=>x.variable===variable).map(x=>x.modelId))].filter(id=>Boolean(getModel(id)));
  return Object.fromEntries(ids.map(id=>[id,rawBiasSamples(cityId,id,variable,30,leadDay)]).filter(([,samples])=>samples.length));
}

function comparableBiasCohort(histories,minimumSamples=BIAS_MIN_SAMPLES){
  const entries=Object.entries(histories).filter(([,samples])=>samples.length>=minimumSamples).sort(([a],[b])=>a.localeCompare(b));if(entries.length<2)return null;
  let best=null;
  const better=(ids,dates)=>{if(ids.length<2||dates.size<minimumSamples)return;const key=ids.join('|');if(!best||ids.length>best.ids.length||(ids.length===best.ids.length&&dates.size>best.dates.size)||(ids.length===best.ids.length&&dates.size===best.dates.size&&key<best.key))best={ids:[...ids],dates:new Set(dates),key};};
  const visit=(index,ids,common)=>{
    if(ids.length+(entries.length-index)<(best?.ids.length||2))return;
    if(ids.length>=2&&common)better(ids,common);
    if(index>=entries.length)return;
    const [id,samples]=entries[index],dateSet=new Set(samples.map(x=>x.date));
    const nextCommon=common?new Set([...common].filter(d=>dateSet.has(d))):dateSet;
    if(nextCommon.size>=minimumSamples)visit(index+1,[...ids,id],nextCommon);
    visit(index+1,ids,common);
  };
  visit(0,[],null);return best;
}
function computeMultiModelBiasBaseline(variable,histories,cohort){
  if(!cohort)return null;const byModel=Object.fromEntries(cohort.ids.map(id=>[id,new Map((histories[id]||[]).map(x=>[x.date,x]))]));const samples=[];
  for(const date of [...cohort.dates].sort()){const rows=cohort.ids.map(id=>byModel[id].get(date)).filter(Boolean);if(rows.length<2)continue;samples.push({date,forecast:average(rows.map(x=>x.forecast)),observation:average(rows.map(x=>x.observation))});}
  return computeLocalReliability(variable,samples.map(x=>({...x,error:x.forecast-x.observation})),30);
}
function buildBiasSelectionWeb(cityId,modelId,variable){
  const histories=biasHistoriesByModel(cityId,variable),sourceSamples=histories[modelId]||rawBiasSamples(cityId,modelId,variable),cohort=comparableBiasCohort(histories);
  const comparable=Boolean(cohort?.ids.includes(modelId));const samples=comparable?sourceSamples.filter(x=>cohort.dates.has(x.date)):sourceSamples;const reliability=computeLocalReliability(variable,samples,30);
  if(!reliability)return {ready:false,samples,sourceSamples,cohort};
  let rank=null,ranking=[];
  if(comparable){ranking=cohort.ids.map(id=>{const rows=(histories[id]||[]).filter(x=>cohort.dates.has(x.date));return {modelId:id,reliability:computeLocalReliability(variable,rows,30)};}).filter(x=>x.reliability).sort((a,b)=>b.reliability.score-a.reliability.score||a.reliability.meanAbsoluteError-b.reliability.meanAbsoluteError||(getModel(a.modelId)?.name||a.modelId).localeCompare(getModel(b.modelId)?.name||b.modelId));const index=ranking.findIndex(x=>x.modelId===modelId);if(index>=0)rank={rank:index+1,modelCount:ranking.length};}
  return {ready:true,samples,reliability,rank,ranking,baseline:computeMultiModelBiasBaseline(variable,histories,comparable?cohort:null),cohort};
}
function reliabilityLevelLabel(level){const {t}=i18n();return t({EXCELLENT:'reliabilityExcellent',GOOD:'reliabilityGood',FAIR:'reliabilityFair',LIMITED:'reliabilityLimited'}[level]||'reliabilityLimited');}

function reliabilityLevelClass(level){return level==='EXCELLENT'?'high':level==='GOOD'?'high':level==='FAIR'?'medium':'low';}
function biasTrendLabel(r){const {t}=i18n();return t(r.trend==='IMPROVING'?'trendImproving':r.trend==='DECLINING'?'trendDeclining':r.trend==='STABLE'?'trendStable':'trendInsufficient');}

function formatBiasValue(value,variable,d=1){return `${fmt(biasDisplayValue(value,variable),d)}${biasUnit(variable)}`;}
function formatSignedBias(value,variable){return `${value>0?'+':''}${fmt(biasDisplayValue(value,variable),1)}${biasUnit(variable)}`;}
function biasDirectionText(r){const {t}=i18n();if(Math.abs(r.meanBias)<.05)return t('biasCalibrated');return t(r.meanBias>0?'biasOverestimate':'biasUnderestimate');}

function biasFullDateLabel(date,withWeekday=false){
  const value=new Date(`${date}T12:00:00Z`);if(Number.isNaN(value.getTime()))return date;
  return formatDateTime(value,{...(withWeekday?{weekday:'long'}:{}),day:'2-digit',month:'short',year:'numeric',timeZone:'UTC'});
}

function renderBiasTrendChart(samples,variable){
  const {t}=i18n();if(samples.length<4)return `<div class="banner info">${esc(t('insufficientRecentComparison'))}</div>`;
  const rows=samples.slice(-Math.min(14,samples.length)),offset=samples.length-rows.length,absolute=samples.map(s=>Math.abs(biasDisplayValue(s.error,variable))),daily=rows.map(s=>Math.abs(biasDisplayValue(s.error,variable))),rolling=rows.map((_,i)=>{const absoluteIndex=offset+i;return absoluteIndex>=6?average(absolute.slice(absoluteIndex-6,absoluteIndex+1)):null;}),all=[...daily,...rolling].filter(Number.isFinite),unit=biasUnit(variable).trim(),digits=variable==='PRECIPITATION'?unitPrecision('precipitation'):1;
  const width=720,height=260,pad={l:54,r:18,t:24,b:50},scale=chartScale(all,{includeZero:true,ticks:5,minSpan:variable==='TEMPERATURE'?unitValue('temperatureDelta',1):variable==='PRECIPITATION'?unitValue('precipitation',.5):unitValue('wind',3),padding:.08}),x=i=>pad.l+i*(width-pad.l-pad.r)/Math.max(1,rows.length-1),y=v=>pad.t+(scale.max-v)*(height-pad.t-pad.b)/(scale.max-scale.min);
  const yGrid=scale.ticks.map(value=>`<line class="bias-chart-grid" x1="${pad.l}" y1="${y(value)}" x2="${width-pad.r}" y2="${y(value)}"/><text class="bias-chart-axis" x="${pad.l-9}" y="${y(value)+4}" text-anchor="end">${fmt(value,digits)}</text>`).join('');
  const tickIdx=chartTickIndices(rows.length,4),xGrid=tickIdx.map((i,pos)=>{const anchor=pos===0?'start':pos===tickIdx.length-1?'end':'middle';return `<line class="bias-chart-grid vertical" x1="${x(i)}" y1="${pad.t}" x2="${x(i)}" y2="${height-pad.b}"/><text class="bias-chart-axis bias-date-axis" x="${x(i)}" y="${height-16}" text-anchor="${anchor}">${esc(biasFullDateLabel(rows[i].date))}</text>`;}).join('');
  const dailyPts=daily.map((v,i)=>[x(i),y(v)]),rollingPts=rolling.map((v,i)=>Number.isFinite(v)?[x(i),y(v)]:null),dots=daily.map((v,i)=>`<circle class="bias-trend-point" cx="${x(i)}" cy="${y(v)}" r="3.2"><title>${esc(biasFullDateLabel(rows[i].date,true))} · ${esc(t('biasDailyAbsoluteError'))} ${fmt(v,digits)} ${unit}</title></circle>`).join('');
  const hoverValues=[daily.map(v=>Number.isFinite(v)?v:null),rolling.map(v=>Number.isFinite(v)?v:null)],hoverMarkers=`<circle class="chart-hover-marker" data-hover-marker="0" style="--series:var(--muted)" cx="${pad.l}" cy="${pad.t}" r="5"/><circle class="chart-hover-marker" data-hover-marker="1" style="--series:var(--primary)" cx="${pad.l}" cy="${pad.t}" r="5"/>`;
  const legend=`<div class="chart-legend bias-interactive-legend"><span data-hover-series="0"><i class="legend-line bias-trend-daily"></i>${esc(t('biasDailyAbsoluteError'))}<strong class="bias-legend-live"><em data-hover-value>—</em></strong></span><span data-hover-series="1"><i class="legend-line bias-trend-rolling"></i>${esc(t('biasRollingMae7d'))}<strong class="bias-legend-live"><em data-hover-value>—</em></strong></span></div>`;
  return `<div class="bias-trend-chart-shell chart-pro hover-chart-shell">${legend}<svg class="bias-trend-chart" data-hover-chart="bias-trend" data-hover-keys="${attr(JSON.stringify(rows.map(r=>r.date)))}" data-hover-values="${attr(JSON.stringify(hoverValues))}" data-hover-mode="DAILY" data-hover-date-style="FULL_DATE" data-hover-unit="${attr(unit)}" data-hover-digits="${digits}" data-plot-left="${pad.l}" data-plot-right="${width-pad.r}" data-plot-top="${pad.t}" data-plot-bottom="${height-pad.b}" data-scale-min="${scale.min}" data-scale-max="${scale.max}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${attr(t('recentEvolution'))}"><rect class="chart-plot-bg" x="${pad.l}" y="${pad.t}" width="${width-pad.l-pad.r}" height="${height-pad.t-pad.b}" rx="9"/>${yGrid}${xGrid}<text class="chart-axis-unit" x="${pad.l}" y="${pad.t-9}">${esc(unit)}</text><path class="bias-trend-error-line" d="${svgLinePath(dailyPts)}"/><path class="bias-trend-mae-line" d="${svgLinePath(rollingPts)}"/>${dots}<line class="chart-hover-crosshair" data-hover-crosshair x1="${pad.l}" x2="${pad.l}" y1="${pad.t}" y2="${height-pad.b}"/>${hoverMarkers}</svg><div class="chart-hover-status" data-hover-status>${esc(t('chartHoverHint'))}</div></div>`;
}

function renderBiasHistoryChart(samples,variable){
  const {t}=i18n();if(samples.length<2)return `<div class="empty-state compact">${esc(t('biasNoHistory'))}</div>`;
  const displaySamples=samples.map(row=>({...row,forecast:biasDisplayValue(row.forecast,variable,{absolute:true}),observation:biasDisplayValue(row.observation,variable,{absolute:true}),displayError:biasDisplayValue(row.forecast-row.observation,variable)}));
  const width=980,height=350,pad={l:64,r:24,t:30,b:60},unit=biasUnit(variable).trim(),digits=variable==='PRECIPITATION'?unitPrecision('precipitation'):variable==='TEMPERATURE'?1:0,values=displaySamples.flatMap(x=>[x.forecast,x.observation]),scale=chartScale(values,{includeZero:variable!=='TEMPERATURE',ticks:6,minSpan:variable==='TEMPERATURE'?unitValue('temperatureDelta',2):variable==='PRECIPITATION'?unitValue('precipitation',1):unitValue('wind',5),padding:.07}),x=i=>pad.l+i*(width-pad.l-pad.r)/Math.max(1,displaySamples.length-1),y=v=>pad.t+(scale.max-v)*(height-pad.t-pad.b)/(scale.max-scale.min);
  const yGrid=scale.ticks.map(value=>`<line class="bias-chart-grid" x1="${pad.l}" y1="${y(value)}" x2="${width-pad.r}" y2="${y(value)}"/><text class="bias-chart-axis" x="${pad.l-10}" y="${y(value)+4}" text-anchor="end">${fmt(value,digits)}</text>`).join(''),tickIdx=chartTickIndices(displaySamples.length,5),xGrid=tickIdx.map((i,pos)=>{const anchor=pos===0?'start':pos===tickIdx.length-1?'end':'middle';return `<line class="bias-chart-grid vertical" x1="${x(i)}" y1="${pad.t}" x2="${x(i)}" y2="${height-pad.b}"/><text class="bias-chart-axis bias-date-axis" x="${x(i)}" y="${height-17}" text-anchor="${anchor}">${esc(biasFullDateLabel(displaySamples[i].date))}</text>`;}).join('');
  const forecastPts=displaySamples.map((row,i)=>[x(i),y(row.forecast)]),observationPts=displaySamples.map((row,i)=>[x(i),y(row.observation)]),connectors=displaySamples.map((row,i)=>{const error=row.displayError,cls=Math.abs(error)<=.0001?'neutral':error>0?'over':'under';return `<line class="bias-error-connector ${cls}" x1="${x(i)}" y1="${y(row.forecast)}" x2="${x(i)}" y2="${y(row.observation)}"><title>${esc(biasFullDateLabel(row.date,true))} · ${esc(t('chartError'))} ${error>0?'+':''}${fmt(error,digits)} ${unit}</title></line>`;}).join(''),dots=displaySamples.map((row,i)=>`<circle class="bias-point observation" cx="${x(i)}" cy="${y(row.observation)}" r="4"><title>${esc(biasFullDateLabel(row.date,true))} · ${esc(t('observation'))} ${fmt(row.observation,digits)} ${unit}</title></circle><circle class="bias-point forecast" cx="${x(i)}" cy="${y(row.forecast)}" r="4"><title>${esc(biasFullDateLabel(row.date,true))} · ${esc(t('forecastD1'))} ${fmt(row.forecast,digits)} ${unit}</title></circle>`).join('');
  const errors=displaySamples.map(row=>Math.abs(row.displayError)),gaps=displaySamples.map(row=>row.displayError),mae=errors.reduce((a,v)=>a+v,0)/errors.length,last=displaySamples.at(-1),lastError=last.displayError,hoverValues=[displaySamples.map(row=>row.forecast),displaySamples.map(row=>row.observation)],hoverMarkers=`<circle class="chart-hover-marker" data-hover-marker="0" style="--series:var(--primary)" cx="${pad.l}" cy="${pad.t}" r="5"/><circle class="chart-hover-marker" data-hover-marker="1" style="--series:var(--text)" cx="${pad.l}" cy="${pad.t}" r="5"/>`;
  return `<div class="bias-chart-shell chart-pro hover-chart-shell"><div class="chart-pro-head"><div class="chart-stat"><span>${esc(t('biasMae'))}</span><strong>${fmt(mae,digits)} ${unit}</strong></div><div class="chart-stat"><span>${esc(t('chartLastGap'))}</span><strong class="${lastError>0?'chart-over':lastError<0?'chart-under':''}">${lastError>0?'+':''}${fmt(lastError,digits)} ${unit}</strong></div><div class="chart-stat compact"><span>${esc(t('biasSamples',{count:displaySamples.length}))}</span></div></div><div class="chart-legend bias-interactive-legend"><span data-hover-series="0"><i class="legend-line bias-forecast"></i>${esc(t('forecastD1'))}<strong class="bias-legend-live"><em data-hover-value>—</em></strong></span><span data-hover-series="1"><i class="legend-line bias-observation"></i>${esc(t('observation'))}<strong class="bias-legend-live"><em data-hover-value>—</em></strong></span><span><i class="legend-line bias-gap"></i>${esc(t('chartForecastObservationGap'))}<strong class="bias-legend-live"><em data-bias-hover-gap>—</em></strong></span></div><svg class="bias-chart" data-hover-chart="bias-history" data-hover-keys="${attr(JSON.stringify(displaySamples.map(row=>row.date)))}" data-hover-values="${attr(JSON.stringify(hoverValues))}" data-hover-gaps="${attr(JSON.stringify(gaps))}" data-hover-mode="DAILY" data-hover-date-style="FULL_DATE" data-hover-unit="${attr(unit)}" data-hover-digits="${digits}" data-plot-left="${pad.l}" data-plot-right="${width-pad.r}" data-plot-top="${pad.t}" data-plot-bottom="${height-pad.b}" data-scale-min="${scale.min}" data-scale-max="${scale.max}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${attr(`${t('biasHistoryTitle')} · ${biasVariableLabel(variable)}`)}"><rect class="chart-plot-bg" x="${pad.l}" y="${pad.t}" width="${width-pad.l-pad.r}" height="${height-pad.t-pad.b}" rx="9"/>${yGrid}${xGrid}<text class="chart-axis-unit" x="${pad.l}" y="${pad.t-11}">${esc(unit)}</text>${connectors}<path class="bias-chart-observation" d="${svgLinePath(observationPts)}"/><path class="bias-chart-forecast" d="${svgLinePath(forecastPts)}"/>${dots}<line class="chart-hover-crosshair" data-hover-crosshair x1="${pad.l}" x2="${pad.l}" y1="${pad.t}" y2="${height-pad.b}"/>${hoverMarkers}</svg><div class="chart-hover-status" data-hover-status>${esc(t('chartHoverHint'))}</div></div>`;
}

function renderPrecipitationDiagnostics(r){const {t}=i18n(),p=r.precipitation;if(!p)return '';const rate=v=>Number.isFinite(v)?`${Math.round(v*100)} %`:'—';return `<section class="bias-panel"><div class="bias-panel-head"><h2>${esc(t('rainDiagnostics'))}</h2><p>${esc(t('wetDayThreshold',{value:measurement('precipitation',.1)}))}</p></div><div class="bias-metrics-grid bias-metrics-three"><div class="bias-metric"><span>${esc(t('detectionRate'))}</span><strong>${rate(p.hitRate)}</strong><small>${esc(t('detectionsCount',{hits:p.hitCount,wet:p.observedWetDays}))}</small></div><div class="bias-metric"><span>${esc(t('falseAlarms'))}</span><strong>${rate(p.falseAlarmRate)}</strong><small>${esc(t('falseAlarmsCount',{falseCount:p.falseAlarmCount,forecastWet:p.forecastWetDays}))}</small></div><div class="bias-metric"><span>${esc(t('missedEvents'))}</span><strong>${rate(p.missedEventRate)}</strong><small>${esc(t('missedCount',{missed:p.missedEventCount}))}</small></div></div></section>`;}

function renderBiasDetailPage(route){
  ensureCityAnalysisLoaded(route.id);
  const {t}=i18n(),city=state.cities.find(c=>c.id===route.id),model=getModel(route.modelId),variable=['TEMPERATURE','PRECIPITATION','WIND_SPEED'].includes(route.variable)?route.variable:null;if(!city||!model||!variable)return `<main class="page"><div class="empty-state"><h2>${esc(t('biasNotFound'))}</h2><button class="btn" data-action="back">${esc(t('back'))}</button></div></main>`;
  const selection=buildBiasSelectionWeb(city.id,model.id,variable),source=state.bias[city.id]||{},updated=source.updatedAt?relativeAge(new Date(source.updatedAt).toISOString(),i18n().locale):t('never'),heading=`${model.name} · ${biasVariableLabel(variable)}`;
  if(model.supportsDay1Bias===false)return `<main class="page bias-page"><section class="bias-page-header"><div><div class="eyebrow">${esc(t('biasPageEyebrow'))}</div><h1>${esc(heading)}</h1><p>${esc(city.name)}</p></div></section><section class="bias-panel bias-empty-panel"><div><h2>${esc(t('day1BiasUnavailable'))}</h2><p>${esc(t('day1BiasUnavailableHelp'))}</p></div></section></main>`;
  if(!selection.ready)return `<main class="page bias-page"><section class="bias-page-header"><div><div class="eyebrow">${esc(t('biasPageEyebrow'))}</div><h1>${esc(heading)}</h1><p>${esc(city.name)} · ${esc(t('localHistory30'))}</p></div></section><section class="bias-panel bias-empty-panel"><div class="bias-progress-ring">${selection.samples.length}<small>/14</small></div><div><h2>${esc(t('biasPendingTitle'))}</h2><p>${esc(t('calibrationBody',{count:selection.samples.length}))}</p><p class="small">${esc(t('historyLastUpdated',{date:updated}))}</p></div></section></main>`;
  const r=selection.reliability,rank=selection.rank,baseline=selection.baseline,deltaBaseline=baseline?r.meanAbsoluteError-baseline.meanAbsoluteError:null,hasTrend=Number.isFinite(r.recentMeanAbsoluteError)&&Number.isFinite(r.previousMeanAbsoluteError);
  const trendSummary=hasTrend?`<div class="bias-trend-summary"><div><span>${esc(t('previousPeriod'))}</span><strong>${formatBiasValue(r.previousMeanAbsoluteError,variable)}</strong></div><span class="bias-trend-arrow">→</span><div><span>${esc(t('lastSevenDays'))}</span><strong>${formatBiasValue(r.recentMeanAbsoluteError,variable)}</strong></div><span class="pill confidence ${r.trend==='IMPROVING'?'high':r.trend==='DECLINING'?'low':'medium'}">${esc(biasTrendLabel(r))}</span></div>`:`<div class="banner info">${esc(t('insufficientRecentComparison'))}</div>`;
  const baselineBlock=baseline?`<div class="bias-overview-baseline"><div class="bias-subhead"><div><h3>${esc(t('multiModelComparison'))}</h3><p>${esc(t('multiModelReferenceDesc'))}</p></div></div><div class="bias-baseline"><div><span>${esc(model.name)}</span><strong>${formatBiasValue(r.meanAbsoluteError,variable)} MAE</strong></div><div><span>${esc(t('multiModelAverage'))}</span><strong>${formatBiasValue(baseline.meanAbsoluteError,variable)} MAE</strong></div><div class="bias-baseline-result ${deltaBaseline<=0?'better':'worse'}">${esc(deltaBaseline<=0?t('modelBetterBy',{model:model.name,value:formatBiasValue(Math.abs(deltaBaseline),variable)}):t('ensembleBetterBy',{value:formatBiasValue(Math.abs(deltaBaseline),variable)}))}</div></div></div>`:'';
  return `<main class="page bias-page"><section class="bias-page-header"><div><div class="eyebrow">${esc(t('biasPageEyebrow'))}</div><h1>${esc(heading)}</h1><p>${esc(city.name)} · ${esc(t('comparableWindow',{count:r.sampleSize,days:r.windowDays,updated}))}</p></div></section><section class="bias-hero ${reliabilityLevelClass(r.level)}"><div class="bias-score-block"><span class="bias-overline">${esc(t('biasReliabilityIndex'))}</span><div class="bias-score"><strong>${r.score}</strong><span>/100</span></div><div class="bias-score-track"><i style="width:${r.score}%"></i></div></div><div class="bias-hero-copy"><span class="bias-level">${esc(reliabilityLevelLabel(r.level))}</span><h2>${esc(t('modelReliabilitySentence',{model:model.name,direction:biasDirectionText(r),city:city.name}))}</h2><p>${esc(t('biasErrorSummary',{mae:formatBiasValue(r.meanAbsoluteError,variable),bias:formatSignedBias(r.meanBias,variable)}))}</p><div class="bias-hero-meta"><span>${esc(rank?t('biasRank',{rank:rank.rank,count:rank.modelCount}):t('noComparableCohort'))}</span><span>${esc(t('daysCount',{count:r.sampleSize}))}</span><span>${esc(biasVariableLabel(variable))}</span></div></div></section>
  <section class="bias-panel bias-overview-panel"><div class="bias-panel-head"><h2>${esc(t('performanceLocal'))}</h2><p>${esc(t('performanceLocalDesc'))}</p></div><div class="bias-overview-grid"><div class="bias-performance-block"><div class="bias-metrics-grid"><div class="bias-metric emphasized"><span>${esc(t('biasMae'))}</span><strong>${formatBiasValue(r.meanAbsoluteError,variable)}</strong><small>${esc(t('biasRmse'))} ${formatBiasValue(r.rootMeanSquareError,variable)}</small></div><div class="bias-metric"><span>${esc(t('meanBias'))}</span><strong>${formatSignedBias(r.meanBias,variable)}</strong><small>${esc(biasDirectionText(r))}</small></div><div class="bias-metric"><span>${esc(t('closeDays'))}</span><strong>${Math.round(r.withinToleranceRate*100)} %</strong><small>${esc(t('closeDifference',{value:formatBiasValue(r.closeTolerance,variable)}))}</small></div><div class="bias-metric"><span>${esc(t('errorVariability'))}</span><strong>${formatBiasValue(r.standardDeviation,variable)}</strong><small>${esc(t('errorStdDev'))}</small></div></div></div><div class="bias-recent-block"><div class="bias-subhead"><div><h3>${esc(t('recentEvolution'))}</h3><p>${esc(t('biasTrendChartExplain'))}</p></div></div>${trendSummary}${renderBiasTrendChart(selection.samples,variable)}</div></div>${baselineBlock}</section>
  <section class="bias-panel bias-history-panel"><div class="bias-panel-head"><h2>${esc(t('biasHistoryTitle'))}</h2><p>${esc(t('biasHistoryExplain'))}</p></div>${renderBiasHistoryChart(selection.samples,variable)}</section>${renderPrecipitationDiagnostics(r)}
  <section class="bias-panel bias-diagnostics-panel"><div class="bias-diagnostics-grid"><div class="bias-distribution-block"><div class="bias-panel-head"><h2>${esc(t('biasDistribution'))}</h2><p>${esc(t('biasDistributionExplain',{value:formatBiasValue(r.closeTolerance,variable)}))}</p></div><div class="bias-distribution"><div class="under" style="--share:${Math.round(r.underToleranceUnderestimateRate*100)}%"><span>${esc(t('underestimation'))}</span><strong>${Math.round(r.underToleranceUnderestimateRate*100)} %</strong></div><div class="close" style="--share:${Math.round(r.closeRate*100)}%"><span>${esc(t('closeLabel'))}</span><strong>${Math.round(r.closeRate*100)} %</strong></div><div class="over" style="--share:${Math.round(r.overToleranceOverestimateRate*100)}%"><span>${esc(t('overestimation'))}</span><strong>${Math.round(r.overToleranceOverestimateRate*100)} %</strong></div></div></div><div class="bias-reading-compact"><div class="bias-panel-head"><h2>${esc(t('biasReading'))}</h2></div><div class="bias-reading-value">${formatSignedBias(r.meanBias,variable)}</div><p>${esc(t('biasReadingText'))}</p><div class="bias-reading-note"><strong>${esc(t('biasSamples',{count:r.sampleSize}))}</strong><span>${esc(t('sampleUsed'))}</span><strong>${formatBiasValue(r.standardDeviation,variable)}</strong><span>${esc(t('standardDeviation'))}</span></div></div></div></section><p class="small bias-method-note">${esc(t('biasMethodNote'))}</p></main>`;
}

function renderBiasHistoryManagementRow(city){
  ensureBiasLoaded(city.id);
  const {t}=i18n(),history=state.bias[city.id]||{},busy=state.biasRefresh.has(city.id),updated=history.updatedAt?relativeAge(new Date(history.updatedAt).toISOString(),i18n().locale):t('never'),plan=biasRefreshPlan(city.id),forecastCount=Array.isArray(history.forecasts)?history.forecasts.length:0,observationCount=Array.isArray(history.observations)?history.observations.length:0,status=forecastCount||observationCount?t('localHistoryCounts',{forecasts:forecastCount,observations:observationCount}):t('noLocalHistory'),complete=!plan.missingDays.length,attempted=biasRefreshReportMatchesPlan(history.lastRefreshReport,plan),fullDays=Math.max(0,plan.totalDays-plan.missingDays.length),planText=complete?t('historyComplete30'):attempted?t('historyPartialCoverage',{complete:fullDays,total:plan.totalDays,remaining:plan.missingDays.length}):t('historyPendingCoverage',{days:plan.missingDays.length,calls:plan.requestCount,models:modelCountLabel(plan.models.length)}),gapText=!complete&&attempted?biasRemainingGapText(plan):'',actionKey=busy?'updating':complete?'upToDate':attempted?'retryUnavailable':'complete';
  return `<div class="history-refresh-row"><div class="history-refresh-copy"><strong>${esc(city.name)}</strong><span>${esc(t('lastUpdate',{date:updated}))} · ${esc(status)}</span><span class="history-plan ${complete?'complete':attempted?'partial':''}">${esc(planText)}</span>${attempted&&!complete?`<div class="history-refresh-result"><span class="history-refresh-result-icon" aria-hidden="true">i</span><div><strong>${esc(t('historyRequestSucceeded'))}</strong><span>${esc(t('historyArchiveGapExplanation'))}</span>${gapText?`<small>${esc(t('historyUnavailableDetails',{details:gapText}))}</small>`:''}</div></div>`:''}</div><button class="btn tonal history-refresh-action" data-bias-refresh-city="${attr(city.id)}" ${busy||complete?'disabled':''}>${esc(t(actionKey))}</button></div>`;
}

function formatBytes(bytes){
  const n=Number(bytes);if(!Number.isFinite(n)||n<0)return '—';
  const units=['B','KB','MB','GB'];let value=n,index=0;while(value>=1024&&index<units.length-1){value/=1024;index++;}
  const digits=index===0?0:value>=100?0:value>=10?1:2;return `${fmt(value,digits)} ${units[index]}`;
}
function storageRatio(stats){const usage=stats?.origin?.usage,quota=stats?.origin?.quota;if(!Number.isFinite(usage)||!Number.isFinite(quota)||quota<=0)return null;return Math.max(0,Math.min(100,usage/quota*100));}
function localDataCategoryCard(icon,title,description,bytes,entries,itemsLabel=''){
  const {t}=i18n();return `<article class="storage-category-card"><div class="storage-category-icon" aria-hidden="true">${icon}</div><div class="storage-category-main"><div class="storage-category-head"><h3>${esc(title)}</h3><strong>${esc(formatBytes(bytes))}</strong></div><p>${esc(description)}</p><div class="storage-category-meta"><span>${esc(t('storageRecords',{count:entries||0}))}</span>${itemsLabel?`<span>${esc(itemsLabel)}</span>`:''}</div></div></article>`;
}
async function refreshLocalDataStats(scrollDirective=null){
  const notify=scrollDirective!==null;if(state.localDataLoading)return;const directive=scrollDirective||captureScrollContext(),toastId=notify?toast(i18n().t('storageRecalculating'),{id:'local-data-refresh',type:'loading',title:i18n().t('localDataTitle')}):null;state.localDataLoading=true;state.localDataError=null;if(state.route.name==='data')render({scroll:directive,immediate:true});
  try{await pwaPostClearCleanup;state.localDataStats=await inspectLocalData(state.cities);if(notify)toast(i18n().t('storageRecalculated'),{id:toastId||'local-data-refresh',type:'success',title:i18n().t('localDataTitle')});}catch(err){state.localDataError=err?.message||String(err);if(notify)toast(i18n().t('storageError',{error:state.localDataError}),{id:toastId||'local-data-refresh',type:'error',title:i18n().t('localDataTitle')});}
  finally{state.localDataLoading=false;if(state.route.name==='data')render({scroll:directive,immediate:true});}
}

async function runIntegrityCheck(repair=false,scrollDirective=null){
  if(state.integrityLoading)return;const directive=scrollDirective||captureScrollContext(),toastId=toast(i18n().t(repair?'integrityRepairRunning':'integrityCheckRunning'),{id:'integrity-check',type:'loading',title:i18n().t('dataIntegrity')});state.integrityLoading=true;if(state.route.name==='data')render({scroll:directive,immediate:true});
  try{state.integrityReport=await verifyLocalDataIntegrity(state.cities,{repair});if(repair){clearStorageIssues();state.errorCenter.list('storage:').forEach(x=>state.errorCenter.resolve(x.scope));state.localDataStats=await inspectLocalData(state.cities);toast(i18n().t('integrityRepairComplete',{count:state.integrityReport.repairs.length}),{id:toastId||'integrity-check',type:'success',title:i18n().t('dataIntegrity')});}else toast(state.integrityReport.healthy?i18n().t('integrityHealthy'):i18n().t('integrityIssues',{count:state.integrityReport.issueCount}),{id:toastId||'integrity-check',type:state.integrityReport.healthy?'success':'warning',title:i18n().t('dataIntegrity')});}
  catch(err){state.integrityReport={healthy:false,issueCount:1,issues:[{code:'CHECK_FAILED',detail:{message:String(err?.message||err||'')}}],repairs:[]};toast(i18n().t('integrityScanFailed'),{id:toastId||'integrity-check',type:'error',title:i18n().t('dataIntegrity')});}
  finally{state.integrityLoading=false;if(state.route.name==='data')render({scroll:directive,immediate:true});}
}
function integrityIssueLabel(issue){const {t}=i18n();const map={LEGACY_SCHEMA:'integrityLegacy',INVALID_RECORD:'integrityInvalid',ORPHAN_RECORD:'integrityOrphan',DUPLICATE_FORECAST:'integrityDuplicate',INDEXEDDB_UNAVAILABLE:'errorIndexedDbUnavailable',INDEXEDDB_BLOCKED:'errorIndexedDbBlocked',INDEXEDDB_WRITE_FAILED:'errorIndexedDbWrite',LOCAL_STORAGE_UNAVAILABLE:'errorLocalStorageUnavailable',STORAGE_QUOTA:'errorStorageQuotaBody',CORRUPT_LOCAL_RECORD:'errorIntegrityBody',CORRUPT_IDB_RECORD:'errorIntegrityBody',LOCAL_STORAGE_SCAN_FAILED:'integrityScanFailed',CHECK_FAILED:'integrityScanFailed'};return t(map[issue.code]||'integrityUnknown');}
function renderIntegritySection(){
  const {t}=i18n(),r=state.integrityReport,busy=state.integrityLoading;
  const status=!r?t('integrityNotChecked'):r.healthy?t('integrityHealthy'):t('integrityIssues',{count:r.issueCount});
  const issues=r&&!r.healthy?`<div class="integrity-issues">${r.issues.slice(0,12).map(issue=>`<div class="integrity-issue"><span class="status-pill ${issue.code==='LEGACY_SCHEMA'?'warning':'low'}">${esc(issue.code)}</span><div><strong>${esc(integrityIssueLabel(issue))}</strong><small>${esc(issue.detail?.key||issue.detail?.cityId||issue.detail?.message||'')}</small></div></div>`).join('')}${r.issues.length>12?`<small>${esc(t('integrityMoreIssues',{count:r.issues.length-12}))}</small>`:''}</div>`:'';
  return `<section class="section-card storage-section integrity-section"><div class="section-head"><div><h2>${esc(t('dataIntegrity'))}</h2><p>${esc(t('dataIntegrityIntro',{version:DATA_SCHEMA_VERSION}))}</p></div><div class="section-actions"><button class="btn tonal" data-action="check-integrity" ${busy?'disabled':''}>${busy?esc(t('checking')):esc(t('checkIntegrity'))}</button>${r&&!r.healthy?`<button class="btn primary" data-action="repair-integrity" ${busy?'disabled':''}>${esc(t('repairNecessary'))}</button>`:''}</div></div><div class="integrity-status ${r?.healthy?'healthy':r?'issues':'neutral'}"><strong>${esc(status)}</strong>${r?`<span>${esc(t('integritySummary',{checked:r.recordsChecked,migrated:r.migrated,invalid:r.invalid,orphans:r.orphans,duplicates:r.duplicates}))}</span>`:''}</div>${issues}<p class="small">${esc(t('integrityRepairNote'))}</p></section>`;
}


function renderBackupSection(){
  const {t}=i18n(),o=state.backupOptions;
  const check=(key,label)=>`<label class="backup-option"><input type="checkbox" data-backup-option="${key}" ${o[key]?'checked':''}><span>${esc(label)}</span></label>`;
  return `<section class="section-card storage-section backup-section"><div class="section-head"><div><h2>${esc(t('backupTitle'))}</h2><p>${esc(t('backupIntro'))}</p></div></div><div class="banner info">${esc(t('backupConfigOnly'))}</div><div class="backup-options">${check('forecasts',t('backupForecasts'))}${check('normals',t('backupNormals'))}${check('bias',t('backupBias'))}${check('evolution',t('backupEvolution'))}${check('marine',t('backupMarine'))}</div><div class="section-actions"><button class="btn primary" data-action="export-backup">${uiIcon('download',16)} ${esc(t('exportBackup'))}</button><button class="btn tonal" data-action="import-backup">${esc(t('importBackup'))}</button><input id="backup-file-input" type="file" accept="application/json,.json" hidden></div><p class="small">${esc(t('backupPrivacyNote'))}</p></section>`;
}
function renderApiUsageSection(){
  const {t}=i18n(),u=apiUsageSnapshot(),p=u.providerLimits;
  const cell=(label,value,limit)=>`<div class="storage-kpi"><span>${esc(label)}</span><strong>${Number(value)||0}</strong><small>${esc(t('apiLocalLimit',{limit}))}</small></div>`;
  return `<section class="section-card storage-section api-usage-section"><div class="section-head"><div><h2>${esc(t('apiUsageTitle'))}</h2><p>${esc(t('apiUsageIntro'))}</p></div></div><div class="storage-kpis compact">${cell(t('apiCallsMinute'),u.minute,u.limits.minute)}${cell(t('apiCallsHour'),u.hour,u.limits.hour)}${cell(t('apiCallsDay'),u.day,u.limits.day)}${cell(t('apiCallsMonth'),u.month,p.month)}</div><p class="small">${esc(t('apiProviderLimit',{day:p.day,hour:p.hour,minute:p.minute}))}</p><p class="small">${esc(t('apiBillingNote'))}</p><p class="small">${esc(t('apiGuardNote'))}</p></section>`;
}
async function exportLocalBackupFile(){
  try{const backup=await createLocalBackup(state.cities,state.backupOptions),blob=new Blob([JSON.stringify(backup,null,2)],{type:'application/json'}),a=document.createElement('a'),date=new Date().toISOString().slice(0,10);a.href=URL.createObjectURL(blob);a.download=`meteocompare-backup-v${APP_VERSION}-${date}.json`;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),1000);void trackAnalyticsEvent('Local Backup Exported',state.route);toast(i18n().t('backupExported'),{type:'success',title:i18n().t('backupTitle')});}catch(err){toast(i18n().t('exportImpossible',{error:humanError(err)}),{type:'error',title:i18n().t('backupTitle')});}
}
async function importLocalBackupFile(file){
  const {t}=i18n();if(!file)return;if(file.size>50*1024*1024){toast(t('backupFileTooLarge'),{type:'warning',title:t('backupTitle')});return;}
  try{const backup=JSON.parse(await file.text());if(!confirm(t('backupImportConfirm')))return;const result=await restoreLocalBackup(backup,{replace:true});void trackAnalyticsEvent('Local Backup Imported',state.route);toast(t('backupImported',{cities:result.cities}),{type:'success',title:t('backupTitle')});setTimeout(()=>location.reload(),350);}
  catch(err){toast(t(err?.code==='BACKUP_FUTURE_SCHEMA'?'backupFuture':'backupInvalid'),{type:'error',title:t('backupTitle')});}
}

function renderLocalDataPage(){
  const {t,locale}=i18n(),stats=state.localDataStats,analytics=analyticsStatus();
  if(!stats&&!state.localDataLoading&&!state.localDataError)queueMicrotask(()=>refreshLocalDataStats());
  const ratio=storageRatio(stats),originUsage=stats?.origin?.usage,quota=stats?.origin?.quota,categories=stats?.categories||{};
  const generated=stats?.generatedAt?formatDateTime(new Date(stats.generatedAt),{dateStyle:'short',timeStyle:'short'},locale):'';
  const cityRows=(stats?.cities||[]).filter(row=>row.isFavorite||row.totalBytes>0);
  const topCards=stats?`<section class="storage-kpis storage-kpis-simple" aria-label="${esc(t('storageOverview'))}"><article class="storage-kpi primary"><span>${esc(t('storageEstimatedApp'))}</span><strong>${esc(formatBytes(stats.appBytes))}</strong><small>${esc(t('storageEstimatedHint'))}</small></article><article class="storage-kpi"><span>${esc(t('storagePwaCache'))}</span><strong>${esc(formatBytes(stats.pwaCacheBytes))}</strong><small>${esc(t('storageFiles',{count:stats.pwaCacheEntries}))}</small></article><article class="storage-kpi"><span>${esc(t('storageOriginUsage'))}</span><strong>${Number.isFinite(originUsage)?esc(formatBytes(originUsage)):'—'}</strong><small>${Number.isFinite(quota)?esc(t('storageOfQuota',{quota:formatBytes(quota)})):esc(t('storageQuotaUnavailable'))}</small>${ratio!=null?`<div class="storage-meter" aria-label="${esc(t('storageUsagePercent',{percent:fmt(ratio,1)}))}"><i style="width:${ratio}%"></i></div>`:''}</article></section>`:`<section class="storage-kpis storage-kpis-simple"><div class="storage-kpi"><span>${esc(t('storageLoading'))}</span><strong>…</strong></div></section>`;
  const categoryTotal=(...keys)=>keys.reduce((acc,key)=>({bytes:acc.bytes+(Number(categories[key]?.bytes)||0),entries:acc.entries+(Number(categories[key]?.entries)||0)}),{bytes:0,entries:0});
  const configTotal=categoryTotal('favorites','settings'),forecastTotal=categoryTotal('forecasts','marine'),analysisTotal=categoryTotal('normals','bias','evolution');
  const categoryCards=stats?`<section class="section-card storage-section"><div class="section-head"><div><h2>${esc(t('storageBreakdown'))}</h2><p>${esc(t('storageBreakdownIntro'))}</p></div></div><div class="storage-category-grid storage-category-grid-simple">${localDataCategoryCard('⚙',t('storageConfigGroup'),t('storageConfigGroupDesc'),configTotal.bytes,configTotal.entries,t('storageConfigGroupMeta',{cities:categories.favorites?.items||0}))}${localDataCategoryCard(weatherIcons.renderMetric('cloud',{size:'small'}),t('storageWeatherGroup'),t('storageWeatherGroupDesc'),forecastTotal.bytes,forecastTotal.entries,t('storageWeatherGroupMeta',{models:categories.forecasts?.items||0,cities:categories.marine?.items||0}))}${localDataCategoryCard('±',t('storageAnalysisGroup'),t('storageAnalysisGroupDesc'),analysisTotal.bytes,analysisTotal.entries,t('storageAnalysisGroupMeta',{bias:categories.bias?.items||0,snapshots:categories.evolution?.items||0}))}</div></section>`:'';
  const cityTable=stats?`<section class="storage-subsection"><div class="section-head"><div><h3>${esc(t('storageByCity'))}</h3><p>${esc(t('storageByCityIntro'))}</p></div></div>${cityRows.length?`<div class="table-wrap storage-table-wrap"><table class="storage-table"><thead><tr><th>${esc(t('city'))}</th><th>${esc(t('storageForecasts'))}</th><th>${esc(t('models'))}</th><th>${esc(t('storageNormalsShort'))}</th><th>${esc(t('storageBiasShort'))}</th><th>${esc(t('storageEvolutionShort'))}</th><th>${esc(t('marineTitle'))}</th><th>${esc(t('storageTotal'))}</th></tr></thead><tbody>${cityRows.map(row=>`<tr class="${row.isFavorite?'':'storage-orphan'}"><th><strong>${esc(row.name||row.id)}</strong>${!row.isFavorite?`<small>${esc(t('storageOrphan'))}</small>`:''}</th><td>${esc(formatBytes(row.forecastBytes))}</td><td>${row.forecastModels||0}</td><td>${esc(formatBytes(row.normalsBytes))}</td><td><strong>${esc(formatBytes(row.biasBytes))}</strong><small>${esc(t('storageBiasCounts',{forecasts:row.biasForecasts||0,observations:row.biasObservations||0}))}</small></td><td><strong>${esc(formatBytes(row.evolutionBytes))}</strong><small>${esc(t('storageSnapshots',{count:row.evolutionSnapshots||0}))}</small></td><td>${esc(formatBytes(row.marineBytes||0))}</td><td><strong>${esc(formatBytes(row.totalBytes))}</strong></td></tr>`).join('')}</tbody></table></div>`:`<div class="empty-state compact">${esc(t('storageNoCityData'))}</div>`}</section>`:'';
  const cacheDetails=stats?.pwaCaches?.length?`<details class="storage-details" data-storage-cache-details ${state.localDataUi.cacheOpen?'open':''}><summary>${esc(t('storagePwaDetails'))}<span class="mc-disclosure-chevron" aria-hidden="true"></span></summary><div class="storage-cache-list">${stats.pwaCaches.map(cache=>`<div><code>${esc(cache.name)}</code><span>${esc(t('storageFiles',{count:cache.entries}))} · ${esc(formatBytes(cache.bytes))}</span></div>`).join('')}</div></details>`:'';
  const technical=stats?`<section class="storage-subsection"><div class="section-head"><div><h3>${esc(t('storageTechnical'))}</h3><p>${esc(t('storageTechnicalIntro'))}</p></div></div><div class="storage-technical-grid"><div><span>IndexedDB</span><strong>${esc(formatBytes(stats.indexedDbBytes))}</strong><small>${esc(t('storageRecords',{count:stats.indexedDbEntries}))}</small></div><div><span>localStorage</span><strong>${esc(formatBytes(stats.localStorageBytes))}</strong><small>${esc(t('storageRecords',{count:stats.localStorageEntries}))}</small></div><div><span>CacheStorage</span><strong>${esc(formatBytes(stats.pwaCacheBytes))}</strong><small>${esc(t('storageFiles',{count:stats.pwaCacheEntries}))}</small></div><div><span>${esc(t('storageBrowserOrigin'))}</span><strong>${Number.isFinite(originUsage)?esc(formatBytes(originUsage)):'—'}</strong><small>${Number.isFinite(quota)?esc(t('storageOfQuota',{quota:formatBytes(quota)})):esc(t('storageQuotaUnavailable'))}</small></div></div>${cacheDetails}<p class="storage-method-note">${esc(t('storageMethodNote'))}</p></section>`:'';
  const analyticsDetails=`<div class="analytics-privacy-card analytics-privacy-compact"><div><div class="analytics-status-line"><strong>${esc(t('analyticsTitle'))}</strong><span class="status-pill ${analytics.active?'active':analytics.configured?'muted':'warning'}">${esc(analytics.active?t('analyticsActive'):analytics.privacySignal?t('analyticsPrivacySignal'):analytics.optedOut?t('analyticsDisabled'):t('analyticsNotConfigured'))}</span></div><p>${esc(t('analyticsPrivacyDetail'))}</p><details class="privacy-details" data-storage-privacy-details ${state.localDataUi.privacyOpen?'open':''}><summary>${esc(t('learnMore'))}<span class="mc-disclosure-chevron" aria-hidden="true"></span></summary><p>${esc(t('analyticsEventsDetail'))}</p><div class="analytics-purpose-note"><p>${esc(t('analyticsPurposeDetail'))}</p></div><div class="analytics-cnil-note"><p>${esc(t('analyticsCnilNote'))} <a href="https://www.cnil.fr/fr/cookies-solutions-pour-les-outils-de-mesure-daudience" target="_blank" rel="noopener noreferrer">CNIL ↗</a></p></div></details></div>${analytics.configured&&!analytics.privacySignal?`<button class="btn tonal" data-action="toggle-analytics">${esc(analytics.optedOut?t('analyticsEnable'):t('analyticsDisable'))}</button>`:''}</div>`;
  return `<main class="page local-data-page"><section class="page-header storage-page-header"><div class="page-header-copy"><h1>${esc(t('localDataTitle'))}</h1><p>${esc(t('localDataIntro'))}</p></div><div class="page-header-actions"><button class="btn tonal" data-action="refresh-local-data" ${state.localDataLoading?'disabled':''}>${uiIcon('refresh',16)} ${esc(state.localDataLoading?t('storageLoading'):t('storageRecalculate'))}</button></div></section>${state.localDataError?`<div class="banner error">${esc(t('storageError',{error:state.localDataError}))}</div>`:''}${topCards}${stats?`<div class="storage-measured-note">${esc(t('storageMeasuredAt',{date:generated}))}</div>`:''}${categoryCards}${renderBackupSection()}<section class="section-card storage-section privacy-panel privacy-panel-simple"><div class="section-head"><div><h2>${esc(t('privacy'))}</h2><p>${esc(t('webPrivacyBody'))}</p></div></div><div class="privacy-grid"><article><h3>${esc(t('privacyLocalTitle'))}</h3><p>${esc(t('privacyLocalBody'))}</p></article><article><h3>${esc(t('privacyNetworkTitle'))}</h3><p>${esc(t('privacyNetworkBody'))}</p></article><article><h3>${esc(t('privacyTrackingTitle'))}</h3><p>${esc(t('privacyTrackingBody'))}</p></article></div>${analyticsDetails}<div class="privacy-danger"><div><strong>${esc(t('privacyEraseTitle'))}</strong><p>${esc(t('privacyEraseBody'))}</p></div><button class="btn danger" data-action="clear-data">${esc(t('clearLocalData'))}</button></div></section><details class="section-card storage-section storage-advanced" data-storage-advanced ${state.localDataUi.advancedOpen?'open':''}><summary><div><strong>${esc(t('storageAdvancedTitle'))}</strong><span>${esc(t('storageAdvancedIntro'))}</span></div><span class="details-chevron mc-disclosure-chevron" aria-hidden="true"></span></summary><div class="storage-advanced-body">${cityTable}${renderIntegritySection()}${renderApiUsageSection()}${technical}</div></details></main>`;
}

function renderSettings(){
  const {t}=i18n(),sort=state.settings.modelSort||'ZONE',groups=modelGroups(sort),refresh=REFRESH_INTERVALS.find(x=>x.id===state.settings.refreshInterval)||REFRESH_INTERVALS[2];
  return `<main class="page settings-page"><section class="page-header settings-page-header"><div class="page-header-copy"><h1>${esc(t('settings'))}</h1><p>${esc(t('settingsIntro'))}</p></div></section>${renderForecastExpertiseDisclaimer()}<div class="settings-list settings-list-simple">
    <section class="settings-section settings-wide"><div class="settings-section-head"><div><h2>${esc(t('settingsInterfaceTitle'))}</h2><p>${esc(t('settingsInterfaceIntro'))}</p></div></div><div class="settings-control-grid"><div class="setting-control"><h3>${esc(t('theme'))}</h3><div class="option-row">${[['SYSTEM',t('system')],['LIGHT',t('light')],['DARK',t('dark')]].map(([id,l])=>`<button class="chip ${state.settings.theme===id?'active':''}" aria-pressed="${state.settings.theme===id}" data-theme="${id}">${esc(l)}</button>`).join('')}</div></div><div class="setting-control"><h3>${esc(t('language'))}</h3><div class="option-row">${[['SYSTEM',t('systemLanguage')],['FRENCH',t('french')],['ENGLISH',t('english')],['SPANISH',t('spanish')],['GERMAN',t('german')],['ITALIAN',t('italian')]].map(([id,l])=>`<button class="chip ${state.settings.language===id?'active':''}" aria-pressed="${state.settings.language===id}" data-language="${id}">${esc(l)}</button>`).join('')}</div></div><div class="setting-control"><h3>${esc(t('timeFormatTitle'))}</h3><p>${esc(t('timeFormatIntro'))}</p><div class="option-row">${[['H24',t('timeFormat24')],['H12',t('timeFormat12')]].map(([id,label])=>`<button class="chip ${state.settings.timeFormat===id?'active':''}" type="button" aria-pressed="${state.settings.timeFormat===id}" data-time-format="${id}">${esc(label)}</button>`).join('')}</div></div><div class="setting-control"><h3>${esc(t('density'))}</h3><div class="option-row">${[['COMFORTABLE',t('comfortable')],['COMPACT',t('compact')]].map(([id,l])=>`<button class="chip ${state.settings.density===id?'active':''}" aria-pressed="${state.settings.density===id}" data-density="${id}">${esc(l)}</button>`).join('')}</div></div><div class="setting-control"><h3>${esc(t('units'))}</h3><p>${esc(t('unitsIntro'))}</p><div class="option-row">${[['METRIC',t('metricUnits')],['IMPERIAL',t('imperialUnits')],['UK',t('ukUnits')]].map(([id,l])=>`<button class="chip ${state.settings.unitSystem===id?'active':''}" aria-pressed="${state.settings.unitSystem===id}" data-unit-system="${id}">${esc(l)}</button>`).join('')}</div><small>${esc(t({METRIC:'metricUnitsHint',IMPERIAL:'imperialUnitsHint',UK:'ukUnitsHint'}[state.settings.unitSystem]||'metricUnitsHint'))}</small></div></div></section>
    <section class="settings-section settings-wide"><div class="settings-section-head"><div><h2>${esc(t('settingsForecastTitle'))}</h2><p>${esc(t('settingsForecastIntro'))}</p></div></div><div class="forecast-engine-setting"><div class="setting-control forecast-engine-control"><h3>${esc(t('forecastEngineTitle'))}</h3><p>${esc(t('forecastEngineIntro'))}</p><div class="forecast-engine-choice-grid">${FORECAST_ENGINES.map(engine=>{const key=forecastEngineUi(engine).key,active=state.settings.forecastEngine===engine;return `<button class="forecast-engine-choice ${active?'active':''}" aria-pressed="${active}" data-forecast-engine="${engine}"><span class="forecast-engine-choice-head"><strong>${esc(t(`forecastEngine${key}`))}</strong>${active?`<i>${esc(t('forecastEngineSelected'))}</i>`:''}</span><small>${esc(t(`forecastEngine${key}Desc`))}</small></button>`;}).join('')}</div></div></div><div class="settings-control-grid settings-control-grid-two"><div class="setting-control"><h3>${esc(t('refreshInterval'))}</h3><p>${esc(t('webRefreshDesc'))}</p><div class="option-row">${REFRESH_INTERVALS.map(x=>`<button class="chip ${refresh.id===x.id?'active':''}" aria-pressed="${refresh.id===x.id}" data-refresh-interval="${x.id}">${esc(refreshIntervalLabel(x.id))}</button>`).join('')}</div></div><div class="setting-control"><h3>${esc(t('localWeightedConsensus'))}</h3><p>${esc(t('localWeightedConsensusIntro'))}</p><div class="option-row"><button class="chip ${!state.settings.localWeightedConsensus?'active':''}" aria-pressed="${!state.settings.localWeightedConsensus}" data-local-weighting="off">${esc(t('disabled'))}</button><button class="chip ${state.settings.localWeightedConsensus?'active':''}" aria-pressed="${state.settings.localWeightedConsensus}" data-local-weighting="on">${esc(t('enabled'))}</button></div><small>${esc(t('localWeightedConsensusNote'))}</small></div></div></section>
    <section class="settings-section settings-wide history-management"><div class="settings-section-head"><div><h2>${esc(t('reliability'))}</h2><p>${esc(t('historyRefreshIntro'))}</p></div><span class="cost-badge">${esc(t('costlyOperation'))}</span></div><div class="history-refresh-list">${favoriteCities().length?favoriteCities().map(city=>renderBiasHistoryManagementRow(city)).join(''):`<div class="empty-state compact">${esc(t('addCityForHistory'))}</div>`}</div><p class="history-refresh-note">${esc(t('historyAdvice'))}</p></section>
    <section class="settings-section settings-wide"><div class="settings-section-head"><div><h2>${esc(t('weatherModels'))}</h2><p>${esc(t('forecastModelSettingsDesc'))}</p></div></div><div class="segmented">${[['ZONE',t('sortZone')],['FAMILLE',t('sortFamily')],['FINESSE',t('sortResolution')]].map(([id,l])=>`<button class="seg-btn ${sort===id?'active':''}" data-model-sort="${id}">${esc(l)}</button>`).join('')}</div><div class="model-settings-groups">${groups.map(g=>`<div class="model-settings-group">${g.label?`<div class="model-group-title">${esc(g.label)}</div>`:''}<div class="model-settings-grid">${g.models.map(renderModelRow).join('')}</div></div>`).join('')}</div></section>
  </div></main>`;
}

function modelGroups(sort){const {t}=i18n();let models=[...WEATHER_MODELS];if(sort==='FINESSE')return [{label:'',models:models.sort((a,b)=>a.resolutionKm-b.resolutionKm)}];if(sort==='FAMILLE'){const order=[...new Set(models.map(m=>m.family))];return order.map(f=>({label:f,models:models.filter(m=>m.family===f).sort((a,b)=>a.resolutionKm-b.resolutionKm)}));}const labels={FRANCE:t('coverageFrance'),EUROPE:t('coverageEurope'),UNITED_STATES:t('coverageUs'),GLOBAL:t('coverageGlobal')},order=['FRANCE','EUROPE','UNITED_STATES','GLOBAL'];return order.map(z=>({label:labels[z],models:models.filter(m=>m.coverage===z).sort((a,b)=>a.resolutionKm-b.resolutionKm)})).filter(g=>g.models.length);}

function renderModelRow(m){const {t}=i18n(),on=state.settings.enabledModelIds.includes(m.id);return `<div class="model-row"><div class="model-row-head"><div class="model-title">${esc(m.name)}</div><button class="switch ${on?'on':''}" role="switch" aria-checked="${on}" data-model-toggle="${m.id}" aria-label="${esc(m.name)}"></button></div><div class="model-meta">${esc(m.family)} · ${esc(modelResolutionLabel(m.resolutionKm))} · ${esc(t('modelHorizon',{hours:m.horizonHours}))}</div>${m.id==='CHMI_ALADIN'?`<small class="model-coverage-hint">${esc(t('chmiCoverageHint'))}</small>`:''}</div>`;}

function nearestBandPercent(bands,timestamp,epochMs=null){if(!bands?.length)return null;if(Number.isFinite(epochMs)){const absolute=bands.filter(b=>Number.isFinite(b.epochMs));if(absolute.length){const best=absolute.reduce((a,b)=>Math.abs(b.epochMs-epochMs)<Math.abs(a.epochMs-epochMs)?b:a,absolute[0]);return best?.percent;}}const target=localTimestampValue(timestamp),best=bands.reduce((a,b)=>Math.abs(localTimestampValue(b.timestamp)-target)<Math.abs(localTimestampValue(a.timestamp)-target)?b:a,bands[0]);return best?.percent;}
function disagreementAnalysis(cityId){
  const f=state.forecasts[cityId];if(!f)return null;const profile=localConsensusWeights(cityId),weights=state.settings.localWeightedConsensus&&profile.ready?profile.maps:null,opts={weightsByVariable:weights||{}},points=selectRegularTimelinePoints(cachedTimelinePoints(f,'HOURLY',new Date(),opts),24,1),bands={TEMPERATURE:cachedBand(f,'TEMPERATURE',24,weights),PRECIPITATION:cachedBand(f,'PRECIPITATION',24,weights),WIND:cachedBand(f,'WIND',24,weights)},variables=['TEMPERATURE','PRECIPITATION','WIND','CONDITION'];
  const rows=points.map(p=>{const values={TEMPERATURE:nearestBandPercent(bands.TEMPERATURE,p.timestamp,p.epochMs),PRECIPITATION:nearestBandPercent(bands.PRECIPITATION,p.timestamp,p.epochMs),WIND:nearestBandPercent(bands.WIND,p.timestamp,p.epochMs),CONDITION:Number.isFinite(p.consensusPercent)?p.consensusPercent:null};for(const reason of p.divergenceReasons||[])if(reason==='CONDITION'&&Number.isFinite(values.CONDITION))values.CONDITION=Math.min(values.CONDITION,49);return {timestamp:p.timestamp,epochMs:p.epochMs,modelCount:p.modelCount,values,reasons:p.divergenceReasons||[]};});
  const summary=Object.fromEntries(variables.map(v=>{const vals=rows.map(r=>r.values[v]).filter(Number.isFinite);return [v,{average:vals.length?Math.round(vals.reduce((a,b)=>a+b,0)/vals.length):null,weak:vals.filter(x=>x<80).length,low:vals.filter(x=>x<50).length}];}));return {rows,summary};
}
function renderDisagreementModal(cityId,focusTimestamp=null,focusEpoch=null){
  const {t}=i18n(),a=disagreementAnalysis(cityId);if(!a)return `<p>${esc(t('noDisagreementData'))}</p>`;const names={TEMPERATURE:t('temperature'),PRECIPITATION:t('precipitation'),WIND:t('wind'),CONDITION:t('conditions')},focusRow=a.rows.length?(Number.isFinite(focusEpoch)?a.rows.reduce((best,r)=>Math.abs((Number.isFinite(r.epochMs)?r.epochMs:Infinity)-focusEpoch)<Math.abs((Number.isFinite(best.epochMs)?best.epochMs:Infinity)-focusEpoch)?r:best,a.rows[0]):focusTimestamp?a.rows.reduce((best,r)=>Math.abs(localTimestampValue(r.timestamp)-localTimestampValue(focusTimestamp))<Math.abs(localTimestampValue(best.timestamp)-localTimestampValue(focusTimestamp))?r:best,a.rows[0]):null):null,focusKey=focusRow?(Number.isFinite(focusRow.epochMs)?focusRow.epochMs:focusRow.timestamp):null,variableCards=Object.entries(a.summary).map(([k,v])=>`<div class="disagreement-card ${Number.isFinite(v.average)?confidenceClass(v.average):''}"><span>${esc(names[k])}</span><strong>${Number.isFinite(v.average)?v.average+'%':'—'}</strong><small>${esc(t(v.low===1?'strongDisagreementDeadline':'strongDisagreementDeadlines',{count:v.low}))} · ${esc(t('below80',{count:v.weak}))}</small></div>`).join(''),rows=a.rows.map(r=>`<tr class="${focusKey!=null&&(Number.isFinite(r.epochMs)?r.epochMs:r.timestamp)===focusKey?'focus':''}"><td><strong>${esc(timeLabel(r.timestamp))}</strong><span class="cell-sub">${esc(dateLabel(r.timestamp.slice(0,10),i18n().locale))}</span></td>${['TEMPERATURE','PRECIPITATION','WIND','CONDITION'].map(k=>{const v=r.values[k];return `<td><span class="confidence-cell ${Number.isFinite(v)?confidenceClass(v):''}">${Number.isFinite(v)?Math.round(v)+'%':'—'}</span></td>`;}).join('')}<td>${r.reasons.length?r.reasons.map(x=>`<span class="reason-chip">${esc(divergenceShort(x))}</span>`).join(' '):`<span class="reason-chip stable">${esc(t('noDetectedCause'))}</span>`}</td></tr>`).join('');
  return `<p>${esc(t('disagreementIntro'))}</p><div class="disagreement-grid">${variableCards}</div><div class="table-wrap disagreement-table"><table><thead><tr><th>${esc(t('deadline'))}</th><th>${esc(t('shortTemp'))}</th><th>${esc(t('precipitation'))}</th><th>${esc(t('wind'))}</th><th>${esc(t('conditions'))}</th><th>${esc(t('detectedCause'))}</th></tr></thead><tbody>${rows}</tbody></table></div><div class="banner info convergence-info-banner"><b>${esc(t('reading'))} :</b><span>${esc(t('disagreementReading'))}</span></div>`;
}

function forecastEngineDetailMeta(detail){
  if(!detail)return '';
  const {t}=i18n(),parts=[];
  if(detail.fallback)parts.push(`${t('forecastEngineFallback')} → ${forecastEngineName(detail.effectiveEngine)}`);
  if(Number(detail.scenarioCount)>1)parts.push(t('forecastEngineScenarioCount',{count:detail.scenarioCount}));
  if(Number(detail.calibrationCoverage)>.01)parts.push(`${Math.round(detail.calibrationCoverage*100)}% ${t('forecastEngineCalibrated')}`);
  if(detail.evidenceLevel==='SINGLE_SOURCE')parts.push(t('singleSourceEstimate'));
  else if(detail.evidenceLevel==='LIMITED')parts.push(t('limitedComparison'));
  return parts.join(' · ');
}
function forecastEngineFormatInterval(interval,unit='',digits=1,kind=null){
  const rawLow=interval?.low,rawHigh=interval?.high;if(!Number.isFinite(rawLow)||!Number.isFinite(rawHigh))return '';const low=kind?unitValue(kind,rawLow):rawLow,high=kind?unitValue(kind,rawHigh):rawHigh;
  return `${fmt(low,digits)}–${fmt(high,digits)}${unit}`;
}
function forecastEngineInterval(detail,unit='',digits=1,kind=null){return forecastEngineFormatInterval(detail?.interval,unit,digits,kind);}
function forecastEngineIntervalMeta(detail,unit='',digits=1,kind=null){
  if(!detail)return '';
  const {t}=i18n(),retained=forecastEngineInterval(detail,unit,digits,kind),all=forecastEngineFormatInterval(detail.allSourceInterval,unit,digits,kind),rows=[];
  if(all&&all!==retained)rows.push(`<small class="forecast-engine-result-range all-sources">${esc(t('forecastEngineAllSourcesRange'))} ${esc(all)}</small>`);
  if(retained)rows.push(`<small class="forecast-engine-result-range retained">${esc(t('forecastEngineRetainedRange'))} ${esc(retained)}</small>`);
  return rows.join('');
}
function forecastEngineMetricValue(agg,key){
  if(!agg)return null;
  if(key==='precipExpected')return Number.isFinite(agg.precipExpected)?agg.precipExpected:agg.precip;
  return agg[key];
}
function forecastEngineShortDate(date){
  try{return formatDateTime(new Date(`${date}T12:00:00`),{weekday:'short',day:'numeric'});}catch{return date.slice(5);}
}
function forecastEngineSpread(values){const finite=values.filter(Number.isFinite);return finite.length>=2?Math.max(...finite)-Math.min(...finite):0;}
function forecastEngineDivergenceForDate(date,matrix){
  const aggs=FORECAST_ENGINES.map(engine=>matrix[engine]?.[date]).filter(Boolean),temp=Math.max(forecastEngineSpread(aggs.map(a=>a.tempMax)),forecastEngineSpread(aggs.map(a=>a.tempMin))),rainProbability=forecastEngineSpread(aggs.map(a=>a.precipProbability)),rain=forecastEngineSpread(aggs.map(a=>forecastEngineMetricValue(a,'precipExpected'))),wind=forecastEngineSpread(aggs.map(a=>a.wind)),gust=forecastEngineSpread(aggs.map(a=>a.gust)),cloud=forecastEngineSpread(aggs.map(a=>a.cloud)),conditions=new Set(aggs.map(a=>a.condition).filter(Boolean)).size;
  const drivers=[{key:'temperature',value:temp,score:temp/4},{key:'rainProbability',value:rainProbability,score:rainProbability/35},{key:'rain',value:rain,score:rain/8},{key:'wind',value:wind,score:wind/15},{key:'gust',value:gust,score:gust/20},{key:'cloud',value:cloud,score:cloud/50},{key:'conditions',value:conditions,score:conditions>1?.42:0}].sort((a,b)=>b.score-a.score),score=drivers[0]?.score||0,level=score>=.75?'high':score>=.35?'medium':'low';
  return {date,temp,rainProbability,rain,wind,gust,cloud,conditions,drivers,driver:drivers[0],score,level};
}
function forecastEngineDriverMeta(driver){
  const {t}=i18n(),key=driver?.key||'temperature',value=Number(driver?.value)||0,map={temperature:{label:t('temperature'),icon:'temperature',value:`Δ ${fmt(unitValue('temperatureDelta',value),1)} ${unitLabel('temperatureDelta')}`},rainProbability:{label:t('timelineRainProbabilityShort'),icon:'precipitation-probability',value:`Δ ${fmt(value,0)} %`},rain:{label:t('timelineRainAmountShort'),icon:'precipitation-amount',value:`Δ ${measurement('precipitation',value)}`},wind:{label:t('wind'),icon:'wind',value:`Δ ${measurement('wind',value,{compact:true})}`},gust:{label:t('gusts'),icon:'gust',value:`Δ ${measurement('wind',value,{compact:true})}`},cloud:{label:t('cloudCoverage'),icon:'cloud',value:`Δ ${fmt(value,0)} %`},conditions:{label:t('conditions'),icon:'cloud',value:t('forecastEngineConditionVariants',{count:Math.round(value)})}};
  return map[key]||map.temperature;
}
function forecastEngineComparisonSummary(dates,matrix){
  const rows=dates.map(date=>forecastEngineDivergenceForDate(date,matrix));if(!rows.length)return null;
  const peak=rows.reduce((best,row)=>row.score>best.score?row:best,rows[0]),marked=rows.filter(row=>row.level!=='low').length;
  return {rows,peak,marked,level:peak.level,driver:peak.driver};
}
function renderForecastEngineComparisonSummary(dates,matrix){
  const {t}=i18n(),summary=forecastEngineComparisonSummary(dates,matrix);if(!summary)return '';
  const levelLabel=t(summary.level==='high'?'forecastEngineDivergenceHigh':summary.level==='medium'?'forecastEngineDivergenceMedium':'forecastEngineDivergenceLow'),driver=forecastEngineDriverMeta(summary.driver);
  return `<section class="forecast-engine-snapshot ${summary.level}"><div class="forecast-engine-snapshot-head"><div><h3>${esc(t('forecastEngineComparisonSummaryTitle'))}</h3><p>${esc(t('forecastEngineComparisonSummaryBody'))}</p></div><span>${esc(levelLabel)}</span></div><div class="forecast-engine-snapshot-grid"><article><span>${esc(t('forecastEngineOverallSpread'))}</span><strong>${esc(levelLabel)}</strong><small>${esc(t('forecastEngineMarkedDays',{count:summary.marked,total:dates.length}))}</small></article><article><span>${esc(t('forecastEnginePeakDay'))}</span><strong>${esc(forecastEngineShortDate(summary.peak.date))}</strong><small>${esc(t('forecastEngineInspectDay'))}</small></article><article><span>${esc(t('forecastEngineMainDriver'))}</span><strong>${weatherIcons.renderMetric(driver.icon,{size:'tiny'})}${esc(driver.label)}</strong><small>${esc(driver.value)}</small></article></div><p class="forecast-engine-comparison-note"><span aria-hidden="true">ⓘ</span>${esc(t('forecastEngineCentralDifferenceNote'))}</p></section>`;
}
function renderForecastEngineLineChart(dates,matrix,selected,{key,detailKey=null,label,unit='',digits=1,kind=null}){
  const {t}=i18n(),display=value=>kind&&Number.isFinite(value)?unitValue(kind,value):value,rows=FORECAST_ENGINES.map(engine=>({engine,values:dates.map(date=>display(forecastEngineMetricValue(matrix[engine]?.[date],key)))})),rawDetails=dates.map(date=>detailKey?matrix[selected]?.[date]?.engineDetails?.[detailKey]||null:null),details=rawDetails.map(detail=>detail?{...detail,allSourceInterval:detail.allSourceInterval?{low:display(detail.allSourceInterval.low),high:display(detail.allSourceInterval.high)}:null,interval:detail.interval?{low:display(detail.interval.low),high:display(detail.interval.high)}:null}:null),intervalValues=details.flatMap(detail=>[detail?.allSourceInterval?.low,detail?.allSourceInterval?.high,detail?.interval?.low,detail?.interval?.high]).filter(Number.isFinite),finite=[...rows.flatMap(row=>row.values).filter(Number.isFinite),...intervalValues];
  if(!finite.length)return '';
  const w=1240,h=320,pad={l:58,r:24,t:22,b:44},rawMin=Math.min(...finite),rawMax=Math.max(...finite),minimumSpan=kind==='temperature'?unitValue('temperatureDelta',.5):kind?unitValue(kind,.5):.5,rawSpan=Math.max(minimumSpan,rawMax-rawMin),min=rawMin-rawSpan*.10,max=rawMax+rawSpan*.10,span=Math.max(minimumSpan,max-min),plotWidth=w-pad.l-pad.r,x=i=>pad.l+(dates.length<=1?0:i/(dates.length-1))*plotWidth,y=v=>pad.t+(max-v)/span*(h-pad.t-pad.b),ticks=Array.from({length:4},(_,i)=>min+(span*i/3));
  const backgrounds=dates.map((date,i)=>{const divergence=forecastEngineDivergenceForDate(date,matrix),left=i===0?pad.l:(x(i-1)+x(i))/2,right=i===dates.length-1?w-pad.r:(x(i)+x(i+1))/2,labelKey=divergence.level==='high'?'forecastEngineDivergenceHigh':divergence.level==='medium'?'forecastEngineDivergenceMedium':'forecastEngineDivergenceLow';return `<rect class="forecast-engine-chart-divergence-bg ${divergence.level}" x="${left.toFixed(1)}" y="${pad.t}" width="${Math.max(0,right-left).toFixed(1)}" height="${h-pad.t-pad.b}"><title>${esc(forecastEngineShortDate(date))} · ${esc(t(labelKey))}</title></rect>`;}).join('');
  const intervalBars=details.map((detail,i)=>{const bar=(interval,barKind,width,labelKey)=>{const low=interval?.low,high=interval?.high;if(!Number.isFinite(low)||!Number.isFinite(high))return '';const top=y(Math.max(low,high)),bottom=y(Math.min(low,high));return `<rect class="forecast-engine-chart-interval ${barKind}" x="${(x(i)-width/2).toFixed(1)}" y="${top.toFixed(1)}" width="${width}" height="${Math.max(2,bottom-top).toFixed(1)}" rx="${width/2}"><title>${esc(forecastEngineShortDate(dates[i]))} · ${esc(t(labelKey))} ${esc(forecastEngineFormatInterval(interval,unit,digits))}</title></rect>`;};return `${bar(detail?.allSourceInterval,'all-sources',30,'forecastEngineAllSourcesRange')}${bar(detail?.interval,'retained',10,'forecastEngineRetainedRange')}`;}).join('');
  const grid=ticks.map(v=>`<g><line class="forecast-engine-chart-gridline" x1="${pad.l}" x2="${w-pad.r}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}"/><text class="forecast-engine-chart-axis" x="${pad.l-8}" y="${(y(v)+4).toFixed(1)}" text-anchor="end">${esc(fmt(v,digits))}${esc(unit)}</text></g>`).join('');
  const xLabels=dates.map((date,i)=>`<text class="forecast-engine-chart-axis date" x="${x(i).toFixed(1)}" y="${h-12}" text-anchor="middle">${esc(forecastEngineShortDate(date))}</text>`).join('');
  const series=rows.map(row=>{const cls=`engine-${row.engine.toLowerCase().replaceAll('_','-')}`,points=row.values.map((value,i)=>Number.isFinite(value)?`${x(i).toFixed(1)},${y(value).toFixed(1)}`:null).filter(Boolean).join(' '),dots=row.values.map((value,i)=>Number.isFinite(value)?`<circle class="forecast-engine-chart-dot ${cls} ${row.engine===selected?'selected-engine':''}" cx="${x(i).toFixed(1)}" cy="${y(value).toFixed(1)}" r="${row.engine===selected?4:3}"><title>${esc(forecastEngineName(row.engine))} · ${esc(fmt(value,digits))}${esc(unit)}</title></circle>`:'').join('');return `${points?`<polyline class="forecast-engine-chart-line ${cls} ${row.engine===selected?'selected-engine':''}" points="${points}"/>`:''}${dots}`;}).join('');
  const legend=FORECAST_ENGINES.map(engine=>`<span class="${engine===selected?'selected-engine':''}"><i class="engine-${engine.toLowerCase().replaceAll('_','-')}"></i>${esc(forecastEngineName(engine))}</span>`).join(''),intervalLegend=intervalValues.length?`<span class="forecast-engine-interval-legend all-sources"><i></i>${esc(t('forecastEngineAllSourcesRange'))}</span><span class="forecast-engine-interval-legend retained"><i></i>${esc(t('forecastEngineRetainedRange'))}</span>`:'';
  return `<article class="forecast-engine-chart-card"><div class="forecast-engine-chart-head"><h4>${esc(label)}</h4><span>${esc(t('forecastEngineChartSelected',{engine:forecastEngineName(selected)}))}</span></div><svg class="forecast-engine-chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="${attr(`${label}. ${t('forecastEngineCentralDifferenceNote')}`)}" preserveAspectRatio="xMidYMid meet">${backgrounds}${intervalBars}${grid}${xLabels}${series}</svg><div class="forecast-engine-chart-legend">${legend}${intervalLegend}</div></article>`;
}

function renderForecastEngineDivergenceTimeline(dates,matrix,selectedDate){
  const {t}=i18n();
  const items=dates.map(date=>{const {drivers,score,level}=forecastEngineDivergenceForDate(date,matrix),label=t(level==='high'?'forecastEngineDivergenceHigh':level==='medium'?'forecastEngineDivergenceMedium':'forecastEngineDivergenceLow'),width=Math.max(8,Math.min(100,Math.round(score*100))),active=date===selectedDate;
    const metrics=drivers.slice(0,2).map((driver,index)=>{const meta=forecastEngineDriverMeta(driver),metricWidth=Math.min(100,Math.round(driver.score*100));return `<div class="forecast-engine-divergence-metric ${index===0?'primary':''}"><div><span>${meta.icon?weatherIcons.renderMetric(meta.icon,{size:'micro'}):''}${esc(meta.label)}</span><b>${esc(meta.value)}</b></div><i aria-hidden="true"><em style="--metric-width:${metricWidth}%"></em></i></div>`;}).join('');
    return `<button type="button" role="tab" aria-selected="${active}" aria-controls="forecast-engine-detail-panel" class="forecast-engine-divergence-day ${level} ${active?'selected':''}" data-engine-detail-date="${attr(date)}"><div class="forecast-engine-divergence-day-head"><span>${esc(forecastEngineShortDate(date))}</span><strong>${esc(label)}</strong></div><div class="forecast-engine-divergence-meter" aria-hidden="true"><i style="--divergence:${width}%"></i></div><div class="forecast-engine-divergence-driver">${esc(t('forecastEngineMainDriver'))}</div><div class="forecast-engine-divergence-metrics">${metrics}</div><small>${esc(t('forecastEngineInspectDay'))}</small></button>`;
  }).join('');
  return `<section class="forecast-engine-divergence"><div class="forecast-engine-visual-head compact"><div><h4>${esc(t('forecastEngineDivergenceTimeline'))}</h4><p>${esc(t('forecastEngineDivergenceTimelineBody'))}</p></div></div><div class="forecast-engine-divergence-track" role="tablist" aria-label="${attr(t('forecastEngineDetailDateAria'))}">${items}</div></section>`;
}
function renderForecastEngineComparisonModal(cityId){
  const {t}=i18n(),city=state.cities.find(c=>c.id===cityId),f=state.forecasts[cityId];
  if(!city||!f)return `<div class="empty-state compact">${esc(t('insufficientData'))}</div>`;
  const selected=state.settings.forecastEngine||'MULTI_CONSENSUS',today=cityToday(f.city.timezone),dates=[...new Set(Object.values(f.seriesByModel||{}).flatMap(series=>series.daily?.dates||[]))].filter(date=>date>=today).sort().slice(0,7),contexts=Object.fromEntries(FORECAST_ENGINES.map(engine=>[engine,forecastEngineContext(cityId,engine)])),matrix=Object.fromEntries(FORECAST_ENGINES.map(engine=>[engine,Object.fromEntries(dates.map(date=>[date,cachedAggregateDay(f,date,contexts[engine])]))]));
  const comparisonSummary=forecastEngineComparisonSummary(dates,matrix),detailDate=dates.includes(state.modal?.detailDate)?state.modal.detailDate:comparisonSummary?.peak?.date||dates[0]||null;
  const engineCards=FORECAST_ENGINES.map(engine=>{const key=forecastEngineUi(engine).key,active=engine===selected;return `<article class="forecast-engine-overview-card ${active?'selected-engine':''}"><div class="forecast-engine-overview-head"><strong>${esc(t(`forecastEngine${key}`))}</strong>${active?`<span>${esc(t('forecastEngineSelected'))}</span>`:''}</div><p>${esc(t(`forecastEngine${key}Desc`))}</p></article>`;}).join('');
  const detailFor=(agg,key)=>agg?.engineDetails?.[key]||null;
  const cell=(engine,main,{rangeDetail=null,metaDetail=rangeDetail,sub=''}={})=>{const active=engine===selected,meta=forecastEngineDetailMeta(metaDetail),ranges=forecastEngineIntervalMeta(rangeDetail,main?.unit||'',main?.digits??1,main?.kind||null);return `<td class="forecast-engine-result ${active?'selected-engine':''}"><strong>${main?.text??'—'}</strong>${sub?`<span>${sub}</span>`:''}${ranges}${meta?`<small class="forecast-engine-result-meta">${esc(meta)}</small>`:''}</td>`;};
  const rowsForDate=date=>{
    const row=(label,key,render)=>`<tr><th scope="row">${esc(label)}</th>${FORECAST_ENGINES.map(engine=>{const agg=matrix[engine][date];return render(engine,agg,detailFor(agg,key));}).join('')}</tr>`;
    return [
      row(t('tempMinimum'),'tempMin',(engine,agg,detail)=>cell(engine,{text:Number.isFinite(agg.tempMin)?measurement('temperature',agg.tempMin,{digits:1}):'—',unit:` ${unitLabel('temperature')}`,digits:1,kind:'temperature'},{rangeDetail:detail})),
      row(t('tempMaximum'),'tempMax',(engine,agg,detail)=>cell(engine,{text:Number.isFinite(agg.tempMax)?measurement('temperature',agg.tempMax,{digits:1}):'—',unit:` ${unitLabel('temperature')}`,digits:1,kind:'temperature'},{rangeDetail:detail})),
      row(t('timelineRainProbabilityShort'),'precipitation',(engine,agg)=>cell(engine,{text:Number.isFinite(agg.precipProbability)?`${Math.round(agg.precipProbability)} %`:'—',unit:' %',digits:0})),
      row(t('summaryRainExpectedLabel'),'precipitation',(engine,agg,detail)=>{const value=forecastEngineMetricValue(agg,'precipExpected');return cell(engine,{text:Number.isFinite(value)?measurement('precipitation',value):'—',unit:` ${unitLabel('precipitation')}`,digits:unitPrecision('precipitation'),kind:'precipitation'},{rangeDetail:detail});}),
      row(t('summaryRainIfWetLabel'),'precipitation',(engine,agg,detail)=>cell(engine,{text:Number.isFinite(agg.precipConditional)?esc(t('rainIfWetAmountShort',{amount:measurement('precipitation',agg.precipConditional)})):'—',unit:` ${unitLabel('precipitation')}`,digits:unitPrecision('precipitation'),kind:'precipitation'},{rangeDetail:detail?.conditionalInterval?{interval:detail.conditionalInterval}:null,metaDetail:null})),
      row(t('wind'),'wind',(engine,agg,detail)=>cell(engine,{text:Number.isFinite(agg.wind)?measurement('wind',agg.wind,{compact:true}):'—',unit:` ${unitLabel('wind')}`,digits:0,kind:'wind'},{rangeDetail:detail})),
      row(t('gusts'),'gust',(engine,agg,detail)=>cell(engine,{text:Number.isFinite(agg.gust)?measurement('wind',agg.gust,{compact:true}):'—',unit:` ${unitLabel('wind')}`,digits:0,kind:'wind'},{rangeDetail:detail})),
      row(t('cloudCoverage'),'cloud',(engine,agg,detail)=>cell(engine,{text:Number.isFinite(agg.cloud)?`${fmt(agg.cloud,0)} %`:'—',unit:' %',digits:0},{rangeDetail:detail})),
      `<tr><th scope="row">${esc(t('conditions'))}</th>${FORECAST_ENGINES.map(engine=>{const agg=matrix[engine][date],active=engine===selected,info=localizedConditionInfo(agg.condition);return `<td class="forecast-engine-result ${active?'selected-engine':''}"><strong>${esc(info.label)}</strong></td>`;}).join('')}</tr>`
    ].join('');
  };
  const dayTable=detailDate?`<section class="forecast-engine-day" id="forecast-engine-detail-panel" role="tabpanel"><div class="forecast-engine-day-head"><h3>${esc(dateLabel(detailDate,i18n().locale,'long'))}</h3><span>${esc(t('forecastEngineDetailSelectedDay'))}</span></div><div class="table-wrap forecast-engine-table-wrap"><table class="forecast-engine-table"><thead><tr><th>${esc(t('forecastEngineVariable'))}</th>${FORECAST_ENGINES.map(engine=>`<th class="${engine===selected?'selected-engine':''}">${esc(forecastEngineName(engine))}${engine===selected?`<span class="forecast-engine-selected-pill">${esc(t('forecastEngineSelected'))}</span>`:''}</th>`).join('')}</tr></thead><tbody>${rowsForDate(detailDate)}</tbody></table></div></section>`:'';
  const chartConfigs={tempMax:{key:'tempMax',detailKey:'tempMax',label:t('forecastEngineTempTrend'),button:t('tempMaximum'),unit:` ${unitLabel('temperature')}`,digits:1,kind:'temperature'},tempMin:{key:'tempMin',detailKey:'tempMin',label:t('tempMinimum'),button:t('tempMinimum'),unit:` ${unitLabel('temperature')}`,digits:1,kind:'temperature'},precipProbability:{key:'precipProbability',detailKey:null,label:t('forecastEngineRainProbabilityTrend'),button:t('timelineRainProbabilityShort'),unit:' %',digits:0},precipExpected:{key:'precipExpected',detailKey:'precipitation',label:t('forecastEngineRainTrend'),button:t('timelineRainAmountShort'),unit:` ${unitLabel('precipitation')}`,digits:unitPrecision('precipitation'),kind:'precipitation'},wind:{key:'wind',detailKey:'wind',label:t('forecastEngineWindTrend'),button:t('wind'),unit:` ${unitLabel('wind')}`,digits:0,kind:'wind'},gust:{key:'gust',detailKey:'gust',label:t('gusts'),button:t('gusts'),unit:` ${unitLabel('wind')}`,digits:0,kind:'wind'},cloud:{key:'cloud',detailKey:'cloud',label:t('cloudCoverage'),button:t('cloudCoverage'),unit:' %',digits:0}};
  const chartVariable=Object.prototype.hasOwnProperty.call(chartConfigs,state.modal?.chartVariable)?state.modal.chartVariable:'tempMax',chartConfig=chartConfigs[chartVariable];
  const chartSelector=`<div class="forecast-engine-variable-selector" role="group" aria-label="${attr(t('forecastEngineVariable'))}">${Object.entries(chartConfigs).map(([key,config])=>`<button class="chip ${key===chartVariable?'active':''}" aria-pressed="${key===chartVariable}" data-engine-chart-variable="${key}">${esc(config.button)}</button>`).join('')}</div>`;
  const visualChart=`<div class="forecast-engine-chart-grid">${renderForecastEngineLineChart(dates,matrix,selected,chartConfig)}</div>`;
  return `${renderForecastEngineComparisonSummary(dates,matrix)}<div class="forecast-engine-overview">${engineCards}</div><section class="forecast-engine-visual-section"><div class="forecast-engine-visual-head"><div><h3>${esc(t('forecastEngineVisualOverview'))}</h3><p>${esc(t('forecastEngineVisualOverviewBody'))}</p></div></div>${chartSelector}${visualChart}${renderForecastEngineDivergenceTimeline(dates,matrix,detailDate)}</section><section class="forecast-engine-comparison-days"><div class="forecast-engine-comparison-title"><div><h3>${esc(t('forecastEngineInspectDetails'))}</h3><p>${esc(t('forecastEngineDailyOutlook'))}</p></div><span>${esc(city.name)}${detailDate?` · ${esc(forecastEngineShortDate(detailDate))}`:''}</span></div>${dayTable||`<div class="empty-state compact">${esc(t('insufficientData'))}</div>`}</section>`;
}

function renderModal(){
  const {t}=i18n();if(!state.modal)return '';
  if(state.modal.type==='addCity')return `<div class="modal-backdrop" data-action="modal-backdrop"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div class="modal-head"><h2 id="modal-title">${esc(t('searchCity'))}</h2><button class="icon-btn" data-action="close-modal" aria-label="${esc(t('close'))}">×</button></div><div class="modal-content"><input id="city-search" class="search-input" value="${attr(state.modal.query||'')}" placeholder="${esc(t('searchPlaceholder'))}" autocomplete="off" autofocus><div id="city-search-status" role="status" aria-live="polite">${renderSearchStatus()}</div><div class="search-results" id="city-search-results">${renderSearchResults()}</div></div></div></div>`;
  if(state.modal.type==='cityMenu'){const c=state.cities.find(x=>x.id===state.modal.cityId);return `<div class="modal-backdrop" data-action="modal-backdrop"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div class="modal-head"><h2 id="modal-title">${esc(c?.name||t('city'))}</h2><button class="icon-btn" data-action="close-modal" aria-label="${esc(t('close'))}">×</button></div><div class="modal-content"><div class="modal-actions"><button class="btn tonal" data-refresh-city="${attr(c?.id)}">↻ ${esc(t('refresh'))}</button><button class="btn tonal" data-action="${c?.marineEnabled?'refresh-marine':'activate-marine'}" data-marine-city="${attr(c?.id)}">🌊 ${esc(c?.marineEnabled?t('refreshMarine'):t('activateMarine'))}</button><button class="btn danger" data-remove-city="${attr(c?.id)}">🗑 ${esc(t('remove'))}</button></div></div></div></div>`;}
  if(state.modal.type==='confidence')return `<div class="modal-backdrop" data-action="modal-backdrop"><div class="modal modal-wide" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div class="modal-head"><div><h2 id="modal-title">${esc(t('whyAgreement'))}</h2><span class="small">${esc(t('variableAnalysis'))}</span></div><button class="icon-btn" data-action="close-modal" aria-label="${esc(t('close'))}">×</button></div><div class="modal-content"><div class="banner info convergence-info-banner"><b>${esc(t('agreementNotAccuracy'))}</b><span>${esc(t('agreementNotAccuracyBody'))}</span></div>${renderDisagreementModal(state.modal.cityId||state.route.id,state.modal.focusTimestamp||null,Number.isFinite(state.modal.focusEpoch)?state.modal.focusEpoch:null)}<details class="method-details"><summary>${esc(t('method'))}<span class="mc-disclosure-chevron" aria-hidden="true"></span></summary><p>${esc(t('methodTemp'))}</p><p>${esc(t('methodWind'))}</p><p>${esc(t('methodRain'))}</p></details></div></div></div>`;
  if(state.modal.type==='cityCompare'){const selected=new Set(state.modal.selectedIds||[]);return `<div class="modal-backdrop" data-action="modal-backdrop"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div class="modal-head"><div><h2 id="modal-title">${esc(t('compareCities'))}</h2><span class="small">${esc(t('compareCitiesModal'))}</span></div><button class="icon-btn" data-action="close-modal" aria-label="${esc(t('close'))}">×</button></div><div class="modal-content"><div class="city-compare-picker">${favoriteCities().map(c=>`<button class="city-compare-choice ${selected.has(c.id)?'active':''}" aria-pressed="${selected.has(c.id)}" data-city-compare-toggle="${attr(c.id)}"><span><strong>${esc(c.name)}</strong><small>${esc(placeLine(c))}</small></span><i>${selected.has(c.id)?'✓':'+'}</i></button>`).join('')}</div><div class="modal-footer"><span class="small">${esc(t('selectedOfThree',{count:selected.size}))}</span><button class="btn primary" data-action="apply-city-compare" ${selected.size<2?'disabled':''}>${esc(t('compare'))}</button></div></div></div></div>`;}
  if(state.modal.type==='forecastEngines'){const c=state.cities.find(x=>x.id===state.modal.cityId);return `<div class="modal-backdrop" data-action="modal-backdrop"><div class="modal modal-wide forecast-engine-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div class="modal-head forecast-engine-modal-head"><div class="forecast-engine-modal-heading"><h2 id="modal-title">${esc(t('forecastEngineModalTitle'))}</h2><strong class="forecast-engine-modal-city">${esc(c?.name||t('city'))}</strong><span class="small">${esc(t('forecastEngineModalSubtitle'))}</span></div><button class="icon-btn" data-action="close-modal" aria-label="${esc(t('close'))}">×</button></div><div class="modal-content forecast-engine-modal-content">${renderForecastEngineComparisonModal(state.modal.cityId||state.route.id)}</div></div></div>`;}
  if(state.modal.type==='radar'){
    const c=state.cities.find(x=>x.id===state.modal.cityId),radarMode=['observation','projection'].includes(state.modal.radarMode)?state.modal.radarMode:'observation',radarRange=['near','regional','wide'].includes(state.modal.radarRange)?state.modal.radarRange:'near',radarHorizon=[15,30,45,60].includes(Number(state.modal.radarHorizon))?Number(state.modal.radarHorizon):30,radarFullscreen=Boolean(state.modal.radarFullscreen),modeButton=(mode,key)=>`<button class="seg-btn ${radarMode===mode?'active':''}" data-radar-mode="${mode}" aria-pressed="${radarMode===mode}">${esc(t(key))}</button>`,rangeButton=(range,key)=>`<button class="seg-btn ${radarRange===range?'active':''}" data-radar-range="${range}" aria-pressed="${radarRange===range}">${esc(t(key))}</button>`,horizonButton=minute=>`<button class="seg-btn ${radarHorizon===minute?'active':''}" data-radar-horizon="${minute}" aria-pressed="${radarHorizon===minute}">+${minute}</button>`;
    return `<div class="modal-backdrop" data-action="modal-backdrop"><div class="modal modal-wide radar-modal ${radarFullscreen?'is-fullscreen':''}" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div class="modal-head radar-modal-head"><div><h2 id="modal-title">${esc(t('rainRadar'))}</h2><span class="small">${esc(c?.name||t('city'))} · ${esc(t('radarSubtitle'))}</span></div><div class="radar-modal-actions"><button class="icon-btn radar-fullscreen-btn" type="button" data-radar-fullscreen aria-pressed="${radarFullscreen}" aria-label="${esc(t(radarFullscreen?'radarExitFullscreen':'radarEnterFullscreen'))}" title="${esc(t(radarFullscreen?'radarExitFullscreen':'radarEnterFullscreen'))}"><span class="radar-fullscreen-enter">${uiIcon('expand',18)}</span><span class="radar-fullscreen-exit">${uiIcon('collapse',18)}</span></button><button class="icon-btn" data-action="close-modal" aria-label="${esc(t('close'))}">×</button></div></div><div class="modal-content radar-modal-content" data-radar-root data-radar-mode="${radarMode}" data-radar-fullscreen="${radarFullscreen}"><div class="radar-toolbar"><div class="radar-toolbar-controls"><div class="radar-mode-group" aria-label="${esc(t('radarMode'))}">${modeButton('observation','radarModeObservation')}${modeButton('projection','radarModeProjection')}</div><div class="radar-range-group" aria-label="${esc(t('radarRange'))}">${rangeButton('near','radarRangeNear')}${rangeButton('regional','radarRangeRegional')}${rangeButton('wide','radarRangeWide')}</div></div><div class="radar-status" data-radar-status>${esc(t('radarLoading'))}</div></div><div class="radar-map-stage" data-radar-stage><div class="radar-base-layer" data-radar-base aria-hidden="true"></div><img class="radar-precip-layer" data-radar-image alt="" draggable="false"><canvas class="radar-nowcast-layer" data-radar-nowcast aria-hidden="true"></canvas><div class="radar-map-shade" aria-hidden="true"></div><div class="radar-nowcast-badge">${esc(t('radarNowcastBadge'))}</div><div class="radar-center-marker" aria-label="${esc(t('radarCenterLocality',{city:c?.name||t('city')}))}"><span></span><strong>${esc(c?.name||t('city'))}</strong></div><div class="radar-compass" aria-hidden="true">N</div><div class="radar-attribution"><a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap</a> · <a href="https://www.rainviewer.com/" target="_blank" rel="noopener noreferrer">RainViewer</a></div></div><div class="radar-legend"><div class="radar-intensity-legend"><span>${esc(t('radarIntensity'))}</span><div class="radar-intensity-scale"><div class="radar-gradient" aria-hidden="true"></div><div class="radar-intensity-labels"><small>${esc(t('radarLight'))}</small><small>${esc(t('radarModerate'))}</small><small>${esc(t('radarHeavy'))}</small></div></div></div><div class="radar-projection-legend"><span>${esc(t('radarProjectionReading'))}</span><span class="radar-zone-key probable"><i></i>${esc(t('radarProbableZone'))}</span><span class="radar-zone-key forecast"><i></i>${esc(t('radarForecastZone'))}</span><span class="radar-zone-key observed"><i></i>${esc(t('radarObservedTrajectory'))}</span><span class="radar-zone-key projected"><i></i>${esc(t('radarProjectedTrajectory'))}</span></div></div><div class="radar-playback" data-radar-observation-controls><button class="radar-play-button" data-radar-play aria-label="${esc(t('radarPlay'))}" title="${esc(t('radarPlay'))}">▶</button><div class="radar-time-block"><strong data-radar-time>—</strong><span>${esc(t('radarObserved'))}</span></div><input class="radar-slider" data-radar-slider type="range" min="0" max="0" value="0" aria-label="${esc(t('radarTimeline'))}"></div><div class="radar-projection-info" data-radar-projection-controls><div><strong>${esc(t('radarProjectionTitle'))}</strong><span>${esc(t('radarProjectionLead'))}</span></div><div class="radar-projection-actions"><div class="radar-horizon-selector" aria-label="${esc(t('radarProjectionHorizons'))}">${[15,30,45,60].map(horizonButton).join('')}</div><button class="btn subtle radar-recalculate-button" type="button" data-radar-recalculate aria-busy="false" title="${esc(t('radarProjectionRecalculate'))}"><span class="radar-recalculate-icon" aria-hidden="true">↻</span><span data-radar-recalculate-label>${esc(t('radarProjectionRecalculate'))}</span></button></div></div><div class="radar-nowcast-summary loading" data-radar-nowcast-summary><span class="loader"></span><span>${esc(t('radarNowcastAnalyzing'))}</span></div><section class="radar-nowcast-panel"><div class="radar-panel-head"><h3>${esc(t('radarNextHours'))}</h3><span class="radar-model-badge">${esc(t('multiModelForecast'))}</span></div><div data-radar-forecast></div></section><p class="small radar-privacy-note">${esc(t('radarPrivacyNote'))}</p></div></div></div>`;
  }
  if(state.modal.type==='donate')return `<div class="modal-backdrop" data-action="modal-backdrop"><div class="modal support-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div class="modal-head"><h2 id="modal-title">♡ ${esc(t('supportTitle'))}</h2><button class="icon-btn" data-action="close-modal" aria-label="${esc(t('close'))}">×</button></div><div class="modal-content"><p class="support-intro">${esc(t('supportBodyDetailed'))}</p><div class="donation-grid"><a class="donation-card" data-analytics-link="liberapay" href="https://liberapay.com/Pat0chat" target="_blank" rel="noopener"><span class="donation-icon">💝</span><span><strong>Liberapay</strong><small>${esc(t('donationLiberapay'))}</small></span>${uiIcon('external',16)}</a><a class="donation-card" data-analytics-link="kofi" href="https://ko-fi.com/pat0chat" target="_blank" rel="noopener"><span class="donation-icon">☕</span><span><strong>Ko-Fi</strong><small>${esc(t('donationKofi'))}</small></span>${uiIcon('external',16)}</a><a class="donation-card" data-analytics-link="github-sponsors" href="https://github.com/sponsors/Pat0chat" target="_blank" rel="noopener"><span class="donation-icon">💜</span><span><strong>GitHub Sponsors</strong><small>${esc(t('donationGithub'))}</small></span>${uiIcon('external',16)}</a></div><div class="donation-disclaimer">${esc(t('donationDisclaimer'))}</div></div></div></div>`;
  return '';
}

function closeModal(){
  if(!state.modal)return;
  const closing={...state.modal};
  const previous=lastFocusedBeforeModal;
  cancelCitySearch(); state.modal=null; render();
  requestAnimationFrame(()=>{
    let target=null;
    if(closing.type==='addCity')target=document.querySelector('[data-action="open-add-city"]');
    else if(closing.type==='cityMenu')target=document.querySelector(`[data-city-menu="${CSS.escape(closing.cityId||'')}"]`);
    else if(closing.type==='confidence')target=document.querySelector('[data-action="why-confidence"]');
    else if(closing.type==='forecastEngines')target=document.querySelector('[data-action="open-engine-comparison"]');
    else if(closing.type==='radar')target=document.querySelector('[data-action="open-radar"]');
    else if(closing.type==='cityCompare')target=document.querySelector('[data-action="open-city-compare"]');
    else if(closing.type==='donate')target=document.querySelector('[data-action="donate"]');
    (target||(previous?.isConnected?previous:null))?.focus?.({preventScroll:true});
  });
}
function chartHoverKeyLabel(key,mode,dateStyle='DEFAULT'){
  if(!key)return '';
  if(dateStyle==='FULL_DATE')return biasFullDateLabel(String(key).slice(0,10),true);
  return mode==='HOURLY'?`${dateLabel(String(key).slice(0,10),i18n().locale)} ${timeLabel(String(key))}`:dateLabel(String(key).slice(0,10),i18n().locale);
}
function chartHoverContext(svg){
  let hover=chartHoverDataCache.get(svg);if(hover)return hover;
  try{
    const keys=JSON.parse(svg.dataset.hoverKeys||'[]'),values=JSON.parse(svg.dataset.hoverValues||'[]'),shell=svg.closest('.hover-chart-shell');
    hover={keys,values,shell,crosshair:svg.querySelector('[data-hover-crosshair]'),markers:[...svg.querySelectorAll('[data-hover-marker]')],seriesItems:[],status:shell?.querySelector('[data-hover-status]')||null,lastIndex:-1};
    if(svg.dataset.hoverChart!=='agreement-band')hover.seriesItems=values.map((_,si)=>shell?.querySelector(`[data-hover-series="${si}"]`)||null);
    if(svg.dataset.hoverChart==='bias-history'){hover.gaps=JSON.parse(svg.dataset.hoverGaps||'[]');hover.gapEl=shell?.querySelector('[data-bias-hover-gap]')||null;}
    else hover.bandEls={mean:shell?.querySelector('[data-band-hover-mean]')||null,range:shell?.querySelector('[data-band-hover-range]')||null,probable:shell?.querySelector('[data-band-hover-probable]')||null,retained:shell?.querySelector('[data-band-hover-retained]')||null,agreement:shell?.querySelector('[data-band-hover-agreement]')||null,models:shell?.querySelector('[data-band-hover-models]')||null,rain:shell?.querySelector('[data-band-hover-rain]')||null};
    chartHoverDataCache.set(svg,hover);return hover;
  }catch{return null;}
}
function handleChartPointerMoveScheduled(e){
  if(e.pointerType==='touch'||!e.target?.closest?.('svg[data-hover-chart]'))return;
  pendingChartPointerEvent=e;if(chartHoverFrame)return;
  chartHoverFrame=requestAnimationFrame(()=>{chartHoverFrame=0;const event=pendingChartPointerEvent;pendingChartPointerEvent=null;if(event)handleChartPointerMove(event);});
}
function handleChartPointerMove(e){
  const svg=e.target?.closest?.('svg[data-hover-chart]');if(!svg||!app.contains(svg))return;
  const rect=svg.getBoundingClientRect?.();if(!rect?.width)return;
  const hover=chartHoverContext(svg);if(!hover?.keys?.length||!hover.shell)return;const {keys,values,shell}=hover;
  const plotLeft=Number(svg.dataset.plotLeft),plotRight=Number(svg.dataset.plotRight),plotTop=Number(svg.dataset.plotTop),plotBottom=Number(svg.dataset.plotBottom),scaleMin=Number(svg.dataset.scaleMin),scaleMax=Number(svg.dataset.scaleMax),viewWidth=svg.viewBox?.baseVal?.width||Number(String(svg.getAttribute('viewBox')||'0 0 1 1').split(/\s+/)[2])||1;
  const sx=(e.clientX-rect.left)*viewWidth/rect.width,ratio=Math.max(0,Math.min(1,(sx-plotLeft)/Math.max(1,plotRight-plotLeft))),index=Math.max(0,Math.min(keys.length-1,Math.round(ratio*(keys.length-1)))),x=plotLeft+index*(plotRight-plotLeft)/Math.max(1,keys.length-1);
  if(hover.lastIndex===index)return;hover.lastIndex=index;
  const when=chartHoverKeyLabel(keys[index],svg.dataset.hoverMode,svg.dataset.hoverDateStyle),unit=svg.dataset.hoverUnit||'',digits=Number(svg.dataset.hoverDigits)||0,rainUnit=svg.dataset.hoverRainUnit||unitLabel('precipitation'),rainDigits=Number(svg.dataset.hoverRainDigits)||unitPrecision('precipitation');shell.classList.add('is-hovering');if(hover.status)hover.status.textContent=i18n().t('chartHoverAt',{when});
  if(hover.crosshair){hover.crosshair.setAttribute('x1',String(x));hover.crosshair.setAttribute('x2',String(x));}
  if(svg.dataset.hoverChart==='agreement-band'){
    const row=values?.[index]||[],mean=row[0],min=row[1],max=row[2],probableLow=row[3],probableHigh=row[4],retainedLow=row[5],retainedHigh=row[6],percent=row[7],modelCount=row[8],familyCount=row[9],rainProbability=row[10],rainConditional=row[11],els=hover.bandEls||{},formatRange=(low,high)=>Number.isFinite(low)&&Number.isFinite(high)?`${fmt(low,digits)}–${fmt(high,digits)} ${unit}`:'—';
    if(els.mean)els.mean.textContent=Number.isFinite(mean)?`${fmt(mean,digits)} ${unit}`:'—';
    if(els.range)els.range.textContent=formatRange(min,max);
    if(els.probable)els.probable.textContent=formatRange(probableLow,probableHigh);
    if(els.retained)els.retained.textContent=formatRange(retainedLow,retainedHigh);
    if(els.agreement){els.agreement.textContent=Number.isFinite(percent)?`${Math.round(percent)}%`:'—';els.agreement.classList.remove('high','medium','low');if(Number.isFinite(percent))els.agreement.classList.add(confidenceClass(percent));}
    if(els.models)els.models.textContent=[Number.isFinite(familyCount)?`${familyCount} ${i18n().t('familiesShort')}`:'',Number.isFinite(modelCount)?modelCountLabel(modelCount):''].filter(Boolean).join(' · ');
    if(els.rain)els.rain.textContent=[Number.isFinite(rainProbability)?`${i18n().t('timelineRainProbabilityShort')} ${Math.round(rainProbability)}%`:'',Number.isFinite(rainConditional)?`${i18n().t('timelineRainIfWetShort')} ${fmt(rainConditional,rainDigits)} ${rainUnit}`:''].filter(Boolean).join(' · ');
    [mean,min,max].forEach((value,si)=>{const marker=hover.markers[si];if(marker){if(Number.isFinite(value)&&Number.isFinite(scaleMin)&&Number.isFinite(scaleMax)&&scaleMax!==scaleMin){const yy=plotTop+(scaleMax-value)*(plotBottom-plotTop)/(scaleMax-scaleMin);marker.setAttribute('cx',String(x));marker.setAttribute('cy',String(yy));marker.classList.add('active');}else marker.classList.remove('active');}});
    return;
  }
  values.forEach((row,si)=>{const value=row?.[index],item=hover.seriesItems[si],marker=hover.markers[si];if(item){const valueEl=item.querySelector('[data-hover-value]');if(valueEl)valueEl.textContent=Number.isFinite(value)?`${fmt(value,digits)} ${unit}`:'—';}if(marker){if(Number.isFinite(value)&&Number.isFinite(scaleMin)&&Number.isFinite(scaleMax)&&scaleMax!==scaleMin){const yy=plotTop+(scaleMax-value)*(plotBottom-plotTop)/(scaleMax-scaleMin);marker.setAttribute('cx',String(x));marker.setAttribute('cy',String(yy));marker.classList.add('active');}else marker.classList.remove('active');}});
  if(svg.dataset.hoverChart==='bias-history'&&hover.gapEl){const gap=hover.gaps?.[index];hover.gapEl.textContent=Number.isFinite(gap)?`${gap>0?'+':''}${fmt(gap,digits)} ${unit}`:'—';}
}
function clearChartHover(svg){
  const hover=svg?chartHoverContext(svg):null,shell=hover?.shell||svg?.closest?.('.hover-chart-shell');if(!shell)return;if(hover)hover.lastIndex=-1;shell.classList.remove('is-hovering');if(hover?.status)hover.status.textContent=i18n().t('chartHoverHint');else{const status=shell.querySelector('[data-hover-status]');if(status)status.textContent=i18n().t('chartHoverHint');}(hover?.markers||[...svg.querySelectorAll('[data-hover-marker]')]).forEach(el=>el.classList.remove('active'));shell.querySelectorAll('[data-hover-value]').forEach(el=>{el.textContent='—';});
  if(svg?.dataset?.hoverChart==='agreement-band'){const els=hover?.bandEls||{};if(els.mean)els.mean.textContent='—';if(els.range)els.range.textContent='—';if(els.probable)els.probable.textContent='—';if(els.retained)els.retained.textContent='—';if(els.agreement){els.agreement.textContent='—';els.agreement.classList.remove('high','medium','low');}if(els.models)els.models.textContent='';if(els.rain)els.rain.textContent='';}
  if(svg?.dataset?.hoverChart==='bias-history'&&hover?.gapEl)hover.gapEl.textContent='—';
}
function handleChartPointerOut(e){
  const svg=e.target?.closest?.('svg[data-hover-chart]');if(!svg||!app.contains(svg)||e.pointerType==='touch')return;if(e.relatedTarget&&svg.contains(e.relatedTarget))return;if(chartHoverFrame){cancelAnimationFrame(chartHoverFrame);chartHoverFrame=0;}pendingChartPointerEvent=null;clearChartHover(svg);
}

function graphicRulerContext(plots){
  let context=graphicRulerContextCache.get(plots);if(context)return context;
  const track=plots.closest('[data-graphic-ruler-track]'),ruler=plots.querySelector('[data-graphic-ruler]'),scroller=plots.closest('.graphic-scroll');if(!track||!ruler||!scroller)return null;
  context={track,ruler,scroller,label:ruler.querySelector('[data-graphic-ruler-label]'),summary:{temp:ruler.querySelector('[data-graphic-ruler-temp]'),apparent:ruler.querySelector('[data-graphic-ruler-apparent]'),dew:ruler.querySelector('[data-graphic-ruler-dew]'),humidity:ruler.querySelector('[data-graphic-ruler-humidity]'),pressure:ruler.querySelector('[data-graphic-ruler-pressure]'),rain:ruler.querySelector('[data-graphic-ruler-rain]'),wind:ruler.querySelector('[data-graphic-ruler-wind]'),gust:ruler.querySelector('[data-graphic-ruler-gust]')},hours:[...track.querySelectorAll('[data-graphic-hour-index]')].map(hour=>({date:hour.dataset.graphicRulerDate||'',hour:hour.dataset.graphicRulerHour||'',temp:hour.dataset.graphicRulerTemp||'—',apparent:hour.dataset.graphicRulerApparent||'—',dew:hour.dataset.graphicRulerDew||'—',humidity:hour.dataset.graphicRulerHumidity||'—',pressure:hour.dataset.graphicRulerPressure||'—',rain:hour.dataset.graphicRulerRain||'—',wind:hour.dataset.graphicRulerWind||'—',gust:hour.dataset.graphicRulerGust||'—'})),viewportLeft:null,lastIndex:-1};graphicRulerContextCache.set(plots,context);return context;
}
function handleGraphicRulerPointerMoveScheduled(e){
  if(!isGraphicForecastRoute()||e.pointerType==='touch')return;const plots=e.target?.closest?.('.graphic-plots');if(!plots||!app.contains(plots))return;
  pendingGraphicRulerEvent={plots,clientX:e.clientX};if(graphicRulerFrame)return;graphicRulerFrame=requestAnimationFrame(()=>{graphicRulerFrame=0;const pending=pendingGraphicRulerEvent;pendingGraphicRulerEvent=null;if(!pending?.plots?.isConnected)return;const {plots,clientX}=pending,context=graphicRulerContext(plots);if(!context)return;const {track,ruler,scroller,label}=context,leftPad=Number(track.dataset.graphicLeftPad)||0,step=Number(track.dataset.graphicStep)||1,count=Math.max(0,Number(track.dataset.graphicCount)||0);if(context.viewportLeft==null)context.viewportLeft=scroller.getBoundingClientRect().left;const localX=clientX-context.viewportLeft+scroller.scrollLeft,minX=leftPad,maxX=leftPad+Math.max(0,count-1)*step+step;if(!count||localX<minX||localX>maxX){ruler.hidden=true;context.lastIndex=-1;return;}const index=Math.max(0,Math.min(count-1,Math.round((localX-leftPad-step/2)/step)));if(context.lastIndex!==index){const x=leftPad+index*step+step/2,slot=context.hours[index]||{};context.lastIndex=index;ruler.style.setProperty('--graphic-ruler-x',`${x}px`);if(label)label.textContent=[slot.date,slot.hour].filter(Boolean).join(' · ');if(context.summary.temp)context.summary.temp.textContent=slot.temp||'—';if(context.summary.apparent)context.summary.apparent.textContent=slot.apparent||'—';if(context.summary.dew)context.summary.dew.textContent=slot.dew||'—';if(context.summary.humidity)context.summary.humidity.textContent=slot.humidity||'—';if(context.summary.pressure)context.summary.pressure.textContent=slot.pressure||'—';if(context.summary.rain)context.summary.rain.textContent=slot.rain||'—';if(context.summary.wind)context.summary.wind.textContent=slot.wind||'—';if(context.summary.gust)context.summary.gust.textContent=slot.gust||'—';}ruler.classList.toggle('badge-left',clientX>(document.documentElement.clientWidth||window.innerWidth)-310);ruler.hidden=false;});
}
function handleGraphicRulerPointerOut(e){
  if(!isGraphicForecastRoute())return;
  const plots=e.target?.closest?.('.graphic-plots');if(!plots||!app.contains(plots)||e.pointerType==='touch')return;if(e.relatedTarget&&plots.contains(e.relatedTarget))return;if(graphicRulerFrame){cancelAnimationFrame(graphicRulerFrame);graphicRulerFrame=0;}pendingGraphicRulerEvent=null;const ruler=plots.querySelector('[data-graphic-ruler]');if(ruler)ruler.hidden=true;const context=graphicRulerContextCache.get(plots);if(context)context.lastIndex=-1;
}
function handleGraphicTooltipPointerOver(e){
  if(!isGraphicForecastRoute()||e.pointerType==='touch')return;const target=graphicTooltipTarget(e.target);if(!target||!app.contains(target))return;if(e.relatedTarget&&target.contains(e.relatedTarget))return;showGraphicTooltip(target,{pinned:false});
}
function handleGraphicTooltipPointerOut(e){
  if(!isGraphicForecastRoute()||e.pointerType==='touch'||graphicTooltipState.pinned)return;const target=graphicTooltipTarget(e.target);if(!target||!app.contains(target))return;if(e.relatedTarget&&target.contains(e.relatedTarget))return;if(graphicTooltipState.target===target)clearGraphicTooltip();
}
function handleGraphicTooltipFocusIn(e){if(!isGraphicForecastRoute())return;const target=graphicTooltipTarget(e.target);if(target&&app.contains(target))showGraphicTooltip(target,{pinned:false});}
function handleGraphicTooltipFocusOut(e){if(!isGraphicForecastRoute()||graphicTooltipState.pinned)return;const target=graphicTooltipTarget(e.target);if(!target||graphicTooltipState.target!==target)return;if(e.relatedTarget&&target.contains(e.relatedTarget))return;clearGraphicTooltip();}

function graphicTooltipTarget(node){const target=node?.closest?.('[data-graphic-tooltip-target]')||null;return target?.dataset?.graphicTooltipTarget!==undefined?target:null;}
function graphicTooltipLayer(){const layer=app?.querySelector?.('[data-graphic-tooltip-layer]')||null;return layer?.dataset?.graphicTooltipLayer!==undefined?layer:null;}
function clearGraphicTooltip(){
  if(graphicTooltipFrame){cancelAnimationFrame(graphicTooltipFrame);graphicTooltipFrame=0;}
  const previous=graphicTooltipState.target,layer=graphicTooltipLayer();
  if(previous){previous.classList.remove('tooltip-open','tooltip-pinned');previous.setAttribute('aria-expanded','false');}
  graphicTooltipState.target=null;graphicTooltipState.pinned=false;
  if(layer){layer.hidden=true;layer.classList.remove('is-pinned');layer.removeAttribute('data-placement');const floating=layer.querySelector('.graphic-floating-tooltip');if(floating){floating.replaceChildren();floating.removeAttribute('style');floating.removeAttribute('id');floating.className='graphic-floating-tooltip';}}
}
function positionGraphicTooltip(){
  graphicTooltipFrame=0;
  const target=graphicTooltipState.target,layer=graphicTooltipLayer(),floating=layer?.querySelector?.('.graphic-floating-tooltip');
  if(!target||!layer||!floating||layer.hidden||!target.isConnected){if(target&&!target.isConnected)clearGraphicTooltip();return;}
  const rect=target.getBoundingClientRect(),margin=10,gap=12;
  floating.style.left='0px';floating.style.top='0px';floating.style.visibility='hidden';
  const box=floating.getBoundingClientRect(),viewportWidth=document.documentElement.clientWidth||window.innerWidth,viewportHeight=document.documentElement.clientHeight||window.innerHeight;
  let left=rect.left+rect.width/2-box.width/2,leftClamped=Math.max(margin,Math.min(Math.max(margin,viewportWidth-box.width-margin),left));
  let top=rect.top-box.height-gap,placement='top';
  if(top<margin){top=rect.bottom+gap;placement='bottom';}
  if(top+box.height>viewportHeight-margin)top=Math.max(margin,viewportHeight-box.height-margin);
  const anchorX=Math.max(18,Math.min(box.width-18,rect.left+rect.width/2-leftClamped));
  floating.style.left=`${leftClamped}px`;floating.style.top=`${top}px`;floating.style.setProperty('--graphic-tooltip-arrow-x',`${anchorX}px`);floating.style.visibility='visible';
  layer.dataset.placement=placement;
}
function scheduleGraphicTooltipPosition(){if(graphicTooltipFrame)return;graphicTooltipFrame=requestAnimationFrame(positionGraphicTooltip);}
function populateGraphicTooltipModels(point){
  if(point?.modelValues!==undefined)return;
  const forecast=state.forecasts[state.route?.id];
  point.modelValues=forecast?Object.entries(forecast.seriesByModel||{}).flatMap(([modelId,series])=>{
    const index=series?.hourly?.timestamps?.indexOf(point.timestamp)??-1;
    if(index<0)return [];
    const hourly=series.hourly;
    return [{modelId,temperature:hourly.temperature2m?.[index],apparentTemperature:hourly.apparentTemperature?.[index],dewPoint:hourly.dewPoint2m?.[index],humidity:hourly.relativeHumidity2m?.[index],precipitation:hourly.precipitation?.[index],precipitationProbability:hourly.precipitationProbability?.[index],pressure:hourly.pressureMsl?.[index],wind:hourly.windSpeed10m?.[index],windGust:hourly.windGusts10m?.[index],windDirection:hourly.windDirection10m?.[index]}];
  }):[];
}
function showGraphicTooltip(target,{pinned=false}={}){
  if(!target||!app.contains(target))return;
  if(graphicTooltipState.pinned&&graphicTooltipState.target!==target&&!pinned)return;
  const key=target.dataset.graphicTooltipKey||'',cached=key?graphicTooltipContentCache.get(key):null,layer=graphicTooltipLayer(),floating=layer?.querySelector?.('.graphic-floating-tooltip');if(!cached||!layer||!floating)return;
  if(graphicTooltipState.target&&graphicTooltipState.target!==target){graphicTooltipState.target.classList.remove('tooltip-open','tooltip-pinned');graphicTooltipState.target.setAttribute('aria-expanded','false');}
  graphicTooltipState.target=target;graphicTooltipState.pinned=Boolean(pinned);target.classList.add('tooltip-open');target.classList.toggle('tooltip-pinned',graphicTooltipState.pinned);target.setAttribute('aria-expanded',String(graphicTooltipState.pinned));
  floating.className=`graphic-floating-tooltip graphic-tooltip-${cached.type}`;
  if(cached.html==null){populateGraphicTooltipModels(cached.point);cached.html=graphicTooltipMarkup(cached.type,cached.point);}floating.innerHTML=cached.html;
  if(key)floating.id=key;else floating.removeAttribute('id');
  floating.setAttribute('role',graphicTooltipState.pinned?'dialog':'tooltip');floating.setAttribute('aria-modal','false');
  layer.hidden=false;layer.classList.toggle('is-pinned',graphicTooltipState.pinned);scheduleGraphicTooltipPosition();
}
function openGraphicTooltip(target){showGraphicTooltip(target,{pinned:true});}
function resetGraphicInteractions(){
  clearGraphicTooltip();
  graphicTooltipContentCache.clear();
  if(graphicRulerFrame){cancelAnimationFrame(graphicRulerFrame);graphicRulerFrame=0;}
  pendingGraphicRulerEvent=null;
}
function handleGraphicTooltipScroll(){if(graphicTooltipState.target)scheduleGraphicTooltipPosition();}
function handleGraphicTooltipViewportChange(){const plots=app?.querySelector?.('.graphic-plots'),context=plots?graphicRulerContextCache.get(plots):null;if(context)context.viewportLeft=null;if(graphicTooltipState.target)scheduleGraphicTooltipPosition();}

function handleGlobalKeydown(e){
  if(e.key==='Escape'&&app?.querySelector?.('.topbar-system-monitor.is-open')){e.preventDefault();const monitor=app.querySelector('.topbar-system-monitor.is-open'),trigger=monitor?.querySelector?.('[data-action="toggle-system-monitor"]');closeSystemMonitor();trigger?.focus?.();return;}
  if(e.key==='Escape'&&app?.querySelector?.('.nav-config-menu.is-open')){e.preventDefault();const configMenu=app.querySelector('.nav-config-menu.is-open'),trigger=configMenu?.querySelector?.('[data-action="toggle-config-menu"]');closeConfigMenus();trigger?.focus?.();return;}
  if(e.key==='Escape'&&app?.querySelector?.('.nav-install-menu.is-open')){e.preventDefault();const installMenu=app.querySelector('.nav-install-menu.is-open'),trigger=installMenu?.querySelector?.('[data-action="toggle-install-menu"]');closeInstallMenus();trigger?.focus?.();return;}
  if(e.key==='Escape'&&state.modal){e.preventDefault();closeModal();return;}
  if((e.key==='Enter'||e.key===' ')&&e.target?.matches?.('.brand[role="link"]')){e.preventDefault();go('#/');return;}
  if((e.key==='Enter'||e.key===' ')&&e.target?.matches?.('[data-city-open][role="link"]')){e.preventDefault();go(`#/city/${encodeURIComponent(e.target.dataset.cityOpen)}`);return;}
  if((e.key==='Enter'||e.key===' ')&&e.target?.matches?.('[data-action="open-graphic-view"][role="button"]')){e.preventDefault();const cityId=e.target.dataset.graphicCityId||state.route.id,city=state.cities.find(row=>row.id===cityId);if(city)openGraphicForecastView(city,e.target);return;}
  if(e.key!=='Tab'||!state.modal)return;
  const dialog=document.querySelector('.modal');if(!dialog)return;
  const focusable=[...dialog.querySelectorAll('button:not([disabled]),input:not([disabled]),a[href],[tabindex]:not([tabindex="-1"])')].filter(el=>el.offsetParent!==null);
  if(!focusable.length)return;const first=focusable[0],last=focusable.at(-1);
  if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}
  else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}
}

function handleDetailsToggle(e){
  const storageDetails=e.target?.closest?.('details[data-storage-advanced],details[data-storage-privacy-details],details[data-storage-cache-details]');
  if(storageDetails){
    if(storageDetails.hasAttribute('data-storage-advanced'))state.localDataUi.advancedOpen=storageDetails.open;
    else if(storageDetails.hasAttribute('data-storage-privacy-details'))state.localDataUi.privacyOpen=storageDetails.open;
    else if(storageDetails.hasAttribute('data-storage-cache-details'))state.localDataUi.cacheOpen=storageDetails.open;
    return;
  }
  const details=e.target?.closest?.('details[data-city-scenarios]');
  if(!details||!details.open||details.dataset.loaded==='1')return;
  const f=state.forecasts[details.dataset.cityScenarios],body=details.querySelector('[data-scenario-body]');if(!f||!body)return;
  const scenarios=cachedScenarios(f);
  body.innerHTML=scenarios.length?`${renderScenarioRows(scenarios,{compact:true})}${scenarioRemainderMarkup(scenarios)}`:`<div class="small">${esc(i18n().t('noScenarioAvailable'))}</div>`;
  details.dataset.loaded='1';
}
function handleAppInput(e){
  if(e.target?.id==='city-search')scheduleSearch(e.target.value);
  else if(e.target?.hasAttribute?.('data-graphic-agreement-toggle')){state.graphicAgreementVisible=Boolean(e.target.checked);e.target.closest?.('.graphic-view')?.classList?.toggle?.('show-agreement',state.graphicAgreementVisible);}
  else if(e.target?.dataset?.backupOption){state.backupOptions[e.target.dataset.backupOption]=Boolean(e.target.checked);}
  else if(e.target?.id==='backup-file-input'){const file=e.target.files?.[0];e.target.value='';if(file)void importLocalBackupFile(file);}
}

function updateSettingsChoiceButtons(attr,value){
  document.querySelectorAll?.(`[${attr}]`).forEach(btn=>{const active=btn.getAttribute(attr)===String(value);btn.classList.toggle('active',active);btn.setAttribute('aria-pressed',String(active));});
}
function refreshSettingsHistoryRows(){
  if(state.route.name!=='settings')return;const list=document.querySelector?.('.history-refresh-list');if(!list)return;
  const directive=interactionScrollContext||captureScrollContext();
  const favorites=favoriteCities();list.innerHTML=favorites.length?favorites.map(city=>renderBiasHistoryManagementRow(city)).join(''):`<div class="empty-state compact">${esc(i18n().t('addCityForHistory'))}</div>`;
  if(!stabilizeLocalScroll(directive))applyScrollDirective(directive);
}
function routeShowsWeatherActivity(){return ['home','city','compare','bias'].includes(state.route.name);}
function isGraphicForecastRoute(){return state.route.name==='city'&&state.route.view?.graphic===true;}

function handleAppClick(e){
  const analyticsLink=e.target.closest?.('[data-analytics-link]');if(analyticsLink&&app.contains(analyticsLink))void trackAnalyticsEvent('External Link Opened',state.route,{destination:analyticsLink.dataset.analyticsLink});
  if(!e.target.closest?.('.nav-install-menu'))closeInstallMenus();
  if(!e.target.closest?.('.nav-config-menu'))closeConfigMenus();
  if(!e.target.closest?.('.topbar-system-monitor'))closeSystemMonitor();
  const graphicTarget=graphicTooltipTarget(e.target);
  if(graphicTarget&&app.contains(graphicTarget)){e.preventDefault?.();openGraphicTooltip(graphicTarget);return;}
  if(graphicTooltipState.pinned&&!e.target.closest?.('.graphic-floating-tooltip'))clearGraphicTooltip();
  const target=e.target.closest?.('[data-action],[data-city-open],[data-city-menu],[data-refresh-city],[data-remove-city],[data-add-city-id],[data-confidence-metric],[data-chart-horizon],[data-detail-mode],[data-detail-tab],[data-timeline-mode],[data-timeline-layout],[data-theme],[data-language],[data-time-format],[data-refresh-interval],[data-model-sort],[data-model-toggle],[data-bias-refresh-city],[data-bias-model],[data-scroll-section],[data-compare-model],[data-export-format],[data-agreement-time],[data-density],[data-unit-system],[data-scenario-mode],[data-city-compare-toggle],[data-evolution-variable],[data-reliability-variable],[data-local-weighting],[data-forecast-engine],[data-engine-chart-variable],[data-engine-detail-date],[data-collapse-section],[data-error-action],[data-graphic-day]');
  if(!target||!app.contains(target))return;
  const previousInteractionScroll=interactionScrollContext;interactionScrollContext=captureScrollContext(target);
  try{
  if(target.dataset.errorAction){handleErrorAction(target);return;}
  if(target.dataset.graphicDay){const scroller=document.querySelector?.('.graphic-scroll');if(scroller){const left=Math.max(0,Number(target.dataset.graphicDay)||0);scroller.scrollTo?.({left,behavior:'smooth'});}return;}
  if(target.dataset.action){handleAction({currentTarget:target,target:e.target});return;}
  if(target.dataset.cityMenu){e.stopPropagation();lastFocusedBeforeModal=document.activeElement;state.modal={type:'cityMenu',cityId:target.dataset.cityMenu};render();return;}
  if(target.dataset.refreshCity){e.stopPropagation();if(state.modal){state.modal=null;render();}void refreshCityWithToast(target.dataset.refreshCity);return;}
  if(target.dataset.removeCity){removeCity(target.dataset.removeCity);return;}
  if(target.dataset.addCityId){addCityFromSearch(target.dataset.addCityId);return;}
  if(target.dataset.confidenceMetric){state.settings.confidenceMetric=target.dataset.confidenceMetric;persistSettings();syncCityViewUrl();void trackAnalyticsEvent('Forecast View Changed',state.route,{control:'metric',value:target.dataset.confidenceMetric});rerenderCitySectionOrPage('agreement');return;}
  if(target.dataset.chartHorizon){state.settings.chartHorizon=Number(target.dataset.chartHorizon);persistSettings();syncCityViewUrl();void trackAnalyticsEvent('Forecast View Changed',state.route,{control:'horizon',value:target.dataset.chartHorizon});rerenderCitySectionOrPage('agreement');return;}
  if(target.dataset.detailMode){state.settings.detailViewMode=target.dataset.detailMode;persistSettings();syncCityViewUrl();void trackAnalyticsEvent('Forecast View Changed',state.route,{control:'mode',value:target.dataset.detailMode});rerenderCitySectionOrPage('details');return;}
  if(target.dataset.detailTab){state.settings.detailTab=target.dataset.detailTab;persistSettings();syncCityViewUrl();void trackAnalyticsEvent('Forecast View Changed',state.route,{control:'tab',value:target.dataset.detailTab});rerenderCitySectionOrPage('details');return;}
  if(target.dataset.scenarioMode){const cityId=state.route.name==='city'?state.route.id:null,mode=['12H','J1','J2','J3','J4'].includes(target.dataset.scenarioMode)?target.dataset.scenarioMode:'12H';if(cityId)state.scenarioModeByCity[cityId]=mode;void trackAnalyticsEvent('Forecast View Changed',state.route,{control:'scenarios',value:mode});rerenderCitySectionOrPage('scenarios');return;}
  if(target.dataset.timelineMode){state.settings.timelineMode=target.dataset.timelineMode;persistSettings();syncCityViewUrl();void trackAnalyticsEvent('Forecast View Changed',state.route,{control:'timeline',value:target.dataset.timelineMode});rerenderCitySectionOrPage('timeline');return;}
  if(target.dataset.timelineLayout){state.settings.timelineLayout=target.dataset.timelineLayout;persistSettings();syncCityViewUrl();void trackAnalyticsEvent('Forecast View Changed',state.route,{control:'timeline-layout',value:target.dataset.timelineLayout});rerenderCitySectionOrPage('timeline');return;}
  if(target.dataset.evolutionVariable){state.evolutionVariable=target.dataset.evolutionVariable;void trackAnalyticsEvent('Forecast View Changed',state.route,{control:'evolution',value:target.dataset.evolutionVariable});rerenderCitySectionOrPage('evolution');return;}
  if(target.dataset.reliabilityVariable){state.reliabilityVariable=target.dataset.reliabilityVariable;void trackAnalyticsEvent('Forecast View Changed',state.route,{control:'reliability',value:target.dataset.reliabilityVariable});rerenderCitySectionOrPage('reliability');return;}
  if(target.dataset.localWeighting){state.settings.localWeightedConsensus=target.dataset.localWeighting==='on';persistSettings();updateSettingsChoiceButtons('data-local-weighting',target.dataset.localWeighting);stabilizeLocalScroll(interactionScrollContext);void trackAnalyticsEvent('Local Weighting Changed',state.route,{enabled:state.settings.localWeightedConsensus});toast(i18n().t(state.settings.localWeightedConsensus?'localWeightingToastOn':'localWeightingToastOff'),{id:'forecast-config',type:'success',title:i18n().t('forecastConfigToastTitle')});return;}
  if(target.dataset.forecastEngine){const engine=target.dataset.forecastEngine;if(!FORECAST_ENGINES.includes(engine))return;state.settings.forecastEngine=engine;persistSettings();void trackAnalyticsEvent('Forecast Engine Changed',state.route,{engine:engine.toLowerCase()});toast(i18n().t('forecastEngineChangedToast',{engine:forecastEngineName(engine)}),{id:'forecast-config',type:'success',title:i18n().t('forecastConfigToastTitle')});render({scroll:interactionScrollContext,immediate:true});return;}
  if(target.dataset.engineChartVariable&&state.modal?.type==='forecastEngines'){const variable=target.dataset.engineChartVariable,allowed=['tempMax','tempMin','precipProbability','precipExpected','wind','gust','cloud'];if(!allowed.includes(variable))return;state.modal.chartVariable=variable;rerenderForecastEngineModalPreservingView(forecastEngineModalControlSelector('data-engine-chart-variable',variable));return;}
  if(target.dataset.engineDetailDate&&state.modal?.type==='forecastEngines'){const date=target.dataset.engineDetailDate;state.modal.detailDate=date;rerenderForecastEngineModalPreservingView(forecastEngineModalControlSelector('data-engine-detail-date',date));return;}
  if(target.dataset.theme){state.settings.theme=target.dataset.theme;persistSettings();updateSettingsChoiceButtons('data-theme',target.dataset.theme);stabilizeLocalScroll(interactionScrollContext);return;}
  if(target.dataset.language){const nextLanguage=target.dataset.language,directive=interactionScrollContext;void changeLanguage(nextLanguage,directive);return;}
  if(target.dataset.timeFormat){if(!['H12','H24'].includes(target.dataset.timeFormat))return;state.settings.timeFormat=target.dataset.timeFormat;persistSettings();render({scroll:interactionScrollContext,immediate:true});return;}
  if(target.dataset.refreshInterval){state.settings.refreshInterval=target.dataset.refreshInterval;persistSettings();updateSettingsChoiceButtons('data-refresh-interval',target.dataset.refreshInterval);stabilizeLocalScroll(interactionScrollContext);toast(i18n().t('refreshIntervalChangedToast',{interval:refreshIntervalLabel(target.dataset.refreshInterval)}),{id:'forecast-config',type:'info',title:i18n().t('forecastConfigToastTitle')});void refreshDueCities();return;}
  if(target.dataset.modelSort){state.settings.modelSort=target.dataset.modelSort;persistSettings();render({scroll:interactionScrollContext,immediate:true});return;}
  if(target.dataset.modelToggle){toggleModel(target.dataset.modelToggle);return;}
  if(target.dataset.density){state.settings.density=target.dataset.density;persistSettings();updateSettingsChoiceButtons('data-density',target.dataset.density);stabilizeLocalScroll(interactionScrollContext);return;}
  if(target.dataset.unitSystem){state.settings.unitSystem=target.dataset.unitSystem;persistSettings();render({scroll:interactionScrollContext,immediate:true});toast(i18n().t('unitsChangedToast',{units:i18n().t({METRIC:'metricUnits',IMPERIAL:'imperialUnits',UK:'ukUnits'}[state.settings.unitSystem]||'metricUnits')}),{id:'units',type:'success',title:i18n().t('units')});return;}
  if(target.dataset.compareModel){const key=state.route.name==='city'?state.route.id:'global',panel=target.closest?.('[data-target-compare]');if(panel)state.comparePanelOpen[key]=panel.dataset.open==='true';const id=target.dataset.compareModel,set=new Set(state.compareModelIds);if(set.has(id))set.delete(id);else{if(set.size>=4){toast(i18n().t('targetedComparisonMax4'),{type:'warning'});return;}set.add(id);}state.compareModelIds=[...set];syncCityViewUrl();void trackAnalyticsEvent('Model Comparison Changed',state.route,{model_count:state.compareModelIds.length});rerenderTargetedComparisonPanel();return;}
  if(target.dataset.exportFormat){exportCityData(state.route.id,target.dataset.exportFormat);return;}
  if(target.dataset.agreementTime){lastFocusedBeforeModal=document.activeElement;state.modal={type:'confidence',cityId:state.route.id,focusTimestamp:target.dataset.agreementTime,focusEpoch:Number.isFinite(Number(target.dataset.agreementEpoch))?Number(target.dataset.agreementEpoch):null};render();return;}
  if(target.dataset.cityCompareToggle&&state.modal?.type==='cityCompare'){const id=target.dataset.cityCompareToggle,set=new Set(state.modal.selectedIds||[]);if(set.has(id))set.delete(id);else{if(set.size>=3){toast(i18n().t('cityComparisonMax3'),{type:'warning'});return;}set.add(id);}state.modal.selectedIds=[...set];render();return;}
  if(target.dataset.biasModel&&target.dataset.biasVariable){const cityId=target.dataset.biasCity||state.route.id;if(cityId)go(`#/city/${encodeURIComponent(cityId)}/bias/${encodeURIComponent(target.dataset.biasModel)}/${encodeURIComponent(target.dataset.biasVariable)}`);return;}
  if(target.dataset.biasRefreshCity){const city=state.cities.find(c=>c.id===target.dataset.biasRefreshCity),plan=biasRefreshPlan(target.dataset.biasRefreshCity);if(city&&!plan.missingDays.length){toast(i18n().t('historyAlreadyCurrent',{city:city.name}));return;}if(city&&confirm(i18n().t('historyRefreshConfirm',{city:city.name,days:plan.missingDays.length,models:modelCountLabel(plan.models.length),calls:archiveCallLabel(plan.requestCount)})))refreshBiasForCity(target.dataset.biasRefreshCity);return;}
  if(target.dataset.collapseSection){const sectionId=target.dataset.collapseSection,card=target.closest('.collapsible-card'),collapsed=card?.dataset.collapsed!=='true';setSectionCollapsed(sectionId,collapsed);if(card){card.dataset.collapsed=String(collapsed);target.setAttribute('aria-expanded',String(!collapsed));target.setAttribute('aria-label',collapsed?i18n().t('expandSection'):i18n().t('collapseSection'));target.title=collapsed?i18n().t('expandSection'):i18n().t('collapseSection');}return;}
  if(target.dataset.scrollSection){const sectionId=target.dataset.scrollSection;if(sectionCollapsed(sectionId)){setSectionCollapsed(sectionId,false);const card=document.getElementById?.(sectionId)?.querySelector?.('.collapsible-card')||document.getElementById?.(sectionId);if(card?.classList?.contains('collapsible-card')){card.dataset.collapsed='false';const btn=card.querySelector?.('[data-collapse-section]');if(btn){btn.setAttribute('aria-expanded','true');btn.setAttribute('aria-label',i18n().t('collapseSection'));btn.title=i18n().t('collapseSection');}}}document.getElementById?.(sectionId)?.scrollIntoView?.({behavior:'smooth',block:'start'});return;}
  if(target.dataset.cityOpen){if(e.target.closest('button,a')&&e.target.closest('[data-city-open]')!==e.target.closest('button,a'))return;go(`#/city/${encodeURIComponent(target.dataset.cityOpen)}`);}
  }finally{interactionScrollContext=previousInteractionScroll;}
}


function handleErrorAction(target){
  const action=target.dataset.errorAction,cityId=target.dataset.errorCity,scope=target.dataset.errorScope;
  if(action==='retry'&&cityId){state.errorCenter.resolve(scope);void refreshCity(cityId,true);return;}
  if(action==='use-cache'){state.errorCenter.dismiss(scope);render();return;}
  if(action==='settings'){go('#/settings');return;}
  if(action==='local-data'||action==='clear-old-data'){go('#/data');return;}
  state.errorCenter.dismiss(scope);render();
}

function openGraphicForecastView(city,sourceElement=null){
  if(!city)return;
  const q=new URLSearchParams();q.set('view','graphic');
  const source=sourceElement?.closest?.('.home-temperature-plot,.detail-chrono-temp-plot')||sourceElement||null;
  void trackAnalyticsEvent('Graphic Forecast Opened',state.route,{source:source?.classList?.contains('home-temperature-plot')?'home_temperature_plot':source?.classList?.contains('detail-chrono-temp-plot')?'detail_temperature_plot':'button'});
  go(cityViewUrl(city,q));
}
function handleAction(e){
  const action=e.currentTarget.dataset.action;
  if(action==='back')history.length>1?history.back():go('#/');
  else if(action==='home')go('#/');
  else if(action==='dismiss-user-message'){const id=e.currentTarget.dataset.messageId,revision=Number(e.currentTarget.dataset.messageRevision)||1;if(id){dismissUserMessage(id,revision);lastUserMessagesVisibilityKey=userMessagesVisibilityKey(userMessages);void trackAnalyticsEvent('User Message Dismissed',state.route,{message_id:id});render();}}
  else if(action==='favorite-route-city'){const city=promoteRouteCity();if(city){void trackAnalyticsEvent('SEO City Favorite Added',state.route);toast(i18n().t('seoFavoriteAdded',{city:city.name}),{type:'success'});render();void checkMarineCapability(city.id);}}
  else if(action==='quick-city'){const id=e.currentTarget.dataset.cityId;if(id)go(`#/city/${encodeURIComponent(id)}`);}
  else if(action==='open-watch-city'){const id=e.currentTarget.dataset.cityId;if(id)go(`#/city/${encodeURIComponent(id)}`);}
  else if(action==='toggle-target-compare'){const key=state.route.name==='city'?state.route.id:'global',panel=e.currentTarget.closest?.('[data-target-compare]'),next=panel?.dataset.open!=='true';state.comparePanelOpen[key]=next;if(panel){panel.dataset.open=String(next);const btn=panel.querySelector?.('[data-action="toggle-target-compare"]');if(btn)btn.setAttribute('aria-expanded',String(next));const body=panel.querySelector?.('.target-compare-body');if(body)body.hidden=!next;} }
  else if(action==='toggle-config-menu'){const menu=e.currentTarget.closest?.('.nav-config-menu');if(!menu)return;const opening=!menu.classList.contains('is-open');closeSystemMonitor();closeInstallMenus();closeConfigMenus(menu);menu.classList.toggle('is-open',opening);e.currentTarget.setAttribute('aria-expanded',String(opening));}
  else if(action==='toggle-install-menu'){const menu=e.currentTarget.closest?.('.nav-install-menu');if(!menu)return;const opening=!menu.classList.contains('is-open');closeSystemMonitor();closeConfigMenus();closeInstallMenus(menu);menu.classList.toggle('is-open',opening);e.currentTarget.setAttribute('aria-expanded',String(opening));}
  else if(action==='toggle-system-monitor'){const menu=e.currentTarget.closest?.('.topbar-system-monitor');if(!menu)return;const opening=!menu.classList.contains('is-open');closeConfigMenus();closeInstallMenus();if(opening){menu.classList.add('is-open');e.currentTarget.setAttribute('aria-expanded','true');void trackAnalyticsEvent('System Monitor Opened',state.route);void probeSystemHealth(false);}else closeSystemMonitor();}
  else if(action==='refresh-system-monitor'){void trackAnalyticsEvent('System Monitor Refreshed',state.route);globalThis.__METEOCOMPARE_ANALYTICS_CONTROL__?.reconcile?.();void probeSystemHealth(true);}
  else if(action==='install-play-store'){closeInstallMenus();void trackAnalyticsEvent('Install Option Selected',state.route,{source:'play_store'});}
  else if(action==='install-fdroid'){closeInstallMenus();void trackAnalyticsEvent('Install Option Selected',state.route,{source:'fdroid'});}
  else if(action==='settings')go('#/settings');
  else if(action==='local-data'){state.localDataStats=null;state.localDataError=null;go('#/data');}
  else if(action==='about')go('#/about');
  else if(action==='install-pwa'){closeInstallMenus();void trackAnalyticsEvent('Install Option Selected',state.route,{source:'pwa'});if(!deferredInstallPrompt){toast(pwaInstallGuidance().text);return;}void trackAnalyticsEvent('PWA Install Click',state.route);const promptEvent=deferredInstallPrompt;promptEvent.prompt();promptEvent.userChoice?.then(choice=>{const outcome=choice?.outcome==='accepted'?'accepted':'dismissed';void trackAnalyticsEvent('PWA Install Prompt Result',state.route,{outcome});if(outcome==='accepted'){deferredInstallPrompt=null;}else toast(i18n().t('pwaInstallDismissed'));if(state.route.name==='about')render();else refreshInstallNav();}).catch(()=>toast(pwaInstallGuidance().text));}
  else if(action==='copy-link'){if(state.route.name==='city')syncCityViewUrl();const url=location.href;if(navigator.clipboard?.writeText)navigator.clipboard.writeText(url).then(()=>{void trackAnalyticsEvent('Share Link Copied',state.route,{method:'clipboard'});toast(i18n().t('linkCopied'),{type:'success'});}).catch(()=>{void trackAnalyticsEvent('Share Link Fallback Opened',state.route,{reason:'clipboard_error'});prompt(i18n().t('copyLinkPrompt'),url);});else{void trackAnalyticsEvent('Share Link Fallback Opened',state.route,{reason:'clipboard_unavailable'});prompt(i18n().t('copyLinkPrompt'),url);}}
  else if(action==='open-city-compare'){lastFocusedBeforeModal=document.activeElement;const favorites=favoriteCities(),initial=state.route.name==='compare'?(state.route.ids||[]):favorites.slice(0,Math.min(2,favorites.length)).map(c=>c.id);state.modal={type:'cityCompare',selectedIds:[...initial]};render();}
  else if(action==='apply-city-compare'){const ids=state.modal?.type==='cityCompare'?(state.modal.selectedIds||[]):[];if(ids.length<2){toast(i18n().t('selectAtLeastTwoCities'),{type:'warning'});return;}void trackAnalyticsEvent('City Comparison Started',state.route,{city_count:ids.length});state.modal=null;go(`#/compare?cities=${ids.map(encodeURIComponent).join(',')}`);}
  else if(action==='refresh-all'){void refreshAll(true,true,MANUAL_REFRESH_COOLDOWN_MS);}
  else if(action==='open-add-city'){void trackAnalyticsEvent('City Search Opened',state.route);lastFocusedBeforeModal=document.activeElement;cancelCitySearch();state.modal={type:'addCity',query:'',results:[],searching:false,pending:false};render();}
  else if(action==='close-modal'){closeModal();}
  else if(action==='modal-backdrop'&&e.target===e.currentTarget){closeModal();}
  else if(action==='why-confidence'){void trackAnalyticsEvent('Confidence Explanation Opened',state.route);lastFocusedBeforeModal=document.activeElement;state.modal={type:'confidence',cityId:state.route.id};render();}
  else if(action==='open-engine-comparison'){if(state.route.name!=='city'||!state.route.id)return;void trackAnalyticsEvent('Forecast Engine Comparison Opened',state.route);lastFocusedBeforeModal=document.activeElement;state.modal={type:'forecastEngines',cityId:state.route.id,chartVariable:'tempMax',detailDate:null};render();}
  else if(action==='open-graphic-view'){const cityId=e.currentTarget.dataset.graphicCityId||state.route.id,city=state.cities.find(row=>row.id===cityId);if(!city)return;openGraphicForecastView(city,e.currentTarget);}
  else if(action==='close-graphic-view'){if(state.route.name!=='city'||!state.route.id)return;const city=state.cities.find(row=>row.id===state.route.id);if(city)go(cityViewUrl(city));else go('#/');}
  else if(action==='open-radar'){if(!state.online){toast(i18n().t('radarOnlineRequired'),{type:'warning'});return;}if(state.route.name!=='city'||!state.route.id)return;void trackAnalyticsEvent('Rain Radar Opened',state.route);lastFocusedBeforeModal=document.activeElement;state.modal={type:'radar',cityId:state.route.id,radarMode:'observation',radarRange:'near',radarHorizon:30,radarFullscreen:false};render();}
  else if(action==='donate'){void trackAnalyticsEvent('Support Opened',state.route);lastFocusedBeforeModal=document.activeElement;state.modal={type:'donate'};render();}
  else if(action==='activate-marine'){const id=e.currentTarget.dataset.marineCity;void trackAnalyticsEvent('Marine Activated',state.route);state.modal=null;render();if(id)void refreshMarineData(id,true,true);}
  else if(action==='refresh-marine'){const id=e.currentTarget.dataset.marineCity||state.route.id;state.modal=null;if(id)void refreshMarineData(id,true,false);}
  else if(action==='refresh-local-data'){state.localDataStats=null;state.localDataError=null;void refreshLocalDataStats(interactionScrollContext);}
  else if(action==='refresh-vigilance'){const id=state.route.id;if(id){void trackAnalyticsEvent('Vigilance Refreshed',state.route);void refreshVigilanceData(id,true,true);}}
  else if(action==='toggle-analytics'){const status=analyticsStatus();setAnalyticsOptOut(!status.optedOut);if(status.optedOut)void trackCurrentPageView(state.route);render({scroll:interactionScrollContext,immediate:true});}
  else if(action==='check-integrity'){void runIntegrityCheck(false,interactionScrollContext);}
  else if(action==='repair-integrity'){if(confirm(i18n().t('integrityRepairConfirm')))void runIntegrityCheck(true,interactionScrollContext);}
  else if(action==='export-backup'){void exportLocalBackupFile();}
  else if(action==='import-backup'){document.getElementById('backup-file-input')?.click();}
  else if(action==='clear-data'){if(confirm(i18n().t('clearDataConfirm'))){runtime.resetOperations();state.loading.clear();state.biasRefresh.clear();armPwaClearReloadGuard();clearAllData({includePwa:true}).finally(()=>location.reload());}}
}

function persistSettings(){saveSettings(state.settings);applyTheme();}
function placeLine(c){return cityLocationLine(c);}

function cancelCitySearch(){
  clearTimeout(searchTimer);searchTimer=null;searchSeq++;
  if(searchAbort){searchAbort.abort();searchAbort=null;}
}
function renderSearchStatus(){
  if(!state.modal||state.modal.type!=='addCity')return '';
  const q=(state.modal.query||'').trim();
  if(state.modal.error)return `<div class="banner error">${esc(state.modal.error)}</div>`;
  if(state.modal.searching)return `<div class="banner info"><span class="loader"></span>${esc(i18n().t('loading'))}</div>`;
  if(q.length>0&&q.length<3)return `<div class="small search-hint">${esc(i18n().t('searchMinChars'))}</div>`;
  if(state.modal.pending)return `<div class="small search-hint">${esc(i18n().t('searchDebounce'))}</div>`;
  if(q.length>=3&&!state.modal.searching&&!(state.modal.results||[]).length)return `<div class="small search-hint">${esc(i18n().t('noCityResults'))}</div>`;
  return '';
}
function renderSearchResults(){
  const results=state.modal?.results||[];
  return results.map(c=>`<button class="search-result" data-add-city-id="${attr(c.id)}"><span class="search-result-icon" aria-hidden="true">📍</span><span class="search-result-copy"><b>${esc(c.name)}</b><span class="cell-sub search-result-location">${esc(citySearchLocationLabel(c,results))}</span></span></button>`).join('');
}
function updateSearchModal(){
  if(!state.modal||state.modal.type!=='addCity')return;
  const status=document.querySelector('#city-search-status'),results=document.querySelector('#city-search-results');
  if(status)status.innerHTML=renderSearchStatus();
  if(results)results.innerHTML=renderSearchResults();
}
function scheduleSearch(query){
  if(!state.modal||state.modal.type!=='addCity')return;
  state.modal.query=query;state.modal.error=null;state.modal.searching=false;state.modal.pending=false;
  cancelCitySearch();
  const q=query.trim();
  if(q.length<3){state.modal.results=[];updateSearchModal();return;}
  state.modal.pending=true;updateSearchModal();
  const seq=searchSeq;
  searchTimer=setTimeout(()=>performSearch(q,seq),600);
}
async function performSearch(query,seq=searchSeq){
  if(!state.modal||state.modal.type!=='addCity'||seq!==searchSeq)return;
  searchAbort=new AbortController();state.modal.pending=false;state.modal.searching=true;updateSearchModal();
  try{
    const results=await searchCities(query,i18n().lang,searchAbort.signal);
    if(!state.modal||state.modal.type!=='addCity'||seq!==searchSeq||state.modal.query.trim()!==query)return;
    state.modal.results=results;state.modal.searching=false;updateSearchModal();
  }catch(err){
    if(err?.name==='AbortError')return;
    if(!state.modal||state.modal.type!=='addCity'||seq!==searchSeq)return;
    state.modal.error=humanError(err);state.modal.searching=false;updateSearchModal();
  }finally{if(seq===searchSeq)searchAbort=null;}
}

function sameCityPlace(a,b){
  if(!a||!b)return false;const ac=matchSeoCity(a),bc=matchSeoCity(b);if(ac&&bc&&ac.slug===bc.slug)return true;
  const sameName=slugifyCityName(a.name)===slugifyCityName(b.name),latDelta=Math.abs(Number(a.latitude)-Number(b.latitude)),lonDelta=Math.abs(Number(a.longitude)-Number(b.longitude));return sameName&&Number.isFinite(latDelta)&&Number.isFinite(lonDelta)&&latDelta<.04&&lonDelta<.04;
}
async function finishAddedCityForecast(city,toastId){
  await refreshCity(city.id,true,false);const f=state.forecasts[city.id],error=state.errors[city.id];
  if(error)toast(i18n().t('homeCityAddedForecastFailed',{city:city.name,error}),{id:toastId,type:'warning',title:i18n().t('homeCityAddedTitle'),duration:7000});
  else toast(i18n().t('homeCityAddedSuccess',{city:city.name,models:Object.keys(f?.seriesByModel||{}).length}),{id:toastId,type:'success',title:i18n().t('homeCityAddedTitle')});
  render();
}
function addCityFromSearch(id){
  const city=state.modal?.results?.find(c=>c.id===id);if(!city)return;cancelCitySearch();let target=state.cities.find(c=>c.id===city.id||sameCityPlace(c,city)),becameFavorite=false;
  if(target){if(target.seoTransient){delete target.seoTransient;persistFavoriteCities();becameFavorite=true;}else toast(i18n().t('homeCityAlreadyFavorite',{city:target.name}),{type:'info',title:i18n().t('homeCityAddedTitle')});}
  else{target=city;state.cities.push(target);persistFavoriteCities();state.evolution[target.id]=[];state.bias[target.id]={forecasts:[],observations:[],updatedAt:null};becameFavorite=true;}
  state.modal=null;render();void checkMarineCapability(target.id);
  if(becameFavorite){void trackAnalyticsEvent('City Added',state.route,{source:'search'});const toastId=`city-add-${target.id}`;toast(i18n().t('homeCityAddedLoading',{city:target.name}),{id:toastId,type:'loading',title:i18n().t('homeCityAddedTitle')});void finishAddedCityForecast(target,toastId);if(isVigilanceSupportedCity(target))void refreshVigilanceData(target.id,true,false).finally(()=>{if(state.route.name==='home'&&!state.modal)render();});}
}
function removeCity(id){const removed=state.cities.find(c=>c.id===id),analyticsRoute=analyticsRouteSnapshot(state.route);runtime.forgetCity(id);state.loading.delete(id);state.marineLoading.delete(id);state.biasRefresh.delete(id);state.cities=state.cities.filter(c=>c.id!==id);persistFavoriteCities();delete state.forecasts[id];delete state.errors[id];delete state.evolution[id];delete state.bias[id];delete state.normals[id];delete state.marine[id];vigilanceByCity.delete(id);vigilanceLoading.delete(id);deleteCityData(id);state.modal=null;if((state.route.name==='city'||state.route.name==='bias')&&state.route.id===id)go('#/');else render();if(removed){void trackAnalyticsEvent('City Removed',analyticsRoute);toast(i18n().t('homeCityRemoved',{city:removed.name}),{type:'success',title:i18n().t('homeCityRemovedTitle')});}}
function invalidateWeatherRefreshes(){cityRefreshTokens.clear();state.loading.clear();}
function toggleModel(id){const set=new Set(state.settings.enabledModelIds);if(set.has(id)){if(set.size<=1){toast(i18n().t('atLeastOneModel'),{type:'warning'});return;}set.delete(id);}else set.add(id);state.settings.enabledModelIds=WEATHER_MODELS.filter(m=>set.has(m.id)).map(m=>m.id);invalidateWeatherRefreshes();persistSettings();const on=set.has(id),btn=document.querySelector?.(`[data-model-toggle="${String(id).replace(/"/g,'\"')}"]`);if(btn){btn.classList.toggle('on',on);btn.setAttribute('aria-checked',String(on));}refreshSettingsHistoryRows();const models=selectedForecastModels(),families=selectedForecastFamilyCount(models);void trackAnalyticsEvent('Model Selection Changed',state.route,{model_count:models.length,family_count:families});toast(i18n().t('modelSelectionUpdatedDetailed',{models:models.length,families}),{id:'forecast-config',type:'success',title:i18n().t('forecastConfigToastTitle')});if(state.online)void refreshAll(true);}

async function changeLanguage(nextLanguage,directive){
  try{await ensureLanguage(nextLanguage);state.settings.language=nextLanguage;i18nCacheKey=null;persistSettings();render({scroll:directive,immediate:true});}
  catch(err){toast(humanError(err),{type:'error'});}
}

function refreshIntervalMinutes(){return REFRESH_INTERVALS.find(x=>x.id===state.settings.refreshInterval)?.minutes??60;}
function isForecastFresh(f){return forecastFreshForInterval(f,state.settings.enabledModelIds||[],refreshIntervalMinutes());}
async function refreshDueCities(){
  if(!state.online||dueRefreshRunning||document.visibilityState==='hidden')return;const minutes=refreshIntervalMinutes();if(minutes===0)return;
  const due=state.cities.filter(city=>{const f=state.forecasts[city.id];return !f||!isForecastFresh(f);});
  if(!due.length)return;dueRefreshRunning=true;const showActivity=routeShowsWeatherActivity();if(showActivity)render();
  // Match manual refreshAll(): two bounded workers reduce total stale time without
  // creating an unbounded Open-Meteo burst when many favourites expire together.
  let index=0;const workers=Math.min(2,due.length);
  try{const outcomes=[];await Promise.all(Array.from({length:workers},async()=>{while(index<due.length){const city=due[index++];outcomes.push(await refreshCity(city.id,false,false));}}));const failed=outcomes.filter(result=>['failed','offline','missing','unverified','not_persisted'].includes(result.status)).length;if(failed&&state.route.name==='home')toast(i18n().t('automaticRefreshPartialToast',{failed,total:due.length}),{id:'automatic-refresh',type:'warning',title:i18n().t('weatherRefreshTitle'),duration:6500});}finally{dueRefreshRunning=false;if(showActivity)render();}
}
async function refreshAll(force=false,notify=false,minAgeMs=0){
  const cities=[...favoriteCities()];if(!cities.length)return;
  const recent=city=>force&&minAgeMs>0&&!state.errors[city.id]&&forecastRecentlyUpdated(state.forecasts[city.id],state.settings.enabledModelIds,Date.now(),minAgeMs);
  const eligible=cities.filter(city=>!state.loading.has(city.id)&&!recent(city)&&(force||!isForecastFresh(state.forecasts[city.id])));
  const willFetch=state.online&&eligible.length>0;
  const showActivity=willFetch&&routeShowsWeatherActivity();
  let toastId=null;
  if(notify&&willFetch)toastId=toast(i18n().t('weatherRefreshAllStarted',{count:eligible.length}),{id:'weather-refresh-all',type:'loading',title:i18n().t('weatherRefreshTitle')});
  let i=0,completedRender=false;const results=[];const workers=Math.min(2,cities.length);
  if(showActivity)render();
  try{
    await Promise.all(Array.from({length:workers},async()=>{while(i<cities.length){const city=cities[i++];results.push(await refreshCity(city.id,force,false,minAgeMs));}}));
    // A success toast must never precede the view receiving the installed forecast.
    // Flush the already-scheduled finishing render (not an extra render/network call).
    if(showActivity){render({immediate:true});completedRender=true;}
    const updated=results.filter(result=>result.status==='updated').length;
    const skipped=results.filter(result=>result.status==='recent'||result.status==='fresh').length;
    const failed=results.filter(result=>['failed','offline','missing','unverified','not_persisted'].includes(result.status)).length;
    const busy=results.filter(result=>result.status==='in_progress'||result.status==='superseded').length;
    if(notify){
      const {t}=i18n();let key,params={},type='info';
      if(failed||(busy&&updated)){key='weatherRefreshPartial';params={failed:failed+busy,total:cities.length};type='warning';}
      else if(updated&&skipped){key='weatherRefreshAllMixed';params={updated,skipped};type='success';}
      else if(updated){key='weatherRefreshAllComplete';params={count:updated};type='success';}
      else if(busy){key='weatherRefreshAlreadyRunning';}
      else{key='weatherRefreshAllAlreadyCurrent';}
      toast(t(key,params),{id:toastId||'weather-refresh-all',type,title:t('weatherRefreshTitle')});
    }
    if(updated)void trackAnalyticsEvent('Forecast Refreshed',state.route,{scope:'all'});
    return results;
  }finally{if(showActivity&&!completedRender)render();}
}
async function refreshCityWithToast(cityId){
  const city=state.cities.find(c=>c.id===cityId);if(!city)return;
  const id=`weather-refresh-${cityId}`,title=i18n().t('weatherRefreshTitle');
  const recent=!state.errors[cityId]&&forecastRecentlyUpdated(state.forecasts[cityId],state.settings.enabledModelIds);
  if(recent){toast(i18n().t('weatherRefreshCityAlreadyCurrent',{city:city.name}),{id,type:'info',title});return;}
  if(state.loading.has(cityId)){toast(i18n().t('weatherRefreshCityAlreadyRunning',{city:city.name}),{id,type:'info',title});return;}
  toast(i18n().t('weatherRefreshCityStarted',{city:city.name}),{id,type:'loading',title});
  const result=await refreshCity(cityId,true,true,MANUAL_REFRESH_COOLDOWN_MS),status=result.status;
  // refreshCity schedules its finishing render; make it visible before confirming.
  // This flushes that render rather than queuing a second one.
  if(['updated','not_persisted','unverified','failed'].includes(status))render({immediate:true});
  let key,type='info',params={city:city.name};
  if(status==='updated'){key='weatherRefreshCityComplete';type='success';void trackAnalyticsEvent('Forecast Refreshed',state.route,{scope:'city'});}
  else if(status==='unverified'){key='weatherRefreshCityUnverified';type='warning';}
  else if(status==='not_persisted'){key='weatherRefreshCityNotSaved';type='warning';}
  else if(status==='recent')key='weatherRefreshCityAlreadyCurrent';
  else if(status==='in_progress'||status==='superseded')key='weatherRefreshCityAlreadyRunning';
  else if(status==='offline'){key='weatherRefreshCityOffline';type='warning';}
  else{key='weatherRefreshCityFailed';type='error';params.error=state.errors[cityId]||i18n().t('unknownError');}
  toast(i18n().t(key,params),{id,type,title});
}
async function refreshCity(cityId,force=false,renderUpdates=true,minAgeMs=0){
  const city=state.cities.find(c=>c.id===cityId);
  if(!city)return {status:'missing'};
  if(state.loading.has(cityId))return {status:'in_progress'};
  if(!state.online){
    if(!state.forecasts[cityId]){const d=classifyError({code:'OFFLINE_NO_CACHE'},{hasCache:false});state.errorCenter.report(`city:${cityId}:network`,d);state.errors[cityId]=errorDescriptorMessage(d);}
    else{state.errorCenter.report(`city:${cityId}:network`,{...classifyError({code:'STALE_CACHE'},{hasCache:true}),scope:`city:${cityId}:network`});}
    if(renderUpdates)render();return {status:'offline'};
  }
  if(force&&minAgeMs>0&&!state.errors[cityId]&&forecastRecentlyUpdated(state.forecasts[cityId],state.settings.enabledModelIds,Date.now(),minAgeMs))return {status:'recent'};
  if(!force&&isForecastFresh(state.forecasts[cityId]))return {status:'fresh'};
  const requestedModelIds=[...state.settings.enabledModelIds],startedAt=Date.now();
  const token=cityRefreshTokens.begin(cityId);state.loading.add(cityId);delete state.errors[cityId];if(renderUpdates)render();
  try{
    const f=await fetchForecast(city,requestedModelIds,7,state.forecasts[cityId]||null);
    if(cityRefreshTokens.get(cityId)!==token||!state.cities.some(c=>c.id===cityId))return {status:'superseded'};
    if(!forecastRefreshVerified(f,requestedModelIds,startedAt)) {
      state.errors[cityId]=i18n().t('weatherRefreshUnverifiedReason');
      return {status:'unverified'};
    }
    const resolvedTimezone=f?.city?.timezone||f?.timezone;
    if(resolvedTimezone&&city.timezone!==resolvedTimezone){city.timezone=resolvedTimezone;persistFavoriteCities();}
    state.forecasts[cityId]=f;
    const persisted=await saveForecast(cityId,f);
    if(cityRefreshTokens.get(cityId)!==token||!state.cities.some(c=>c.id===cityId)){
      if(!cityRefreshTokens.get(cityId)||!state.cities.some(c=>c.id===cityId))deleteForecast(cityId);
      return {status:'superseded'};
    }
    state.evolution[cityId]=recordEvolutionSnapshot(cityId,f);analysisStore.mark('evolution',cityId);
    delete state.errors[cityId];
    state.errorCenter.resolve(`city:${cityId}:network`);
    if(!persisted)state.errorCenter.report(`city:${cityId}:storage`,{
      code:'FORECAST_NOT_PERSISTED',severity:'warning',titleKey:'weatherRefreshTitle',
      messageKey:'weatherRefreshNotSavedReason',actions:[]
    });
    else state.errorCenter.resolve(`city:${cityId}:storage`);
    const degraded=Object.values(f.modelMeta||{}).filter(m=>m?.dataWarning==='PARTIAL_HOURLY_SERIES').length;
    if(degraded)state.errorCenter.report(`city:${cityId}:partial`,{code:'PARTIAL_MODELS',severity:'warning',titleKey:'errorPartialModelsTitle',messageKey:'errorPartialModelsBody',actions:['retry'],technical:String(degraded)});
    else state.errorCenter.resolve(`city:${cityId}:partial`);
    if(state.route.name==='city'&&state.route.id===cityId){scheduleIdle(()=>ensureNormals(cityId));scheduleIdle(()=>refreshVigilanceData(cityId,false,true));}
    return {status:persisted?'updated':'not_persisted'};
  }catch(err){
    if(cityRefreshTokens.get(cityId)===token&&state.cities.some(c=>c.id===cityId)){
      const descriptor=classifyError(err,{hasCache:Boolean(state.forecasts[cityId])});
      state.errorCenter.report(`city:${cityId}:network`,descriptor);state.errors[cityId]=errorDescriptorMessage(descriptor);
      if(!state.forecasts[cityId])toast(state.errors[cityId],{type:'error'});
    }
    return {status:'failed'};
  }finally{if(cityRefreshTokens.get(cityId)===token){cityRefreshTokens.delete(cityId);state.loading.delete(cityId);if(renderUpdates)render();}}
}
function humanError(err){const {t}=i18n();if(err?.name==='AbortError')return t('weatherTimeout');if(err?.code==='NO_MODELS_ENABLED')return t('noModelsEnabled');if(err?.code==='NO_USABLE_MODELS')return t('noUsableModels');if(err?.code==='HTTP_ERROR')return t('openMeteoHttpError',{status:err.status||'?'});if(err?.code==='OPEN_METEO_ERROR')return t('openMeteoRejected');if(err?.code==='LOCAL_API_BUDGET_EXCEEDED')return t('apiBudgetExceeded');const m=String(err?.message||err||t('unknownError'));if(/Failed to fetch/i.test(m))return t('openMeteoUnreachable');if(m==='NO_MODELS_ENABLED')return t('noModelsEnabled');if(m==='NO_USABLE_MODELS')return t('noUsableModels');return m;}

let marineCapabilityScanRunning=false;
async function scanHomeMarineCapabilities(){
  if(marineCapabilityScanRunning||!state.online||state.route.name!=='home')return;
  const pending=favoriteCities().filter(city=>marineCapabilityNeedsCheck(city));
  if(!pending.length)return;
  marineCapabilityScanRunning=true;
  try{
    for(const city of pending){
      if(state.route.name!=='home'||!state.online)break;
      await checkMarineCapability(city.id);
      await new Promise(resolve=>setTimeout(resolve,120));
    }
  }finally{marineCapabilityScanRunning=false;}
}
let homeVigilanceScanRunning=false;
async function scanHomeVigilance(){
  if(homeVigilanceScanRunning||!state.online||state.route.name!=='home')return;homeVigilanceScanRunning=true;
  try{for(const city of favoriteCities().filter(isVigilanceSupportedCity)){if(state.route.name!=='home'||!state.online)break;if(vigilanceFresh(vigilanceByCity.get(city.id)))continue;await refreshVigilanceData(city.id,false,false);}}finally{homeVigilanceScanRunning=false;if(state.route.name==='home'&&!state.modal)render();}
}
function onRouteSettled(){if(state.route.name==='city'||state.route.name==='bias'){warmCityFeatures();const id=state.route.id,routeCity=state.cities.find(c=>c.id===id);if(state.route.name==='city'&&isVigilanceSupportedCity(routeCity))scheduleIdle(()=>refreshVigilanceData(id,false,true));if(!state.forecasts[id])refreshCity(id,false);else if(state.route.name==='city'){scheduleIdle(()=>ensureNormals(id));const city=state.cities.find(c=>c.id===id);if(city?.marineEnabled){ensureMarineLoaded(id);scheduleIdle(()=>refreshMarineData(id,false,false));}}}else if(state.route.name==='compare'){const missing=(state.route.ids||[]).filter(id=>!state.forecasts[id]);if(missing.length)Promise.all(missing.map(id=>refreshCity(id,false,false))).finally(()=>render());}else if(state.route.name==='home'){scheduleIdle(()=>void scanHomeMarineCapabilities());scheduleIdle(()=>void scanHomeVigilance());}}
function scheduleIdle(fn){if('requestIdleCallback' in window)requestIdleCallback(()=>fn(),{timeout:1200});else setTimeout(fn,80);}
async function ensureNormals(cityId){
  const city=state.cities.find(c=>c.id===cityId);if(!city||!state.online)return;const cached=state.normals[cityId]||loadNormals(cityId);if(cached&&Date.now()-(cached.computedAt||0)<180*24*3600e3){state.normals[cityId]=cached;return;}
  if(state.normals[cityId]?.loading)return;const token=normalsRefreshTokens.begin(cityId);state.normals[cityId]={...(cached||{}),loading:true};
  const today=cityToday(city.timezone);const lastYear=+today.slice(0,4)-1;const start=`${lastYear-9}-01-01`,end=`${lastYear}-12-31`,stillCurrent=()=>normalsRefreshTokens.get(cityId)===token&&state.cities.some(c=>c.id===cityId);
  try{const raw=await fetchClimateNormals(city,start,end);if(!stillCurrent())return;const agg=aggregateNormals(raw,start,end);if(!agg.complete)throw new Error(i18n().t('era5Incomplete'));const payload={computedAt:Date.now(),startDate:start,endDate:end,normals:agg.normals};if(!stillCurrent())return;state.normals[cityId]=payload;analysisStore.mark('normals',cityId);saveNormals(cityId,payload);if(state.route.name==='city'&&state.route.id===cityId)render();}
  catch(err){if(stillCurrent()){state.normals[cityId]=cached||null;console.warn('Climate normals:',err);}}
  finally{if(normalsRefreshTokens.get(cityId)===token)normalsRefreshTokens.delete(cityId);}
}

function dateRangeList(start,end){const out=[];for(let d=start;d<=end;d=addDays(d,1))out.push(d);return out;}
function contiguousDateRanges(dates){const sorted=[...new Set(dates)].sort();if(!sorted.length)return [];const ranges=[];let start=sorted[0],prev=sorted[0];for(const d of sorted.slice(1)){if(d===addDays(prev,1)){prev=d;continue;}ranges.push({start,end:prev});start=prev=d;}ranges.push({start,end:prev});return ranges;}
function biasRefreshPlan(cityId,windowDays=30){
  ensureBiasLoaded(cityId);
  const city=state.cities.find(c=>c.id===cityId);if(!city)return {models:[],dates:[],missingDays:[],modelGaps:[],observationMissingDays:[],forecastRanges:[],observationRanges:[],requestCount:0,totalDays:0};
  const enabledIds=new Set(state.settings.enabledModelIds||[]),availableIds=Object.keys(state.forecasts[cityId]?.seriesByModel||{}),targetIds=availableIds.length?availableIds.filter(id=>enabledIds.has(id)):state.settings.enabledModelIds,models=selectedModels(targetIds).filter(m=>m.supportsDay1Bias!==false),today=cityToday(city.timezone),end=addDays(today,-BIAS_REFERENCE_LAG_DAYS),start=addDays(end,-windowDays+1),dates=dateRangeList(start,end),source=state.bias[cityId]||{forecasts:[],observations:[]},variables=['TEMPERATURE','PRECIPITATION','WIND_SPEED'];
  const fset=new Set((source.forecasts||[]).map(x=>`${x.modelId}|${x.variable}|${x.targetDate}|${Number.isInteger(x.leadDay)?x.leadDay:1}`)),referenceCurrent=source.reference===BIAS_REFERENCE_ID,oset=new Set((referenceCurrent?source.observations:[]).map(x=>`${x.variable}|${x.targetDate}`));
  const modelGaps=models.map(model=>{const missingEntries=[],leadDays=biasLeadDaysForModel(model);for(const date of dates)for(const variable of variables)for(const leadDay of leadDays)if(!fset.has(`${model.id}|${variable}|${date}|${leadDay}`))missingEntries.push({date,variable,leadDay});const missingDays=[...new Set(missingEntries.map(x=>x.date))],totalEntries=dates.length*variables.length*leadDays.length;return {modelId:model.id,name:model.name,missingDays,missingEntries:missingEntries.length,availableEntries:totalEntries-missingEntries.length,totalEntries};}),missingForecastDates=[...new Set(modelGaps.flatMap(x=>x.missingDays))].sort();
  const observationMissingEntries=[];for(const date of dates)for(const variable of variables)if(!oset.has(`${variable}|${date}`))observationMissingEntries.push({date,variable});const missingObservationDates=[...new Set(observationMissingEntries.map(x=>x.date))].sort(),missingDays=[...new Set([...missingForecastDates,...missingObservationDates])].sort(),forecastRanges=contiguousDateRanges(missingForecastDates),observationRanges=contiguousDateRanges(missingObservationDates);
  return {models,start,end,dates,totalDays:dates.length,missingDays,modelGaps,observationMissingDays:missingObservationDates,observationMissingEntries:observationMissingEntries.length,forecastRanges,observationRanges,requestCount:forecastRanges.length+observationRanges.length};
}
function biasRefreshReportMatchesPlan(report,plan){if(!report||report.start!==plan.start||report.end!==plan.end)return false;const a=[...(report.modelIds||[])].sort(),b=plan.models.map(m=>m.id).sort();return a.length===b.length&&a.every((id,i)=>id===b[i]);}
function biasRemainingGapText(plan){const {t}=i18n(),parts=plan.modelGaps.filter(x=>x.missingDays.length).sort((a,b)=>b.missingDays.length-a.missingDays.length).slice(0,4).map(x=>`${x.name} · ${t('daysCount',{count:x.missingDays.length})}`);if(plan.observationMissingDays.length)parts.push(`ERA5 · ${t('daysCount',{count:plan.observationMissingDays.length})}`);return parts.join(' · ');}
async function refreshBiasForCity(cityId){
  ensureBiasLoaded(cityId);
  const city=state.cities.find(c=>c.id===cityId);if(!city||state.biasRefresh.has(cityId))return;if(!state.online){toast(i18n().t('historyOnlineRequired'),{type:'warning',title:i18n().t('reliability')});return;}const plan=biasRefreshPlan(cityId);if(!plan.missingDays.length){toast(i18n().t('historyAlreadyComplete',{city:city.name}),{type:'success',title:i18n().t('reliability')});render();return;}const token=biasRefreshTokens.begin(cityId),toastId=`bias-refresh-${cityId}`;state.biasRefresh.add(cityId);toast(i18n().t('historyRefreshStarted',{city:city.name,days:plan.missingDays.length}),{id:toastId,type:'loading',title:i18n().t('historyRefreshToastTitle')});render();
  try{
    const forecasts=[],observations=[],stillCurrent=()=>biasRefreshTokens.get(cityId)===token&&state.cities.some(c=>c.id===cityId);let completedCalls=0;
    const biasEngine=await loadFeature('bias');if(!stillCurrent())return;
    for(const r of plan.forecastRanges){const prev=await fetchPreviousRuns(city,plan.models,r.start,r.end);if(!stillCurrent())return;forecasts.push(...biasEngine.normalizePreviousRuns(prev,city,plan.models,r.start,r.end));completedCalls++;toast(i18n().t('historyRefreshProgress',{current:completedCalls,total:plan.requestCount}),{id:toastId,type:'loading',title:i18n().t('historyRefreshToastTitle')});}
    for(const r of plan.observationRanges){const archive=await fetchBiasArchive(city,r.start,r.end);if(!stillCurrent())return;observations.push(...biasEngine.normalizeBiasObservations(archive,r.start,r.end));completedCalls++;toast(i18n().t('historyRefreshProgress',{current:completedCalls,total:plan.requestCount}),{id:toastId,type:'loading',title:i18n().t('historyRefreshToastTitle')});}
    if(!stillCurrent())return;const today=cityToday(city.timezone),old=state.bias[cityId]||{forecasts:[],observations:[],updatedAt:null},mergedForecasts=dedupe([...(old.forecasts||[]),...forecasts],x=>`${x.modelId}|${x.variable}|${x.targetDate}|${Number.isInteger(x.leadDay)?x.leadDay:1}`),trustedOldObs=old.reference===BIAS_REFERENCE_ID?(old.observations||[]):[],mergedObs=dedupe([...trustedOldObs,...observations],x=>`${x.variable}|${x.targetDate}`),cutoff=addDays(today,-45);
    const nextBias={reference:BIAS_REFERENCE_ID,referenceLagDays:BIAS_REFERENCE_LAG_DAYS,forecasts:mergedForecasts.filter(x=>x.targetDate>=cutoff),observations:mergedObs.filter(x=>x.targetDate>=cutoff),updatedAt:Date.now()};state.bias[cityId]=nextBias;const after=biasRefreshPlan(cityId),remaining=new Set(after.missingDays),resolvedDays=plan.missingDays.filter(date=>!remaining.has(date)).length,fullDays=Math.max(0,after.totalDays-after.missingDays.length);nextBias.lastRefreshReport={completedAt:Date.now(),start:plan.start,end:plan.end,modelIds:plan.models.map(m=>m.id),requestedDays:plan.missingDays.length,resolvedDays,remainingDays:after.missingDays.length,requestCount:plan.requestCount,remainingModelIds:after.modelGaps.filter(x=>x.missingDays.length).map(x=>x.modelId),observationMissingDays:after.observationMissingDays.length};analysisStore.mark('bias',cityId);saveBias(cityId,nextBias);
    if(after.missingDays.length){toast(i18n().t('historyRefreshPartialMessage',{city:city.name,complete:fullDays,total:after.totalDays,remaining:after.missingDays.length}),{id:toastId,type:'warning',title:i18n().t('historyRefreshPartialTitle'),duration:8000});}else{toast(i18n().t('historyRefreshSuccessMessage',{city:city.name,total:after.totalDays}),{id:toastId,type:'success',title:i18n().t('historyRefreshSuccessTitle')});}
  }catch(err){if(biasRefreshTokens.get(cityId)===token&&state.cities.some(c=>c.id===cityId))toast(i18n().t('historyBiasError',{city:city.name,error:humanError(err)}),{id:toastId,type:'error',title:i18n().t('historyRefreshFailedTitle')});}finally{if(biasRefreshTokens.get(cityId)===token){biasRefreshTokens.delete(cityId);state.biasRefresh.delete(cityId);render();}}
}
function dedupe(list,key){const m=new Map();for(const x of list)m.set(key(x),x);return [...m.values()];}
