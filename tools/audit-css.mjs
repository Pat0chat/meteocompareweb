/** Identify selectors without a runtime reference. Pure string matching is not enough:
 * several weather/status classes are constructed from model values at runtime.
 * Keep their known variants explicit so truly orphaned selectors still fail.
 */
import { readFile, readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const GENERATED_CLASSES = [
  { pattern: /^agreement-metric-(?:cloud|gust|precipitation|precipitation-probability|temperature|wind)$/, generator: 'agreement-metric-${' },
  { pattern: /^graphic-tooltip-(?:pressure|rain|wind)$/, generator: 'graphic-tooltip-${' },
  { pattern: /^scenario-fact-(?:gust|rain|temp)$/, generator: 'scenario-fact-${' },
  { pattern: /^toast-(?:error|info|loading|success|warning)$/, generator: 'toast-${type}' },
  { pattern: /^user-message-(?:critical|info|success|warning)$/, generator: 'user-message-${' },
  { pattern: /^uv-level-(?:extreme|high|low|moderate|unavailable|very-high)$/, generator: 'uv-level-${' },
  { pattern: /^wx-(?:overcast|thunderstorm|size-(?:large|micro|normal|small|tiny))$/, generator: 'wx-${' },
  { pattern: /^admin-message-(?:critical|info|success|warning)$/, generator: 'admin-message-${' },
  { pattern: /^segment-bg-[0-5]$/, generator: 'segment-bg-${' },
];

export function unusedCssClasses(styles, runtime, generated = GENERATED_CLASSES) {
  const names = new Set([...styles.matchAll(/(?<![\w-])\.([A-Za-z][\w-]*)/g)].map(match => match[1]));
  return [...names].filter(name => {
    if (runtime.includes(name)) return false;
    return !generated.some(({ pattern, generator }) => pattern.test(name) && runtime.includes(generator));
  }).sort();
}

async function collectSources(folder) {
  const collected = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const absolute = join(folder, entry.name);
    if (entry.isDirectory()) collected.push(...await collectSources(absolute));
    else if (/\.(?:js|mjs)$/.test(entry.name)) collected.push(await readFile(absolute, 'utf8'));
  }
  return collected;
}

async function main() {
  const sources = [
    ...await collectSources(join(root, 'js')),
    ...await Promise.all(['admin.js', 'index.html', 'admin.html', 'worker.js', 'tools/build-site.mjs']
      .map(file => readFile(join(root, file), 'utf8'))),
  ].join('\n');
  let checked = 0;
  for (const file of ['styles.css', 'admin.css']) {
    const css = await readFile(join(root, file), 'utf8');
    const unused = unusedCssClasses(css, sources);
    checked += new Set([...css.matchAll(/(?<![\w-])\.([A-Za-z][\w-]*)/g)].map(match => match[1])).size;
    if (unused.length) throw new Error(`${file}: CSS selectors without runtime usage: ${unused.join(', ')}`);
  }
  console.log(`CSS audit: ${checked} class selectors checked, 0 unreferenced after known runtime-generated variants.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
