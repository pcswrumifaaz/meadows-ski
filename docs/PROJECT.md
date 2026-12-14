# PROJECT.md: the save file (update at the end of every session)

**Goal:** Ski Mt. Hood Meadows at 1:1 scale in the browser, with accurate lifts, towers, cables, terminals, lodges, and realistic trees.
**Stack:** Three.js 0.160 + geotiff 2.1.3 via npm (NOT CDN import maps; Vite can't resolve them), plain JS ES modules, StackBlitz (Vite dev server).
**Rule:** Every module works standalone and talks to others only through the contracts in DATA_CONTRACTS.md.

## Status
- [x] Phase 1 scaffold (confirmed running in StackBlitz)
- [x] tools/probe_dem.html: USGS 3DEP ImageServer works from the user's browser (CORS OK, 1000x1000 tile returned, 1573-1784 m near base). Whether the data is true 1 m lidar at Meadows is NOT yet confirmed (user to check hillshade + catalog list).
- [~] Phase 2 terrain: STREAMING implemented, UNTESTED (src/terrain/DemClient.js, Terrain.js, main.js)

## Decisions
- Units meters. Axes: +X east, +Y up, -Z north. All lat/lon conversion via src/core/coords.js.
- ORIGIN LOCKED at 45.3318,-121.6650 (USGS GNIS resort point), elevM 1640. Baked tiles are tied to it; BakedStore refuses a mismatch.
- NO 1 m DATA EXISTS for Meadows (checked: 3DEP image service catalog + TNM catalog). Best DEM is ~3.4 m (ned19 1/9 arc-sec, 2004/2008), then 10 m. Only raw 2007 Sandy River LAZ point clouds exist at finer scale (not pursued).
- Terrain = LOD pyramid by cell size: L0 1024 m tiles @4 m, L1 2048 @8, L2 4096 @16, L3 8192 @32. Radii 1500/3500/7000/14000 (tune in Terrain.js LEVELS). 257x257 samples per tile.
- Source per tile (TileSource.js): BAKED 4 m store, decimated to the level (every 2^l-th sample, so all levels share points: no cracks between levels); if any source tile is missing -> fast 10 m AWS Terrarium tiles (AwsDem.js).
- Bake: tools/bake_terrain.html fetches USGS 3DEP exportImage once at 4 m (2048 m blocks), stores L0 tiles in IndexedDB db 'meadows-baked' (uint16, 5 cm, BASE 500). Default area 16x16 km (~34 MB). Backup pack download; drop it on the game page to restore.
- Coarse tiles have quads removed where finer tiles cover them; skirts hide cracks.
- DemClient.js = legacy live USGS client, unused.
- TREES (written, NOT yet run in a browser): positions come from 2022 USGS NAIP aerial imagery (0.3 m native, R/G/B/NIR) via ImageServer exportImage. tools/bake_trees.html fetches 544 m windows at 0.5 m (512 m blocks + 16 m pad), src/vegetation/treeDetect.js finds crowns (NDVI + dark + NIR above shadow level -> distance transform maxima), stores per-256 m chunk Uint16 [x,z,r] (0.1 m units) in IndexedDB db 'meadows-trees' (TreeStore.js). Backup pack MTK1; drop file named *trees* on the game page to restore. Thresholds tunable in the tool (Preview draws red circles on the photo). Defaults ndvi .30, dark 85, nir 55, rMin 1.25 are GUESSES validated only on synthetic data.
- Tree size is ESTIMATED from crown radius r: height = 8.5 r (2.5..48 m) shrinking above 1850 m elevation; base radius 1.3 r. Species not distinguished (one snow-dusted conifer model, 3 LODs 69/21/10 tris, instanced per chunk, LOD ranges 220/700/1800 m, 2 chunk builds per update). Trees wait for terrain under them and re-seat when finer terrain loads (Terrain.levelAt).
- OSM near the lodge (probe): 145 lift towers (pylon nodes), 13 lift lines, 22 stations, 201 piste objects, 129 forest areas, 38 buildings, 0 individual trees. Use for lifts/buildings phases (Overpass POST works; send ONE request).
- Meta/WRI 1 m canopy map: not readable from the browser (Load failed, probably CORS). Dropped.
- TREES (Phase 6, first version written, untested in browser): positions come from USGS NAIP aerial imagery (2022-08-24, 0.3 m native, bands R,G,B,NIR) via ImageServer exportImage. tools/bake_trees.html fetches 512 m blocks (+16 m padding) at 0.5 m, detects crowns (src/vegetation/treeDetect.js: vegetated by NDVI + dark in visible + bright in NIR to reject shadows, opening, distance-transform maxima, radius = inscribed radius), stores per 256 m chunk as Uint16 [x,z,r] (0.1 m units) in IndexedDB db 'meadows-trees' (TreeStore.js). Backup pack 'MTK1'. Preview mode draws detections on the photo; thresholds are adjustable (defaults are guesses, tuned only on a synthetic scene).
- Tree rendering (src/vegetation/TreeField.js, TreeModel.js): one InstancedMesh per chunk per LOD (3 LODs: <220 m, <700 m, <1800 m), procedural snow-dusted conifer (114/42/20 tris), trees sit on terrain.getHeight and are re-seated when finer terrain loads (terrain.levelAt). Height/width are ESTIMATED from crown radius (treeSize: height = 8.5*r, shrinking above 1850 m); no species data in the imagery, one model for now.
- OSM facts for later phases (probe): near the lodge there are 145 lift tower nodes (aerialway=pylon), 13 lift lines, 22 stations, 201 piste objects, 38 buildings, 129 forest areas, 0 individual trees. Overpass works from the browser (use ONE combined query with 'out count').
- Meta/WRI 1 m canopy height map: browser fetch failed ('Load failed', likely CORS or wrong path); abandoned.

- HOSTING (decided): GitHub repo + GitHub Pages, built by a GitHub Actions workflow (.github/workflows/deploy.yml, Vite build, base './'). Baked packs live in public/data/ as meadows-terrain-pack.bin.gz and meadows-trees-pack.bin.gz (GitHub web upload limit 25 MB per file). On first run with empty browser storage the game fetches them (src/core/autoload.js: ./data/ first, then CONFIG.dataUrl) and imports them into IndexedDB. Development stays in StackBlitz (set CONFIG.dataUrl to the Pages /data/ URL there). StackBlitz had a ~1 MB file limit that blocked the tree pack.

- LIFTS + RUNS (written, node-tested on a fake mountain, NOT yet run on real data or in a browser): tools/fetch_osm.html (standalone) downloads OSM aerialway + piste data (16 km square) via Overpass POST and saves meadows-osm.json (put in public/data or drop on the game page; file name must contain 'osm'). src/lifts/osmProcess.js (pure) matches pylons/stations to lifts, derives speed; LiftSystem.js builds terminals, towers (poles + crossarms), sagging up/down cable strands (parabola, min 3.5 m clearance, towers raised to fit), moving chairs/cabins on a closed loop; lifts drawn downhill are flipped; missing towers are estimated every 55 m. RunOverlay.js drapes colored ribbons (green/blue/black/orange) on terrain, areas as outlines. Both rebuild when finer terrain loads (Terrain.levelAt). OSM attribution required: (c) OpenStreetMap contributors (ODbL) - add a credits line to the game UI.
- OSM counts near the lodge (probe): 145 pylons, 13 lift lines, 22 stations, 201 piste objects.

- WEATHER (written; math/physics node-tested, GLSL compiled with glslangValidator, NOT yet seen on a GPU): src/weather/. psychro.js (dew point, RH, wet-bulb, fog LWC, extinction), WeatherSim.js (seeded chain of regimes: frontal / showers / overcast / ridge / east wind; T, Td, pressure, wind, precip; profiles T(z),Td(z),RH(z); inversion + cold-pool moisture so fog forms on cold clear nights; snow level via wet-bulb; sun position; simulated, NOT real data; December climate calibrated by own tests: mean base T -3.7 C, ~230 cm snow/month, ~14% of time above 0 C, ~9% of precip as rain at base), CloudField.js (builds 96x48x96 RG8 voxel field over 24x4.8x24 km: LWC and precip; storm layers + humidity fog + terrain lift; built in 3 ms slices every ~2 s), shaders.js + VolumetricPass.js (scene to offscreen target with depth texture at 0.75 scale, then full-screen raymarch with noise detail, sun phase, sky; no MSAA), Precipitation.js (GPU snow/rain around camera), Weather.js (100x clock, lights/sky/fog, info panel). Keys: T speed (1/10/100/1000), N +6 h, V volumetric on/off, Q resolution. URL ?seed=N replays a sequence. Visual cloud drift is 10x real wind (driftScale) so clouds visibly move; extinction: 0.1875 per g/m3 LWC per m; snow 0.0035*S^0.9.
- Trees: slight elevation tint in TreeField.elevationTint (low -6% luminance, high +4% and bluer).

## Known issues / risks
- FIRST TEST (Safari): terrain renders, summit correct, but tiles misplaced/odd. Causes found and fixed (untested in browser, math unit-tested in node):
  1. Request bbox was non-square in degrees vs square image -> server may adjust extent. Now tileGeom.js plans a bbox/pixel grid that is square in degrees and resamples to the world grid. Cache key bumped to v2_ (old cached tiles are wrong).
  2. Overlapping LOD levels poked through each other. Now coarse tiles have quads removed where finer tiles cover them, plus skirts to hide cracks.
- Load: coarse-first order, exponential retry backoff, HUD timing. Radii 450/1800/7000. USGS avg ~4.5 s/tile. If slow, switch far levels to AWS Terrain Tiles.
- Normals are per-tile (slight lighting seam at tile edges). Whether data is true 1 m lidar at Meadows still unconfirmed.
- Depends on USGS availability. Heights NAVD88 meters.

## Last session summary
Added the full weather system (see WEATHER) and tree elevation tint. NEXT: user checks it on the GPU (screenshots of clear, storm, valley fog, snowfall); then tune look/perf (Q key), cloud drift, panel; possible follow-ups: clouds shadowing terrain, lightning-free but add wind sound, snow accumulation on ground, forecast display.

## Older summary
Added lifts and runs (see LIFTS + RUNS). NEXT: user runs tools/fetch_osm.html, checks the map and counts, puts meadows-osm.json in public/data; then view lifts in the game. Later: detailed terminal models, chair loading/unloading, lift-specific variants, lodges (OSM has 38 buildings), run labels, skiing physics.

## Older summary
Moving to GitHub: added autoload of packs from the site, reload() in both stores, vite.config.js (base './'), build script, Pages workflow. Real `vite build` verified (493 KB bundle, relative paths, data/ copied, geotiff excluded). NOT yet deployed.

## Older summary
Added trees: detection (node-tested on synthetic scene: 47/47 found, 0 false positives, 0.2 m position error), store, bake tool with preview, TreeField renderer (node-tested: placement, LOD+hysteresis, wait-for-ground, re-seat). NEXT: user runs tools/bake_trees.html Preview, tunes thresholds against the real photo, bakes, checks the game. Then lifts from OSM.

## Older summary
Terrain confirmed working (baked 52 / 10 m 12 on first check, red/blue debug tint on). Probed tree data: NAIP aerial photos work and show individual trees. Wrote the whole tree chain (detect, bake tool with preview, store, renderer with LOD) and unit-tested it in node (detection recall 96% on a synthetic scene, format round trips, TreeField placement/LOD/budget). NOT yet run in a browser. Next: user runs bake_trees.html Preview and tunes thresholds, bakes, reloads; then lifts from OSM (145 towers, 22 stations) or skiing physics.
