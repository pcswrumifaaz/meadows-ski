// Pure helpers: tree chunk encoding and the portable pack format.
// A chunk (256 m square, grid from the origin) = Uint16Array [x, z, r, x, z, r, ...] in 0.1 m units (x, z relative to chunk corner).
export const CHUNK_M = 256;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function encodeChunk(trees, ci, cj) {
  const a = new Uint16Array(trees.length * 3);
  trees.forEach((t, i) => { a[3 * i] = clamp(Math.round((t.x - ci * CHUNK_M) * 10), 0, 2560); a[3 * i + 1] = clamp(Math.round((t.z - cj * CHUNK_M) * 10), 0, 2560); a[3 * i + 2] = clamp(Math.round(t.r * 10), 0, 400); });
  return a;
}
export function decodeChunk(a, ci, cj) {
  const out = []; for (let i = 0; i < a.length; i += 3) out.push({ x: ci * CHUNK_M + a[i] / 10, z: cj * CHUNK_M + a[i + 1] / 10, r: a[i + 2] / 10 });
  return out;
}

// Pack = "MTK1" | u32 headerLen | header JSON {meta, chunks:[[ci,cj,count],...]} | all chunk data (uint16, header order)
export function buildPack(meta, chunks) {
  const head = new TextEncoder().encode(JSON.stringify({ meta, chunks: chunks.map(c => [c.ci, c.cj, c.a.length / 3]) }));
  const total = chunks.reduce((s, c) => s + c.a.length * 2, 0), out = new Uint8Array(8 + head.length + total);
  out.set([77, 84, 75, 49]); new DataView(out.buffer).setUint32(4, head.length, true); out.set(head, 8);
  let off = 8 + head.length; for (const c of chunks) { out.set(new Uint8Array(c.a.buffer, c.a.byteOffset, c.a.length * 2), off); off += c.a.length * 2; }
  return out;
}
export function parsePack(u8) {
  if (u8[0] !== 77 || u8[1] !== 84 || u8[2] !== 75 || u8[3] !== 49) throw new Error('not a Meadows tree pack');
  const hl = new DataView(u8.buffer, u8.byteOffset).getUint32(4, true);
  const { meta, chunks } = JSON.parse(new TextDecoder().decode(u8.subarray(8, 8 + hl)));
  let off = 8 + hl;
  return { meta, chunks: chunks.map(([ci, cj, n]) => { const a = new Uint16Array(u8.slice(off, off + n * 6).buffer); off += n * 6; return { ci, cj, a }; }) };
}
