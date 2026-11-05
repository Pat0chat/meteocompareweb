import assert from 'node:assert/strict';
import { escapeHtml, escapeAttribute } from '../../../js/ui/html.js';

assert.equal(escapeHtml('<script>alert("x")</script>'), '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
assert.equal(escapeHtml("a&b'c"), 'a&amp;b&#39;c');
assert.equal(escapeHtml(null), '');
assert.equal(escapeHtml(undefined), '');
assert.equal(escapeHtml(0), '0');
assert.equal(escapeHtml(false), 'false');
assert.equal(escapeAttribute("a`b\"c'd&"), 'a&#96;b&quot;c&#39;d&amp;');
assert.equal(escapeAttribute(null), '');
assert.equal(escapeHtml('&amp;'), '&amp;amp;', 'untrusted HTML entities are never interpreted');
console.log('Shared HTML/attribute escaping: OK');
