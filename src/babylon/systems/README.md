
# Babylon system architecture

Babylon is the default renderer on this branch. System boundaries mirror the main
application: terrain, vegetation, skiing, lifts, run overlay, and weather.

| System | State |
| --- | --- |
| Terrain | Existing Babylon terrain streamer and shared baked tile source |
| Vegetation | Existing Babylon OSM woodland loader and tree LOD system |
| Camera / lighting | Existing Babylon modules |
| Ski controller | Port boundary only; Three.js controller is not imported |
| Lifts | Port boundary only |
| Run overlay | Geographic data/count adapter only |
| Weather | Shared simulation exports; Babylon visuals pending |

Do not import Three.js scene objects, materials, geometries, or render passes into
these systems. Shared data formats and renderer-independent simulation code may be reused.
