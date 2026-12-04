// Builds public/openings.json (the position-keyed opening tree, see src/core/openings.js)
// from the vendored lichess-org/chess-openings TSVs in data/openings/ (CC0).
// Runs on postinstall and before every build.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseTsv, buildTree } from '../src/core/openings.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = join(root, 'data', 'openings');
export const TSV_FILES = ['a.tsv', 'b.tsv', 'c.tsv', 'd.tsv', 'e.tsv'];

if (!existsSync(join(dataDir, 'COPYING.txt'))) {
  console.error('build-openings: data/openings/COPYING.txt (the CC0 license) is missing.');
  process.exit(1);
}
const rows = TSV_FILES.flatMap((f) => parseTsv(readFileSync(join(dataDir, f), 'utf8')));
const tree = buildTree(rows);
mkdirSync(join(root, 'public'), { recursive: true });
const out = join(root, 'public', 'openings.json');
const json = JSON.stringify(tree);
writeFileSync(out, json);
console.log(`build-openings: ${tree.lines.length} lines, ${tree.nodes.length} positions -> public/openings.json (${(json.length / 1024).toFixed(0)} KiB)`);
