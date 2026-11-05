import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { makeI18n, hasTranslation } from '../../../js/i18n.js';

const read=file=>fs.readFileSync(new URL(`../../../${file}`,import.meta.url),'utf8');
const app=read('js/app.js'),css=read('styles.css');
const helper=app.slice(app.indexOf('function renderHomeUvFact('),app.indexOf('// UV is a single-source forecast'));
assert.ok(helper.startsWith('function renderHomeUvFact('),'the UV home renderer must be extractable');
const cssBody=selector=>{
  const escaped=selector.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const match=css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  assert.ok(match,`missing CSS rule: ${selector}`);
  return match[1];
};

// The UV value and risk form a shared reading row, never separate flex-column children.
const reading=cssBody('.home-weather-fact.uv .home-uv-reading');
assert.match(reading,/display:grid/);
assert.match(reading,/grid-template-columns:auto minmax\(0,1fr\)/);
assert.match(reading,/align-items:baseline/);
const risk=cssBody('.home-weather-fact.uv .home-uv-reading small');
assert.match(risk,/white-space:normal/,'long localized UV risk labels must wrap within their own column');
assert.match(risk,/overflow-wrap:anywhere/,'very narrow cards must not overflow');
assert.match(risk,/color:var\(--uv-color\)/,'risk colors continue to follow UV intensity');

// A two-line hint is readable while the full explanatory phrase remains accessible
// through the pre-existing title on the sunshine fact.
const sunshine=cssBody('.home-weather-fact.sunshine .home-weather-fact-copy small');
assert.match(sunshine,/white-space:normal/);
assert.match(sunshine,/-webkit-line-clamp:2/);
assert.match(sunshine,/overflow-wrap:anywhere/);
assert.match(sunshine,/min-height:calc\(2 \* 1\.15em\)/);
assert.match(app,/class="home-weather-fact sunshine" title="\$\{attr\(sunshineDurationHint\(day\.sunshineEstimated\)\)\}"/,
  'sunshine tile must preserve the full description in its tooltip');

for (const language of ['FRENCH','ENGLISH','SPANISH','GERMAN','ITALIAN']) {
  for (const key of ['uvDailyMax','uvRiskModerate','uvRiskVeryHigh','uvRiskUnavailable','sunshineNativeHint','sunshineEstimatedHint'])
    assert.equal(hasTranslation(language,key),true,`${language}.${key} missing`);
  const i18n=makeI18n(language),ctx={
    i18n:()=>i18n,
    uvLevel:value=>value==null?'unavailable':value>=8?'very-high':'moderate',
    uvDisplayValue:value=>value==null?'—':value.toFixed(1),
    uvRiskText:value=>i18n.t(value==null?'uvRiskUnavailable':value>=8?'uvRiskVeryHigh':'uvRiskModerate'),
    renderUvGauge:()=>'<div class="uv-gauge uv-gauge-embedded"><div class="uv-gauge-track"></div></div>',
    weatherIcons:{renderMetric:()=>'<svg></svg>'},
    esc:value=>String(value)
  };
  vm.runInNewContext(`${helper}\nthis.renderHomeUvFact=renderHomeUvFact`,ctx);
  for (const value of [5,9,null]) {
    const markup=ctx.renderHomeUvFact(value);
    const displayedValue=value==null?'—':value.toFixed(1);
    const label=i18n.t(value==null?'uvRiskUnavailable':value>=8?'uvRiskVeryHigh':'uvRiskModerate');
    assert.ok(markup.includes(`<div class="home-uv-reading"><strong>${displayedValue}</strong><small>${label}</small></div>`),
      `${language} index and intensity label must be adjacent for value ${value}`);
    assert.match(markup,/home-weather-fact uv uv-level-(moderate|very-high|unavailable)/);
    assert.match(markup,/uv-gauge-track/,'the gauge is still rendered after the reading');
  }
}
console.log('Home sunshine two-line hint and inline UV risk in five languages: OK');
