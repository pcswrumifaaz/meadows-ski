// Relative base so the built game and terrain baker work from any folder on GitHub Pages.
export default {
  base: './',
  build: {
    rollupOptions: {
      input: {
        main: 'index.html',
        bakeTerrain: 'tools/bake_terrain.html'
      }
    }
  }
};
