// Syntax-check all source files and the dashboard script (no test framework needed).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return f === 'node_modules' ? [] : statSync(p).isDirectory() ? walk(p) : [p]; });
let bad = 0;
for (const f of walk(root).filter((p) => p.endsWith('.mjs'))) {
  const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
  if (r.status) { bad++; console.error(`✗ ${f}\n${r.stderr}`); }
}
const html = readFileSync(join(root, 'src', 'public', 'index.html'), 'utf8');
try { new Function(html.slice(html.indexOf('<script>') + 8, html.lastIndexOf('</script>'))); } catch (e) { bad++; console.error(`✗ index.html script: ${e.message}`); }
// i18n: every Vietnamese string passed to t() / tr() or marked data-t has an English and a Japanese entry with the same {placeholders}; no stale entries.
{
  const lit = (s) => new Function('return ' + s)();
  const used = new Set();
  for (const f of walk(join(root, 'src')).filter((p) => p.endsWith('.mjs'))) for (const m of readFileSync(f, 'utf8').matchAll(/\btr\(\s*('(?:[^'\\]|\\.)*')/g)) used.add(lit(m[1]));
  for (const m of readFileSync(join(root, 'src', 'ai', 'providers.mjs'), 'utf8').matchAll(/keyPlaceholder: ('(?:[^'\\]|\\.)*')/g)) if (/[ạảãàáâậầấẩẫăắằẳẵặẹẻẽèéêếềểễệỉĩịọỏõòóôộồốổỗơớờởỡợụủũùúưựừứửữỳỵỷỹđíìý]/i.test(m[1])) used.add(lit(m[1])); // translated via tr(meta.keyPlaceholder)
  const script = html.slice(html.indexOf('<script>') + 8, html.lastIndexOf('</script>'));
  for (const m of script.matchAll(/(?<![\w$.])t\(\s*('(?:[^'\\]|\\.)*')/g)) used.add(lit(m[1]));
  for (const m of html.slice(0, html.indexOf('<script>')).matchAll(/<[a-z]+[^>]*\bdata-t(?:="([^"]*)")?[^>]*>([^<]*)/g)) {
    if (m[2].trim()) used.add(m[2].trim());
    for (const a of (m[1] ?? '').split(',').filter(Boolean)) { const v = m[0].match(new RegExp(`\\b${a}="([^"]*)"`)); if (v) used.add(v[1]); }
  }
  const { EN, JA } = await import(pathToFileURL(join(root, 'src', 'core', 'dict.mjs')).href);
  const vars = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();
  for (const [name, d] of [['EN', EN], ['JA', JA]]) {
    const miss = [...used].filter((k) => !(k in d)), stale = Object.keys(d).filter((k) => !used.has(k)), badVars = [...used].filter((k) => k in d && vars(k) !== vars(d[k]));
    if (miss.length) { bad++; console.error(`✗ i18n ${name}: ${miss.length} chuỗi chưa dịch, vd. ${JSON.stringify(miss.slice(0, 3))}`); }
    if (stale.length) { bad++; console.error(`✗ i18n ${name}: ${stale.length} mục không còn dùng, vd. ${JSON.stringify(stale.slice(0, 3))}`); }
    if (badVars.length) { bad++; console.error(`✗ i18n ${name}: {biến} không khớp ở ${JSON.stringify(badVars.slice(0, 3))}`); }
  }
}
for (const f of ['src/config.example.json', 'package.json']) { try { JSON.parse(readFileSync(join(root, f), 'utf8')); } catch (e) { bad++; console.error(`✗ ${f}: ${e.message}`); } }
console.log(bad ? `${bad} lỗi` : '✓ check OK');
process.exit(bad ? 1 : 0);
