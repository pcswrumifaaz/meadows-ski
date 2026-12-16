// Pure helpers for baked terrain: quantization, block slicing, pack file format, and LOD decimation.
// Baked data = level-0 tiles of 1024 m (257 x 257 samples, 4 m cells). Coarser levels are derived by taking every
// 2^l-th sample, so all levels share the same points (edges match, no cracks, no extra downloads).
import { N } from './tileGeom.js';

export const TILE_M = 1024;
export const BASE = 500, SCALE = 20; // uint16 = (meters - 500) * 20  => 5 cm steps, range 500..3776 m

export function quantize(h) {
  const q = new Uint16Array(h.length);
  for (let k = 0; k < h.length; k++) q[k] = Math.max(0, Math.min(65535, Math.round((h[k] - BASE) * SCALE)));
  return q;
}
export function dequantize(q) {
  const h = new Float32Array(q.length);
  for (let k = 0; k < q.length; k++) h[k] = q[k] / SCALE + BASE;
  return h;
}

/** Cut the (a,b)-th tile (N x N samples, shared edges) out of an n x n block. a = column, b = row. */
export function sliceBlock(block, n, a, b) {
  const out = new Float32Array(N * N);
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) out[r * N + c] = block[(b * 256 + r) * n + a * 256 + c];
  return out;
}

/** Level-l tile (I,J) from level-0 tiles. getTile(i,j) -> Uint16Array | undefined. Returns Float32Array(N*N) or null if any source tile is missing. */
export function decimate(level, I, J, getTile) {
  const k = 1 << level, out = new Float32Array(N * N);
  for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) if (!getTile(I * k + i, J * k + j)) return null;
  for (let r = 0; r < N; r++) {
    const gz = J * 256 * k + r * k, tj = Math.min(Math.floor(gz / 256), (J + 1) * k - 1), lz = gz - tj * 256;
    for (let c = 0; c < N; c++) {
      const gx = I * 256 * k + c * k, ti = Math.min(Math.floor(gx / 256), (I + 1) * k - 1), lx = gx - ti * 256;
      out[r * N + c] = getTile(ti, tj)[lz * N + lx] / SCALE + BASE;
    }
  }
  return out;
}

// Pack = "MPK1" | u32 headerLen | header JSON {meta, tiles:[[i,j],...]} | tile data (N*N uint16 each, header order)
export function buildPack(meta, tiles) {
  const head = new TextEncoder().encode(JSON.stringify({ meta, tiles: tiles.map(t => [t.i, t.j]) }));
  const per = N * N * 2, out = new Uint8Array(8 + head.length + per * tiles.length);
  out.set([77, 80, 75, 49]); new DataView(out.buffer).setUint32(4, head.length, true); out.set(head, 8);
  tiles.forEach((t, k) => out.set(new Uint8Array(t.q.buffer, t.q.byteOffset, per), 8 + head.length + k * per));
  return out;
}
export function parsePack(u8) {
  if (u8[0] !== 77 || u8[1] !== 80 || u8[2] !== 75 || u8[3] !== 49) throw new Error('not a Meadows terrain pack');
  const hl = new DataView(u8.buffer, u8.byteOffset).getUint32(4, true);
  const { meta, tiles } = JSON.parse(new TextDecoder().decode(u8.subarray(8, 8 + hl)));
  const per = N * N * 2;
  return { meta, tiles: tiles.map(([i, j], k) => ({ i, j, q: new Uint16Array(u8.slice(8 + hl + k * per, 8 + hl + (k + 1) * per).buffer) })) };
}
