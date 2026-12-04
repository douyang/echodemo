// assets/heart.json without the meshes that assets/valves.json replaces. When the model loads,
// loadHeart (src/gl/heart.js) removes every mesh of the heart that the valve model also has: the
// four valves. They were downloaded and decoded, then dropped. This tool takes them out of the
// file, so the page loads the same model from a smaller download.
//   node tools/slim-heart.mjs           write assets/heart.json (no change when it is slim already)
//   node tools/slim-heart.mjs --check   fail when heart.json holds a mesh that valves.json replaces
// Run it after a new heart.json comes from the heart model's build (heartmodel: blender/build_heart.py).
// Writing needs the meshoptimizer package, for its encoder. Install it outside the repository, whose
// root is the site: `npm i --prefix /tmp/meshopt meshoptimizer`, then
// MESHOPT=/tmp/meshopt/node_modules/meshoptimizer node tools/slim-heart.mjs. The check needs nothing.
//
// No kept value changes. Each compressed view is decoded to the bytes that were stored (the view's
// filter stays on them), the rows of the removed meshes are cut out, and the rest is encoded again
// with the same codec. The tool then decodes its own output and compares it with the kept rows.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const HEART = path.join(ROOT, 'assets/heart.json'), VALVES = path.join(ROOT, 'assets/valves.json');
const EXT = 'EXT_meshopt_compression';

/** A model file: { glb: base64 } with the glTF JSON chunk first and the binary chunk second. */
function read(file) {
  const glb = Buffer.from(JSON.parse(fs.readFileSync(file, 'utf8')).glb, 'base64');
  if (glb.toString('latin1', 0, 4) !== 'glTF' || glb.readUInt32LE(4) !== 2) throw new Error(`${file}: not a glTF 2 binary`);
  const jl = glb.readUInt32LE(12);
  const json = JSON.parse(glb.toString('utf8', 20, 20 + jl));
  const bin = glb.subarray(28 + jl, 28 + jl + glb.readUInt32LE(20 + jl));
  return { json, bin };
}
const meshNames = (json) => json.nodes.filter((n) => n.mesh !== undefined).map((n) => n.name);
/**
 * The tool compares glTF node names; the loader compares the names that three.js gives the meshes
 * of the default scene. The two agree when every mesh has one primitive (three splits a mesh of two
 * into two objects with new names), every node with a mesh is in the default scene, and every name
 * is unique and needs no change by three (letters, digits, _ and -).
 */
function sameRule(file, json) {
  const inScene = new Set(), walk = (i) => { if (inScene.has(i)) return; inScene.add(i); for (const c of json.nodes[i].children || []) walk(c); };
  for (const i of json.scenes?.[json.scene ?? 0]?.nodes || []) walk(i);
  const seen = new Set();
  json.nodes.forEach((n, i) => {
    if (n.mesh === undefined) return;
    if (json.meshes[n.mesh].primitives.length !== 1) throw new Error(`${file}: mesh ${n.name} has ${json.meshes[n.mesh].primitives.length} primitives; this tool handles one`);
    if (!inScene.has(i)) throw new Error(`${file}: node ${n.name} is not in the default scene`);
    if (!/^[\w-]+$/.test(n.name || '')) throw new Error(`${file}: node name "${n.name}" is one that three.js changes`);
    if (seen.has(n.name)) throw new Error(`${file}: two nodes are named ${n.name}`);
    seen.add(n.name);
  });
}
const brotli = (b) => zlib.brotliCompressSync(b, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } }).length;

const H = read(HEART), V = read(VALVES);
sameRule('heart.json', H.json);
sameRule('valves.json', V.json);
const replaced = new Set(meshNames(V.json));
const drop = meshNames(H.json).filter((n) => replaced.has(n));

