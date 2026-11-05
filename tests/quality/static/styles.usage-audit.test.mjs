import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { unusedCssClasses } from '../../../tools/audit-css.mjs';

assert.deepEqual(unusedCssClasses('.live{} .orphan{}', 'class="live"'), ['orphan']);
assert.deepEqual(unusedCssClasses('.toast-warning{}', 'class=`toast-${type}`'), []);
assert.deepEqual(unusedCssClasses('.toast-unexpected{}', 'class=`toast-${type}`'), ['toast-unexpected'],
  'unknown dynamically named classes must not silently bypass the audit');
const root = fileURLToPath(new URL('../../../', import.meta.url));
const output = execFileSync(process.execPath, ['tools/audit-css.mjs'], { cwd: root, encoding: 'utf8' });
assert.match(output, /0 unreferenced/);
console.log('CSS runtime selector audit: OK');
