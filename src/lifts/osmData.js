// Loads the baked lifts-and-runs file (meadows-osm.json) from the site's data/ folder (or CONFIG.dataUrl).
export async function fetchOsm(bases, file = 'meadows-osm.json') {
  for (const b of bases) { try { const r = await fetch(b + file); if (r.ok) return await r.json(); } catch { /* try the next place */ } }
  return null;
}