if (process.argv.includes('--check')) {
  console.log(drop.length ? `assets/heart.json holds ${drop.length} meshes that valves.json replaces (${drop.join(', ')}): run node tools/slim-heart.mjs` : `ok: heart.json holds ${meshNames(H.json).join(', ')}; none is in valves.json`);
  process.exit(drop.length ? 1 : 0);
}
if (!drop.length) { console.log('assets/heart.json is slim already: no mesh of it is in valves.json'); process.exit(0); }

let M;
try { M = await import(process.env.MESHOPT ? path.join(path.resolve(process.env.MESHOPT), 'index.js') : 'meshoptimizer'); } catch (e) {
  throw new Error('the meshoptimizer package was not found: npm i --prefix /tmp/meshopt meshoptimizer, then set MESHOPT=/tmp/meshopt/node_modules/meshoptimizer');
}
const { MeshoptDecoder, MeshoptEncoder } = M;
await MeshoptDecoder.ready; await MeshoptEncoder.ready;

const json = JSON.parse(JSON.stringify(H.json));
// The files this tool knows: every node at the top of one scene, no skins or animations (they
// hold node and accessor numbers too), every view compressed, with one fallback buffer.
if (json.skins || json.animations || json.cameras) throw new Error('heart.json: skins, animations or cameras are not handled');
if (json.nodes.some((n) => n.children)) throw new Error('heart.json: a node has children; this tool handles a flat scene');
if (json.buffers.length !== 2 || !json.buffers[1].extensions?.[EXT]?.fallback) throw new Error('heart.json: expected the binary chunk and one fallback buffer');
if (json.bufferViews.some((v) => !v.extensions?.[EXT] || v.buffer !== 1 || v.extensions[EXT].buffer !== 0)) throw new Error('heart.json: a view is not meshopt-compressed');

// nodes, meshes and accessors to keep, and their new numbers
const keepNode = json.nodes.map((n) => !(n.mesh !== undefined && replaced.has(n.name)));
const keepMesh = json.meshes.map((_, i) => json.nodes.some((n, k) => keepNode[k] && n.mesh === i));
const keepAcc = json.accessors.map(() => false);
const eachAccessor = (prim, fn) => {
  for (const k of Object.keys(prim.attributes)) prim.attributes[k] = fn(prim.attributes[k]);
  if (prim.indices !== undefined) prim.indices = fn(prim.indices);
  for (const t of prim.targets || []) for (const k of Object.keys(t)) t[k] = fn(t[k]);
};
json.meshes.forEach((m, i) => { if (keepMesh[i]) for (const p of m.primitives) eachAccessor(p, (a) => { keepAcc[a] = true; return a; }); });
// an accessor that no primitive reads may be read by something this tool does not renumber
const readBy = json.accessors.map(() => false);
for (const m of json.meshes) for (const p of m.primitives) eachAccessor(p, (a) => { readBy[a] = true; return a; });
readBy.forEach((r, i) => { if (!r) throw new Error(`heart.json: accessor ${i} is read by no primitive`); });
const renumber = (keep) => { let n = 0; return keep.map((k) => (k ? n++ : -1)); };
const nodeAt = renumber(keepNode), meshAt = renumber(keepMesh), accAt = renumber(keepAcc);

