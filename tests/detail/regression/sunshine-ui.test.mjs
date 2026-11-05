import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const root=new URL('../../../',import.meta.url);
const read=path=>readFileSync(new URL(path,root),'utf8');
const app=read('js/app.js'),domain=read('js/domain.js'),api=read('js/api.js'),styles=read('styles.css');
for(const key of ['sunshineDuration','sunshineShort','sunshineEstimatedHint','sunshineNativeHint','chmiCoverageHint']){
  for(const lang of ['fr','en','es','de','it'])assert.ok(read(`js/locales/${lang}.js`).includes(`"${key}"`),`${lang} missing ${key}`);
}
assert.match(api,/sunshine_duration/,'the external data request includes sunshine duration');
assert.match(api,/whole.*batch|whole.*batch/i,'a failed optional sunshine variable must not multiply requests by each model');
assert.match(domain,/sunshineHours:sunshine\.central/,'aggregated daily sunshine');
assert.match(domain,/sunshineHours:sunshineForecast\.central/,'timeline hourly and daily sunshine');
assert.match(app,/model-coverage-hint/,'CHMI footprint is explained in settings');
assert.match(app,/home-weather-fact sunshine/,'home city sunshine');
assert.match(app,/fact\('sunshine',t\('sunshineDuration'\)/,'today summary sunshine');
assert.match(app,/timeline-sunshine-metric/,'timeline columns');
assert.match(app,/detail-chrono-sunshine/,'chronological frieze');
assert.match(app,/graphic-sunshine-hour/,'chart hourly sunshine');
assert.match(app,/sunshineDurationText\(cachedAggregateDay/,'chart daily sunshine');
assert.match(app,/hourlyHorizonHours:168,includeModelValues:false/,'no eager model aggregation for every chart hour');
assert.match(app,/populateGraphicTooltipModels\(cached\.point\)/,'load model table only when tooltip opens');
assert.match(styles,/\.detail-chrono-sunshine/);
assert.match(styles,/\.timeline-sunshine-metric/);
assert.match(read('cache-version.js'),/METEOCOMPARE_CACHE_VERSION = 'v\d+-[\w-]+'/,'PWA cache version must follow the release convention without pinning a previous version');
console.log('Sunshine visible on home, summary, timeline and chart with translations and lazy chart tooltips: OK');
