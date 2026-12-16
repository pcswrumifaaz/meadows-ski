// Coordinate system. World axes (Three.js): +X = east, +Y = up, -Z = north.
// All modules must convert through here. Never do your own lat/lon math.
import { CONFIG } from './config.js';

const R = 6371008.8;
const rad = d => d * Math.PI / 180;
const o = CONFIG.origin;
const cosLat = Math.cos(rad(o.lat));

export function latLonToWorld(lat, lon, elevM = o.elevM) {
  const x = rad(lon - o.lon) * R * cosLat;
  const z = -rad(lat - o.lat) * R;
  return { x, y: elevM - o.elevM, z };
}

export function worldToLatLon(x, z) {
  return { lat: o.lat - (z / R) * 180 / Math.PI, lon: o.lon + (x / (R * cosLat)) * 180 / Math.PI };
}
