import assert from 'node:assert/strict';
import { modelSunshineHour, modelSunshineDay } from '../../../js/domain.js';
import { WEATHER_MODELS,DEFAULT_MODEL_IDS, getModel, consensusGroupFor } from '../../../js/models.js';
import {graphicNiceRange,graphicAxisDigits} from '../../../js/ui/timeline-utils.js';

const series={
  hourly:{
    timestamps:['2026-06-21T04:00','2026-06-21T05:00','2026-06-21T12:00','2026-06-21T20:00'],
    cloudCover:[0,0,50,80],
    sunshineDuration:[1800,null,null,0],
  },
  daily:{ dates:['2026-06-21'], sunrise:['2026-06-21T05:30'],sunset:['2026-06-21T20:30'],sunshineDuration:[23400] }
};
assert.deepEqual(modelSunshineHour(series,0),{hours:.5,estimated:false});
assert.deepEqual(modelSunshineHour(series,1),{hours:.5,estimated:true});
assert.ok(Math.abs(modelSunshineHour(series,2).hours-(.5**1.2))<1e-9);
assert.deepEqual(modelSunshineHour(series,3),{hours:0,estimated:false});
assert.deepEqual(modelSunshineDay(series,'2026-06-21'),{hours:6.5,estimated:false});
assert.deepEqual(modelSunshineDay(series,'2026-06-22'),{hours:null,estimated:false});
series.daily.sunshineDuration=[null];
const indicative=modelSunshineDay(series,'2026-06-21');
assert.equal(indicative.estimated,true);
assert.ok(indicative.hours>0&&indicative.hours<15);
const noCloud={...series,hourly:{timestamps:['2026-06-21T10:00'],cloudCover:[]}};
assert.deepEqual(modelSunshineHour(noCloud,0),{hours:null,estimated:false});
assert.deepEqual(modelSunshineDay(noCloud,'2026-06-21'),{hours:null,estimated:false});
assert.deepEqual(modelSunshineHour({},0),{hours:null,estimated:false});
const chmi=getModel('CHMI_ALADIN');
assert.ok(WEATHER_MODELS.includes(chmi));
assert.equal(chmi.apiKey,'chmi_aladin_central_europe');
assert.equal(chmi.horizonHours,72);
assert.equal(chmi.maxForecastDays,3);
assert.ok(!DEFAULT_MODEL_IDS.includes('CHMI_ALADIN'),'CHMI remains opt-in');
assert.equal(consensusGroupFor('CHMI_ALADIN'),'CHMI_ALADIN');
for(const values of [[15.1,15.2,15.9],[21,21.1,21.2],[-4.2,-4.1,-4]]){
  const range=graphicNiceRange(values,{minimumSpan:.8,targetTicks:5,snug:true});
  assert.ok(range.max-range.min<2.8,`tight temperature axis: ${range.min}–${range.max}`);
  assert.ok(range.ticks.length>0&&range.ticks.every(t=>t>=range.min&&t<=range.max));
  values.forEach(v=>assert.ok(v>=range.min&&v<=range.max));
  for(const system of ['METRIC','IMPERIAL','UK'])assert.ok(graphicAxisDigits('temperature',range.step,system)>=0);
}
console.log('Sunshine native and indicative duration, CHMI optional availability and focused temperature axes: OK');
