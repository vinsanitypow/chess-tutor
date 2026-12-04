import { defineConfig } from 'vite';
import { precache } from './scripts/precache-plugin.mjs';

// Relative base so the built site works from any static-host subpath
// (e.g. GitHub Pages project sites, /chess-tutor/) without configuration.
export default defineConfig({
  base: './',
  // dist/sw.js: precaches every built file for offline play (src/pwa/sw.js).
  plugins: [precache({ swSrc: 'src/pwa/sw.js' })],
});
