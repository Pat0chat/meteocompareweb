import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { escapeHtml } from '../../../js/ui/html.js';

const source = readFileSync(new URL('../../../admin.js', import.meta.url), 'utf8');
assert.match(source, /import \{ escapeHtml \} from '\.\/js\/ui\/html\.js'/,
  'admin and the public app must use the same HTML escaping utility');
assert.doesNotMatch(source, /function escapeHtml\(/, 'admin must not maintain a duplicate escaping function');

const previewSource = source.slice(source.indexOf('function renderMessagePreview()'), source.indexOf('function resetMessageForm()'));
const widgets = new Map([['#message-preview', { innerHTML: '' }]]);
const malicious = { type: 'info', title: '<img src=x onerror=alert(1)>', message: 'Météo & <script>evil()</script>',
  link: { label: '"><svg onload=alert(1)>', url: 'https://example.com' }, dismissible: true };
const context = { escapeHtml, $: selector => widgets.get(selector), messagePayloadFromForm: () => malicious };
vm.runInNewContext(`${previewSource}
this.renderMessagePreview=renderMessagePreview;`, context);
context.renderMessagePreview();
const html = widgets.get('#message-preview').innerHTML;
assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
assert.match(html, /&lt;script&gt;evil\(\)&lt;\/script&gt;/);
assert.match(html, /Météo &amp;/);
assert.match(html, /&lt;svg onload=alert\(1\)&gt;/);
assert.doesNotMatch(html, /<(?:img|script|svg)\b/i, 'untrusted admin preview HTML must be escaped');
widgets.get('#message-preview').innerHTML = '';
context.messagePayloadFromForm = () => ({ title: '', message: '' });
context.renderMessagePreview();
assert.match(widgets.get('#message-preview').innerHTML, /Aperçu du message/);
console.log('Admin preview shared HTML escaping: OK');
