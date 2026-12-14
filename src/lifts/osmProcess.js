// Pure: turns an Overpass "out geom" response into compact game data (world meters). No network, no DOM.
// OpenStreetMap data (c) OpenStreetMap contributors, ODbL.
const LIFT_TYPES = new Set(['chair_lift', 'gondola', 'cable_car', 'mixed_lift', 'j-bar', 't-bar', 'platter', 'drag_lift', 'rope_tow', 'magic_carpet', 'zip_line']);
const r1 = v => Math.round(v * 10) / 10;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function polyLength(line) { let s = 0; for (let i = 0; i < line.length - 1; i++) s += Math.hypot(line[i + 1][0] - line[i][0], line[i + 1][1] - line[i][1]); return s; }
/** Nearest point of a polyline to (px,pz): { d: distance, s: distance along the line }. */
export function project(line, px, pz) {
  let best = { d: Infinity, s: 0 }, acc = 0;
  for (let i = 0; i < line.length - 1; i++) {
    const a = line[i], b = line[i + 1], dx = b[0] - a[0], dz = b[1] - a[1], len2 = dx * dx + dz * dz, len = Math.sqrt(len2);
    const t = len2 ? clamp(((px - a[0]) * dx + (pz - a[1]) * dz) / len2, 0, 1) : 0, d = Math.hypot(px - (a[0] + t * dx), pz - (a[1] + t * dz));
    if (d < best.d) best = { d, s: acc + t * len };
    acc += len;
  }
  return best;
}

export function processOsm(osm, toWorld) { // toWorld(lat, lon) -> [x, z]
  const lifts = [], pylons = [], stations = [], runs = [], areas = [], pt = e => toWorld(e.lat, e.lon);
  const toLine = g => g.map(p => toWorld(p.lat, p.lon).map(r1));
  const centroid = g => { const p = g.map(q => toWorld(q.lat, q.lon)); return [p.reduce((s, q) => s + q[0], 0) / p.length, p.reduce((s, q) => s + q[1], 0) / p.length]; };
  const addPiste = (t, id, g) => {
    const type = t['piste:type']; if (type !== 'downhill' && type !== 'connection') return;
    const closed = g.length > 3 && g[0].lat === g[g.length - 1].lat && g[0].lon === g[g.length - 1].lon;
    const rec = { id, name: t.name || t['piste:name'] || '', ref: t.ref || '', difficulty: t['piste:difficulty'] || '', grooming: t['piste:grooming'] || '', line: toLine(g) };
    if (t.area === 'yes' || (closed && t.area !== 'no' && type === 'downhill' && !t['piste:grooming'])) areas.push(rec); else runs.push(rec);
  };
  for (const e of osm.elements || []) {
    const t = e.tags || {};
    if (e.type === 'node' && t.aerialway === 'pylon') pylons.push(pt(e));
    else if (t.aerialway === 'station') { const c = e.type === 'node' ? pt(e) : e.geometry?.length ? centroid(e.geometry) : null; if (c) stations.push({ x: r1(c[0]), z: r1(c[1]), name: t.name || '' }); }
    else if (e.type === 'way' && LIFT_TYPES.has(t.aerialway) && e.geometry?.length >= 2) {
      const line = toLine(e.geometry);
      lifts.push({ id: 'w' + e.id, name: t.name || '', type: t.aerialway, occupancy: +t['aerialway:occupancy'] || 0, capacity: +t['aerialway:capacity'] || 0,
        detachable: t['aerialway:detachable'] === 'yes', bubble: t['aerialway:bubble'] === 'yes', duration: +t['aerialway:duration'] || 0, line, pylons: [], terminals: [] });
    }
    else if (e.type === 'way' && t['piste:type'] && e.geometry?.length >= 2) addPiste(t, 'w' + e.id, e.geometry);
    else if (e.type === 'relation' && t['piste:type']) for (const m of e.members || []) if (m.type === 'way' && m.geometry?.length >= 2) addPiste(t, 'r' + e.id + 'w' + m.ref, m.geometry);
  }
  for (const L of lifts) { // derive length, speed, and attach pylons / stations
    L.length = r1(polyLength(L.line));
    L.speed = L.duration ? r1(L.length / (L.duration * 60)) : L.type === 'gondola' || L.type === 'cable_car' || L.detachable ? 5 : L.type === 'chair_lift' ? 2.3 : 2.2;
    L.speed = clamp(L.speed, 0.8, 7);
  }
  const seen = [];
  for (const p of pylons) {
    if (seen.some(q => Math.hypot(q[0] - p[0], q[1] - p[1]) < 3)) continue; seen.push(p);
    let best = null; for (const L of lifts) { const pr = project(L.line, p[0], p[1]); if (pr.d <= 25 && (!best || pr.d < best.d)) best = { L, d: pr.d, s: pr.s }; }
    if (best) best.L.pylons.push({ x: r1(p[0]), z: r1(p[1]), s: r1(best.s) });
  }
  for (const L of lifts) L.pylons.sort((a, b) => a.s - b.s);
  for (const st of stations) {
    let best = null;
    for (const L of lifts) for (const [end, p] of [['start', L.line[0]], ['end', L.line[L.line.length - 1]]]) { const d = Math.hypot(p[0] - st.x, p[1] - st.z); if (d <= 60 && (!best || d < best.d)) best = { L, end, d }; }
    if (best) best.L.terminals.push({ end: best.end, x: st.x, z: st.z, name: st.name });
  }
  const stats = { lifts: lifts.length, pylonsAssigned: lifts.reduce((n, L) => n + L.pylons.length, 0), pylonsTotal: seen.length, stations: stations.length, runs: runs.length, areas: areas.length,
    liftTypes: lifts.reduce((m, L) => (m[L.type] = (m[L.type] || 0) + 1, m), {}), difficulty: runs.reduce((m, r) => (m[r.difficulty || 'unknown'] = (m[r.difficulty || 'unknown'] || 0) + 1, m), {}) };
  return { version: 1, source: 'OpenStreetMap contributors (ODbL)', lifts, runs, areas, stats };
}
