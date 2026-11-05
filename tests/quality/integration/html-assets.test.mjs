import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
for (const page of ['index.html', 'admin.html']) {
  const source = readFileSync(join(root, page), 'utf8');
  const ids = [...source.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  assert.equal(ids.length, new Set(ids).size, `${page}: duplicate HTML id`);
  assert.match(source, /<html lang="fr">/, `${page}: page language is needed for accessibility`);
  assert.match(source, /Content-Security-Policy/, `${page}: CSP must remain enabled`);
  assert.doesNotMatch(source, /\son(?:click|change|load|error|submit)\s*=/i,
    `${page}: inline JavaScript handlers bypass the shared event dispatch`);
  for (const match of source.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="([^"]+)"/g)) {
    const href = match[1];
    if (href.startsWith('https:') || href.startsWith('#')) continue;
    const path = href.startsWith('/') ? join(root, href.slice(1)) : resolve(dirname(join(root, page)), href);
    assert.ok(existsSync(path), `${page}: missing local asset ${href}`);
  }
  for (const match of source.matchAll(/<label\b[^>]*\bfor="([^"]+)"/g)) {
    assert.ok(ids.includes(match[1]), `${page}: label references missing control ${match[1]}`);
  }
}
const adminHtml = readFileSync(join(root, 'admin.html'), 'utf8');
assert.match(adminHtml, /<label for="password">[\s\S]*<input id="password"/, 'admin login input must have a stable accessible label');
assert.doesNotMatch(adminHtml, /alt="" aria-hidden="true"/, 'empty alternative text already marks decorative images');
const admin = readFileSync(join(root, 'admin.js'), 'utf8');
assert.match(admin, /import \{ escapeHtml \} from '\.\/js\/ui\/html\.js'/,
  'admin must import its HTML sanitizer instead of duplicating it');
console.log('Home and administration HTML/CSP/assets/labels: OK');
