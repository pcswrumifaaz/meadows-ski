// Browser storage (IndexedDB) for baked tree chunks. Shared by the bake tool and the game (same address).
// Tied to the origin in config.js (recorded and checked). Everything is held in memory once loaded.
import { CONFIG } from '../core/config.js';
import { CHUNK_M, buildPack, parsePack } from './treeFormat.js';

let dbp;
const open = () => dbp ??= new Promise((res, rej) => {
  const r = indexedDB.open('meadows-trees', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('chunks');
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
async function tx(mode, fn) {
  const d = await open();
  return new Promise((res, rej) => {
    const t = d.transaction('chunks', mode); const rq = fn(t.objectStore('chunks'));
    t.oncomplete = () => res(rq?.result); t.onerror = t.onabort = () => rej(t.error);
  });
}
const here = () => JSON.stringify({ lat: CONFIG.origin.lat, lon: CONFIG.origin.lon, chunk: CHUNK_M });
const mem = new Map();
export const getChunk = (ci, cj) => mem.get(`${ci}_${cj}`);
export const chunkKeys = () => Array.from(mem.keys());
export const info = { ok: false, trees: 0, chunks: 0, status: 'not checked yet' };

let loaded;
export const ready = () => loaded ??= (async () => {
  try {
    const m = await tx('readonly', s => s.get('__meta'));
    if (m === undefined) { info.status = 'EMPTY: no trees baked at this address'; return 0; }
    if (m !== here()) { info.status = 'MISMATCH: trees baked for a different origin'; return 0; }
    const d = await open(), t = d.transaction('chunks'), s = t.objectStore('chunks'), ks = s.getAllKeys(), vs = s.getAll();
    await new Promise((res, rej) => { t.oncomplete = res; t.onerror = rej; });
    ks.result.forEach((k, n) => { if (k !== '__meta') { const a = new Uint16Array(vs.result[n]); mem.set(k, a); info.trees += a.length / 3; } });
    info.chunks = mem.size; info.ok = true; info.status = 'ok';
    return mem.size;
  } catch (e) { info.status = 'ERROR: ' + (e?.message || e); return 0; }
})();

/** Forget what was loaded and read the store again (used after importing a pack). */
export const reload = () => { loaded = undefined; mem.clear(); info.ok = false; info.trees = 0; info.chunks = 0; info.status = 'not checked yet'; return ready(); };

export async function ensureMeta() {
  const m = await tx('readonly', s => s.get('__meta'));
  if (m && m !== here()) throw new Error(`Stored trees belong to another origin (${m}). Clear them first, or restore the old origin in config.js.`);
  if (!m) await tx('readwrite', s => s.put(here(), '__meta'));
}
export async function put(ci, cj, a) {
  await tx('readwrite', s => s.put(a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength), `${ci}_${cj}`));
  mem.set(`${ci}_${cj}`, a);
}
export const keys = async () => (await tx('readonly', s => s.getAllKeys())).filter(k => k !== '__meta');
export const clear = async () => { mem.clear(); loaded = undefined; info.ok = false; info.trees = 0; await tx('readwrite', s => s.clear()); };

async function pipe(u8, stream) {
  const w = stream.writable.getWriter(); w.write(u8); w.close();
  return new Uint8Array(await new Response(stream.readable).arrayBuffer());
}
export async function exportPack() {
  const chunks = [];
  for (const k of await keys()) { const [ci, cj] = k.split('_').map(Number); chunks.push({ ci, cj, a: new Uint16Array(await tx('readonly', s => s.get(k))) }); }
  return new Blob([await pipe(buildPack({ lat: CONFIG.origin.lat, lon: CONFIG.origin.lon, chunk: CHUNK_M }, chunks), new CompressionStream('gzip'))]);
}
export async function importPack(file) {
  let u8 = new Uint8Array(await file.arrayBuffer());
  if (u8[0] === 0x1f && u8[1] === 0x8b) u8 = await pipe(u8, new DecompressionStream('gzip'));
  const { meta, chunks } = parsePack(u8);
  if (meta.lat !== CONFIG.origin.lat || meta.lon !== CONFIG.origin.lon || meta.chunk !== CHUNK_M) throw new Error('pack was baked for a different origin than config.js');
  await ensureMeta();
  for (const c of chunks) await put(c.ci, c.cj, c.a);
  return chunks.length;
}
