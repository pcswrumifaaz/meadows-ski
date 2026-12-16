// Single source of truth for project-wide constants.
export const CONFIG = {
  // Origin = USGS GNIS point for Mt. Hood Meadows Ski Resort (main lodge area, ~1638 m).
  // DO NOT CHANGE after baking lidar: baked tiles are tied to this exact point (the store refuses mismatches).
  origin: { lat: 45.3318, lon: -121.6650, elevM: 1640 },
  // Where the baked packs live online when the game runs somewhere without them (e.g. StackBlitz), as a full URL ending in /data/
  // Example: 'https://YOURNAME.github.io/meadows-ski/data/'. Leave empty if the game itself is hosted with its data/ folder.
  dataUrl: '',
  units: 'meters',
  versions: { three: '0.160.0' },
};
