# ARCHITECTURE.md

```
index.html            entry (no import map; three comes from npm)
src/main.js           bootstraps scene (will shrink to wiring only)
src/core/             config.js, coords.js (single source of truth), later: loop, input
src/terrain/          tiled heightmap, LOD, snow shader, getHeight(x,z)
src/skiing/           physics (uses terrain.getHeight / getNormal only)
src/lifts/            LiftBuilder, TowerGenerator, CableSystem, TerminalModels, ChairSimulator
src/vegetation/       instanced trees from trees.bin
src/buildings/        lodges and structures from buildings.json
src/ui/               HUD, trail map
src/debug/            free cam, stats
tools/                browser pages that fetch + bake data (dem, osm, trees)
public/data/          baked outputs (heightmap tiles, lifts.json, runs.json, trees.bin, buildings.json)
```

## Interface rules
- Modules export a small API and never import another module's internals.
- Terrain exposes `getHeight(x,z)` and `getNormal(x,z)`. Everything that sits on the ground uses these.
- Keep files under ~300 lines. Config and specs live in JSON, not code.
- Each module gets a debug/test page or console check.
