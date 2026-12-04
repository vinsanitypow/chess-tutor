// Builds public/guides.json from the opening guides in data/guides/*.yaml (see
// src/core/guides.js), and checks them against the opening book: every `at` line legal
// and in the tree, every move a note names legal there or in the book nearby. Problems
// are printed, not fatal: the guide wording is fixed by its authors, not by this script.
// Runs on postinstall and before every build.
import { readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { parseTsv, buildTree, createBook } from '../src/core/openings.js';
import { compileGuides, verifyGuide } from '../src/core/guides.js';
const TSV_FILES = ['a.tsv', 'b.tsv', 'c.tsv', 'd.tsv', 'e.tsv'];

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = join(root, 'data', 'guides');
const files = readdirSync(dir).filter((f) => f.endsWith('.yaml')).sort();
const { data, problems } = compileGuides(files.map((f) => parse(readFileSync(join(dir, f), 'utf8'))));

const rows = TSV_FILES.flatMap((f) => parseTsv(readFileSync(join(root, 'data', 'openings', f), 'utf8')));
const book = createBook(buildTree(rows));
for (const g of data.guides) problems.push(...verifyGuide(g, book));

mkdirSync(join(root, 'public'), { recursive: true });
const json = JSON.stringify(data);
writeFileSync(join(root, 'public', 'guides.json'), json);
const notes = data.guides.reduce((n, g) => n + g.notes.length, 0);
console.log(`build-guides: ${data.guides.length} guides, ${notes} notes -> public/guides.json (${(json.length / 1024).toFixed(0)} KiB)`);
if (problems.length) {
  console.log(`build-guides: ${problems.length} to check:`);
  for (const p of problems) console.log(`  - ${p}`);
}
