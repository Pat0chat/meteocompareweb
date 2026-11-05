import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { hasTranslation } from '../../../js/i18n.js';

const read=file=>fs.readFileSync(new URL(`../../../${file}`,import.meta.url),'utf8');
const app=read('js/app.js'),styles=read('styles.css');
const source=app.slice(app.indexOf('function renderCityCard('),app.indexOf('function comparisonRenderContext()'));

// Exercise the rendered forecast card, not merely the source-code ordering.
const city={id:'c',name:'Ville test'};
const forecast={city:{timezone:'Europe/Paris'},seriesByModel:{GFS:{}},fetchedAt:new Date().toISOString()};
const day={tempMin:12,tempMax:20,cloud:25,precipProbability:10,precipConditional:0,wind:16,gust:30,
  sunshineHours:6.5,sunshineEstimated:true,confidence:{overallPercent:83}};
const state={forecasts:{c:forecast},loading:new Set(),errors:{},settings:{timeFormat:'24h'}};
const cache={homeCards:new Map()};
const context={state,Date,Math,Number,
  i18n:()=>({t:key=>({wind:'Vent',sunshineDuration:'Ensoleillement',cloudCoverage:'Nuages',tempMinMax:'Min/Max',
    precipitation:'Pluie',uvDailyMax:'UV max',gusts:'Rafales'})[key]||key,lang:'fr'}),
  forecastEngineContext:()=>({}),currentConditions:()=>({temperature:18,apparentTemperature:17,wind:16,condition:'clear'}),
  viewCache:()=>cache,activeUnitSystem:()=> 'METRIC',forecastOptionsSignature:()=> 'GFS',
  cityToday:()=> '2026-11-05',cachedAggregateDay:()=>day,localizedConditionInfo:()=>({accent:'#eda',label:'Beau temps'}),
  homeTimelinePoints:()=>[],forecastHealth:()=>({class:'live',label:'À jour'}),marineOptionAvailable:()=>false,
  marineTitleMarkup:c=>c.name,homeCityPlaceLine:()=> 'France',renderHomeWeatherTimeline:()=> '<div class="home-weather-timeline"></div>',
  localNowTimestamp:()=>Date.now(),isNightAt:()=>false,aggregateConditionMarkup:()=> '<svg></svg>',
  compactTemperature:n=>`${n}°`,apparentTemperatureText:n=>`${n}°`,
  confidenceClass:()=> 'good',homeAgreementText:()=> 'Convergence',homeCoherenceText:()=> 'Bonne',
  unitValue:(kind,n)=>n,unitLabel:()=> '°C',fmt:n=>String(n),apparentDailyText:()=> '—',
  isWetPrecipitation:()=>false,measurement:(kind,n)=>`${n} km/h`,
  sunshineDurationHint:()=> 'Estimation',sunshineDurationText:()=> '≈ 6 h 30',
  formatExactAge:()=> '1 min',modelCountLabel:()=> '1 modèle',
  uvMaxForDate:()=>5,renderHomeUvFact:()=> '<div class="home-weather-fact uv uv-level-moderate">UV</div>',
  weatherIcons:{renderMetric:name=>`<i data-metric="${name}"></i>`},
  esc:value=>String(value),attr:value=>String(value)
};
vm.runInNewContext(`${source}\nthis.renderCityCard=renderCityCard;\n//# sourceURL=meteocompare-home-card-renderer.js`,context);
const markup=context.renderCityCard(city);
const order=[...markup.matchAll(/class="home-weather-fact (temperature|rain|cloud|wind|sunshine|uv)(?:\s|\")/g)].map(match=>match[1]);
assert.deepEqual(order,['temperature','rain','cloud','wind','sunshine','uv'],
  'Wind must move to tile 4, leaving sunshine and UV adjacent in tiles 5 and 6');
assert.equal(Math.floor(order.indexOf('sunshine')/2),Math.floor(order.indexOf('uv')/2),
  'Sunshine and UV must share the last row of the two-column card');
assert.equal(Math.floor(order.indexOf('sunshine')/3),Math.floor(order.indexOf('uv')/3),
  'Sunshine and UV must also share a row in three-column layout');
assert.match(markup,/class="home-weather-fact sunshine"[^>]*>[\s\S]*?Ensoleillement[\s\S]*?≈ 6 h 30/,
  'Sunshine values and estimated indicator must remain visible');
assert.match(markup,/class="home-weather-fact wind"[^>]*>[\s\S]*?Vent[\s\S]*?16 km\/h[\s\S]*?Rafales/,
  'Wind must retain its value, units and gust information');
assert.match(markup,/class="home-weather-fact uv uv-level-moderate"/, 'UV level and tile styling must remain intact');
assert.equal(cache.homeCards.get([...cache.homeCards.keys()][0]),markup,'The updated card is cached as rendered');
assert.equal(context.renderCityCard(city),markup,'The cached card must keep the same fact order');
// Loading and no-forecast paths must remain unchanged.
delete state.forecasts.c; state.loading.add('c');
assert.match(context.renderCityCard(city),/home-city-card skeleton/);
state.loading.delete('c');
assert.match(context.renderCityCard(city),/home-city-card-empty/);
assert.match(styles,/\.home-weather-facts \{ display:grid; grid-template-columns:repeat\(2,minmax\(0,1fr\)\);/,
  'Default facts should remain in two columns');
assert.match(styles,/@media \(max-width:760px\) \{\s*\.home-weather-facts \{ grid-template-columns:repeat\(2,minmax\(0,1fr\)\);/,
  'The responsive two-column layout must remain available');
for(const language of ['FRENCH','ENGLISH','SPANISH','GERMAN','ITALIAN']) {
  assert.ok(hasTranslation(language,'wind'),`${language} wind label missing`);
  assert.ok(hasTranslation(language,'sunshineDuration'),`${language} sunshine label missing`);
  assert.ok(hasTranslation(language,'uvDailyMax'),`${language} UV label missing`);
}
console.log('Home weather facts order, values, responsive pair and translations: OK');
