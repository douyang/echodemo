// The preload block in the head of index.html: a <link rel="modulepreload"> for every module that
// src/main.js imports, so that the browser asks for them all at once and not one import level at
// a time, and a script that starts the heart model's files and modules at once on a chapter whose
// figure needs them (the chapter's `model: true`), and the poster of a figure that shows one while
// its 3D view loads (the poster's <img> is loading="lazy", so no other chapter downloads it).
//   node tools/preload.mjs           write the block into index.html
//   node tools/preload.mjs --check   fail when the block differs from the imports and the chapters
// Run it again after a change to the imports, to a chapter's `model` flag or to a figure's
// poster. A stale block costs load time only: a module it leaves out loads when its importer asks
// for it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHAPTERS } from '../src/chapters.js';
import { ALIAS, SITE } from '../src/order.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const INDEX = path.join(ROOT, 'index.html');
const STATIC = /^\s*(?:import|export)\s+(?:[^'"`;]*?\sfrom\s+)?['"]([^'"]+)['"]/gm;
const DYNAMIC = /import\(\s*['"]([^'"]+)['"]\s*\)/g;
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
const list = (xs) => `[${xs.map((x) => `'${x}'`).join(', ')}]`;
const importsOf = (file, re) => {
  const src = fs.readFileSync(file, 'utf8');
  return [...src.matchAll(re)].map((m) => m[1]).filter((s) => s.startsWith('.')).map((s) => path.resolve(path.dirname(file), s));
};
/** Every module that files import, the files first, in the order a browser finds them. */
function closure(files, skip = new Set()) {
  const seen = new Set(skip), out = [], queue = [...files];
  while (queue.length) {
    const f = queue.shift();
    if (seen.has(f)) continue;
    seen.add(f);
    out.push(f);
    queue.push(...importsOf(f, STATIC));
  }
  return out;
}

const page = closure([path.join(ROOT, 'src/main.js')]);
// the modules that the heart model's loader and the offscreen views import when they first run
const model = closure(['src/model3d.js', 'src/scanner.js'].flatMap((f) => importsOf(path.join(ROOT, f), DYNAMIC)), new Set(page));
const chapters = CHAPTERS.filter((c) => c.model).map((c) => c.key);
const FILES = ['assets/anatomy.json', 'assets/heart.json', 'assets/valves.json', 'assets/hinges.json'];

const html = fs.readFileSync(INDEX, 'utf8');
const KEYS = CHAPTERS.map((c) => c.key);
// the figures that show a poster while their 3D view loads, by chapter key. Every poster is
// loading="lazy", in any figure, so that no other address downloads it; a figure that is `hidden`
// in the HTML belongs to no chapter and gets no preload.
const attr = (tag, name) => {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i'));
  return m ? (m[1] ?? m[2] ?? m[3]) : null;
};
const posters = [];
// comments hold no poster: blank them out, keeping every offset
const scan = html.replace(/<!--[\s\S]*?-->/g, (c) => ' '.repeat(c.length));
for (const m of scan.matchAll(/<img\b[^>]*>/gi)) {
  if (!/(^|\s)poster(\s|$)/.test(attr(m[0], 'class') || '')) continue;
  const at = scan.slice(0, m.index).lastIndexOf('<figure'), fig = at < 0 ? '' : scan.slice(at, scan.indexOf('>', at) + 1);
  const where = at < 0 || scan.slice(at, m.index).includes('</figure>') ? null : (attr(fig, 'id') || '').match(/^fig-([\w-]+)$/);
  if (!where) throw new Error(`index.html: a poster (${m[0].slice(0, 60)}...) sits in no figure with an id fig-<key>`);
  if ((attr(m[0], 'loading') || '').toLowerCase() !== 'lazy') throw new Error(`index.html: the poster of fig-${where[1]} needs loading="lazy"`);
  const src = attr(m[0], 'src');
  if (!src) throw new Error(`index.html: the poster of fig-${where[1]} has no src`);
  if (src.includes('&')) throw new Error(`index.html: the poster of fig-${where[1]} has '&' in its src; write the path without it`);
  if (/\shidden(?=[\s>=])/i.test(fig)) continue;
  if (!KEYS.includes(where[1])) throw new Error(`index.html: fig-${where[1]} has a poster and no chapter`);
  if (posters.some(([k]) => k === where[1])) throw new Error(`index.html: fig-${where[1]} has two posters`);
  posters.push([where[1], src]);
}
// JSON with no '<', so that no value can close the inline script
const js = (v) => JSON.stringify(v).replace(/</g, '\\u003c');
const POSTER = js(Object.fromEntries(posters));

const START = '<!-- preload: tools/preload.mjs writes this block -->';
const END = '<!-- /preload -->';
const block = [
  START,
  ...page.map((f) => `<link rel="modulepreload" href="${rel(f)}">`),
  '<script>',
  '// a chapter whose figure needs the heart model at once: its files and modules load from the start',
  '(() => {',
  `  const MODEL = ${list(chapters)};`,
  `  const POSTER = ${POSTER};`,
  `  const KEYS = ${js(KEYS)};`,
  `  const ALIAS = ${js(ALIAS)};`,
  '  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);',
  "  const keyOf = (k) => { const c = KEYS.includes(k) ? k : own(ALIAS, k) ? ALIAS[k] : ''; return KEYS.includes(c) ? c : ''; };",
  '  // the chapter that the page opens, by the rule of src/main.js: the #key when it names a chapter',
  '  // or an old address (ALIAS), else, on the site (SITE in src/order.js), the path (/tavr)',
  `  const site = /${SITE.source}/.test(location.hostname);`,
  "  const key = keyOf(location.hash.slice(1)) || (site ? keyOf(location.pathname.replace(/^\\/+|\\/+$/g, '')) : '');",
  '  const add = (rel, href, as) => {',
  "    const l = document.createElement('link');",
  '    l.rel = rel;',
  '    l.href = href;',
  '    if (as) l.as = as;',
  "    if (as === 'fetch') l.crossOrigin = 'anonymous';",
  '    document.head.appendChild(l);',
  '  };',
  "  if (own(POSTER, key)) add('preload', POSTER[key], 'image');",
  '  if (!MODEL.includes(key)) return;',
  `  for (const f of ${list(FILES)}) add('preload', f, 'fetch');`,
  `  for (const f of ${list(model.map(rel))}) add('modulepreload', f);`,
  '})();',
  '</script>',
  END,
].join('\n');

const a = html.indexOf(START), b = html.indexOf(END);
// the block goes before the font links: a script after a style sheet waits for the sheet
const ANCHOR = '<link rel="preconnect" href="https://fonts.googleapis.com">';
let next;
if (a >= 0 && b > a) next = html.slice(0, a) + block + html.slice(b + END.length);
else if (html.includes(ANCHOR)) next = html.replace(ANCHOR, `${block}\n${ANCHOR}`);
else throw new Error(`index.html: no preload block and no ${ANCHOR}`);

if (process.argv.includes('--check')) {
  const ok = next === html;
  console.log(ok ? `ok: ${page.length} modules, ${model.length} model modules, ${chapters.length} model chapters` : 'the preload block in index.html is stale: run node tools/preload.mjs');
  process.exit(ok ? 0 : 1);
}
fs.writeFileSync(INDEX, next);
console.log(`index.html: ${page.length} modules, ${model.length} model modules, ${chapters.length} model chapters`);
