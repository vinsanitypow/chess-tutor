// Copies the lite, single-threaded Stockfish WASM build into public/stockfish/
// so the Web Worker has a stable URL (/stockfish/<file>). Runs on postinstall.
import { copyFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = join(root, 'node_modules', 'stockfish', 'bin');
const outDir = join(root, 'public', 'stockfish');

// The loader finds its .wasm by swapping ".js" for ".wasm" in its own URL,
// so both files must keep their names and sit side by side.
export const ENGINE_FILES = ['stockfish-19-lite-single.js', 'stockfish-19-lite-single.wasm'];

mkdirSync(outDir, { recursive: true });
for (const file of ENGINE_FILES) {
  const from = join(srcDir, file);
  if (!existsSync(from)) {
    console.error(`copy-engine: missing ${from}. Is the stockfish package installed?`);
    process.exit(1);
  }
  copyFileSync(from, join(outDir, file));
  console.log(`copy-engine: ${file} -> public/stockfish/`);
}
