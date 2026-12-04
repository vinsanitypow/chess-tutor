// Opening book: names, book moves and where a position can lead, from the
// lichess-org/chess-openings data (CC0, vendored in data/openings/). Pure: runs in Node.
//
// The tree is keyed by POSITION (the FEN without move clocks), not by move order, so
// transpositions merge: 1.d4 Nf6 2.c4 e6 and 1.c4 e6 2.d4 Nf6 reach the same node.
// scripts/build-openings.mjs builds public/openings.json with buildTree(); the app
// loads it once (getBook) and wraps it with createBook().
import { Chess } from 'chessops/chess';
import { parseFen, makeFen, INITIAL_FEN } from 'chessops/fen';
import { parseSan, makeSan } from 'chessops/san';
import { makeUci } from 'chessops/util';
import { toLegalMove } from './game.js';

/**
 * @typedef {{ eco: string, name: string, pgn: string }} Row  one TSV row
 * @typedef {[string, string, string]} LineEntry  [eco, name, UCI moves separated by spaces]
 * @typedef {[string, number, number[], Record<string, number>]} NodeEntry
 *   [key, lines, indexes of the lines that END here, { uci: child node index }]
 * @typedef {{ version: number, source: string, license: string, lines: LineEntry[], nodes: NodeEntry[] }} BookData
 * @typedef {{ uci: string, san: string, lines: number }} BookMove
 * @typedef {{ name: string, eco: string }} OpeningName
 */

export const BOOK_VERSION = 1;
export const BOOK_SOURCE = 'lichess-org/chess-openings';
export const BOOK_LICENSE = 'CC0-1.0';

/** @param {string | Chess} p */
function toPos(p) {
  if (typeof p !== 'string') return p;
  return Chess.fromSetup(parseFen(p).unwrap()).unwrap();
}

/**
 * The book key of a position: its FEN without the move clocks. chessops writes the
 * en-passant square only when an en-passant capture is legal, so move orders that
 * reach the same position give the same key.
 * @param {string | Chess} p  FEN or chessops position
 */
export const bookKey = (p) => makeFen(toPos(p).toSetup(), { epd: true });

/**
 * Parse one of the TSV files (header `eco name pgn`).
 * @param {string} text
 * @returns {Row[]}
 */
export function parseTsv(text) {
  const rows = [];
  const [header, ...body] = text.split(/\r?\n/);
  const cols = header.split('\t');
  const at = (k) => cols.indexOf(k);
  if (at('eco') < 0 || at('name') < 0 || at('pgn') < 0) throw new Error(`Unexpected TSV header: ${header}`);
  for (const line of body) {
    if (!line.trim()) continue;
    const f = line.split('\t');
    rows.push({ eco: f[at('eco')], name: f[at('name')], pgn: f[at('pgn')] });
  }
  return rows;
}

/**
 * A PGN move list ("1. e4 c5 2. Nf3") as normalised UCI moves (castling as e1g1).
 * Throws on an illegal move.
 * @param {string} pgn
 * @param {string} [startFen]
 */
export function pgnToUci(pgn, startFen = INITIAL_FEN) {
  const pos = toPos(startFen).clone();
  const out = [];
  for (const tok of pgn.split(/\s+/)) {
    if (!tok || /^\d+\.+$/.test(tok) || /^(1-0|0-1|1\/2-1\/2|\*)$/.test(tok)) continue;
    const san = tok.replace(/^\d+\.+/, '');
    const mv = parseSan(pos, san);
    if (!mv) throw new Error(`Illegal move ${san} in "${pgn}"`);
    const legal = toLegalMove(pos, makeUci(mv));
    out.push(makeUci(legal));
    pos.play(legal);
  }
  return out;
}

/**
 * Build the position-keyed tree from TSV rows. Node 0 is the starting position.
 * `lines` of a node counts the named lines whose move list passes through it (each
 * line once), a rough popularity proxy.
 * @param {Row[]} rows
 * @returns {BookData}
 */
export function buildTree(rows) {
  /** @type {LineEntry[]} */
  const lines = [];
  /** @type {NodeEntry[]} */
  const nodes = [];
  const index = new Map();
  const nodeOf = (key) => {
    if (!index.has(key)) {
      index.set(key, nodes.length);
      nodes.push([key, 0, [], {}]);
    }
    return index.get(key);
  };
  const start = Chess.default();
  nodeOf(bookKey(start));
  for (const row of rows) {
    const ucis = pgnToUci(row.pgn);
    const li = lines.length;
    lines.push([row.eco, row.name, ucis.join(' ')]);
    const pos = start.clone();
    let cur = 0;
    const seen = new Set([0]);
    for (const uci of ucis) {
      pos.play(toLegalMove(pos, uci));
      const next = nodeOf(bookKey(pos));
      nodes[cur][3][uci] = next;
      seen.add(next);
      cur = next;
    }
    nodes[cur][2].push(li);
    for (const n of seen) nodes[n][1]++;
  }
  return { version: BOOK_VERSION, source: BOOK_SOURCE, license: BOOK_LICENSE, lines, nodes };
}