// each view: its stored bytes without the rows of the removed accessors, encoded again
const chunks = [];
let binLen = 0, fallback = 0;
const report = [];
json.bufferViews.forEach((v, vi) => {
  const e = v.extensions[EXT], stride = e.byteStride;
  const src = H.bin.subarray(e.byteOffset || 0, (e.byteOffset || 0) + e.byteLength);
  const dec = new Uint8Array(e.count * stride);
  MeshoptDecoder.decodeGltfBuffer(dec, e.count, stride, src, e.mode);   // no filter: the bytes as stored
  const accs = json.accessors.map((a, i) => ({ a, i })).filter(({ a }) => a.bufferView === vi).sort((x, y) => (x.a.byteOffset || 0) - (y.a.byteOffset || 0));
  const parts = [];
  let rows = 0, end = 0;
  for (const { a, i } of accs) {
    const off = a.byteOffset || 0;
    if (off % stride || off < end) throw new Error(`heart.json: accessor ${i} overlaps another or starts inside a row`);
    end = off + a.count * stride;
    if (!keepAcc[i]) continue;
    parts.push(dec.subarray(off, end));
    a.byteOffset = rows * stride;
    rows += a.count;
  }
  if (end !== dec.length) throw new Error(`heart.json: view ${vi} holds rows that no accessor reads`);
  if (!rows) throw new Error(`heart.json: view ${vi} would keep no rows; this tool does not remove a view`);
  const kept = new Uint8Array(rows * stride);
  let at = 0;
  for (const p of parts) { kept.set(p, at); at += p.length; }
  const enc = MeshoptEncoder.encodeGltfBuffer(kept, rows, stride, e.mode);
  if (enc[0] !== src[0]) throw new Error(`heart.json: view ${vi} was stored with another codec version (0x${src[0].toString(16)}, this encoder writes 0x${enc[0].toString(16)})`);
  const back = new Uint8Array(rows * stride);
  MeshoptDecoder.decodeGltfBuffer(back, rows, stride, enc, e.mode);
  if (Buffer.compare(Buffer.from(back), Buffer.from(kept)) !== 0) throw new Error(`heart.json: view ${vi} does not decode to the kept rows`);
  report.push(`  view ${vi} ${e.mode}${e.filter ? ` ${e.filter}` : ''}: ${e.count} rows to ${rows}, ${e.byteLength} B to ${enc.length} B`);
  e.byteOffset = binLen; e.byteLength = enc.length; e.count = rows;
  v.byteOffset = fallback; v.byteLength = rows * stride;
  fallback += rows * stride + ((4 - ((rows * stride) % 4)) % 4);   // each view starts on 4 bytes, as gltfpack writes
  const pad = (4 - (enc.length % 4)) % 4;
  chunks.push(Buffer.from(enc), Buffer.alloc(pad));
  binLen += enc.length + pad;
});
json.buffers[0].byteLength = binLen;
json.buffers[1].byteLength = fallback;

// the removed nodes, meshes and accessors leave the file; the rest take their new numbers
json.accessors = json.accessors.filter((_, i) => keepAcc[i]);
json.meshes = json.meshes.filter((_, i) => keepMesh[i]);
for (const m of json.meshes) for (const p of m.primitives) eachAccessor(p, (a) => accAt[a]);
json.nodes = json.nodes.filter((_, i) => keepNode[i]);
for (const n of json.nodes) if (n.mesh !== undefined) n.mesh = meshAt[n.mesh];
for (const s of json.scenes) s.nodes = s.nodes.filter((i) => keepNode[i]).map((i) => nodeAt[i]);

let js = Buffer.from(JSON.stringify(json));
js = Buffer.concat([js, Buffer.alloc((4 - (js.length % 4)) % 4, 0x20)]);
const bin = Buffer.concat(chunks);
const head = Buffer.alloc(12); head.write('glTF', 0, 'latin1'); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + js.length + 8 + bin.length, 8);
const jh = Buffer.alloc(8); jh.writeUInt32LE(js.length, 0); jh.write('JSON', 4, 'latin1');
const bh = Buffer.alloc(8); bh.writeUInt32LE(bin.length, 0); bh.write('BIN\0', 4, 'latin1');
const out = Buffer.from(`${JSON.stringify({ glb: Buffer.concat([head, jh, js, bh, bin]).toString('base64') })}\n`);
const was = fs.readFileSync(HEART);
fs.writeFileSync(HEART, out);
console.log(`assets/heart.json: removed ${drop.join(', ')}; kept ${meshNames(json).join(', ')}`);
console.log(report.join('\n'));
console.log(`  file ${was.length} B to ${out.length} B; brotli 4, as the site serves it: ${brotli(was)} B to ${brotli(out)} B`);
