// Browser storage (IndexedDB) for baked 4 m terrain tiles (1024 m grid). Shared by the bake tool and the game (same origin).
// Tiles are tied to the origin in config.js, which is recorded and checked. The whole store is held in memory once loaded.
import { CONFIG } from '../core/config.js';
import { TILE_M, buildPack, parsePack } from './bakedFormat.js';

let dbp;
const open = () => dbp ??= new Promise((res, rej) => {
  const r = indexedDB.open('meadows-baked', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('tiles');
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
async function tx(mode, fn) {
  const d = await open();
  return new Promise((res, rej) => {
    const t = d.transaction('tiles', mode); const rq = fn(t.objectStore('tiles'));
    t.oncomplete = () => res(rq?.result); t.onerror = t.onabort = () => rej(t.error);
  });
}
const here = () => JSON.stringify({ lat: CONFIG.origin.lat, lon: CONFIG.origin.lon, tile: TILE_M });
const mem = new Map(); // "i_j" -> Uint16Array
export const getTile = (i, j) => mem.get(`${i}_${j}`);

let loaded;
export const info = { stored: 0, status: 'not checked yet' }; // shown in the game HUD
/** Loads every stored tile into memory (once). Returns the number of tiles; 0 if none or the origin does not match. */
export const ready = () => loaded ??= (async () => {
  try {
    const m = await tx('readonly', s => s.get('__meta'));
    if (m === undefined) { info.status = 'EMPTY: no bake stored at this address'; return 0; }
    if (m !== here()) { info.status = 'MISMATCH: bake was made for a different origin/grid'; return 0; }
    const d = await open(), t = d.transaction('tiles'), s = t.objectStore('tiles'), ks = s.getAllKeys(), vs = s.getAll();
    await new Promise((res, rej) => { t.oncomplete = res; t.onerror = rej; });
    ks.result.forEach((k, n) => { if (k !== '__meta') mem.set(k, new Uint16Array(vs.result[n])); });
    info.stored = mem.size; info.status = 'ok';
    return mem.size;
  } catch (e) { info.status = 'ERROR: ' + (e?.message || e); return 0; }
})();

/** Forget what was loaded and read the store again (used after importing a pack). */
export const reload = () => { loaded = undefined; mem.clear(); info.stored = 0; info.status = 'not checked yet'; return ready(); };

export async function ensureMeta() { // used by the bake tool before writing
  const m = await tx('readonly', s => s.get('__meta'));
  if (m && m !== here()) throw new Error(`Stored tiles belong to another origin/grid (${m}). Clear them first, or restore the old origin in config.js.`);
  if (!m) await tx('readwrite', s => s.put(here(), '__meta'));
}
export async function put(i, j, q) {
  await tx('readwrite', s => s.put(q.buffer.slice(q.byteOffset, q.byteOffset + q.byteLength), `${i}_${j}`));
  mem.set(`${i}_${j}`, q);
}
export const keys = async () => (await tx('readonly', s => s.getAllKeys())).filter(k => k !== '__meta');
export const clear = async () => { mem.clear(); loaded = undefined; await tx('readwrite', s => s.clear()); };

async function pipe(u8, stream) {
  const w = stream.writable.getWriter(); w.write(u8); w.close();
  return new Uint8Array(await new Response(stream.readable).arrayBuffer());
}
export async function exportPack() { // gzip'd Blob of every stored tile (portable backup, origin-independent)
  const ks = await keys(), tiles = [];
  for (const k of ks) { const [i, j] = k.split('_').map(Number); tiles.push({ i, j, q: new Uint16Array(await tx('readonly', s => s.get(k))) }); }
  const meta = { lat: CONFIG.origin.lat, lon: CONFIG.origin.lon, tile: TILE_M };
  return new Blob([await pipe(buildPack(meta, tiles), new CompressionStream('gzip'))]);
}
export async function importPack(file) {
  let u8 = new Uint8Array(await file.arrayBuffer());
  if (u8[0] === 0x1f && u8[1] === 0x8b) u8 = await pipe(u8, new DecompressionStream('gzip'));
  const { meta, tiles } = parsePack(u8);
  if (meta.lat !== CONFIG.origin.lat || meta.lon !== CONFIG.origin.lon || meta.tile !== TILE_M) throw new Error('pack was baked for a different origin/grid than config.js');
  await ensureMeta();
  for (const t of tiles) await put(t.i, t.j, t.q);
  return tiles.length;
}
