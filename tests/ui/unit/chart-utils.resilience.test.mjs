import assert from 'node:assert/strict';
import { chartScale, chartTickIndices, svgLinePath } from '../../../js/ui/chart-utils.js';

// A missing series must not crash a graph, or manufacture a percentage axis.
assert.deepEqual(chartScale([]), { min: 0, max: 1, ticks: [0, 1] });
assert.deepEqual(chartScale([NaN, Infinity, -Infinity]), { min: 0, max: 1, ticks: [0, 1] });
assert.deepEqual(chartScale([], { agreement: true }), { min: 0, max: 1, ticks: [0, 1] });
assert.deepEqual(chartScale([50], { agreement: true }), { min: 0, max: 100, ticks: [0, 25, 50, 75, 100] });

// Gaps and invalid measurements do not broaden the temperature axis.
const scale = chartScale([15.25, null, Number.NaN, 15.75, Infinity]);
assert.ok(scale.min < 15.25 && scale.max > 15.75);
assert.ok(scale.max - scale.min < 3, 'small changes should remain legible');
const rain = chartScale([0.01, 0.1, null], { includeZero: true });
assert.ok(rain.min <= 0 && rain.max >= 0.1, 'rain axis must include zero');

// Avoid Math.min(...largeSeries) / Math.max(...largeSeries): these hit call-stack limits.
const longSeries = Array.from({ length: 250_000 }, (_, index) => 12 + index / 250_000);
const large = chartScale(longSeries);
assert.ok(large.min <= 12 && large.max >= 12.999);

assert.deepEqual(chartTickIndices(0), []);
assert.deepEqual(chartTickIndices(1), [0]);
assert.deepEqual(chartTickIndices(2), [0, 1]);
assert.deepEqual(chartTickIndices(5, 1), [0, 4]);
assert.deepEqual(chartTickIndices(9, 3), [0, 4, 8]);
assert.deepEqual(chartTickIndices(8, 3), [0, 4, 7]);
assert.deepEqual(chartTickIndices(Number.NaN), []);
for (let count = 2; count < 75; count++) {
  for (let limit = 2; limit < 12; limit++) {
    const ticks = chartTickIndices(count, limit);
    assert.equal(ticks[0], 0);
    assert.equal(ticks.at(-1), count - 1);
    assert.ok(ticks.length <= limit, 'must not overflow a compact axis');
    assert.ok(ticks.every((tick, index) => index === 0 || tick > ticks[index - 1]));
  }
}

assert.equal(svgLinePath([]), '');
assert.equal(svgLinePath([[1, 2], [3, 4]]), 'M 1.00 2.00 L 3.00 4.00');
assert.equal(svgLinePath([[1, 2], null, [3, 4]]), 'M 1.00 2.00 M 3.00 4.00');
assert.equal(svgLinePath([[1, 2], [Infinity, 4], [3, 4], [NaN, 1], [5, 6]]),
  'M 1.00 2.00 M 3.00 4.00 M 5.00 6.00');
assert.equal(svgLinePath([[1, 2], [], [3, 4]]), 'M 1.00 2.00 M 3.00 4.00');
assert.doesNotMatch(svgLinePath([[1, 2], [undefined, 2], [3, 4]]), /NaN|undefined|Infinity/);

console.log('Chart utilities: long series, missing values, compact ticks and SVG gaps OK');
