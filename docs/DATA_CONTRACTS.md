# DATA_CONTRACTS.md (draft, finalize per phase)

All positions are world meters (see coords.js) unless a field says lat/lon.

## lifts.json
```json
{ "lifts": [ {
  "id": "string", "name": "string",
  "type": "fixed_double|fixed_triple|fixed_quad|detach_quad|detach_six|gondola|surface",
  "source": "osm|estimated|manual",
  "line": [ {"lat":0,"lon":0,"elev":0} ],
  "towers": [ {"lat":0,"lon":0,"style":"tube|lattice","height_m":0} ],
  "bottom": {"lat":0,"lon":0}, "top": {"lat":0,"lon":0},
  "specs": {"vertical_ft":0,"length_ft":0,"capacity_pph":0,"speed_mps":0,"chair_spacing_m":0}
} ] }
```
## runs.json: `{ "runs": [ {"id","name","difficulty","line":[{"lat","lon"}],"polygon":[...]} ] }`
## Terrain: baked 4 m L0 tiles (1024 m, 257x257 uint16 = (m-500)*20) in IndexedDB db "meadows-baked", key "i_j" on a 1024 m grid from the origin; pack file MPK1 for backup. Module API src/terrain/Terrain.js: update(cx,cz), getHeight(x,z)->worldY|undefined, getNormal(x,z)->Vector3. Outside baked area: AWS Terrarium (10 m).
## Trees (current): IndexedDB db "meadows-trees", key "ci_cj" on a 256 m grid from the origin; value Uint16Array [x,z,r,...] in 0.1 m units (x,z relative to chunk corner), pack "MTK1". Replaces trees.bin below.
## trees.bin (old plan): Float32 records `[x, z, scale, species, rotation]` (y from terrain at load)
## buildings.json: `{ "buildings": [ {"id","name","footprint":[{"lat","lon"}],"height_m","model":"optional"} ] }`