// ---------- names ----------

/** "Sicilian Defense: Najdorf Variation, English Attack" → "Sicilian Defense". */
export const familyOf = (name) => name.split(':')[0].trim();

/** "Sicilian Defense: Najdorf Variation, English Attack" → "Sicilian Defense: Najdorf Variation". */
export const groupOf = (name) => name.split(',')[0].trim();

/**
 * A short label for a name: the variation without its sub-variation and without the
 * word "Variation" ("Najdorf"); the family for a name without a variation.
 * @param {string} name
 */
export function shortName(name) {
  const g = groupOf(name);
  const i = g.indexOf(':');
  if (i < 0) return g;
  return g.slice(i + 1).trim().replace(/ Variations?$/, '') || familyOf(name);
}

/** "Sicilian Defense: Najdorf Variation, English Attack" → ["Sicilian Defense", "Najdorf Variation", "English Attack"]. */
const segments = (name) => {
  const i = name.indexOf(':');
  if (i < 0) return [name.trim()];
  return [name.slice(0, i).trim(), ...name.slice(i + 1).split(',').map((x) => x.trim())];
};
const trimVariation = (x) => x.replace(/ Variations?$/, '') || x;
const commonPrefix = (segs) => {
  if (!segs.length) return [];
  let n = 0;
  while (segs.every((s) => s.length > n && s[n] === segs[0][n])) n++;
  return segs[0].slice(0, n);
};

/** The most specific of several names for one position (the longest). */
const pickName = (list) => list.reduce((a, b) => (b.name.length > a.name.length ? b : a));

/**
 * Wrap the JSON data with an index and the book queries.
 * @param {BookData} data
 */
