// Per tile: use baked 1 m DOGAMI LiDAR data (decimated to this LOD) when every source tile is baked; otherwise use AWS fallback.
import * as aws from './AwsDem.js';
import * as baked from './BakedStore.js';
import { decimate } from './bakedFormat.js';

export const counts = { baked: 0, aws: 0 };
export const storeInfo = baked.info;
export async function fetchTile(level, size, i, j) {
  await baked.ready();
  const h = decimate(level, i, j, baked.getTile);
  if (h) { counts.baked++; h.src = 'baked'; return h; }
  counts.aws++;
  const a = await aws.fetchTile(size, i, j); a.src = 'aws'; return a;
}
