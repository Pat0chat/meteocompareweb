import assert from 'node:assert/strict';
import {normalizeBatchedForecast} from '../../../js/data/forecast-normalizer.js';
import {forecastSeriesIssues} from '../../../js/data/contracts.js';
import {aggregateDay,buildTimelinePoints} from '../../../js/domain.js';
import {getModel} from '../../../js/models.js';

const date='2026-11-05',next='2026-11-06',model=getModel('GFS');
const timestamps=Array.from({length:48},(_,index)=>new Date(Date.parse(`${date}T00:00:00Z`)+index*3600000).toISOString().slice(0,16));
const city={id:'test-sunshine',name:'Test',latitude:48.85,longitude:2.35,timezone:'UTC'};
const raw={timezone:'UTC',hourly:{time:timestamps},daily:{time:[date,next]}};
for(const [key,value] of Object.entries({temperature_2m:20,precipitation:0,precipitation_probability:0,cloud_cover:25,wind_speed_10m:10,wind_gusts_10m:15,wind_direction_10m:180,weather_code:1,sunshine_duration:1800}))raw.hourly[`${key}_${model.apiKey}`]=timestamps.map(()=>value);
for(const [key,value] of Object.entries({temperature_2m_max:24,temperature_2m_min:15,precipitation_sum:0,precipitation_probability_max:0,wind_speed_10m_max:12,wind_gusts_10m_max:17,wind_direction_10m_dominant:180,weather_code:1,sunrise:`${date}T06:00`,sunset:`${date}T18:00`,sunshine_duration:21600}))raw.daily[`${key}_${model.apiKey}`]=[value,key==='sunrise'?`${next}T06:00`:key==='sunset'?`${next}T18:00`:value];
const forecast=normalizeBatchedForecast(raw,city,[model],48),series=forecast.seriesByModel.GFS;
assert.ok(series);
assert.deepEqual(forecastSeriesIssues(series),[]);
assert.equal(series.hourly.sunshineDuration[0],1800);
assert.equal(series.daily.sunshineDuration[0],21600);
const day=aggregateDay(forecast,date);
assert.equal(day.sunshineHours,6);
assert.equal(day.sunshineEstimated,false);
const hourly=buildTimelinePoints(forecast,'HOURLY',new Date(`${date}T08:00:00Z`),{hourlyHorizonHours:12});
assert.ok(hourly.length>=5);
assert.equal(hourly[0].sunshineHours,.5);
assert.equal(hourly[0].sunshineEstimated,false);
const daily=buildTimelinePoints(forecast,'DAILY',new Date(`${date}T08:00:00Z`));
assert.ok(daily.length>=1);
assert.equal(daily[0].sunshineHours,6);
assert.equal(daily[0].sunshineEstimated,false);
// Old model responses / cached forecasts contain no sunshine_duration;
// ensure the cloud/daylight estimate fills the gap rather than disappearing.
const legacy=structuredClone(forecast);
for(const s of Object.values(legacy.seriesByModel)){
  delete s.hourly.sunshineDuration;
  delete s.daily.sunshineDuration;
}
const estimatedDay=aggregateDay(legacy,date);
assert.ok(estimatedDay.sunshineHours>0&&estimatedDay.sunshineHours<12);
assert.equal(estimatedDay.sunshineEstimated,true);
const estimatedHour=buildTimelinePoints(legacy,'HOURLY',new Date(`${date}T08:00:00Z`),{hourlyHorizonHours:12});
assert.ok(estimatedHour[0].sunshineHours>0&&estimatedHour[0].sunshineHours<=1);
assert.equal(estimatedHour[0].sunshineEstimated,true);
console.log('Sunshine normalization, validation, hourly/daily multi-model integration and cache fallback: OK');