export function createBook(data) {
  if (data?.version !== BOOK_VERSION) throw new Error('Unknown opening book format');
  const index = new Map(data.nodes.map((n, i) => [n[0], i]));
  const lineAt = (i) => ({ index: i, eco: data.lines[i][0], name: data.lines[i][1], uci: data.lines[i][2] ? data.lines[i][2].split(' ') : [] });
  const nodeIndex = (p) => index.get(bookKey(p));

  /** Names whose line ends at a node. @returns {OpeningName[]} */
  const namesAt = (ni) => data.nodes[ni][2].map((li) => ({ name: data.lines[li][1], eco: data.lines[li][0] }));

  const book = {
    data,
    size: data.nodes.length,
    /** Whether the position is in the tree. @param {string | Chess} pos */
    isBook: (pos) => nodeIndex(pos) !== undefined,
    /** The node's `lines` count, or 0 off book. @param {string | Chess} pos */
    linesAt: (pos) => {
      const ni = nodeIndex(pos);
      return ni === undefined ? 0 : data.nodes[ni][1];
    },
    /**
     * The most specific name of the position itself, or null.
     * @param {string | Chess} pos
     * @returns {OpeningName | null}
     */
    nameAt(pos) {
      const ni = nodeIndex(pos);
      if (ni === undefined) return null;
      const list = namesAt(ni);
      return list.length ? pickName(list) : null;
    },
    /**
     * The most specific name reached so far in a game: the last position of the game
     * (start included) that has a name.
     * @param {{ startFen: string, history: { fenAfter: string }[] }} game
     * @param {number} [plies]  only the first `plies` moves
     * @returns {(OpeningName & { ply: number }) | null}  `ply`: moves played when it was reached
     */
    lookup(game, plies = game.history.length) {
      for (let i = plies; i >= 0; i--) {
        const n = book.nameAt(i === 0 ? game.startFen : game.history[i - 1].fenAfter);
        if (n) return { ...n, ply: i };
      }
      return null;
    },
    /**
     * Book continuations from a position, most popular (`lines`) first.
     * @param {string | Chess} p
     * @returns {BookMove[]}
     */
    bookMoves(p) {
      const pos = toPos(p);
      const ni = nodeIndex(pos);
      if (ni === undefined) return [];
      return Object.entries(data.nodes[ni][3])
        .map(([uci, child]) => ({ uci, san: makeSan(pos, toLegalMove(pos, uci)), lines: data.nodes[child][1] }))
        .sort((a, b) => b.lines - a.lines || (a.uci < b.uci ? -1 : 1));
    },
    /**
     * Up to `n` variations the position can still lead to, ranked by how many named
     * lines of each are in its subtree. Names are grouped by the part before the
     * second-level detail ("Sicilian Defense: Najdorf Variation"); when the subtree
     * spans several opening families, by family instead. The group of `current` (the
     * opening the game is in) is left out.
     * @param {string | Chess} pos
     * @param {number} [n]
     * @param {string | null} [current]
     * @returns {{ label: string, group: string, lines: number, example: string }[]}
     */
    leadsTo(pos, n = 3, current = null) {
      const root = nodeIndex(pos);
      if (root === undefined) return [];
      const seen = new Set([root]);
      const stack = [root];
      const names = [];
      while (stack.length) {
        const ni = stack.pop();
        if (ni !== root) for (const li of data.nodes[ni][2]) names.push(data.lines[li][1]);
        for (const child of Object.values(data.nodes[ni][3])) {
          if (!seen.has(child)) {
            seen.add(child);
            stack.push(child);
          }
        }
      }
      // Each name is grouped at the first detail where it differs from the current
      // opening (or, with none, from what all the names share): another family, another
      // variation of this family, or a sub-variation of this variation.
      const segs = names.map(segments);
      const base = current ? segments(current) : commonPrefix(segs);
      const groups = new Map();
      for (const [k, s] of segs.entries()) {
        const i = s.findIndex((x, j) => x !== base[j]);
        if (i < 0) continue; // the current opening itself, or a more general name
        const key = s.slice(0, i + 1).join(' | ');
        // The parts before s[i] are the current opening's own, so s[i] alone names it.
        const label = i === 0 ? s[0] : trimVariation(s[i]);
        const gr = groups.get(key) ?? { label, group: key, lines: 0, example: names[k] };
        gr.lines++;
        groups.set(key, gr);
      }
      return [...groups.values()].sort((a, b) => b.lines - a.lines || (a.group < b.group ? -1 : 1)).slice(0, n);
    },
    /** A named line by index. */
    line: lineAt,
    /**
     * The line with exactly this name, or null. The data repeats some names with other
     * move orders; the shortest line is taken (the first of equal length).
     * @param {string} name
     */
    lineByName(name) {
      let best = -1;
      data.lines.forEach((l, i) => {
        if (l[1] === name && (best < 0 || l[2].length < data.lines[best][2].length)) best = i;
      });
      return best < 0 ? null : lineAt(best);
    },
    /**
     * Search names (substring, case-insensitive; or an exact ECO code), each name once,
     * grouped by family.
     * @param {string} query
     * @returns {{ family: string, lines: { index: number, eco: string, name: string }[] }[]}
     */
    search(query) {
      const q = query.trim().toLowerCase();
      const fams = new Map();
      const seen = new Set();
      data.lines.forEach(([eco, name], index) => {
        if (q && !name.toLowerCase().includes(q) && eco.toLowerCase() !== q) return;
        if (seen.has(name)) return;
        seen.add(name);
        const f = familyOf(name);
        if (!fams.has(f)) fams.set(f, []);
        fams.get(f).push({ index, eco, name });
      });
      // Families whose own name matches first, then the ones with most matches.
      const own = (f) => (q && f.toLowerCase().includes(q) ? 1 : 0);
      return [...fams]
        .map(([family, lines]) => ({ family, lines }))
        .sort((a, b) => own(b.family) - own(a.family) || b.lines.length - a.lines.length);
    },
  };
  return book;
}

/** @typedef {ReturnType<typeof createBook>} Book */

/**
 * Lazy loading: `load` (e.g. a fetch of openings.json) runs once, on first use; later
 * calls share the result. Resolves to null if loading fails (the app works without).
 * @param {() => Promise<BookData>} load
 */
export function lazyBook(load) {
  /** @type {Promise<Book | null> | null} */
  let p = null;
  return () =>
    (p ??= Promise.resolve()
      .then(load)
      .then(createBook)
      .catch((err) => {
        console.warn('Opening book not available:', err);
        return null;
      }));
}

/**
 * A book move for the opponent, picked at random weighted by `lines`; null off book.
 * @param {Book} book
 * @param {string | Chess} pos
 * @param {() => number} [rand]  0 ≤ x < 1
 */
export function pickBookMove(book, pos, rand = Math.random) {
  const moves = book.bookMoves(pos);
  const total = moves.reduce((s, m) => s + m.lines, 0);
  if (!total) return null;
  let x = rand() * total;
  for (const m of moves) {
    x -= m.lines;
    if (x < 0) return m;
  }
  return moves.at(-1);
}
