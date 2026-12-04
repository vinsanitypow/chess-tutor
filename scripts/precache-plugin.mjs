// Vite plugin (build only): writes dist/sw.js from src/pwa/sw.js with the list of every
// built file to precache and a version hash of their contents. Anything the app loads at
// runtime must end up in dist/ (bundle, public/ files), so it is precached automatically;
// REQUIRED makes the build fail if one of the files the game can't play without is missing.
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { createHash } from 'node:crypto';

/** Files the app can't play offline without (paths in dist/). */
export const REQUIRED = [
  'index.html',
  'manifest.webmanifest',
  'openings.json',
  'stockfish/stockfish-19-lite-single.js',
  'stockfish/stockfish-19-lite-single.wasm',
];
const SKIP = new Set(['sw.js', '.DS_Store']);

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return walk(full);
    return SKIP.has(name) || name.endsWith('.map') ? [] : [full];
  });
}

/** @param {{ swSrc: string }} opts */
export function precache({ swSrc }) {
  let outDir;
  let root;
  return {
    name: 'chess-tutor-precache',
    apply: 'build',
    configResolved(config) {
      root = config.root;
      outDir = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const files = walk(outDir).sort();
      const paths = files.map((f) => relative(outDir, f).split(sep).join('/'));
      const missing = REQUIRED.filter((r) => !paths.includes(r));
      if (missing.length) throw new Error(`precache: missing from the build: ${missing.join(', ')}`);
      if (!paths.some((p) => p.endsWith('.css'))) throw new Error('precache: no CSS in the build (chessground styles)');
      const hash = createHash('sha256');
      let bytes = 0;
      files.forEach((f, i) => {
        const data = readFileSync(f);
        bytes += data.length;
        hash.update(paths[i]).update(data);
      });
      const version = hash.digest('hex').slice(0, 12);
      const head = `const VERSION = ${JSON.stringify(version)};\nconst PRECACHE = ${JSON.stringify(paths.map((p) => `./${p}`), null, 2)};\n\n`;
      writeFileSync(join(outDir, 'sw.js'), head + readFileSync(resolve(root, swSrc), 'utf8'));
      console.log(`precache: ${paths.length} files, ${(bytes / 1024).toFixed(0)} KiB, version ${version} -> sw.js`);
    },
  };
}
