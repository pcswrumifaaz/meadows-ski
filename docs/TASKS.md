# TASKS.md (one item = one chat session)

- [x] 1. Scaffold + docs + coordinate system
- [x] 2. tools/probe_dem.html: confirmed 3DEP reachable from browser (streaming chosen instead of baking)
- [~] 3. src/terrain: 4-level LOD from 4 m bake + AWS fallback, getHeight/getNormal (written, needs browser test)
- [ ] 4. src/skiing: basic physics + camera on terrain
- [ ] 5. tools/fetch_osm.html: Overpass query for aerialway, pistes, buildings, download JSONs
- [ ] 6. Runs overlay + signage
- [ ] 7. Lifts v1: alignment, towers, cable catenary
- [ ] 8. Lifts v2: terminals, detachable chairs, loading
- [~] 9. Trees: NAIP crown detection + bake tool + instanced LOD renderer (written, needs browser test + threshold tuning; species variety later)
- [ ] 10. Buildings: lodges
- [ ] 11. Polish: sky, snow particles, sound, minimap

## Handoff prompt (paste into a new chat)
> Project: Mt. Hood Meadows ski game (Three.js, StackBlitz). Here are PROJECT.md, ARCHITECTURE.md, DATA_CONTRACTS.md, and the file(s) I'm working on: [paste]. Task: [item from TASKS.md]. Return finished files plus an updated PROJECT.md.
